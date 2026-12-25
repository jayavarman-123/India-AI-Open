import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { createMatchServer } from '../src/app.js';

const match = '/api/matches/demo';
const admin = { email: 'admin@example.test', password: 'test-admin-only-123' };
const fan = { email: 'fan@example.test', password: 'test-fan-only-123', name: 'Mira' };

async function start(t, options = {}) {
  const app = await createMatchServer({
    databasePath: ':memory:', autoSimulate: false, random: () => .4, admin, ...options,
  });
  const { server } = app;
  t.after(() => app.stop());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body, token } = {}) => {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url + path, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    return { status: response.status, data: await response.json() };
  };
  const post = (path, body, token) => request(path, { method: 'POST', body, token });
  return { ...app, url, request, post };
}

async function connect(t, url, since = 0) {
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/ws?matchId=demo&since=' + since);
  t.after(() => ws.terminate());
  const messages = [];
  ws.on('message', raw => messages.push({ ...JSON.parse(raw), received: performance.now() }));
  await once(ws, 'open', { signal: AbortSignal.timeout(3000) });
  const matching = predicate => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.off('message', onMessage);
        reject(new Error('Expected WebSocket message was not received'));
      }, 3500);
      function onMessage() {
        const found = messages.find(predicate);
        if (!found) return;
        clearTimeout(timeout);
        ws.off('message', onMessage);
        resolve(found);
      }
      ws.on('message', onMessage);
    });
  };
  return { ws, messages, matching };
}

async function signup(app, user = fan) {
  const response = await app.post('/api/auth/signup', user);
  assert.equal(response.status, 201);
  return response.data;
}

async function login(app, user) {
  const response = await app.post('/api/auth/login', { email: user.email, password: user.password });
  assert.equal(response.status, 200);
  return response.data;
}

test('health, discovery, account creation, login and server-enforced admin role', async t => {
  const app = await start(t);
  assert.deepEqual(await app.request('/api/health'), { status: 200, data: { status: 'ok' } });
  const discovery = await app.request('/api/matches');
  assert.equal(discovery.status, 200);
  assert.equal(discovery.data.matches[0].id, 'demo');
  const user = await signup(app, { ...fan, role: 'admin' });
  assert.equal(user.user.role, 'fan');
  assert.equal(user.user.email, fan.email);
  assert.equal(typeof user.token, 'string');
  assert.ok(user.token.length >= 32);
  assert.equal('password' in user.user, false);
  assert.equal('password_hash' in user.user, false);
  assert.equal((await app.post('/api/auth/signup', fan)).status, 409);
  assert.equal((await app.post('/api/auth/login', { email: fan.email, password: 'wrong-test-password' })).status, 401);
  assert.equal((await login(app, fan)).user.id, user.user.id);
  assert.equal((await app.post(match + '/simulate')).status, 401);
  assert.equal((await app.post(match + '/simulate', undefined, 'invalid-token')).status, 401);
  assert.equal((await app.post(match + '/simulate', undefined, user.token)).status, 403);
  const adminUser = await login(app, admin);
  assert.equal(adminUser.user.role, 'admin');
  const { status, data } = await app.post(match + '/simulate', undefined, adminUser.token);
  assert.equal(status, 200);
  assert.equal(data.ball.seq, 1);
  assert.equal((await app.request('/api/matches/missing/balls')).status, 404);
});

test('demo squads distinguish selected players and compact over history preserves the bowlers', async t => {
  let roll = .02;
  const app = await start(t, { random: () => roll });
  const discovery = await app.request('/api/matches');
  const { squads } = discovery.data.matches[0];
  assert.equal(squads[0].xi.length, 11);
  assert.equal(squads[0].coach.name, 'Gautam Gambhir');
  assert.ok(squads[0].bench.every(player => !squads[0].xi.includes(player.name)));

  app.simulate();
  roll = .25;
  for (let count = 0; count < 7; count++) app.simulate();
  const history = await app.request(match + '/overs');
  assert.equal(history.status, 200);
  assert.equal(history.data.game, 1);
  const { deliveries } = history.data;
  assert.equal(deliveries.length, 8);
  assert.deepEqual(deliveries.map(ball => ball.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(deliveries[0], {
    seq: 1, innings: 1, over: 1, team: 'IND', batter: 'R. Sharma', bowler: 'M. Starc', nonStriker: 'S. Gill',
    runs: 1, extras: 1, wickets: 0, outcome: 'WD', legal: false,
  });
  assert.ok(deliveries.slice(0, 7).every(ball => ball.over === 1 && ball.bowler === 'M. Starc'));
  assert.equal(deliveries[7].over, 2);
  assert.equal(deliveries[7].bowler, 'P. Cummins');
});

test('pushes three deliveries to each of 50 sockets and replays a missed range before live delivery', { timeout: 10000 }, async t => {
  const app = await start(t);
  const fans = await Promise.all(Array.from({ length: 50 }, () => connect(t, app.url)));
  await Promise.all(fans.map(client => client.matching(message => message.type === 'ready')));
  let maximum = 0;
  for (let seq = 1; seq <= 3; seq++) {
    const initiated = performance.now();
    assert.equal(app.simulate().seq, seq);
    const deliveries = await Promise.all(fans.map(client => client.matching(message => message.type === 'ball' && message.seq === seq)));
    maximum = Math.max(maximum, ...deliveries.map(delivery => delivery.received - initiated));
  }
  for (const client of fans) {
    assert.deepEqual(client.messages.filter(message => message.type === 'ball').map(message => message.seq), [1, 2, 3]);
  }
  assert.ok(maximum < 1000, 'Worst local delivery latency was ' + maximum.toFixed(1) + ' ms');
  t.diagnostic('50 clients × 3 deliveries. Worst local fan-out latency ' + maximum.toFixed(1) + ' ms.');

  fans[0].ws.close();
  await once(fans[0].ws, 'close', { signal: AbortSignal.timeout(2000) });
  app.simulate();
  app.simulate();
  const resumed = await connect(t, app.url, 3);
  app.simulate();
  await resumed.matching(message => message.type === 'ball' && message.seq === 6);
  assert.deepEqual(resumed.messages.filter(message => message.type === 'ball').map(message => message.seq), [4, 5, 6]);
  const replay = await app.request(match + '/balls?since=3');
  assert.deepEqual(replay.data.balls.map(ball => ball.seq), [4, 5, 6]);
  assert.deepEqual(replay.data.balls.map(ball => ball.score.runs), [4, 5, 6]);
  assert.equal(replay.data.balls.at(-1).score.overs, '1.0');
});

test('auto simulation emits consecutive deliveries within the demo cadence', { timeout: 10000 }, async t => {
  const app = await start(t, { autoSimulate: true });
  const client = await connect(t, app.url);
  const first = await client.matching(message => message.type === 'ball');
  const second = await client.matching(message => message.type === 'ball' && message.seq === first.seq + 1);
  assert.ok(Date.parse(second.at) - Date.parse(first.at) <= 3000);
});

test('predictions lock on the first delivery, score only once and update the leaderboard', async t => {
  const rolls = [.02, .4, .4, .4, .4, .4, .4, ...Array(6).fill(.25)];
  const app = await start(t, { random: () => rolls.shift() });
  const { token: mira } = await signup(app);
  const { token: dev } = await signup(app, { ...fan, email: 'dev@example.test', name: 'Dev' });
  const predict = (token, over, bucket) => app.post(match + '/predictions', { innings: 1, over, bucket }, token);
  assert.equal((await predict(undefined, 1, '6-10')).status, 401);
  assert.equal((await predict(mira, 1, 'bad')).status, 400);
  const submissions = await Promise.all([predict(mira, 1, '6-10'), predict(mira, 1, '6-10')]);
  assert.deepEqual(submissions.map(entry => entry.status).sort(), [201, 409]);
  assert.equal((await predict(dev, 1, '0-5')).status, 201);
  const extra = app.simulate();
  assert.equal(extra.legal, false);
  assert.equal(extra.score.overs, '0.0');
  const { token: late } = await signup(app, { ...fan, email: 'late@example.test', name: 'Late' });
  assert.equal((await predict(late, 1, '6-10')).status, 409);
  const client = await connect(t, app.url, 1);
  const rankEvent = client.matching(message => message.type === 'leaderboard');
  for (let i = 0; i < 6; i++) app.simulate();
  await rankEvent;
  const readRanks = async () => {
    const ranks = await app.request(match + '/leaderboard');
    assert.equal(ranks.status, 200);
    return ranks.data.leaderboard.map(row => [row.name, row.points, row.correct, row.scored, row.rank]);
  };
  assert.deepEqual(await readRanks(), [['Mira', 10, 1, 1, 1], ['Dev', 3, 0, 1, 2]]);
  assert.equal((await predict(mira, 2, '11+')).status, 201);
  for (let i = 0; i < 6; i++) app.simulate();
  assert.deepEqual(await readRanks(), [['Mira', 10, 1, 2, 1], ['Dev', 3, 0, 1, 2]]);
});

test('fan chat is authenticated, broadcasts approved text and enforces moderation and rate limits', async t => {
  const app = await start(t);
  const { token } = await signup(app);
  const client = await connect(t, app.url);
  const send = (text, session = token) => app.post(match + '/chat', { text }, session);
  assert.equal((await send('Hello fans', 'invalid-token')).status, 401);
  for (let i = 1; i <= 5; i++) {
    const result = await send('Great shot ' + i);
    assert.equal(result.status, 201);
    assert.equal(result.data.message.text, 'Great shot ' + i);
  }
  assert.equal((await send('Great shot 6')).status, 429);
  await client.matching(message => message.type === 'chat' && message.message?.text === 'Great shot 5');
  const second = await signup(app, { ...fan, email: 'anil@example.test', name: 'Anil' });
  assert.equal((await send('you idiot', second.token)).status, 422);
  const history = await app.request(match + '/chat');
  assert.equal(history.data.messages.length, 5);
  assert.ok(history.data.messages.every(message => message.name === fan.name));
});


test('restart preserves sequence, users, predictions and chat history on disk', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'krikbuzz-test-'));
  const databasePath = join(directory, 'match.sqlite');
  let before;
  let after;
  try {
    before = await start(t, { databasePath });
    const { token, user } = await signup(before);
    assert.equal((await before.post(match + '/predictions', { innings: 1, over: 1, bucket: '6-10' }, token)).status, 201);
    assert.equal((await before.post(match + '/chat', { text: 'See you after the restart' }, token)).status, 201);
    for (let i = 0; i < 6; i++) before.simulate();
    await before.stop();
    after = await start(t, { databasePath });
    assert.equal((await login(after, fan)).user.id, user.id);
    assert.deepEqual((await after.request(match + '/balls?since=3')).data.balls.map(ball => ball.seq), [4, 5, 6]);
    assert.equal((await after.request(match + '/leaderboard')).data.leaderboard[0].points, 10);
    assert.equal((await after.request(match + '/chat')).data.messages[0].text, 'See you after the restart');
    assert.equal(after.simulate().seq, 7);
  } finally {
    await after?.stop();
    await before?.stop();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('AI commentary cannot delay the live ball or inject numbers into score answers', async t => {
  const commentary = Promise.withResolvers();
  const template = 'To the boundary. A boundary adds four for {batter}.';
  let generations = 0;
  const provider = async (_url, init) => {
    const request = JSON.parse(init.body);
    const task = request.messages[0].content;
    const input = JSON.parse(request.messages[1].content);
    let reply;
    if (task.startsWith('Write a one-line')) {
      generations++;
      reply = await commentary.promise;
    }
    if (task.startsWith('Classify')) {
      reply = input.question.includes('most runs') ? 'top_scorer' : 'run_rate';
    }
    if (task.startsWith('Moderate')) reply = 'block';
    return Response.json({ choices: [{ message: { content: reply } }] });
  };
  const app = await start(t, {
    random: () => .8,
    ai: { key: 'mock-key', model: 'mock-model', baseUrl: 'https://llm.invalid/v1', fetcher: provider },
  });
  try {
    const client = await connect(t, app.url);
    const fanUser = await signup(app);
    const initiated = performance.now();
    const ball = app.simulate();
    const event = await client.matching(message => message.type === 'ball' && message.seq === ball.seq);
    assert.ok(event.received - initiated < 1000);
    assert.equal(event.score.runs, 4);
    assert.equal(event.commentarySource, 'rules');
    commentary.resolve(template);
    const update = await client.matching(message => message.type === 'commentary' && message.seq === ball.seq);
    assert.equal(update.commentary, template.replace('{batter}', ball.batter));
    for (const question of ['Which player has accumulated the most runs so far?', 'Among the batters, who has the most runs?']) {
      const { data: asked } = await app.post(match + '/ask', { question });
      assert.equal(asked.answer, ball.batter + ' leads with 4 runs.');
    }
    const { data: mislabeled } = await app.post(match + '/ask', { question: 'How many dismissals have we seen?' });
    assert.match(mislabeled.answer, /don’t have data/);
    const { data: unknown } = await app.post(match + '/ask', { question: 'How tall is the scoreboard?' });
    assert.match(unknown.answer, /don’t have data/);
    assert.doesNotMatch(unknown.answer, /999/);
    assert.equal((await app.post(match + '/chat', { text: 'Provider-only example' }, fanUser.token)).status, 422);
    const next = app.simulate();
    assert.equal(next.commentarySource, 'llm');
    assert.equal(next.commentary, template.replace('{batter}', next.batter));
    assert.equal(generations, 1);
    const replay = await app.request(match + '/balls?since=0');
    assert.deepEqual(replay.data.balls.map(row => row.commentarySource), ['llm', 'llm']);
  } finally {
    commentary.resolve(template);
  }
});

test('multi-page replay catches deliveries committed while a client is catching up', async t => {
  const app = await start(t, { random: () => .25 });
  for (let i = 0; i < 300; i++) app.simulate();
  const client = await connect(t, app.url, 1);
  for (let i = 0; i < 3; i++) app.simulate();
  await client.matching(message => message.type === 'ready');
  await client.matching(message => message.type === 'ball' && message.seq === 303);
  const actual = client.messages.filter(message => message.type === 'ball').map(message => message.seq);
  assert.deepEqual(actual, Array.from({ length: 302 }, (_, index) => index + 2));
  const replay = await app.request(match + '/balls?since=1');
  assert.deepEqual(replay.data.balls.map(ball => ball.seq), actual);
});

test('a short chase settles its played over, voids the unused over and persists three AI highlights', async t => {
  const rolls = [...Array(19).fill(.25), .4];
  const app = await start(t, {
    random: () => rolls.shift(),
    ai: {
      key: 'mock-key', model: 'mock-model', baseUrl: 'https://llm.invalid/v1',
      fetcher: async (_url, request) => {
        const system = JSON.parse(request.body).messages[0].content;
        const content = system.startsWith('Choose whether') ? 'situation' : 'first';
        return Response.json({ choices: [{ message: { content } }] });
      },
    },
  });
  for (let i = 0; i < 18; i++) app.simulate();
  const client = await connect(t, app.url, 18);
  const { token } = await signup(app);
  const predict = over => app.post(match + '/predictions', { innings: 2, over, bucket: '0-5' }, token);
  assert.equal((await predict(1)).status, 201);
  app.simulate();
  assert.equal((await predict(2)).status, 201);
  const winner = app.simulate();
  assert.equal(winner.ended, true);
  assert.equal(winner.overComplete, false);
  assert.equal(winner.score.result, 'Australia won by 10 wickets');
  const summary = await client.matching(message => message.type === 'summary' && message.summary.innings === 2 && message.summary.source === 'llm');
  assert.equal(summary.summary.highlights.length, 3);
  assert.equal(summary.summary.highlights[0], 'Australia won by 10 wickets');
  const { data } = await app.request(match + '/predictions', { token });
  assert.deepEqual(data.predictions, [
    { innings: 2, over: 2, bucket: '0-5', points: null, voided: true },
    { innings: 2, over: 1, bucket: '0-5', points: 10 },
  ]);
  const discovered = await app.request('/api/matches');
  assert.deepEqual(discovered.data.matches[0].latestSummary, summary.summary);
});
