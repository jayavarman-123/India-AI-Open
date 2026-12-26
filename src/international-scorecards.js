import { unzipSync } from 'fflate';
import { teamName } from './international-calendar.js';
import { summarizeOver } from '../public/over-data.js';

export const archiveUrl = 'https://cricsheet.org/downloads/recently_added_7_json.zip';
export const archiveSource = {
  name: 'Cricsheet ball-by-ball data',
  url: 'https://cricsheet.org/downloads/',
  license: 'https://opendatacommons.org/licenses/by/1.0/',
};
const credited = new Set(['bowled', 'caught', 'caught and bowled', 'lbw', 'stumped', 'hit wicket']);
const formatCodes = new Map([['Test', 'test'], ['ODI', 'odi'], ['T20', 't20i'], ['IT20', 't20i']]);
const day = /^\d{4}-\d{2}-\d{2}$/;
const safe = number => Number.isSafeInteger(number) && number >= 0 ? number : 0;
const overs = balls => Math.floor(balls / 6) + '.' + (balls % 6);

function fromOutcome(outcome) {
  if (!outcome) return '';
  if (!outcome.winner) {
    const format = { draw: 'Match drawn', tie: 'Match tied', 'no result': 'No result', abandoned: 'Match abandoned' };
    return Object.hasOwn(format, outcome.result) ? format[outcome.result] : '';
  }
  const detail = outcome.by ?? {};
  let margin = '';
  if (detail.innings) margin = ' by an innings' + (detail.runs ? ' and ' + detail.runs + ' runs' : '');
  else if (detail.wickets) margin = ' by ' + detail.wickets + (detail.wickets === 1 ? ' wicket' : ' wickets');
  else if (detail.runs) margin = ' by ' + detail.runs + (detail.runs === 1 ? ' run' : ' runs');
  const method = typeof outcome.method === 'string' ? ' (' + outcome.method + ')' : '';
  return teamName(outcome.winner) + ' won' + margin + method;
}

function getOrCreate(map, name, row) {
  if (!map.has(name)) map.set(name, { name, ...row });
  return map.get(name);
}

export function normalizeInnings(innings, { includeOvers = true } = {}) {
  const penalties = safe(innings.penalty_runs?.pre) + safe(innings.penalty_runs?.post);
  let runs = penalties;
  let extras = penalties;
  let balls = 0;
  let wickets = 0;
  const batters = new Map();
  const bowlers = new Map();
  const overDetails = [];
  for (const over of innings.overs ?? []) {
    const rows = [];
    for (const delivery of over.deliveries ?? []) {
      const { batter, bowler, non_striker: partner } = delivery;
      if (![batter, bowler, partner].every(value => typeof value === 'string' && value)) continue;
      const { wides, noballs, byes, legbyes, penalty } = delivery.extras ?? {};
      const delivered = safe(delivery.runs?.total);
      const offBat = safe(delivery.runs?.batter);
      const legal = !wides && !noballs;
      const extraRuns = safe(delivery.runs?.extras);
      runs += delivered;
      extras += extraRuns;
      if (legal) balls++;
      const batterRow = getOrCreate(batters, batter, { runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null });
      getOrCreate(batters, partner, { runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null });
      const bowlerRow = getOrCreate(bowlers, bowler, { balls: 0, runs: 0, wickets: 0 });
      batterRow.runs += offBat;
      if (!wides) batterRow.balls++;
      if (!delivery.runs?.non_boundary && offBat === 4) batterRow.fours++;
      if (!delivery.runs?.non_boundary && offBat === 6) batterRow.sixes++;
      if (legal) bowlerRow.balls++;
      bowlerRow.runs += Math.max(0, delivered - safe(byes) - safe(legbyes) - safe(penalty));
      let dismissals = 0;
      for (const wicket of delivery.wickets ?? []) {
        if (typeof wicket.player_out !== 'string' || typeof wicket.kind !== 'string') continue;
        const player = getOrCreate(batters, wicket.player_out, { runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: null });
        player.dismissal = wicket.kind;
        if (wicket.kind !== 'retired hurt' && wicket.kind !== 'retired not out') dismissals++;
        if (credited.has(wicket.kind)) bowlerRow.wickets++;
      }
      wickets += dismissals;
      if (includeOvers) {
        const outcome = wides ? 'WD' : noballs ? 'NB' : dismissals ? 'W' : byes ? 'B' : legbyes ? 'LB'
          : penalty ? 'P' : delivery.runs?.non_boundary ? 'R' : String(delivered);
        rows.push({ batter, bowler, nonStriker: partner, runs: delivered, legal, extras: extraRuns, wickets: dismissals, outcome });
      }
    }
    if (rows.length && Number.isSafeInteger(over.over) && over.over >= 0) overDetails.push(summarizeOver(over.over + 1, rows));
  }
  return {
    team: teamName(innings.team), runs, wickets, overs: overs(balls), extras,
    declared: innings.declared === true, superOver: innings.super_over === true, forfeited: innings.forfeited === true,
    batters: [...batters.values()], bowlers: [...bowlers.values()].map(row => ({ ...row, overs: overs(row.balls) })),
    overDetails,
  };
}

export function normalizeCricsheet(providerId, data, options) {
  const { info } = data;
  if (info?.team_type !== 'international' || !formatCodes.has(info.match_type) ||
      !['male', 'female'].includes(info.gender) || info.teams?.length !== 2 ||
      !Array.isArray(info.dates) || !info.dates.length || !info.dates.every(value => day.test(value)) ||
      /\b(?:under[- ]?19|u19|warm[- ]?up|academy)\b/i.test(info.event?.name ?? '')) return null;
  const teams = info.teams.map(teamName);
  if (!teams.every(name => name.length && name.length <= 60 && !/\b(?:under[- ]?19|u19)\b|\sA$/i.test(name))) return null;
  const date = info.dates[0];
  const endDate = info.dates.at(-1);
  const format = formatCodes.get(info.match_type);
  const result = fromOutcome(info.outcome);
  return {
    id: 'cs-' + providerId, providerId, date, endDate, type: 'international', format,
    division: info.gender === 'female' ? 'womens' : 'mens', teams,
    label: info.event?.match_number ? 'Match ' + info.event.match_number : info.event?.stage ?? '',
    series: info.event?.name ?? 'International cricket',
    venue: [info.venue, info.city].filter(Boolean).join(', '), result, status: 'completed',
    playerOfMatch: info.player_of_match ?? [],
    participants: teams.map((team, index) => {
      const players = info.players?.[info.teams[index]];
      const names = Array.isArray(players) ? players.filter(name => typeof name === 'string' && name.trim() && name.length <= 100) : [];
      return { team, names: [...new Set(names)] };
    }),
    toss: info.toss ? { team: teamName(info.toss.winner), decision: info.toss.decision } : null,
    scorecard: (data.innings ?? []).map(innings => normalizeInnings(innings, options)),
    sources: [archiveSource],
  };
}

export function readCricsheetArchive(bytes) {
  let total = 0;
  let count = 0;
  const files = unzipSync(bytes, {
    filter({ name, originalSize }) {
      if (!/^\d+\.json$/.test(name)) return false;
      total += originalSize;
      count++;
      if (originalSize > 1_000_000 || total > 24_000_000 || count > 400) throw new Error('Archive exceeds importer limits.');
      return true;
    },
  });
  const decoder = new TextDecoder();
  return Object.entries(files).flatMap(([path, content]) => {
    const result = normalizeCricsheet(path.slice(0, -5), JSON.parse(decoder.decode(content)));
    return result ? [result] : [];
  });
}
