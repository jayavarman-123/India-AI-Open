import { localIntent } from './ai.js';

const unavailable = 'The published scorecard does not include that information yet.';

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

export function answerInternationalMatch(question, match) {
  const query = question.toLowerCase().replace(/\s+in (?:the|this) match(?=[?.!]*$)/, '');
  if (/\b(?:will|would|predict|prediction|odds)\b/.test(query)) return 'I can answer from the published match record.';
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
    default: return 'Try asking for the result, score, top scorer, leading bowler or player of the match.';
  }
}
