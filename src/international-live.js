import { teamName } from './international-calendar.js';

const source = { name: 'Sportradar', url: 'https://developer.sportradar.com/cricket/reference/cricket-overview' };
const formats = new Set(['test', 'odi', 't20i']);
const availableStatuses = new Set(['live', 'in_progress', 'suspended', 'interrupted']);
const finishedStatuses = new Set(['ended', 'closed', 'cancelled', 'abandoned']);

export function normalizeLiveEvent(entry, summary) {
  const event = entry?.sport_event ?? entry;
  const conditions = summary?.sport_event_conditions ?? entry?.sport_event_conditions ?? event?.sport_event_conditions;
  const format = conditions?.type;
  if (!/^sr:(?:sport_event|match):\d+$/.test(event?.id ?? '') || !formats.has(format) ||
      event?.tournament?.category?.name?.toLowerCase() !== 'international' ||
      !Array.isArray(event.competitors) || event.competitors.length !== 2) return null;
  const [first, second] = event.competitors;
  const home = first.qualifier === 'away' ? second : first;
  const away = home === first ? second : first;
  const competition = event.tournament.name ?? 'International cricket';
  if (/\b(?:under[- ]?19|u19|warm[- ]?up|academy)\b/i.test(competition)) return null;
  const names = [home, away].map(team => teamName(team.country || team.name));
  if (names.some(name => !name || name.length > 70) || names[0] === names[1] || event.competitors.some(team => team.virtual)) return null;
  const startTime = Date.parse(event.scheduled);
  if (!Number.isFinite(startTime)) return null;
  const date = new Date(startTime).toISOString().slice(0, 10);
  const status = summary?.sport_event_status ?? entry.sport_event_status ?? {};
  const state = status.status ?? event.status;
  if (!availableStatuses.has(state) && !finishedStatuses.has(state)) return null;
  const score = (Array.isArray(status.period_scores) ? status.period_scores : []).flatMap(period => {
    const side = period.batting_team === home.id ? 'home' : period.batting_team === away.id ? 'away'
      : Object.hasOwn(period, 'home_score') && !Object.hasOwn(period, 'away_score') ? 'home'
      : Object.hasOwn(period, 'away_score') && !Object.hasOwn(period, 'home_score') ? 'away' : null;
    if (!side || !Number.isInteger(period[side + '_score'])) return [];
    return [{
      team: side === 'home' ? names[0] : names[1],
      runs: period[side + '_score'], wickets: period[side + '_wickets'] ?? null,
      overs: period.display_overs == null ? null : String(period.display_overs),
      superOver: period.innings_type === 'super_over',
    }];
  });
  return {
    id: 'sr-' + event.id.split(':').at(-1), sportEventId: event.id,
    type: 'international', date, endDate: date, startsAt: event.start_time_tbd ? null : new Date(startTime).toISOString(),
    teams: names, format, division: home.gender === 'female' ? 'womens' : 'mens',
    label: '', series: competition, venue: event.venue?.name ?? '', result: status.match_result_text ?? '',
    status: finishedStatuses.has(state) ? 'completed' : 'live',
    liveDetail: typeof status.display_score === 'string' ? status.display_score + (status.display_overs == null ? '' : ' (' + status.display_overs + ' ov)') : '',
    score, sources: [source],
  };
}
