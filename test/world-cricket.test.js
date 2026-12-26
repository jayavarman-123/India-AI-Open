import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createMatchServer } from '../src/app.js';
import { createCricketReference, matchSquads, validateRankingSnapshot } from '../src/cricket-reference.js';
import { openStore } from '../src/store.js';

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

test('exact match selections supply the bench without reusing a different fixture or division', () => {
  const match = { teams: ['India', 'Sri Lanka'], date: '2026-12-22', format: 't20i', division: 'mens' };
  const [india] = matchSquads(match);
  assert.equal(india.xi.length, 11);
  assert.equal(india.bench.length, 4);
  assert.equal(india.coach.name, 'Gautam Gambhir');
  assert.equal(matchSquads({ ...match, date: '2026-12-24' })[0].bench, null);
  assert.equal(matchSquads({ ...match, teams: ['India', 'England'] })[0].bench, null);
  assert.equal(matchSquads({ ...match, division: 'womens' })[0].coach, null);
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
    ['Who is #1 in Test batting?', snapshot.groups.find(group => group.format === 'test' &&
      group.division === 'mens' && group.category === 'batting').rows[0].name],
    ['Who is No.1 ODI all‑rounder?', snapshot.groups.find(group => group.format === 'odi' &&
      group.division === 'mens' && group.category === 'allrounder').rows[0].name],
  ]) {
    const response = await fetch(base + '/api/matches/demo/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200);
    const { answer } = await response.json();
    assert.ok(answer.includes(expected), answer);
    assert.ok(answer.includes(snapshot.capturedAt), answer);
  }
  const response = await fetch(base + '/api/international/ask', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'Who is number one T20 bowler?' }),
  });
  assert.match((await response.json()).answer, /^Rashid Khan is the ICC No\. 1 men’s T20I bowler/);

  const { scopes } = await (await fetch(base + '/api/cricket/records')).json();
  assert.equal(scopes.length, 6);
  assert.ok(scopes.flatMap(scope => scope.groups).flatMap(group => group.rows).length >= 500);
  for (const [route, question, expected] of [
    ['/api/international/ask', 'Most ODI hundred', /Virat Kohli — 57 centuries/],
    ['/api/matches/demo/ask', 'How many ODI hundreds has Kohli scored?', /Virat Kohli — 57 centuries/],
    ['/api/international/ask', 'Top 3 Test wicket takers', /Muttiah Muralitharan.*Shane Warne.*James Anderson/],
    ['/api/international/ask', 'Most runs in Test cricket', /Sachin Tendulkar — 15,921 runs/],
    ['/api/international/ask', 'Most women’s T20I hundreds', /Esha Oza — 5 centuries/],
    ['/api/international/ask', 'Most ODI hundreds in the World Cup', /don’t have this tournament/],
  ]) {
    const request = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    const result = await request.json();
    assert.equal(request.status, 200);
    assert.match(result.answer, expected);
    if (!question.includes('World Cup')) assert.match(result.source, /^https:\/\/en\.wikipedia\.org\/wiki\//);
  }
});

test('Ask distinguishes Test team innings records from player and combined totals', async t => {
  const app = await createMatchServer({ autoSimulate: false });
  t.after(() => app.stop());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const questions = [
    ['/api/international/ask', 'Most runs in test by a test team', /Sri Lanka — 952\/6 declared · vs India · Colombo · 1997/],
    ['/api/matches/demo/ask', 'Highest Test score by a team', /Sri Lanka — 952\/6 declared/],
    ['/api/international/ask', 'What is India’s highest Test score?', /India — 759\/7 declared · vs England/],
    ['/api/international/ask', 'Highest team score in women’s Tests', /India — 603\/6 declared · vs South Africa/],
    ['/api/international/ask', 'Most Test runs by a team across all matches', /verified total for that combined scope/],
    ['/api/international/ask', 'Highest Test team total by Australia', /Australia — 758\/8 declared · vs West Indies/],
  ];
  for (const [route, question, expected] of questions) {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200, question);
    assert.match((await response.json()).answer, expected, question);
  }
});

test('Ask retrieves cited cricket topics and keeps rankings and match facts on their own sources', async t => {
  let requests = 0;
  const app = await createMatchServer({
    autoSimulate: false,
    knowledge: {
      enabled: true,
      async fetcher(url) {
        requests++;
        assert.equal(url.hostname, 'en.wikipedia.org');
        assert.equal(url.pathname, '/w/api.php');
        if (url.searchParams.get('gsrsearch').includes('Don Bradman')) {
          return Response.json({ query: { pages: [
            { title: 'Don Bradman', description: 'Australian cricketer', extract: 'Don Bradman was an Australian cricketer. His Test batting average was 99.94.' },
            { title: 'Donald Bradman (politician)', description: 'Politician', extract: 'Donald Bradman was a politician.' },
          ] } });
        }
        return Response.json({ query: { pages: [
          { title: 'Albert Einstein', description: 'Physicist', extract: 'Albert Einstein was a theoretical physicist.' },
        ] } });
      },
    },
  });
  t.after(() => app.stop());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const ask = async (question, route = '/api/international/ask') => {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const biography = await ask('Who was Don Bradman?');
  assert.match(biography.answer, /99\.94/);
  assert.equal(biography.excerpt, true);
  assert.equal(biography.citations[0].url, 'https://en.wikipedia.org/wiki/Don_Bradman');
  assert.deepEqual(await ask('Who was Don Bradman?', '/api/matches/demo/ask'), biography);
  assert.equal(requests, 1);
  const rule = await ask('How does DLS work?');
  assert.match(rule.answer, /overs left and wickets remaining/);
  assert.match(rule.citations[0].url, /icc-cricket\.com/);
  const rankings = await ask('Top 3 women’s ODI bowlers');
  assert.match(rankings.answer, /1\..+rating\n2\..+rating\n3\..+rating/);
  assert.equal(rankings.citations[0].name, 'ICC rankings');
  const delivery = app.simulate();
  assert.ok((await ask('Who bowled the first over?', '/api/matches/demo/ask')).answer.includes(delivery.bowler));
  assert.ok((await ask('Who bowled the last ball?', '/api/matches/demo/ask')).answer.includes(delivery.bowler));
  assert.equal(requests, 1);
  assert.match((await ask('Who is Albert Einstein?')).answer, /don’t have enough cricket data/);
  assert.equal(requests, 2);
});

test('Ask retrieves deeper cricket facts and limits the separate AI to verified passages', async t => {
  const tables = {
    'List_of_Indian_Premier_League_records_and_statistics': '<h3>Most wickets in a season</h3><table><tbody><tr><th>Wickets</th><th>Player</th><th>Season</th></tr><tr><td>32</td><td>Listed Bowler</td><td>2021</td></tr></tbody></table>',
    "ICC_Men's_T20_World_Cup": '<h2>Final results</h2><table><tbody><tr><th>Year</th><th colspan="2">Winners</th><th>Runners-up</th></tr><tr><td>2007</td><td>India</td><td>157/5</td><td>Pakistan</td></tr><tr><td>2024</td><td>India (2)</td><td>176/7</td><td>South Africa</td></tr><tr><td>2026</td><td>India (3)</td><td>255/5</td><td>New Zealand</td></tr></tbody></table>',
    Example_Batter: '<table><tbody><tr><th>Competition</th><th>Test</th><th>ODI</th></tr><tr><th>Batting average</th><td>45.00</td><td>58.74</td></tr></tbody></table>',
  };
  let modelCalls = 0;
  let playerPageReads = 0;
  const app = await createMatchServer({
    autoSimulate: false,
    askAI: { key: 'fixture-key', model: 'fixture-model', baseUrl: 'https://ask.invalid/v1',
      async fetcher(_url, init) {
        modelCalls++;
        const payload = JSON.parse(init.body);
        const evidence = JSON.parse(payload.messages[1].content);
        assert.equal(evidence.passages.length, 2);
        const content = modelCalls === 1 ? '2' : 'The answer is 9999.';
        return Response.json({ choices: [{ message: { content } }] });
      },
    },
    knowledge: { enabled: true, async fetcher(url) {
      if (url.pathname === '/w/api.php') return Response.json({ query: { pages: [] } });
      const title = decodeURIComponent(url.pathname.split('/').at(-2));
      if (title === 'Example_Player') playerPageReads++;
      const html = tables[title] ?? '<p>The player retired from all forms of cricket in November 2013.</p><p>He retired from international cricket after his final match on 16 November 2013.</p>';
      return new Response(html);
    } },
  });
  t.after(() => app.stop());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  async function ask(question, route = '/api/international/ask') {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).answer;
  }
  assert.match(await ask('Who took the most wickets in a single IPL season?'), /Listed Bowler — 32 wickets/);
  assert.match(await ask('How many T20 World Cups has India won?'), /3 ICC Men's T20 World Cup titles \(2007, 2024, 2026\)/);
  assert.match(await ask('What is Example Batter’s ODI batting average?'), /58\.74/);
  assert.equal(modelCalls, 0);
  assert.match(await ask('When did Example Player retire?'), /16 November 2013/);
  assert.match(await ask('When did Example Player retire from international cricket?'), /16 November 2013/);
  assert.equal(playerPageReads, 1);
  assert.equal(await ask('When did Second Player retire?', '/api/matches/demo/ask'), 'The player retired from all forms of cricket in November 2013.');
  assert.equal(modelCalls, 2);
});

test('Ask checks approved ICC sources on demand and reports disagreements', async t => {
  let fetches = 0;
  const app = await createMatchServer({
    autoSimulate: false,
    records: {
      async fetcher(url) {
        assert.equal(url.hostname, 'www.icc-cricket.com');
        fetches++;
        if (url.pathname.includes('gill-hails-kohli')) {
          return new Response('<article><p>Kohli scored his 57th in ODI cricket.</p></article>');
        }
        assert.match(url.pathname, /hall-of-famer-sachin-tendulkar$/);
        return new Response('<article><p>Tendulkar led in ODIs (18,420 runs).</p><p>Unrelated number: 18,426.</p></article>');
      },
    },
  });
  app.server.listen(0, '127.0.0.1');
  t.after(() => app.stop());
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const ask = async (route, question, checkSource) => {
    const response = await fetch(base + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, checkSource }),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const question = 'Most ODI hundreds?';
  const standard = await ask('/api/international/ask', question, false);
  assert.equal(standard.publisherCheckAvailable, true);
  assert.equal(standard.publisherCheck, undefined);
  assert.equal(fetches, 0);
  const checked = await ask('/api/international/ask', question, true);
  assert.equal(checked.answer, standard.answer);
  assert.equal(checked.publisherCheck.status, 'confirmed');
  assert.equal(checked.publisherCheck.figure, 57);
  assert.match(checked.publisherCheck.source, /^https:\/\/www\.icc-cricket\.com\//);
  const repeat = await ask('/api/matches/demo/ask', question, true);
  assert.deepEqual(repeat.publisherCheck, checked.publisherCheck);
  assert.equal(fetches, 1);
  const different = await ask('/api/international/ask', 'Who has the most ODI runs?', true);
  assert.match(different.answer, /18,426/);
  assert.equal(different.publisherCheck.status, 'different');
  assert.equal(different.publisherCheck.figure, 18420);
  const unlisted = await ask('/api/international/ask', 'Who hit the most ODI sixes?', true);
  assert.equal(unlisted.publisherCheckAvailable, undefined);
  assert.equal(fetches, 2);
});

test('Ask resolves shorthand tournament questions and archived scorecards without a provider', async t => {
  const app = await createMatchServer({ autoSimulate: false, knowledge: { enabled: false } });
  t.after(() => app.stop());
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const questions = [
    ['2023 world cup winner', /19 Nov 2023 · India vs Australia\nAustralia won by 6 wickets/],
    ['2023 World Cup final scorecard', /India 240\/10 \(50\.0 overs\) · Australia 241\/4/],
    ['most runs 2023 world cup', /Virat Kohli — 765 runs/],
    ['most wickets in the 2023 world cup final', /MA Starc — 3 wickets/],
    ['2024 women’s T20 World Cup winner', /New Zealand won by 32 runs/],
    ['2023 WTC winner', /Australia won by 209 runs/],
    ['1983 world cup winner', /India won the 1983/],
    ['Ireland vs England ODI result 2020-08-04', /Ireland won by 7 wickets/],
    ['who won India vs Australia 2023 world cup', /I found 2 matches/],
  ];
  for (const [question, match] of questions) {
    const response = await fetch(base + '/api/international/ask', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question }),
    });
    assert.equal(response.status, 200, question);
    const answer = await response.json();
    assert.match(answer.answer, match, question);
    assert.ok(answer.citations.length, question);
  }
});

test('refreshes ICC ranking answers and restores the last good tables after restart', async () => {
  const store = openStore(':memory:');
  const config = {
    enabled: true, now: () => Date.parse('2026-12-25T10:00:00Z'),
    fetcher: async url => {
      if (url.hostname === 'www.icc-cricket.com') {
        return new Response('"clientId":"publicWidgetId","siBaseUrl":"https://assets-icc.sportz.io/"');
      }
      if (url.searchParams.get('client_id') !== 'publicWidgetId' || url.searchParams.get('comp_type') !== 't20w' ||
          url.searchParams.get('type') !== 'bowl') return new Response(null, { status: 503 });
      const rank = Array.from({ length: 5 }, (_, index) => ({
        no: String(index + 1), 'Player-name': 'Published Bowler ' + String.fromCharCode(65 + index),
        Country_name: 'Example Team', Points: String(900 - index),
      }));
      return Response.json({ data: { 'bat-rank': { rank_date: '2026-12-25', rank } } });
    },
  };
  const question = 'Who is the No. 1 women’s T20 bowler?';
  const reference = createCricketReference(undefined, store, config);
  let restored;
  try {
    for (let count = 0; count < 100 && !reference.answer(question).startsWith('Published Bowler A'); count++) await delay(10);
    assert.equal(reference.answer(question), 'Published Bowler A is the ICC No. 1 women’s T20I bowler.');
    assert.match(reference.answer('Who is the No. 1 Test bowler?'), /snapshot/);
    assert.equal(reference.overview.groups.find(group => group.division === 'womens' &&
      group.format === 't20i' && group.category === 'bowling').publishedAt, '2026-12-25');
    reference.stop();
    restored = createCricketReference(undefined, store, {
      ...config, fetcher: async () => new Response(null, { status: 503 }),
    });
    assert.equal(restored.answer(question), reference.answer(question));
  } finally {
    restored?.stop();
    reference.stop();
    store.db.close();
  }
});
