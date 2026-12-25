import { createHash } from 'node:crypto';
import { parse } from 'parse5';

const wikipedia = 'https://en.wikipedia.org';
const cc = 'https://creativecommons.org/licenses/by-sa/4.0/';
const monthly = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const datePart = new RegExp('(?:^|[^0-9])(\\d{1,2})(?:\\s*[–—−-]\\s*(\\d{1,2}))?\\s+(' + monthly.join('|') + ')(?:\\s+(20\\d{2}))?', 'gi');
const labelPattern = /^(?:(W?(?:Test|ODI|T20I))\s+\d+|\d+(?:st|nd|rd|th)\s+(W?(?:Test|ODI|T20I)))\b/i;
const youth = /\b(?:under[ –-]?19|u[ –-]?19|emerging|development|academy|warm[ –-]?up)\b/i;
const limits = 250;

export const dayInMs = 86_400_000;
export const dayStamp = value => new Date(value).toISOString().slice(0, 10);
export const wikiCredit = (url, name = 'Wikipedia international calendar') => ({ name, url, license: cc });

const children = (node, ...names) => (node?.childNodes ?? []).filter(child => names.includes(child.tagName));
const attribute = (node, name) => node?.attrs?.find(item => item.name === name)?.value;
const hasClass = (node, name) => (attribute(node, 'class') ?? '').split(/\s+/).includes(name);

function* walk(root, skip = () => false) {
  const stack = root ? [root] : [];
  while (stack.length) {
    const node = stack.pop();
    if (skip(node)) continue;
    yield node;
    const descendants = node.childNodes ?? [];
    for (let index = descendants.length - 1; index >= 0; index--) stack.push(descendants[index]);
  }
}

function first(node, predicate) {
  for (const child of walk(node)) if (predicate(child)) return child;
  return null;
}

function words(node, excluded) {
  const parts = [];
  const skip = child => child === excluded || child.tagName === 'sup' ||
    ['reference', 'sortkey', 'flagicon', 'mw-editsection'].some(name => hasClass(child, name));
  for (const child of walk(node, skip)) {
    if (child.nodeName === '#text') parts.push(child.value);
    if (child.tagName === 'br') parts.push(' ');
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

const tableRows = table => children(table, 'thead', 'tbody', 'tfoot').flatMap(part => children(part, 'tr'));
export { attribute, tableRows, walk, words };

export function seasonAt(day) {
  const [year, month] = day.split('-').map(Number);
  if (month >= 4 && month <= 8) return { title: 'International cricket in ' + year, year, crossesYear: false };
  const start = month < 4 ? year - 1 : year;
  return { title: 'International cricket in ' + start + '–' + String(start + 1).slice(-2), year: start, crossesYear: true };
}

export function wikiPage(title) {
  return wikipedia + '/wiki/' + encodeURIComponent(title.replaceAll(' ', '_'));
}

export function wikiEndpoint(title) {
  return wikipedia + '/w/rest.php/v1/page/' + encodeURIComponent(title.replaceAll(' ', '_')) + '/html';
}

function yearFor(season, month, explicit) {
  return explicit ? Number(explicit) : season.year + (season.crossesYear && month < 4 ? 1 : 0);
}

function toDay(year, month, date) {
  const time = Date.UTC(year, month - 1, Number(date));
  const value = new Date(time);
  return value.getUTCDate() === Number(date) ? dayStamp(time) : null;
}

export function dateRange(value, season) {
  const parts = [...value.matchAll(datePart)];
  if (!parts.length) return null;
  const dates = parts.map(([, from, through, monthLabel, explicit]) => {
    const month = monthly.findIndex(item => item.toLowerCase() === monthLabel.toLowerCase()) + 1;
    const year = yearFor(season, month, explicit);
    return [toDay(year, month, from), toDay(year, month, through || from)];
  });
  const start = dates[0][0];
  const end = dates.at(-1)[1];
  return start && end && start <= end ? { start, end } : null;
}

export function teamName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ')
    .replace(/^the\s+/i, '').replace(/\s+(?:women|men)(?:’s|'s)?$/i, '').replace(/\s*\((?:H|N)\)$/i, '') : '';
  const aliases = new Map([['USA', 'United States'], ['United States of America', 'United States'],
    ['UAE', 'United Arab Emirates'], ['Hong Kong', 'Hong Kong, China']]);
  return aliases.get(name) ?? name;
}

export function matchKey({ teams, date, division, format }) {
  const club = teams.map(name => teamName(name).toLowerCase()).sort().join('/');
  return [date, division, format, club].join('|');
}

function calendarId(match, venue) {
  return 'wiki-' + createHash('sha256').update(matchKey(match) + '|' + venue).digest('hex').slice(0, 20);
}

function safeHttps(value, base = wikipedia) {
  if (typeof value !== 'string') return null;
  const url = URL.parse(value, base);
  return url?.protocol === 'https:' && !url.username && !url.password ? url : null;
}

function articleTitle(href) {
  const url = safeHttps(href, wikipedia + '/wiki/');
  if (url?.origin !== wikipedia || !url.pathname.startsWith('/wiki/') || url.pathname.length > 300) return null;
  const title = decodeURIComponent(url.pathname.slice('/wiki/'.length));
  return title.includes(':') ? null : title.replaceAll('_', ' ');
}

function matchFormat(value) {
  const normalized = value.toLowerCase().replace(/^w/, '');
  return { test: 'test', odi: 'odi', t20i: 't20i' }[normalized];
}

function validTeams(teams) {
  return teams.length === 2 && teams[0] !== teams[1] &&
    teams.every(name => name && name.length <= 60 && !youth.test(name) && !/\b(?:TBD|XI|A team)\b|\sA$/i.test(name));
}

function resultStatus(result) {
  if (/\bpostponed\b/i.test(result)) return 'postponed';
  if (/\b(?:won|win|beat|by|drawn|tied|abandoned|cancelled|canceled|forfeit|no result|no play)\b/i.test(result)) return 'completed';
  return 'scheduled';
}

export function parseCalendar(html, season, from, to) {
  const matches = [];
  const source = wikiCredit(wikiPage(season.title));
  for (const section of walk(parse(html))) {
    if (section.tagName !== 'section') continue;
    const title = words(children(section, 'h3', 'h4')[0]);
    if (!title || youth.test(title)) continue;
    const note = children(section, 'div').find(node => hasClass(node, 'hatnote'));
    const tourLink = first(note, node => node.tagName === 'a' && attribute(node, 'rel') === 'mw:WikiLink');
    const tour = articleTitle(attribute(tourLink, 'href'));
    const bilateral = title.split(/\s+in\s+/i).map(teamName);
    for (const table of children(section, 'table').filter(node => hasClass(node, 'wikitable'))) {
      let columns;
      let caption = '';
      for (const row of tableRows(table)) {
        if (matches.length >= limits) return matches;
        const cells = children(row, 'th', 'td').map(cell => words(cell));
        if (cells.length === 1) {
          caption = cells[0];
          continue;
        }
        if (cells.includes('Date') && cells.includes('Venue')) {
          columns = Object.fromEntries(cells.map((value, index) => [value, index]));
          continue;
        }
        if (!columns || youth.test(caption)) continue;
        const matchNumber = labelPattern.exec(cells[columns['No.']] ?? '');
        if (!matchNumber) continue;
        const code = matchNumber[1] || matchNumber[2];
        const format = matchFormat(code);
        const date = dateRange(cells[columns.Date] ?? '', season);
        const names = Object.hasOwn(columns, 'Team 1') && Object.hasOwn(columns, 'Team 2')
          ? [cells[columns['Team 1']], cells[columns['Team 2']]].map(teamName) : bilateral;
        if (!format || !date || date.end < from || date.start > to || !validTeams(names)) continue;
        const division = /^W/i.test(code) || /\bwomen|(?:WODI|WT20I|WTest)/i.test(title + ' ' + caption) ? 'womens' : 'mens';
        const venue = (cells[columns.Venue] ?? '').slice(0, 160);
        const result = (cells[columns.Result] ?? '').slice(0, 180);
        const match = {
          teams: names, type: 'international', format, division, date: date.start, endDate: date.end,
          label: cells[columns['No.']], series: title, venue, status: resultStatus(result),
          result: resultStatus(result) === 'scheduled' ? '' : result, tour, sources: [source],
        };
        matches.push({ ...match, id: calendarId(match, venue) });
      }
    }
  }
  return matches;
}

export function parseTour(html, title, season) {
  const scorecards = [];
  const source = wikiCredit(wikiPage(title), 'Wikipedia tour score summary');
  for (const section of walk(parse(html))) {
    if (section.tagName !== 'section') continue;
    const label = words(children(section, 'h3', 'h4')[0]);
    const tag = labelPattern.exec(label);
    if (!tag) continue;
    const group = children(section, 'div').find(node => children(node, 'table').length >= 2);
    const tables = children(group, 'table');
    const date = dateRange(words(tables[0]), season);
    if (!date) continue;
    const sums = children(tableRows(tables[1])[0], 'td');
    if (sums.length !== 3) continue;
    const innings = [];
    const names = [sums[0], sums[2]].map(cell => {
      const country = first(cell, node => node.tagName === 'b');
      const name = teamName(words(country));
      const text = words(cell, country);
      for (const part of text.matchAll(/\b(\d{1,4})(?:\s*\/\s*(\d{1,2}))?\s*(?:declared|d)?\s*\((\d{1,3}(?:\.[0-5])?)\s+overs?\)/gi)) {
        const [, runs, wickets, overs] = part;
        innings.push({ team: name, runs: Number(runs), wickets: wickets === undefined ? null : Number(wickets), overs });
      }
      return name;
    });
    if (!validTeams(names)) continue;
    const scorecardLink = first(tables[0], node => node.tagName === 'a' && /scorecard/i.test(words(node)));
    const official = safeHttps(attribute(scorecardLink, 'href'));
    const providerId = official?.pathname.match(/-(\d+)(?:\/|$)/)?.[1] ?? null;
    const detail = words(tables[2]);
    const playerOfMatch = detail.match(/Player of the match:\s*(.+?)(?:\s*\([^)]{2,18}\))?(?:$|\s+Player of the series:)/i)?.[1]?.slice(0, 80);
    const endResult = words(first(tables[2], node => node.tagName === 'b'));
    const format = matchFormat(tag[1] || tag[2]);
    if (!format) continue;
    scorecards.push({
      teams: names, date: date.start, format, score: innings, playerOfMatch: playerOfMatch ? [playerOfMatch] : [],
      result: resultStatus(endResult) === 'completed' ? endResult : '',
      providerId, scorecardUrl: official?.href ?? null, source,
    });
  }
  return scorecards;
}

export function applyTourSummaries(matches, detailsByTour) {
  return matches.map(match => {
    const summaries = detailsByTour.get(match.tour) ?? [];
    const found = summaries.find(summary => summary.format === match.format && summary.date === match.date &&
      matchKey({ ...summary, division: match.division }) === matchKey(match));
    if (!found) return match;
    return {
      ...match, score: found.score, playerOfMatch: found.playerOfMatch,
      result: found.result || match.result, status: found.result ? 'completed' : match.status,
      providerId: found.providerId, scorecardUrl: found.scorecardUrl, sources: [...match.sources, found.source],
    };
  });
}
