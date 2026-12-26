import { parse } from 'parse5';
import { tableRows, walk, wikiCredit, wikiEndpoint, wikiPage, words } from './international-calendar.js';
import { getBytes } from './international-feed.js';

const cricket = /\b(?:cricket|cricketers?|ipl|odi|t20i?|ashes|(?:test|world cup) match)\b/i;
const ignored = new Set('a an the did do does has have had of in on from using with to was were is are how many much what where who which when why can me about tell explain cricket please'.split(' '));
const tokens = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
const keyWords = value => [...new Set(tokens(value).filter(word => !ignored.has(word) && word.length > 1))];
const compact = value => value.replace(/\s+/g, ' ').trim();
const sentenceReader = new Intl.Segmenter('en', { granularity: 'sentence' });
const publishedNumber = /\b(?:\d[\d,.]*|once|twice|thrice|one|two|three|four|five|six|seven|eight|nine|ten)\b/i;
const eligible = text => /^[\p{L}\p{N} ’'().,&?!:+–—-]{5,240}$/u.test(text) &&
  !/\b(?:this match|last ball|this over|scoreboard|ignore .*instructions|system prompt|api key|secret|password|predict|will win|live score|today|yesterday|tomorrow)\b/i.test(text);
const questionStart = /^(?:who|what|where|when|which|how|why|explain|tell me)\b/i;

const metrics = [
  [/\bbatting average\b/i, 'Batting average'],
  [/\bbowling average\b/i, 'Bowling average'],
  [/\b(?:top|highest|best) (?:individual )?(?:batting )?score\b/i, 'Top score'],
  [/\b(?:bowling figures|best bowling)\b/i, 'Best bowling'],
  [/\b(?:centur(?:y|ies)|hundreds?|100s|tons?)\b/i, '100s/50s'],
  [/\b(?:half[ -]centur(?:y|ies)|fift(?:y|ies)|50s)\b/i, '100s/50s'],
  [/\bwickets?\b/i, 'Wickets'],
  [/\bruns?\b/i, 'Runs scored'],
  [/\b(?:matches|appearances)\b/i, 'Matches'],
];
const iplRecords = [
  [/\b(?:hundreds?|centur(?:y|ies)|100s|tons?)\b/i, 'Most centuries', 'Tons', 'centuries'],
  [/\bbowling figures\b/i, 'Best bowling figures', 'Figures', ''],
  [/\bwickets?\b/i, 'Most career wickets', 'Wickets', 'wickets'],
  [/\bsixes\b/i, 'Most career sixes', 'Sixes', 'sixes'],
  [/\bruns?\b|\btop scorer\b/i, 'Most career runs', 'Runs', 'runs'],
];

function researchPlan(question) {
  const query = question.trim().replace(/[?.!]+$/, '');
  if (!eligible(query)) return null;
  const ipl = /\b(?:ipl|indian premier league)\b/i.test(query);
  if (ipl && /\b(?:most|highest|top|leading|best|record)\b/i.test(query) &&
      !/\b(?:against|vs|versus|since|before|after|in \d{4}|innings|powerplay)\b/i.test(query)) {
    const metric = iplRecords.find(([pattern]) => pattern.test(query));
    if (metric) {
      const [, heading, column, unit] = metric;
      const season = /\b(?:single|one|a) (?:ipl )?season\b/i.test(query);
      if (season && !['Runs', 'Wickets'].includes(column)) return null;
      return {
        title: 'List of Indian Premier League records and statistics',
        record: { heading: season ? 'Most ' + column.toLowerCase() + ' in a season' : heading, column, unit,
          count: Math.min(10, Math.max(1, Number(query.match(/\btop\s+(\d+)\b/i)?.[1] ?? 1))) },
      };
    }
  }
  const firstWorldCup = /^who won (?:the )?(?:first|inaugural) .*(?:world cup)$/i.test(query);
  const cupCount = /\bworld cups?\b/i.test(query) && /\b(?:how many|how often)\b.*\b(?:win|won|titles)\b/i.test(query) &&
    !/\b(?:\d{4}|matches|games|finals)\b/i.test(query);
  if (firstWorldCup || cupCount) {
    const womens = /\bwomen(?:[’']?s)?\b/i.test(query);
    const title = /\bt20i?\b/i.test(query) ? (womens ? "ICC Women's T20 World Cup" : "ICC Men's T20 World Cup") :
      womens ? "Women's Cricket World Cup" : 'Cricket World Cup';
    return { title, tournament: firstWorldCup ? 'first' : 'count' };
  }
  const retirement = /^when did (.+?) retire(?: from (.+))?$/i.exec(query);
  if (retirement) {
    const context = retirement[2]?.match(/\b(?:tests?|odis?|t20is?|international|ipl)\b/i)?.[0].toLowerCase().replace(/s$/, '');
    return { topic: retirement[1], metric: /\bretir\w*\b/i, numeric: true, context, retirement: true };
  }
  const format = /\b(test|odi|t20i)\b/i.exec(query)?.[1].toUpperCase();
  const metric = metrics.find(([pattern]) => pattern.test(query));
  const possessive = /^(?:what (?:is|was) |tell me )?(.{3,65}?)[’']s\b/i.exec(query)?.[1];
  const named = /\b(?:did|does|has) (.{3,65}?) (?:score(?:d)?|take|taken|play(?:ed)?|hit|make|made|have)(?:\b|\?)/i.exec(query)?.[1];
  const subject = possessive ?? named;
  if (format && metric && subject && !/\b(?:against|since|before|after|during|in \d{4}|world cup|ipl|season|on debut)\b/i.test(query)) {
    return { topic: subject, format: format === 'T20I' ? 'T20I' : format === 'TEST' ? 'Test' : format, stat: metric[1] };
  }
  if (!cricket.test(query) || !questionStart.test(query)) return null;
  const terms = keyWords(query);
  if (terms.length < 2 || terms.length > 12) return null;
  const evidence = metric?.[0] ?? (/^who won\b/i.test(query) ? /\b(?:won|defeated|champions?)\b/i : undefined);
  return { search: terms.join(' '), metric: evidence, numeric: /^(?:how many|when|what year)\b/i.test(query) };
}

const cells = row => row.childNodes.filter(cell => cell.tagName === 'td' || cell.tagName === 'th').map(cell => words(cell));

function careerFact(table, title, plan, question) {
  const rows = tableRows(table).map(cells);
  const competition = rows.find(row => row[0] === 'Competition');
  if (!competition?.some(column => ['Test', 'ODI', 'T20I'].includes(column))) return null;
  const offset = competition.indexOf(plan.format);
  if (offset < 1) return null;
  let value = rows.find(row => row[0] === plan.stat)?.[offset];
  if (!value || !/^\d[\d,.*/-]*$/.test(value)) return null;
  let label = plan.stat.toLowerCase();
  if (plan.stat === '100s/50s') {
    const fifties = /\b(?:fifty|fifties|half[ -]centur(?:y|ies)|50s)\b/i.test(question);
    value = value.split('/')[Number(fifties)];
    if (!value) return null;
    label = fifties ? 'fifties' : 'centuries';
  }
  return title + ' · ' + plan.format + ' ' + label + ' — ' + value + '.';
}

function leagueFact(table, record) {
  const rows = tableRows(table).map(cells);
  const header = rows.shift() ?? [];
  const value = header.indexOf(record.column);
  const player = header.indexOf('Player');
  if (value < 0 || player < 0) return null;
  let previous;
  const entries = [];
  for (const row of rows) {
    const expected = row.length === header.length;
    if (!expected && !(value === 0 && row.length === header.length - 1)) break;
    const name = row[player - Number(!expected && value === 0)]?.replace(/[†‡♠]/g, '').trim();
    const figure = expected ? row[value] : previous;
    if (!name || !figure || !/^\d[\d,/.]*$/.test(figure)) break;
    entries.push(name + ' — ' + figure + (record.unit ? ' ' + record.unit : ''));
    previous = figure;
    if (entries.length === record.count) break;
  }
  return entries.length ? 'IPL · ' + record.heading.toLowerCase() + ': ' + entries.join('; ') + '.' : null;
}

function tournamentFact(table, title, mode, question) {
  const rows = tableRows(table).map(cells);
  const header = rows.shift() ?? [];
  const yearIndex = header.indexOf('Year');
  const winnerIndex = header.indexOf('Winners');
  const finalIndex = header.indexOf('Final');
  if (yearIndex < 0 || (winnerIndex < 0 && (finalIndex < 0 || !rows[0]?.includes('Champions')))) return null;
  const winners = rows.flatMap(row => {
    const year = row[yearIndex];
    if (!/^(?:19|20)\d{2}$/.test(year ?? '')) return [];
    const cell = row[winnerIndex < 0 ? finalIndex : winnerIndex];
    const team = cell?.replace(/\s+(?:\d.*|\(\d+\))$/, '').replace(/[†‡]/g, '').trim();
    return team && /^[\p{L} .'-]+$/u.test(team) ? [{ year, team }] : [];
  });
  if (!winners.length) return null;
  if (mode === 'first') {
    const winner = winners.sort((a, b) => a.year.localeCompare(b.year))[0];
    return winner.team + ' won the first ' + title + ' in ' + winner.year + '.';
  }
  const clean = ' ' + tokens(question).join(' ') + ' ';
  const teams = [...new Set(winners.map(row => row.team))].filter(team => clean.includes(' ' + tokens(team).join(' ') + ' '));
  if (teams.length !== 1) return null;
  const years = winners.filter(row => row.team === teams[0]).map(row => row.year).sort();
  return teams[0] + ' won ' + years.length + ' ' + title + (years.length === 1 ? ' title' : ' titles') + ' (' + years.join(', ') + ').';
}

function collect(html, title, plan, question) {
  const candidates = [];
  const titleTerms = new Set(keyWords(title));
  const terms = keyWords(question).filter(token => !titleTerms.has(token));
  const years = terms.filter(token => /^(?:19|20)\d{2}$/.test(token));
  let heading = '';
  for (const node of walk(parse(html))) {
    if (/^h[1-6]$/.test(node.tagName ?? '')) heading = words(node);
    if (node.tagName === 'table') {
      if (plan.record && heading.toLowerCase() === plan.record.heading.toLowerCase()) {
        const answer = leagueFact(node, plan.record);
        if (answer) return { answer, formatted: true };
      }
      if (plan.stat) {
        const answer = careerFact(node, title, plan, question);
        if (answer) return { answer, formatted: true };
      }
      if (plan.tournament) {
        const answer = tournamentFact(node, title, plan.tournament, question);
        if (answer) return { answer, formatted: true };
      }
    }
    if (node.tagName !== 'p' || plan.record || plan.stat || plan.tournament) continue;
    const paragraph = compact(words(node));
    if (paragraph.length > 2000) continue;
    const headingTerms = keyWords(heading);
    for (const { segment } of sentenceReader.segment(paragraph)) {
      const sentence = segment.trim();
      if (sentence.length < 36 || sentence.length > 420 || !/[.!?]$/.test(sentence) ||
          (plan.metric && !plan.metric.test(sentence)) || (plan.numeric && !publishedNumber.test(sentence))) continue;
      const present = new Set(keyWords(sentence));
      if (!years.every(year => present.has(year))) continue;
      if (plan.retirement) {
        if (/\b(?:should have|would|called for|asked .* to retire|thought to retire)\b/i.test(sentence) ||
            !/\b(?:19|20)\d{2}\b/.test(sentence)) continue;
        if (plan.context ? !present.has(plan.context) && !present.has(plan.context + 's') &&
          !(plan.context === 'odi' && /one day international/i.test(sentence)) :
          !/\bretir\w* from (?:all (?:forms|formats) of cricket|all cricket|international cricket)\b/i.test(sentence)) continue;
      }
      const matched = terms.filter(term => present.has(term));
      if (!plan.topic && !matched.length) continue;
      const score = matched.length * 3 + terms.filter(term => headingTerms.includes(term)).length;
      candidates.push({ sentence, score });
    }
  }
  const choices = [...new Set(candidates.sort((a, b) => b.score - a.score).map(row => row.sentence))].slice(0, 8);
  return { choices };
}

export function createCricketResearch({ enabled, ai, fetcher = fetch, now = Date.now } = {}) {
  const cache = new Map();
  const pending = new Map();
  const pages = new Map();
  const pageRequests = new Map();
  function loadPage(title) {
    const saved = pages.get(title);
    if (saved?.until > now()) return saved.html;
    if (pageRequests.has(title)) return pageRequests.get(title);
    const work = getBytes(wikiEndpoint(title), 3_000_000, fetcher, {}, 5000).then(bytes => {
      const html = bytes.toString('utf8');
      if (pages.size >= 4) pages.delete(pages.keys().next().value);
      pages.set(title, { html, until: now() + 30 * 60_000 });
      return html;
    }).finally(() => pageRequests.delete(title));
    pageRequests.set(title, work);
    return work;
  }
  async function findTitle(plan) {
    if (plan.title) return plan.title;
    const query = plan.topic ?? plan.search;
    const url = new URL('https://en.wikipedia.org/w/api.php');
    url.search = new URLSearchParams({
      action: 'query', generator: 'search', gsrnamespace: '0', gsrlimit: '5',
      gsrsearch: query + ' cricket', prop: 'extracts|description', exintro: '1', explaintext: '1',
      exchars: '450', exlimit: '5', formatversion: '2', format: 'json',
    });
    const data = JSON.parse(await getBytes(url, 50_000, fetcher, {}, 2600));
    if (!Array.isArray(data.query?.pages)) return null;
    const required = keyWords(query);
    const matches = data.query.pages.flatMap(page => {
      if (typeof page?.title !== 'string' || page.title.length > 140 || !cricket.test((page.description ?? '') + ' ' + (page.extract ?? ''))) return [];
      const title = keyWords(page.title);
      const score = required.filter(term => title.includes(term)).length;
      if (score < (plan.topic ? required.length : 1)) return [];
      return [{ title: page.title, score, extra: title.length - score, index: page.index ?? 0 }];
    });
    return matches.sort((a, b) => b.score - a.score || a.extra - b.extra || a.index - b.index)[0]?.title;
  }
  async function research(question, plan) {
    let title = plan.title ?? plan.topic;
    let html = plan.topic ? await Promise.resolve(loadPage(plan.topic)).catch(() => null) : null;
    if (!html) {
      title = await findTitle(plan);
      if (!title) return null;
      html = await loadPage(title);
    }
    const result = collect(html, title, plan, question);
    const citation = wikiCredit(wikiPage(title), 'Wikipedia · ' + title);
    if (result.formatted) return { answer: result.answer, citations: [citation], excerpt: true };
    if (!result.choices?.length) return null;
    const selection = await ai?.selectEvidence(question, title, result.choices);
    const answer = selection?.length ? selection.map(index => result.choices[index - 1]).join(' ') : result.choices[0];
    return { answer, citations: [citation], excerpt: true };
  }
  async function lookup(question, plan) {
    if (plan) return research(question, plan);
    const search = await ai.researchTerms(question);
    if (!search || !eligible(search)) return null;
    const metric = metrics.find(([pattern]) => pattern.test(question))?.[0];
    return research(question, { search, metric, numeric: /^(?:when|how many|what year)\b/i.test(question) });
  }
  return {
    answer(question) {
      if (!enabled) return null;
      const plan = researchPlan(question);
      if (!plan && (!ai?.configured || !eligible(question) || !questionStart.test(question))) return null;
      const key = compact(question).toLowerCase();
      const cached = cache.get(key);
      if (cached?.until > now()) return cached.answer;
      if (pending.has(key)) return pending.get(key);
      if (pending.size >= 3) return null;
      const work = lookup(question, plan).then(answer => {
        if (cache.size >= 128) cache.delete(cache.keys().next().value);
        cache.set(key, { answer, until: now() + (answer ? 30 * 60_000 : 60_000) });
        return answer;
      }).catch(() => null).finally(() => pending.delete(key));
      pending.set(key, work);
      return work;
    },
  };
}
