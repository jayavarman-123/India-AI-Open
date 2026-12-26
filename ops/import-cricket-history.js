import { writeFile, rename } from 'node:fs/promises';
import { basename } from 'node:path';
import { gzipSync } from 'node:zlib';
import { Unzip, UnzipInflate } from 'fflate';
import { normalizeCricsheet } from '../src/international-scorecards.js';
import { competitionName } from '../src/cricket-competitions.js';

const archives = { test: 'tests', odi: 'odis', t20i: 't20s' };
const origin = 'https://cricsheet.org/downloads/';
const maxCompressed = 40_000_000;
const maxExpanded = 1_200_000_000;
const maxFile = 1_500_000;
const maxEntries = 12_000;
const agent = 'KrikbuzzLive/1.0 (https://github.com/jayavarman-123/India-AI-Open)';

export async function importArchive(format, fetcher = fetch) {
  const archive = archives[format];
  if (!archive) throw new Error('Unknown cricket archive format.');
  const response = await fetcher(origin + archive + '_json.zip', {
    redirect: 'error', signal: AbortSignal.timeout(180_000), headers: { 'User-Agent': agent },
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxCompressed) {
    await response.body?.cancel();
    throw new Error('The cricket archive could not be downloaded.');
  }
  let totalBytes = 0;
  let expanded = 0;
  let entries = 0;
  const matches = [];
  const series = new Map();
  const zip = new Unzip(file => {
    if (!/^\d+\.json$/.test(file.name)) return;
    if (++entries > maxEntries || file.originalSize > maxFile) throw new Error('Archive file limit exceeded.');
    let fileBytes = 0;
    const chunks = [];
    file.ondata = (error, chunk, done) => {
      if (error) throw error;
      fileBytes += chunk.length;
      expanded += chunk.length;
      if (fileBytes > maxFile || expanded > maxExpanded) throw new Error('Archive expansion limit exceeded.');
      chunks.push(Buffer.from(chunk));
      if (done) {
        const raw = JSON.parse(Buffer.concat(chunks, fileBytes).toString('utf8'));
        const match = normalizeCricsheet(basename(file.name, '.json'), raw, { includeOvers: false });
        if (match?.format === format && match.result) appendMatch(matches, series, match, raw.info.event?.stage);
      }
    };
    file.start();
  });
  zip.register(UnzipInflate);
  for await (const chunk of response.body) {
    totalBytes += chunk.length;
    if (totalBytes > maxCompressed) throw new Error('Archive download limit exceeded.');
    zip.push(chunk);
  }
  zip.push(new Uint8Array(), true);
  return { format, capturedAt: new Date().toISOString().slice(0, 10),
    matches: matches.sort((a, b) => b[0].localeCompare(a[0]) || a[14].localeCompare(b[14])),
    series: [...series.values()].map(edition => [edition.year, edition.division, edition.event, edition.matches,
      topValues(edition.runs), topValues(edition.wickets)]),
  };
}

const topValues = totals => [...totals].filter(([, n]) => n > 0)
  .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);

function appendMatch(matches, series, match, eventStage) {
  const { id, date, endDate, division, teams, result, scorecard, venue, toss, playerOfMatch, label } = match;
  const event = competitionName(match.series);
  const stage = typeof eventStage === 'string' && eventStage.length <= 40 ? eventStage : '';
  const innings = scorecard.map(row => [
    teams.indexOf(row.team), row.runs, row.wickets, row.overs, row.extras, row.superOver,
    row.batters.map(batter => [
      batter.name, batter.runs, batter.balls, batter.fours, batter.sixes, batter.dismissal,
    ]),
    row.bowlers.map(bowler => [bowler.name, bowler.wickets, bowler.runs, bowler.overs, bowler.balls]),
  ]);
  matches.push([date, division, teams[0], teams[1], result, venue, playerOfMatch, toss, innings,
    event, stage, label, endDate, match.series, id]);
  if (!event) return;
  const year = date.slice(0, 4);
  const key = [year, division, event].join('/');
  if (!series.has(key)) series.set(key, { year, division, event, matches: 0, runs: new Map(), wickets: new Map() });
  const edition = series.get(key);
  edition.matches++;
  for (const row of scorecard) {
    if (row.superOver) continue;
    for (const { name, runs } of row.batters) edition.runs.set(name, (edition.runs.get(name) ?? 0) + runs);
    for (const { name, wickets } of row.bowlers) edition.wickets.set(name, (edition.wickets.get(name) ?? 0) + wickets);
  }
}

if (process.argv[1] && basename(process.argv[1]) === 'import-cricket-history.js') {
  const requested = process.argv.slice(2);
  for (const format of requested.length ? requested : Object.keys(archives)) {
    const snapshot = await importArchive(format);
    if (!snapshot.matches.length) throw new Error('Refusing to replace a snapshot with an empty archive.');
    const target = new URL('../src/reference/cricket-history-' + format + '.json.gz', import.meta.url);
    const temp = new URL(target.href + '.partial');
    await writeFile(temp, gzipSync(JSON.stringify(snapshot), { level: 9 }));
    await rename(temp, target);
    console.log(JSON.stringify({ format, matches: snapshot.matches.length, tournaments: snapshot.series.length,
      earliest: snapshot.matches.at(-1)[0], latest: snapshot.matches[0][0] }));
  }
}
