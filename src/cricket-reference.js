import { readFileSync } from 'node:fs';
import { teams as demoTeams } from './cricket.js';
import { teamProfiles, worldRecords } from './reference/profiles.js';
import { startIccRankings } from './icc-rankings.js';

const checkedIn = new URL('./reference/rankings.json', import.meta.url);
const formatLabels = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
const categoryLabels = { batting: 'batter', bowling: 'bowler', allrounder: 'all-rounder', team: 'team' };
const categories = ['team', 'batting', 'bowling', 'allrounder'];
const formats = { mens: ['test', 'odi', 't20i'], womens: ['odi', 't20i'] };
const expected = new Set(Object.entries(formats).flatMap(([division, matches]) =>
  matches.flatMap(format => categories.map(category => [division, format, category].join('/')))));
const text = (value, length) => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= length && !/[\u0000-\u001f]/.test(value);
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function safeSource(value) {
  if (!text(value, 500)) return false;
  const parsed = URL.parse(value);
  return parsed?.protocol === 'https:' && !parsed.username && !parsed.password;
}

function validateRankingGroup({ division, format, category, source, rows, publishedAt }) {
  const key = [division, format, category].join('/');
  if (!expected.has(key) || !safeSource(source) || (publishedAt !== undefined && !isoDate(publishedAt)) ||
      !Array.isArray(rows) || !rows.length || rows.length > 250) {
    throw new Error('Invalid ranking table: ' + key);
  }
  const names = new Set();
  const normalized = rows.map(({ rank, name, team, rating }, index) => {
    const previousRank = rows[index - 1]?.rank;
    const previousRating = rows[index - 1]?.rating;
    const identity = team + '/' + name;
    const validPlace = rank === index + 1 || (index > 0 && rank === previousRank);
    if (!validPlace || !Number.isInteger(rating) || rating < 0 || (index > 0 && rating > previousRating) ||
        !text(name, 100) || !text(team, 80) || names.has(identity)) {
      throw new Error('Invalid ranking row in ' + key + ' at index ' + index);
    }
    names.add(identity);
    return { rank, name, team, rating };
  });
  return { division, format, category, source, rows: normalized, ...(publishedAt ? { publishedAt } : {}) };
}

export function validateRankingSnapshot(value) {
  if (!value || !isoDate(value.capturedAt) || !text(value.publisher, 100) ||
      !safeSource(value.overview) || !Array.isArray(value.groups) || value.groups.length !== expected.size) {
    throw new Error('Invalid world ranking snapshot metadata.');
  }
  const groups = value.groups.map(validateRankingGroup);
  if (new Set(groups.map(({ division, format, category }) => [division, format, category].join('/'))).size !== expected.size) {
    throw new Error('Duplicate ranking table.');
  }
  return { capturedAt: value.capturedAt, publisher: value.publisher, overview: value.overview, groups };
}

function readSnapshot(path) {
  return validateRankingSnapshot(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
}

function benchFor(squad) {
  return squad.xi ? squad.squad.filter(name => !squad.xi.includes(name)).map(name =>
    ({ name, status: squad.unavailable?.[name] ?? 'Outside the XI' })) : null;
}

export function demoSquads() {
  return demoTeams.map(team => ({
    team: team.name, xi: team.players, bench: team.bench.map(name => ({ name, status: 'Outside the XI' })),
    coach: teamProfiles[team.code].coach, coachLabel: 'National head coach',
  }));
}

export function matchSquads(match) {
  return match.teams.map(team => {
    const profile = match.division === 'mens' ? Object.values(teamProfiles).find(item => item.name === team) : null;
    const selection = profile?.squads.find(row => row.xi && row.date === match.date && row.format === match.format &&
      match.teams.includes(row.opponent));
    const recorded = match.participants?.find(entry => entry.team === team)?.names ?? [];
    return {
      team, xi: selection?.xi ?? (recorded.length === 11 ? recorded : []),
      recorded: !selection && recorded.length !== 11 ? recorded : [],
      bench: selection ? benchFor(selection) : null,
      coach: selection?.matchCoach ?? profile?.coach ?? null,
      coachLabel: selection?.matchCoach ? 'Match coach' : 'National head coach',
      keeperNames: selection?.keepers?.filter(name => selection.xi.includes(name)) ?? [],
      captain: selection?.captain && selection.xi.includes(selection.captain) ? selection.captain : null,
      lineupSource: selection?.lineup ?? null,
    };
  });
}

function leaderAnswer(snapshot, question) {
  const query = question.toLowerCase().replace(/[’']/g, '').replace(/[‐‑–—]/g, '-');
  const first = /\b(?:number\s*(?:one|1)|no\.?\s*1|top|best|ranked\s*(?:first|1st)|1st[ -]ranked)\b|#\s*1\b/.test(query);
  if ((!first && !/\brankings?\b/.test(query)) ||
      /\b(?:will|would|predict|odds|most|career|fastest|since|all[ -]time|in \d{4})\b/.test(query)) return null;
  const requestedFormats = Object.entries({
    t20i: /\b(?:t20i?s?|twenty20)\b/, odi: /\b(?:odis?|one[ -]day)\b/, test: /\btests?\b/,
  }).filter(([, pattern]) => pattern.test(query)).map(([format]) => format);
  const requestedCategories = Object.entries({
    allrounder: /\ball[ -]?rounders?\b/, bowling: /\bbowl(?:ers?|ing)\b/,
    batting: /\b(?:batters?|batting|batsm[ae]n|batswom[ae]n|batspeople)\b/, team: /\bteams?\b/,
  }).filter(([, pattern]) => pattern.test(query)).map(([category]) => category);
  if (!requestedFormats.length || !requestedCategories.length) return null;
  if (requestedFormats.length !== 1 || requestedCategories.length !== 1) return null;
  const [format] = requestedFormats;
  const [category] = requestedCategories;
  const division = /\b(?:womens?|female)\b/.test(query) ? 'womens' : 'mens';
  const gender = division === 'mens' ? 'men’s' : 'women’s';
  const group = snapshot.groups.find(item => item.format === format && item.division === division && item.category === category);
  if (!group) return { answer: 'There is no ' + gender + ' ' + formatLabels[format] + ' table in the ICC rankings.' };
  const citations = [{ name: 'ICC rankings', url: group.source }];
  if (!first) {
    const clean = ' ' + query.replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
    const named = group.rows.find(row => clean.includes(' ' + row.name.toLowerCase() + ' ') ||
      clean.includes(' ' + row.name.toLowerCase() + 's '));
    if (named) return {
      answer: named.name + ' is No. ' + named.rank + ' in the ICC ' + gender + ' ' + formatLabels[format] +
        ' ' + categoryLabels[category] + ' rankings with a rating of ' + named.rating +
        (group.publishedAt ? '.' : ' (' + snapshot.capturedAt + ' snapshot).'),
      citations,
    };
    if (/\b(?:what is|what was)\b/.test(query) && /[’']s\b/.test(question)) {
      return { answer: 'I couldn’t find that name in the available ICC ranking entries.', citations };
    }
  }
  const count = Number(query.match(/\btop\s+(\d+)\b/)?.[1] ?? (first ? 1 : 5));
  if (count < 1 || count > 10) return { answer: 'I can show up to 10 ICC ranking entries here.', citations };
  if (count > 1) {
    const label = gender + ' ' + formatLabels[format] + ' ' + categoryLabels[category] + ' rankings';
    const rows = group.rows.filter(row => row.rank <= count);
    return {
      answer: 'ICC ' + label + (group.publishedAt ? '' : ' (' + snapshot.capturedAt + ' snapshot)') + '\n\n' +
        rows.map(row => row.rank + '. ' + row.name + ' · ' + row.rating + ' rating').join('\n'),
      citations,
    };
  }
  const leaders = group.rows.filter(row => row.rank === 1);
  const names = leaders.map(row => row.name).join(' and ');
  const ranking = gender + ' ' + formatLabels[format] + ' ' + categoryLabels[category];
  const answer = leaders.length === 1
    ? names + ' is the ICC No. 1 ' + ranking
    : names + ' share No. 1 in the ICC ' + ranking + ' rankings';
  return { answer: answer + (group.publishedAt ? '.' : ' (' + snapshot.capturedAt + ' snapshot).'), citations };
}

export function createCricketReference(path, store, config) {
  let snapshot = readSnapshot(checkedIn);
  let pinned = false;
  if (path) {
    try {
      const supplied = readSnapshot(path);
      if (supplied.capturedAt < snapshot.capturedAt) throw new Error('An older edition cannot replace the bundled snapshot.');
      snapshot = supplied;
      pinned = true;
    } catch {
      console.warn(JSON.stringify({ event: 'world_rankings_override_rejected' }));
    }
  }
  const stop = config?.enabled && store && !pinned ? startIccRankings({
    ...config, sql: store.sql, snapshot, validate: validateRankingSnapshot, validateGroup: validateRankingGroup,
    publish: value => { snapshot = value; },
  }) : () => {};
  return {
    stop,
    get overview() { return { ...snapshot, records: worldRecords }; },
    answer: (question, withSources = false) => {
      const result = leaderAnswer(snapshot, question);
      return withSources ? result : result?.answer ?? null;
    },
    team(code) {
      if (typeof code !== 'string' || !/^[a-z]{3}$/i.test(code)) return null;
      const normalized = code.toUpperCase();
      if (!Object.hasOwn(teamProfiles, normalized)) return null;
      const profile = teamProfiles[normalized];
      const squads = profile.squads.map(squad => {
        const { unavailable, ...display } = squad;
        return { ...display, bench: benchFor(squad) };
      });
      const ranks = snapshot.groups.filter(group => group.division === 'mens' && group.category === 'team')
        .map(group => {
          const row = group.rows.find(entry => entry.name === profile.name);
          return { format: group.format, rank: row?.rank ?? null, rating: row?.rating ?? null, source: group.source,
            publishedAt: group.publishedAt ?? null };
        });
      const demo = demoTeams.find(entry => entry.code === normalized);
      return {
        ...profile, squads, ranks, rankingsDate: snapshot.capturedAt,
        demoLineup: demo.players,
      };
    },
  };
}
