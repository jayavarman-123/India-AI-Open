import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { createMatchServer } from '../src/app.js';
import { applyTourSummaries, dateRange, parseCalendar, parseTour, seasonAt } from '../src/international-calendar.js';
import { createInternationalFeed } from '../src/international-feed.js';
import { normalizeLiveEvent } from '../src/international-live.js';
import { normalizeInnings, readCricsheetArchive } from '../src/international-scorecards.js';
import { openStore } from '../src/store.js';
import { findInternationalMatches } from '../public/match-search.js';

const time = Date.parse('2026-12-25T10:00:00Z');
const season = seasonAt('2026-12-25');
test('team and series search groups all match statuses and respects competition and format', () => {
  const fixture = { id: 'fixture', teams: ['India', 'Sri Lanka'], format: 't20i', division: 'womens', series: 'Sri Lanka tour of India' };
  const result = { id: 'result', teams: ['India', 'Australia'], format: 'test', division: 'mens', series: 'Border–Gavaskar Trophy' };
  const live = { id: 'live', teams: ['India', 'South Africa'], format: 'odi', division: 'mens' };
  const unrelated = { id: 'unrelated', teams: ['Pakistan', 'West Indies'], format: 't20i', division: 'womens', series: 'Pakistan women in the West Indies' };
  const lists = { live: [live], upcoming: [fixture], results: [result, live, unrelated] };
  const across = findInternationalMatches(lists, 'live', { query: 'India' });
  assert.deepEqual(across.rows, [live, result, fixture]);
  assert.deepEqual(across.groups.map(group => group.phase), ['live', 'results', 'upcoming']);
  assert.deepEqual(findInternationalMatches(lists, 'live', { query: 'SL vs IND' }).rows, [fixture]);
  assert.deepEqual(findInternationalMatches(lists, 'results', { query: 'INDW v SL women’s T20' }).rows, [fixture]);
  assert.deepEqual(findInternationalMatches(lists, 'live', { query: 'India', division: 'womens', format: 't20i' }).rows, [fixture]);
  assert.deepEqual(findInternationalMatches(lists, 'live', { query: 'Indian', division: 'mens', format: 'test' }).rows, [result]);
  assert.deepEqual(findInternationalMatches(lists, 'results', { query: 'gavaskar border' }).rows, [result]);
  assert.deepEqual(findInternationalMatches(lists, 'live', { query: 'India', division: 'womens', format: 'odi' }).rows, []);
  assert.deepEqual(findInternationalMatches(lists, 'live', { query: '' }), { rows: [live], groups: [], searching: false });
});

const tourTitle = 'Sri Lankan cricket team in India in 2026–27';
const tourPath = 'Sri_Lankan_cricket_team_in_India_in_2026–27';
const columns = '<tr><th>No.</th><th>Date</th><th>Venue</th><th>Result</th></tr>';
const seasonHTML = `
<section><h2>December</h2>
  <section><h3>Sri Lanka in India</h3><div class="hatnote"><a rel="mw:WikiLink" href="./${tourPath}">Tour</a></div>
    <table class="wikitable"><tbody>
      <tr><th colspan="4">T20I series</th></tr>${columns}
      <tr><td>T20I 4282</td><td>24 December</td><td>Barabati Stadium</td><td>India by 30 runs</td></tr>
      <tr><td>T20I 4285</td><td>27 December</td><td>Pune</td><td></td></tr>
    </tbody></table>
  </section>
  <section><h3>Under-19 teams in India</h3>
    <table class="wikitable"><tbody>${columns}<tr><td>1st ODI</td><td>24 December</td><td>Ground</td><td></td></tr></tbody></table>
  </section>
  <section><h3>Domestic team in India</h3>
    <table class="wikitable"><tbody>${columns}<tr><td>IPL 31</td><td>24 December</td><td>Ground</td><td></td></tr></tbody></table>
  </section>
</section>`;
const tourHTML = `
<section><h3>2nd T20I</h3><div>
  <table><tbody><tr><td>24 December 2026<br><a href="https://example.test/india-vs-sri-lanka-1529239/live-cricket-score">Scorecard</a></td></tr></tbody></table>
  <table><tbody><tr><td><div><b>India</b><br>191/8 (20 overs)</div></td><td>v</td><td><div><b>Sri Lanka</b><br>161/7 (20 overs)</div></td></tr></tbody></table>
  <table><tbody><tr><td><b>India won by 30 runs</b><br>Player of the match: Ishan Kishan (Ind)</td></tr></tbody></table>
</div></section>`;
const sampleDelivery = {
  batter: 'AB Batter', non_striker: 'CD Batter', bowler: 'EF Bowler', runs: { total: 4, batter: 4, extras: 0 },
};
const archive = (type = 'international') => ({
  info: {
    team_type: type, gender: 'female', match_type: 'ODI', dates: ['2026-12-21'],
    teams: ['New Zealand', 'Bangladesh'], outcome: { winner: 'New Zealand', by: { wickets: 5 } },
    players: { 'New Zealand': Array.from({ length: 11 }, (_, index) => 'NZ Player ' + (index + 1)),
      Bangladesh: Array.from({ length: 12 }, (_, index) => 'BAN Player ' + (index + 1)) },
  },
  innings: [{ team: 'New Zealand', overs: [{ over: 0, deliveries: [sampleDelivery] }] }],
});

test('calendar identifies real international matches and enriches a recent result with tour totals', () => {
  const matches = parseCalendar(seasonHTML, season, '2026-12-19', '2027-01-03');
  assert.equal(matches.length, 2);
  const enriched = applyTourSummaries(matches, new Map([[tourTitle, parseTour(tourHTML, tourTitle, season)]]));
  assert.equal(enriched[0].result, 'India won by 30 runs');
  assert.deepEqual(enriched[0].score.map(({ team, runs, wickets }) => [team, runs, wickets]), [['India', 191, 8], ['Sri Lanka', 161, 7]]);
  assert.deepEqual(enriched[0].playerOfMatch, ['Ishan Kishan']);
  assert.equal(enriched[1].status, 'scheduled');
  assert.deepEqual(dateRange('31 December–4 January', season), { start: '2026-12-31', end: '2027-01-04' });
  assert.deepEqual(dateRange('29 January–2 February', season), { start: '2027-01-29', end: '2027-02-02' });
});

test('archive discards club matches and scorecards count legal overs, extras and credited wickets correctly', () => {
  const zip = zipSync({ '1.json': strToU8(JSON.stringify(archive())), '2.json': strToU8(JSON.stringify(archive('club'))) });
  const matches = readCricsheetArchive(zip);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].format, 'odi');
  assert.equal(matches[0].division, 'womens');
  const bio = normalizeInnings({
    team: 'India', penalty_runs: { pre: 5 }, overs: [{ over: 0, deliveries: [
      sampleDelivery,
      { ...sampleDelivery, runs: { total: 1, batter: 0, extras: 1 }, extras: { wides: 1 } },
      { ...sampleDelivery, runs: { total: 3, batter: 2, extras: 1 }, extras: { noballs: 1 } },
      { ...sampleDelivery, runs: { total: 1, batter: 0, extras: 1 }, extras: { legbyes: 1 }, wickets: [{ player_out: 'CD Batter', kind: 'run out' }] },
      { ...sampleDelivery, runs: { total: 0, batter: 0, extras: 0 }, wickets: [{ player_out: 'AB Batter', kind: 'bowled' }] },
    ] }],
  });
  assert.equal(bio.runs, 14);
  assert.equal(bio.extras, 8);
  assert.equal(bio.overs, '0.3');
  assert.equal(bio.wickets, 2);
  assert.deepEqual(bio.batters.map(row => [row.name, row.balls, row.dismissal]),
    [['AB Batter', 4, 'bowled'], ['CD Batter', 0, 'run out']]);
  assert.deepEqual(bio.bowlers.map(row => [row.runs, row.wickets, row.overs]), [[8, 1, '0.3']]);
  const [over] = bio.overDetails;
  assert.deepEqual([over.number, over.runs, over.wickets, over.extras, over.legalBalls], [1, 9, 2, 3, 3]);
  assert.deepEqual(over.bowlers, ['EF Bowler']);
  assert.deepEqual(over.batters, ['AB Batter', 'CD Batter']);
  assert.deepEqual(over.balls.map(ball => ball.outcome), ['4', 'WD', 'NB', 'W', 'W']);
});

test('live supplier requires a senior international category and format', () => {
  const event = {
    id: 'sr:sport_event:21', scheduled: '2026-12-25T10:00:00Z', status: 'live',
    tournament: { name: 'Tour', category: { name: 'International' } },
    sport_event_conditions: { type: 't20i' },
    competitors: [{ id: 'home', name: 'India', gender: 'male', qualifier: 'home' }, { id: 'away', name: 'Sri Lanka', qualifier: 'away' }],
  };
  const accepted = normalizeLiveEvent(event, { sport_event_status: {
    status: 'live', display_score: '60/1', display_overs: 6.2,
    period_scores: [{ batting_team: 'home', home_score: 60, home_wickets: 1, display_overs: 6.2 }],
  } });
  assert.equal(accepted.status, 'live');
  assert.deepEqual(accepted.score[0], { team: 'India', runs: 60, wickets: 1, overs: '6.2', superOver: false });
  assert.equal(normalizeLiveEvent({ ...event, sport_event_conditions: { type: 't20' } }), null);
  assert.equal(normalizeLiveEvent({ ...event, tournament: { category: { name: 'India' } } }), null);
  assert.equal(normalizeLiveEvent({ ...event, tournament: { ...event.tournament, name: 'Under-19 World Cup' } }), null);
});

test('asynchronous feed publishes real matches, preserves the demo API, and exposes scorecard details', async t => {
  const zip = zipSync({ '1.json': strToU8(JSON.stringify(archive())), '2.json': strToU8(JSON.stringify(archive('club'))) });
  const fetcher = async address => {
    const url = decodeURIComponent(address.href);
    if (url.includes('cricsheet.org')) return new Response(zip);
    if (url.includes('International_cricket_in')) return new Response(seasonHTML);
    if (url.includes(tourPath)) return new Response(tourHTML);
    return new Response(null, { status: 404 });
  };
  const app = await createMatchServer({ autoSimulate: false, international: { enabled: true, now: () => time, fetcher } });
  t.after(() => app.stop());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const root = 'http://127.0.0.1:' + app.server.address().port;
  const home = await (await fetch(root)).text();
  assert.match(home, /International cricket/);
  assert.match(home, /data-phase="live" aria-pressed="true"/);
  assert.match(home, /href="\/demo"[^>]*>Live<\/a>/);
  const demo = await (await fetch(root + '/demo')).text();
  assert.match(demo, /Live demo/);
  for (const page of [home, demo]) {
    assert.match(page, /name="question"/);
    assert.doesNotMatch(page, /voice-question|voice-status/);
  }
  let state;
  for (let count = 0; count < 50; count++) {
    state = await (await fetch(root + '/api/international')).json();
    if (state.status.calendar.updatedAt && state.status.archive.updatedAt) break;
    await delay(20);
  }
  assert.equal(state.results.length, 2);
  assert.equal(state.upcoming.length, 1);
  assert.equal(state.live.length, 0);
  assert.ok([...state.results, ...state.upcoming].every(match => match.type === 'international'));
  const recent = state.results.find(match => match.date === '2026-12-24');
  const response = await fetch(root + '/api/international/' + recent.id);
  assert.equal(response.status, 200);
  const detail = await response.json();
  assert.equal(detail.result, 'India won by 30 runs');
  assert.equal(detail.score[0].runs, 191);
  const archived = state.results.find(match => match.date === '2026-12-21');
  const archivedDetail = await (await fetch(root + '/api/international/' + archived.id)).json();
  assert.equal(archivedDetail.squads[0].xi.length, 11);
  assert.equal(archivedDetail.squads[0].bench, null);
  assert.equal(archivedDetail.squads[1].xi.length, 0);
  assert.equal(archivedDetail.squads[1].recorded.length, 12);
  assert.deepEqual(archivedDetail.scorecard[0].overDetails[0].bowlers, ['EF Bowler']);
  const ask = (path, question) => fetch(root + '/api/international' + path + '/ask', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
  });
  for (const [path, question, expected] of [
    ['', 'Who is the top scorer?', /Select an international match/],
    ['', 'When does India play next?', /2026-12-27.*Sri Lanka vs India/],
    ['', 'Show recent results', /India won by 30 runs/],
    ['/' + recent.id, 'Who won?', /India won by 30 runs/],
    ['/' + recent.id, 'What was the score?', /India 191\/8 .*Sri Lanka 161\/7/],
    ['/' + recent.id, 'Who was player of the match?', /^Ishan Kishan$/],
    ['/' + recent.id, 'Who scored the most runs in this match?', /does not include/],
    ['/' + archived.id, 'Who is the top scorer?', /^AB Batter — 4 runs/],
    ['/' + archived.id, 'How many runs did AB Batter score?', /AB Batter scored 4 runs off 1 ball/],
    ['/' + archived.id, 'Who bowled the first over?', /Bowled by EF Bowler/],
    ['/' + archived.id, 'Show playing XI', /NZ Player 1/],
    ['/' + archived.id, 'How does DLS work?', /Duckworth–Lewis–Stern/],
  ]) {
    const answer = await ask(path, question);
    assert.equal(answer.status, 200);
    assert.match((await answer.json()).answer, expected);
  }
  assert.equal((await ask('/cs-000', 'Who won?')).status, 404);
  assert.equal((await fetch(root + '/api/international/anything')).status, 404);
  assert.equal((await (await fetch(root + '/api/matches')).json()).matches[0].id, 'demo');
});

test('a failed refresh leaves a persisted result available', async () => {
  const store = openStore(':memory:');
  const old = time - 60 * 60_000;
  const [match] = parseCalendar(seasonHTML, season, '2026-12-20', '2026-12-25');
  store.sql('INSERT INTO international_feed VALUES (?, ?, ?)').run('calendar', old, JSON.stringify([match]));
  let attempted = 0;
  const feed = createInternationalFeed(store, { enabled: true, now: () => time, fetcher: async () => {
    attempted++;
    return new Response(null, { status: 503 });
  } });
  try {
    for (let count = 0; count < 100 && attempted < 2; count++) await delay(10);
    const status = feed.overview();
    assert.equal(attempted, 2);
    assert.equal(status.results.length, 1);
    assert.equal(status.status.calendar.stale, true);
    assert.equal(status.status.calendar.updatedAt, new Date(old).toISOString());
  } finally {
    feed.stop();
    store.db.close();
  }
});
