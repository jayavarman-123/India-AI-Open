import { localIntent } from './ai.js';

const unavailable = 'The published scorecard does not include that information yet.';
const formats = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
const calendarQuestion = /^(?:(?:(?:show(?: me)?|list|what (?:are|were)) (?:the )?)?(?:next|upcoming|scheduled|live|recent|latest)\b.*\b(?:match(?:es)?|fixtures?|results?)\b|when (?:does|do|will|is) .+\b(?:play next|next (?:match|game)|playing next)\b)/i;

export function answerFixture(question, overview) {
  if (!calendarQuestion.test(question.trim())) return null;
  const query = question.toLowerCase();
  if (/\b(?:ipl|bbl|psl|sa20|big bash|premier league|county|ranji)\b/.test(query)) return null;
  const view = /\blive\b/.test(query) ? 'live' : /\b(?:recent|latest|results?)\b/.test(query) ? 'results' : 'upcoming';
  const feed = overview();
  const knownTeams = new Set([...feed.live, ...feed.upcoming, ...feed.results].flatMap(row => row.teams));
  const clean = ' ' + query.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  const teams = [...knownTeams].filter(team => clean.includes(' ' + team.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' '));
  const format = /\bt20i?s?\b/.test(query) ? 't20i' : /\bodis?\b/.test(query) ? 'odi' : /\btests?\b/.test(query) ? 'test' : null;
  const division = /\bwomen(?:s|'s|’s)?\b/.test(query) ? 'womens' : /\bmen(?:s|'s|’s)?\b/.test(query) ? 'mens' : null;
  const subject = query.match(/^(?:when (?:does|do|will|is) (.+?) (?:play(?:ing)? next|next (?:match|game))|.*\b(?:for|involving) (.+?))[?.!]*$/i);
  if (subject && !teams.length) return { answer: 'The international calendar has no match entries for that team in its current window.' };
  const rows = feed[view].filter(row => teams.every(team => row.teams.includes(team)) &&
    (!format || row.format === format) && (!division || row.division === division)).slice(0, /\bnext\b/.test(query) ? 1 : 5);
  if (!rows.length) return { answer: 'The international calendar has no matching ' + (view === 'upcoming' ? 'upcoming fixtures' : view === 'results' ? 'recent results' : 'live matches') + ' right now.' };
  return {
    answer: rows.map(row => row.date + ' · ' + (row.division === 'womens' ? 'Women’s ' : 'Men’s ') +
      formats[row.format] + ' · ' + row.teams.join(' vs ') + (row.result ? ' · ' + row.result : row.venue ? ' · ' + row.venue : '')).join('\n'),
    citations: rows.slice(0, 3).map(row => ({ name: row.teams.join(' vs '), url: '/cricket?match=' + encodeURIComponent(row.id) + '&view=' + (view === 'upcoming' ? 'upcoming' : view === 'results' ? 'results' : 'live') })),
  };
}

function leaders(rows, field, unit) {
  if (!rows.length) return unavailable;
  const best = Math.max(...rows.map(row => row[field]));
  const names = [...new Set(rows.filter(row => row[field] === best).map(row => row.name))];
  return names.join(' and ') + ' — ' + best + ' ' + unit + (best === 1 ? '' : 's') +
    (names.length > 1 ? ' each.' : '.');
}

function battingLeader(match) {
  const innings = match.scorecard.filter(row => !row.superOver);
  if (!innings.length || innings.some(row => row.runs > 0 && !row.batters?.length)) return unavailable;
  return leaders(innings.flatMap(row => row.batters ?? []), 'runs', 'run');
}

function bowlingLeader(match) {
  const innings = match.scorecard.filter(row => !row.superOver);
  if (!innings.length || innings.some(row => row.wickets > 0 && !row.bowlers?.length)) return unavailable;
  const wickets = new Map();
  for (const row of innings) {
    for (const { name, wickets: count } of row.bowlers ?? []) wickets.set(name, (wickets.get(name) ?? 0) + count);
  }
  return leaders([...wickets].map(([name, wickets]) => ({ name, wickets })), 'wickets', 'wicket');
}

function scoreText(row) {
  if (row.forfeited) return row.team + ' forfeited the innings';
  if (!Number.isInteger(row.runs)) return '';
  return row.team + ' ' + row.runs + (Number.isInteger(row.wickets) ? '/' + row.wickets : '') +
    (row.overs == null ? '' : ' (' + row.overs + ' overs)') + (row.superOver ? ' in the Super Over' : '');
}

function rateText(row) {
  const overs = /^(\d+)(?:\.([0-5]))?$/.exec(String(row.overs));
  const balls = overs ? Number(overs[1]) * 6 + Number(overs[2] ?? 0) : 0;
  return balls ? row.team + ' ' + (row.runs * 6 / balls).toFixed(2) : null;
}

function namedRows(query, rows) {
  const clean = ' ' + query.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
  const names = [...new Set(rows.map(row => row.name))];
  const full = names.filter(name => clean.includes(' ' + name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' '));
  if (full.length) return rows.filter(row => full.includes(row.name));
  const short = names.filter(name => {
    const last = name.toLowerCase().split(' ').at(-1);
    return last.length >= 4 && clean.includes(' ' + last + ' ');
  });
  return short.length === 1 ? rows.filter(row => row.name === short[0]) : [];
}

const ordinal = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const overPattern = new RegExp('\\b(?:over\\s+(\\d{1,3})|(\\d{1,3})(?:st|nd|rd|th)?\\s+over|(' + ordinal.join('|') + ')\\s+over)\\b');
const inningsPattern = new RegExp('\\b(?:innings\\s+([1-4])|([1-4])(?:st|nd|rd|th)\\s+innings|(' + ordinal.slice(0, 4).join('|') + ')\\s+innings)\\b');
const numbered = match => Number(match[1] ?? match[2] ?? ordinal.indexOf(match[3]) + 1);
export const requestedOver = query => overPattern.exec(query.toLowerCase());

export function answerOvers(query, innings, over = requestedOver(query)) {
  const number = numbered(over);
  const chosen = inningsPattern.exec(query.toLowerCase());
  const offset = chosen ? numbered(chosen) - 1 : 0;
  const rows = chosen ? innings.slice(offset, offset + 1) : innings;
  const details = rows.flatMap((row, index) => (row.overDetails ?? []).filter(over => over.number === number).map(over => {
    const bowled = over.bowlers.length ? ' Bowled by ' + over.bowlers.join(', ') + '.' : '';
    const batted = over.batters.length ? ' At the crease: ' + over.batters.join(', ') + '.' : '';
    return row.team + ' innings ' + (offset + index + 1) + ', over ' + number + ': ' +
      over.runs + ' runs, ' + over.wickets + ' wickets, ' + over.legalBalls + ' legal balls.' + bowled + batted;
  }));
  return details.join('\n\n') || unavailable;
}

export function answerInternationalMatch(question, match, squads) {
  const query = question.toLowerCase().replace(/\s+in (?:the|this) match(?=[?.!]*$)/, '');
  const matchOnly = /\b(?:this match|this innings|scorecard|playing (?:xi|11|eleven)|last ball)\b/i.test(question);
  if (/\b(?:will|would|predict|prediction|odds)\b/.test(query)) return 'I can answer from the published match record.';
  const innings = match.scorecard.filter(row => !row.superOver);
  const over = requestedOver(query);
  if (over) return answerOvers(query, innings, over);
  if (/\b(?:playing (?:xi|11|eleven)|bench|line[ -]?ups?|squads?|head coach)\b/.test(query)) {
    const requested = squads.filter(row => (' ' + query.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ').includes(' ' + row.team.toLowerCase() + ' '));
    const rows = requested.length ? requested : squads;
    return rows.map(row => {
      if (/\bhead coach\b/.test(query)) return row.team + ': ' + (row.coach ? row.coach.name + ' (' + row.coachLabel.toLowerCase() + ').' : 'Coach unavailable.');
      if (/\bbench\b/.test(query)) return row.team + ': ' + (row.bench?.length ? row.bench.map(entry => entry.name).join(', ') + '.' : 'Bench unavailable.');
      return row.team + ': ' + (row.xi.length ? row.xi.join(', ') + '.' :
        row.recorded.length ? 'Recorded participants: ' + row.recorded.join(', ') + '.' : 'Lineup unavailable.');
    }).join('\n\n') || unavailable;
  }
  if (/\b(?:birthday|born|height|career|retire[ds]?|history|biography|world cup|champions trophy|ipl)\b/.test(query) && !matchOnly) return null;
  if (/\b(?:score|scored|runs|balls faced|strike rate|fours|sixes|dismiss(?:ed|al)|batting)\b/.test(query)) {
    const rows = namedRows(query, innings.flatMap((row, index) => (row.batters ?? []).map(batter => ({ ...batter, innings: index + 1 }))));
    if (rows.length) return rows.map(row => {
      const rate = row.balls ? ' (strike rate ' + (row.runs * 100 / row.balls).toFixed(2) + ')' : '';
      const dismissal = row.dismissal ? ' · ' + row.dismissal : '';
      return 'Innings ' + row.innings + ' · ' + row.name + ' scored ' + row.runs + ' runs off ' + row.balls +
        (row.balls === 1 ? ' ball' : ' balls') + rate + ' · ' + row.fours + ' fours, ' + row.sixes + ' sixes' + dismissal + '.';
    }).join('\n');
  }
  if (/\b(?:bowl(?:ed|ing|er)|bowling figures|wickets|economy)\b/.test(query)) {
    const rows = namedRows(query, innings.flatMap((row, index) => (row.bowlers ?? []).map(bowler => ({ ...bowler, innings: index + 1 }))));
    if (rows.length) return rows.map(row => {
      const economy = row.balls ? ' · ' + (row.runs * 6 / row.balls).toFixed(2) + ' runs per over' : '';
      return 'Innings ' + row.innings + ' · ' + row.name + ' took ' + row.wickets + ' wickets for ' +
        row.runs + ' runs in ' + row.overs + ' overs' + economy + '.';
    }).join('\n');
  }
  if (/\bextras\b/.test(query) && /\b(?:how many|innings|concede[ds]?|scorecard|team)\b/.test(question.toLowerCase())) {
    return innings.filter(row => Number.isInteger(row.extras)).map(row => row.team + ' got ' + row.extras +
      ' extras in innings ' + (innings.indexOf(row) + 1) + '.').join('\n') || unavailable;
  }
  if (/\bplayer of the match\b|\b(?:man|woman) of the match\b/.test(query)) {
    return match.playerOfMatch?.join(' and ') || unavailable;
  }
  if (/\btoss\b/.test(query)) {
    return match.toss ? match.toss.team + ' won the toss and chose to ' + match.toss.decision + '.' : unavailable;
  }
  if (/\b(?:top|best|leading) bowler\b|\bmost wickets\b/.test(query)) return bowlingLeader(match);
  if (/\b(?:top batter|highest individual score)\b/.test(query)) return battingLeader(match);
  if (/\b(?:venue|where (?:is|was) (?:the|this) match)\b/.test(query)) return match.venue || unavailable;
  switch (localIntent(query)) {
    case 'result': return match.result || (match.status === 'live' ? 'The match is in progress.' : 'A result has not been published yet.');
    case 'score': return match.score.map(scoreText).filter(Boolean).join(' · ') || unavailable;
    case 'top_scorer': return battingLeader(match);
    case 'wickets': {
      const wickets = match.score.filter(row => Number.isInteger(row.wickets));
      return wickets.length ? wickets.map(row => row.team + ' lost ' + row.wickets +
        (row.wickets === 1 ? ' wicket' : ' wickets')).join(' · ') + '.' : unavailable;
    }
    case 'run_rate': {
      const rates = match.score.filter(row => Number.isInteger(row.runs)).map(rateText).filter(Boolean);
      return rates.length ? rates.join(' · ') + ' runs per over.' : unavailable;
    }
    case 'last_ball':
    case 'chase': return unavailable;
    default: return matchOnly ? unavailable : null;
  }
}
