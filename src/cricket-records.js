import { readFileSync } from 'node:fs';
import { parse } from 'parse5';
import { attribute, tableRows, walk, wikiEndpoint, wikiPage, words } from './international-calendar.js';
import { getBytes } from './international-feed.js';
import { createRecordVerifier } from './record-verification.js';
import testTeamInnings from './reference/test-team-innings.json' with { type: 'json' };

const fallback = new URL('./reference/records.json', import.meta.url);
const day = 24 * 60 * 60 * 1000;
const maxRows = 30;
const formats = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
const divisions = { mens: 'men’s', womens: 'women’s' };
const wikiLicense = 'https://creativecommons.org/licenses/by-sa/4.0/';

export const recordPages = {
  'mens-test': 'List of Test cricket records',
  'mens-odi': 'List of One Day International cricket records',
  'mens-t20i': 'List of Twenty20 International records',
  'womens-test': "List of women's Test cricket records",
  'womens-odi': "List of women's One Day International cricket records",
  'womens-t20i': "List of women's Twenty20 International records",
};
const womensCenturies = "List of centuries in women's Twenty20 International cricket";

const metrics = {
  fastestHundred: ['Fastest century', /^(?:Fastest_(?:Test_)?centuries|Fastest_100)$/, /^(?:no\. of balls|balls(?: faced)?)$/, /\bfastest\b.*\b(?:hundred|century|100)s?\b/, 'balls'],
  fastestFifty: ['Fastest fifty', /^(?:Fastest_(?:Test_)?half-centuries|Fastest_fifties|Fastest_50)$/, /^(?:no\. of balls|balls(?: faced)?)$/, /\bfastest\b.*\b(?:fift(?:y|ies)|half[ -]centur(?:y|ies)|50)\b/, 'balls'],
  doubleCenturies: ['Most double centuries', /^Most_(?:Test_)?double_centuries$/, /^double centuries$/, /\bdouble centur(?:y|ies)\b/, 'double centuries'],
  fifties: ['Most scores of 50 or more', /^Most_(?:50\+_scores|fifties)$/, /^50\+(?: scores?)?$/, /\b(?:fift(?:y|ies)|half[ -]centur(?:y|ies)|50\s*(?:plus|s\b|or more))\b|\b50\s*\+/, 'scores of 50 or more'],
  centuries: ['Most career centuries', /^(?:Most_(?:(?:career_|Test_)?centuries|hundreds_in_career)|Batters_with_multiple_T20I_centuries)$/, /^(?:no\.?\s*of\s*)?(?:centuries|hundreds|100s?)$/, /\b(?:hundreds?|centur(?:y|ies)|100s|tons?)\b/, 'centuries'],
  teamTotal: ['Highest team total', /^(?:Highest_(?:innings_totals|totals|team_totals)|Most_runs_in_an_innings)$/, /^(?:score|runs|total)$/, /\b(?:highest|biggest)\b.*\b(?:team\s+(?:score|total)|innings total)\b/, 'total'],
  individual: ['Highest individual score', /^Highest_(?:individual_scores?|individual_score_in_a_single_innings|scores)$/, /^(?:score|runs)$/, /\b(?:highest|biggest|record)\b.*\b(?:individual score|individual innings|score by a batter|personal score)\b|\bhighest score\b/, 'runs'],
  battingAverage: ['Highest career batting average', /^Highest_career_(?:batting_)?average$/, /^average$/, /\bbatting average\b/, 'batting average'],
  bowlingAverage: ['Best career bowling average', /^(?:Best_(?:career_)?bowling_average|Best_career_averages|Lowest_bowling_average)$/, /^(?:bowling )?average$/, /\bbowling average\b/, 'bowling average'],
  inningsBowling: ['Best bowling figures in an innings', /^(?:Best_(?:bowling_)?figures_in_an_innings|Best_(?:innings|bowling)_figures|Best_(?:bowling_)?figures_in_a_match)$/, /^(?:bowling(?: figures)?|figures)$/, /\b(?:best|top|record) bowling figures\b/, 'figures'],
  fiveWickets: ['Most five-wicket hauls', /^Most_(?:five-wicket_hauls|5_wickets_in_an_innings|5_wicket_hauls_in_an_innings)$/, /^5(?:\+| w(?:kts|ickets)(?: in an innings)?)$/, /\b(?:fifers?|(?:five|5)[ -]wicket hauls?)\b/, 'five-wicket hauls'],
  runs: ['Most career runs', /^Most_(?:career_runs|runs_in_career)$/, /^runs$/, /\b(?:runs|run[ -]scorers?|top scorer)\b/, 'runs'],
  wickets: ['Most career wickets', /^Most_(?:career_wickets|wickets(?:_in_(?:a_)?career)?)$/, /^wickets$/, /\b(?:wickets|wicket[ -]takers?)\b/, 'wickets'],
  matches: ['Most matches played', /^Most_matches(?:_played)?$/, /^matches$/, /\b(?:matches (?:played|played in)|most (?:\w+ )?matches|appearances)\b/, 'matches'],
  sixes: ['Most career sixes', /^Most_(?:career_sixes|sixes_in_career)$/, /^sixes$/, /\bsixes\b/, 'sixes'],
  fours: ['Most career fours', /^Most_(?:career_fours|fours_in_career)$/, /^fours$/, /\bfours\b/, 'fours'],
  ducks: ['Most career ducks', /^Most_(?:career_ducks|ducks_in_career)$/, /^ducks$/, /\bducks\b/, 'ducks'],
  catches: ['Most catches as a fielder', /^Most_catches_(?:in_(?:a_|ODI_|T20I_|Test_)?career|by_a_fielder)$/, /^catches$/, /\bcatches\b/, 'catches'],
  dismissals: ['Most wicketkeeper dismissals', /^Most_dismissals(?:_in_(?:a_)?career)?$/, /^dismissals$/, /\bdismissals\b/, 'dismissals'],
  stumpings: ['Most stumpings', /^Most_stumpings(?:_in_(?:a_)?career)?$/, /^stumpings$/, /\bstumpings\b/, 'stumpings'],
};

function cells(row) {
  return row.childNodes.filter(cell => cell.tagName === 'th' || cell.tagName === 'td');
}

function normalizedRows(table) {
  const spans = new Map();
  return tableRows(table).map(row => {
    const fields = [];
    for (const [column, span] of spans) {
      fields[column] = span.cell;
      if (--span.left === 0) spans.delete(column);
    }
    let column = 0;
    for (const cell of cells(row)) {
      while (fields[column]) column++;
      const width = Number(attribute(cell, 'colspan')) || 1;
      const height = Number(attribute(cell, 'rowspan')) || 1;
      for (let n = 0; n < Math.min(20, width); n++, column++) {
        fields[column] = cell;
        if (height > 1) spans.set(column, { cell, left: height - 1 });
      }
    }
    return fields;
  });
}

const label = cell => words(cell).replace(/[†‡♠]/g, '').trim();
const number = text => Number(text.replace(/,/g, ''));
const identity = text => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();

function readValue(text, metric) {
  if (metric === 'inningsBowling' || metric === 'teamTotal') {
    const score = text.match(/^(\d{1,4})(?:[\/–—-](\d{1,4}))?(\s*d)?\b/i);
    if (!score || (metric === 'inningsBowling' && !score[2])) return null;
    return {
      value: score[1] + (score[2] ? '/' + score[2] : '') + (score[3] ? ' declared' : ''),
      order: metric === 'inningsBowling' ? Number(score[1]) * 10_000 - Number(score[2]) : Number(score[1]),
    };
  }
  const value = text.match(/^\d[\d,]*(?:\.\d+)?(?:\*|\+)?(?=\s|$)/)?.[0];
  return value ? { value, order: number(value.replace(/[+*]$/, '')) } : null;
}

function parseRecordTable(table, metric) {
  const [title, , valueHeader, , unit] = metrics[metric];
  const rows = normalizedRows(table);
  const header = rows[0]?.map(cell => label(cell).toLowerCase()) ?? [];
  const valueColumn = header.findIndex(column => valueHeader.test(column));
  const person = metric === 'teamTotal' ? /^(?:batting )?teams?$/ : /^(?:player|batter|batsman|bowler|fielder|wicket-keeper|name)$/;
  const nameColumn = header.findIndex(column => person.test(column));
  if (valueColumn < 0 || nameColumn < 0) return null;
  const team = header.findIndex(column => /^(?:batting )?team$/.test(column));
  const opponent = header.findIndex(column => /^(?:opposition|opponent|against)$/.test(column));
  const date = header.findIndex(column => /^(?:date|year|season|period|span|.*career span)$/.test(column));
  const leaders = [];
  const names = new Set();
  for (const row of rows.slice(1)) {
    if (leaders.length === maxRows) break;
    const name = label(row[nameColumn]);
    const result = readValue(label(row[valueColumn]), metric);
    if (!name || name.length > 110 || !result) continue;
    const scope = metric === 'teamTotal' ? name : label(row[team]);
    const context = [label(row[opponent]), label(row[date])].filter(Boolean).join(' · ');
    const key = [identity(name), result.value, context].join('/');
    if (names.has(key)) continue;
    names.add(key);
    const last = leaders.at(-1);
    const rank = !last || result.order !== last.order ? leaders.length + 1 : last.rank;
    leaders.push({ rank, name, team: metric === 'teamTotal' ? '' : scope, value: result.value, context, order: result.order });
  }
  if (!leaders.length) return null;
  const ascending = ['fastestHundred', 'fastestFifty', 'bowlingAverage'].includes(metric);
  if (leaders.some((row, index) => index > 0 && (ascending ? row.order < leaders[index - 1].order : row.order > leaders[index - 1].order))) return null;
  return { title, unit, rows: leaders.map(({ order, ...row }) => row) };
}

function parsePublishedTables(page, format, html, capturedAt) {
  const origin = wikiPage(page);
  const groups = new Map();
  let anchor;
  for (const node of walk(parse(html))) {
    if (/^h[1-6]$/.test(node.tagName ?? '')) anchor = attribute(node, 'id');
    if (node.tagName !== 'table' || !anchor) continue;
    const entry = Object.entries(metrics).find(([metric, [, heading]]) => !groups.has(metric) && heading.test(anchor) &&
      !(metric === 'inningsBowling' && format === 'test' && anchor.endsWith('_in_a_match')));
    if (!entry) continue;
    const [metric] = entry;
    const table = parseRecordTable(node, metric);
    if (table) groups.set(metric, { metric, ...table, capturedAt, source: origin + '#' + encodeURIComponent(anchor), license: wikiLicense });
  }
  return groups;
}

export function parseRecordPage(key, html, capturedAt, supplemental) {
  const [division, format] = key.split('-');
  const groups = parsePublishedTables(recordPages[key], format, html, capturedAt);
  if (key === 'womens-t20i' && supplemental) {
    const century = parsePublishedTables(womensCenturies, format, supplemental, capturedAt).get('centuries');
    if (century) groups.set('centuries', century);
  }
  if (['runs', 'wickets', 'individual', 'matches'].some(metric => !groups.has(metric))) throw new Error('Core records were missing for ' + key);
  return { division, format, capturedAt, groups: [...groups.values()] };
}

export async function loadRecordPage(key, fetcher = fetch, now = Date.now) {
  const html = await getBytes(wikiEndpoint(recordPages[key]), 3_000_000, fetcher);
  const supplemental = key === 'womens-t20i' ? await getBytes(wikiEndpoint(womensCenturies), 1_500_000, fetcher)
    .then(bytes => bytes.toString('utf8')).catch(() => undefined) : undefined;
  return parseRecordPage(key, html.toString('utf8'), new Date(now()).toISOString().slice(0, 10), supplemental);
}

function describe(group, row) {
  const unit = group.unit;
  if (unit === 'figures' || unit === 'total' || unit.endsWith(' average')) return row.name + ' — ' + row.value;
  return row.name + ' — ' + row.value + ' ' + unit;
}

function teamScoreRows(group) {
  return (group?.rows ?? []).map(row => {
    const [, name, opponent] = /^(.*?)\s*\(v(?:s)?\.?\s+(.+?)\)\s*$/i.exec(row.name) ?? [];
    return {
      ...row, name: name ?? row.name,
      context: [opponent ? 'vs ' + opponent : '', row.context].filter(Boolean).join(' · '),
    };
  });
}

const mensTestTeamRows = testTeamInnings.rows.map(([name, value, opponent, venue, season], index) => ({
  rank: index + 1, name, value, context: 'vs ' + opponent + ' · ' + venue + ' · ' + season,
}));
const countRequested = query => Number(query.match(/\btop\s+(\d+)\b/)?.[1]);

function teamScoreAnswer(catalog, scope, query, title) {
  if (/\b(?:individual|players?|batters?|batsm[ae]n)\b/.test(query) ||
      !/\b(?:highest|largest|biggest|most|top|record)\b.*\b(?:score[ds]?|scoring|runs|totals?)\b/.test(query)) return null;
  const useTestRecords = scope?.division === 'mens' && scope.format === 'test';
  const group = scope?.groups.find(entry => entry.metric === 'teamTotal');
  const rows = useTestRecords ? mensTestTeamRows : teamScoreRows(group);
  const countries = new Set([
    ...mensTestTeamRows.map(row => row.name),
    ...catalog.flatMap(item => teamScoreRows(item.groups.find(entry => entry.metric === 'teamTotal')).map(row => row.name)),
  ]);
  const clean = ' ' + identity(query) + ' ';
  const named = [...countries].filter(country => {
    const name = identity(country);
    return clean.includes(' ' + name + ' ') || clean.includes(' ' + name + 's ');
  });
  const teamPhrasing = /\b(?:teams?|sides?)\b/.test(query) ||
    named.some(country => clean.includes(' ' + identity(country) + 's ') ||
      clean.includes(' by ' + identity(country) + ' '));
  if (!teamPhrasing) return null;
  if (/\b(?:(?:tests?|matches) combined|both innings|aggregate|career|across (?:all|every))\b/.test(query)) {
    return { answer: 'I have verified ' + title + ' team records for a single innings. I don’t have a verified total for that combined scope.' };
  }
  if (named.length > 1 || /\b(?:ipl|world cups?|versus|vs|against|between|since|in \d{4}|on debut|second innings|third innings|fourth innings)\b/.test(query)) {
    return { answer: 'I don’t have a verified ' + title + ' team innings record for that specific opponent, period or innings.' };
  }
  const team = named[0];
  const selected = team ? rows.filter(row => row.name === team) : rows;
  if (!selected.length) {
    return { answer: 'I don’t have a verified ' + title + ' team innings total' + (team ? ' for ' + team : '') + '.' };
  }
  const count = Math.min(10, countRequested(query) || 1);
  const summaries = selected.slice(0, count).map(row => row.name + ' — ' + row.value + (row.context ? ' · ' + row.context : ''));
  return {
    answer: title[0].toUpperCase() + title.slice(1) + ' · highest team innings total\n' + summaries.join('\n'),
    source: useTestRecords ? testTeamInnings.source : group.source,
  };
}

export function answerRecord(catalog, question, present = ({ result }) => result) {
  const query = question.toLowerCase().replace(/[’']/g, '').replace(/[‐‑–—]/g, '-');
  if (/\b(?:this match|this innings|last over|today|forecast|predict|probability|will|would)\b/.test(query)) return null;
  if (!/\b(?:records?|most|highest|largest|biggest|fastest|best|lowest|top|leading|how many|how much|of)\b/.test(query)) return null;
  const requested = Object.entries({ test: /\btests?\b/, odi: /\b(?:w?odis?|one[ -]day)\b/, t20i: /\b(?:w?t20i?s?|twenty20)\b/ })
    .filter(([, pattern]) => pattern.test(query)).map(([format]) => format);
  if (!requested.length) return null;
  const metric = Object.entries(metrics).find(([, definition]) => definition[3].test(query))?.[0];
  if (requested.length > 1) return metric ? { answer: 'Ask for one cricket format at a time.' } : null;
  const division = /\b(?:women(?:s)?|female|wodi|wt20i)\b/.test(query) ? 'womens' : 'mens';
  const format = requested[0];
  const title = divisions[division] + ' ' + formats[format];
  const scope = catalog.find(item => item.division === division && item.format === format);
  const teamScore = teamScoreAnswer(catalog, scope, query, title);
  if (teamScore || !metric) return teamScore;
  if (/\b(?:ipl|world cups?|versus|against|between|since|calendar year|in \d{4}|(?:per|this) (?:season|year)|on debut)\b/.test(query)) {
    return { answer: 'I have career and all-time records for ' + title + '. I don’t have this tournament, opponent, or date split.', needsLookup: true };
  }
  const group = scope?.groups.find(item => item.metric === metric);
  if (!group) return { answer: 'I don’t have a verified ' + title + ' table for that record yet.', needsLookup: true };
  const requestedCount = countRequested(query);
  const playerQuestion = /\bhow many\b/.test(query);
  const clean = ' ' + identity(query) + ' ';
  const names = [...new Set(group.rows.map(row => identity(row.name)))];
  const matches = group.rows.filter(row => {
    const name = identity(row.name);
    if (clean.includes(' ' + name + ' ')) return true;
    const surname = name.split(' ').at(-1);
    return playerQuestion && surname.length >= 4 && clean.includes(' ' + surname + ' ') &&
      names.filter(other => other.split(' ').at(-1) === surname).length === 1;
  });
  if (playerQuestion && !matches.length) {
    return { answer: 'I couldn’t find that player in the published ' + title + ' table. Try their full name or ask for the record holder.', source: group.source, needsLookup: true };
  }
  const teams = [...new Set(group.rows.map(row => row.team).filter(Boolean))]
    .filter(team => clean.includes(' ' + identity(team) + ' '));
  const candidates = teams.length === 1 ? group.rows.filter(row => row.team === teams[0]) : group.rows;
  const rows = matches.length ? matches.slice(0, 10) : requestedCount > 0
    ? candidates.slice(0, Math.min(10, requestedCount))
    : candidates.filter(row => row.rank === candidates[0]?.rank).slice(0, 10);
  const heading = title[0].toUpperCase() + title.slice(1) + ' · ' + group.title.toLowerCase();
  const suffix = teams.length === 1 && !matches.length ? ' (among listed ' + teams[0] + ' entries)' : '';
  const result = {
    answer: heading + suffix + ': ' + rows.map(row => describe(group, row)).join('; ') + '.',
    source: group.source, capturedAt: group.capturedAt ?? scope.capturedAt,
  };
  return present({ result, division, format, metric, rows });
}

export function createRecordCatalog(store, { enabled = false, fetcher = fetch, now = Date.now } = {}) {
  const bundled = JSON.parse(readFileSync(fallback, 'utf8'));
  const catalog = new Map(bundled.map(scope => [scope.division + '-' + scope.format, scope]));
  const verifier = createRecordVerifier({ fetcher, now });
  let stopped = false;
  let timer;
  if (enabled && store) {
    const read = store.sql('SELECT fetched_at, payload FROM international_feed WHERE source = ?');
    const write = store.sql(`INSERT INTO international_feed(source, fetched_at, payload) VALUES (?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload`);
    const updatedAt = new Map();
    for (const [key, scope] of catalog) {
      const saved = read.get('records/' + key);
      if (!saved) continue;
      try {
        const cached = JSON.parse(saved.payload);
        if (cached.capturedAt >= scope.capturedAt && cached.groups?.length >= scope.groups.length) {
          catalog.set(key, cached);
          updatedAt.set(key, saved.fetched_at);
        }
      } catch { /* A malformed cache leaves the bundled tables available. */ }
    }
    const refresh = async () => {
      for (const [key, previous] of catalog) {
        if (stopped) return;
        if (now() - (updatedAt.get(key) ?? 0) < day) continue;
        try {
          const current = await loadRecordPage(key, fetcher, now);
          if (stopped) return;
          const groups = new Map(previous.groups.map(group => [group.metric, group]));
          for (const group of current.groups) groups.set(group.metric, group);
          const scope = { ...current, groups: [...groups.values()] };
          write.run('records/' + key, now(), JSON.stringify(scope));
          catalog.set(key, scope);
          updatedAt.set(key, now());
        } catch (error) {
          console.warn(JSON.stringify({ event: 'cricket_records_refresh_failed', key, error: error.message }));
        }
      }
      if (!stopped) {
        timer = setTimeout(refresh, 60 * 60_000);
        timer.unref();
      }
    };
    timer = setTimeout(refresh, 2500);
    timer.unref();
  }
  return {
    stop() { stopped = true; clearTimeout(timer); },
    get scopes() { return [...catalog.values()]; },
    answer(question, checkSource = false) {
      return answerRecord([...catalog.values()], question, record => {
        if (!verifier.supported(record)) return record.result;
        const result = { ...record.result, publisherCheckAvailable: true };
        if (!checkSource) return result;
        return verifier.check(record).then(publisherCheck => ({ ...result, publisherCheck }));
      });
    },
  };
}
