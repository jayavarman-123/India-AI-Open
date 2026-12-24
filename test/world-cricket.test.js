import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createMatchServer } from '../src/app.js';
import { createCricketReference, validateRankingSnapshot } from '../src/cricket-reference.js';

test('the ICC snapshot covers supported divisions, formats and all four ranking categories', () => {
  const { overview } = createCricketReference();
  assert.equal(overview.groups.length, 20);
  assert.equal(overview.groups.reduce((count, group) => count + group.rows.length, 0), 100);
  assert.ok(overview.records.length >= 12);
  assert.equal(overview.groups.some(group => group.division === 'womens' && group.format === 'test'), false);
  assert.ok(overview.groups.every(group => group.rows[0].rank === 1 && group.source.startsWith('https://www.icc-cricket.com/')));
  const bad = structuredClone(overview);
  bad.groups[0].rows[1].rating = 900;
  assert.throws(() => validateRankingSnapshot(bad), /Invalid ranking row/);
  bad.groups.pop();
  assert.throws(() => validateRankingSnapshot(bad), /Invalid world ranking snapshot/);
});

test('team profiles derive a bench from a confirmed XI and retain injury status', () => {
  const reference = createCricketReference();
  const india = reference.team('ind');
  assert.equal(india.coach.name, 'Gautam Gambhir');
  const indiaT20 = india.squads.find(squad => squad.format === 't20i');
  assert.equal(indiaT20.xi.length, 11);
  assert.deepEqual(indiaT20.bench.map(member => member.name),
    ['Shahbaz Ahmed', 'Prabhsimran Singh', 'Mohammed Siraj', 'Gurnoor Brar']);
  assert.equal(india.squads.find(squad => squad.format === 'odi').bench, null);
  assert.equal(india.demoLineup.length, 11);
  const australia = reference.team('AUS').squads.find(squad => squad.format === 'test');
  assert.equal(australia.xi.length, 11);
  assert.equal(australia.bench.find(member => member.name === 'Pat Cummins').status, 'Injured');
  assert.equal(reference.team('XYZ'), null);
});

test('reference pages and number-one answers share the verified snapshot', async t => {
  const app = await createMatchServer({ autoSimulate: false });
  app.server.listen(0, '127.0.0.1');
  t.after(() => app.stop());
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  for (const page of ['/rankings', '/teams/IND', '/teams/AUS']) {
    assert.equal((await fetch(base + page)).status, 200);
  }
  const rankResponse = await fetch(base + '/api/cricket/rankings');
  assert.equal(rankResponse.status, 200);
  assert.match(rankResponse.headers.get('Cache-Control'), /public, max-age=300/);
  const snapshot = await rankResponse.json();
  const profile = await (await fetch(base + '/api/cricket/teams/IND')).json();
  assert.equal(profile.rankingsDate, snapshot.capturedAt);
  assert.equal((await fetch(base + '/api/cricket/teams/XXX')).status, 404);
  assert.equal((await fetch(base + '/teams/XXX')).status, 404);
  for (const [question, expected] of [
    ['Who is the No. 1 Test bowler?', 'Ollie Robinson'],
    ['Who is the number one T20I bowler?', 'Rashid Khan'],
    ['Who is the No. 1 ODI bowler?', 'Rashid Khan'],
    ['Who is the number one ODI team?', 'India'],
    ['Which is the number one T20I team?', 'England'],
    ['What is the top women’s ODI team?', 'Australia'],
  ]) {
    const response = await fetch(base + '/api/matches/demo/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200);
    const { answer } = await response.json();
    assert.ok(answer.includes(expected), answer);
    assert.ok(answer.includes(snapshot.capturedAt), answer);
  }
});
