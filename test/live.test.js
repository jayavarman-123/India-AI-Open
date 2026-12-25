import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import WebSocket from 'ws';

const liveUrl = process.env.KRIKBUZZ_LIVE_URL;
const requireAi = process.env.KRIKBUZZ_REQUIRE_AI === '1';

function subscribe(t, url, since) {
  const socketUrl = new URL('/ws', url);
  socketUrl.protocol = socketUrl.protocol === 'https:' ? 'wss:' : 'ws:';
  socketUrl.search = new URLSearchParams({ matchId: 'demo', since });
  const socket = new WebSocket(socketUrl, { handshakeTimeout: 8000 });
  const client = { socket, balls: new Map(), commentary: new Map(), lastSeq: since, readyAt: null, error: null };
  t.after(() => socket.terminate());
  socket.on('error', error => { client.error = error; });
  socket.on('close', code => { client.error ??= new Error('Socket closed during verification with code ' + code); });
  socket.on('message', raw => {
    let event;
    try {
      event = JSON.parse(raw);
    } catch (error) {
      client.error = error;
      return;
    }
    if (event.type === 'ready') {
      if (event.seq !== client.lastSeq || client.readyAt !== null) client.error = new Error('Ready arrived before ordered replay finished');
      client.readyAt = event.seq;
    }
    if (event.type === 'ball') {
      if (event.seq !== client.lastSeq + 1) client.error = new Error('Out-of-order ball ' + event.seq + ' after ' + client.lastSeq);
      client.lastSeq = event.seq;
      client.balls.set(event.seq, { ...event, arrival: Date.now() });
    }
    if (event.type === 'commentary') client.commentary.set(event.seq, event);
  });
  return client;
}

async function waitFor(clients, condition, phase = 'WebSocket activity') {
  for (let attempt = 0; attempt < 400; attempt++) {
    const failed = clients.find(client => client.error);
    if (failed) throw failed.error;
    if (condition()) return;
    await delay(25);
  }
  assert.fail(phase + ' did not finish within 10 seconds');
}

test('public deployment serves anonymous traffic and fans out to 50 sockets', {
  skip: !liveUrl && 'Set KRIKBUZZ_LIVE_URL to run this deployment smoke test',
  timeout: 60_000,
}, async t => {
  const http = path => fetch(new URL(path, liveUrl), { signal: AbortSignal.timeout(15_000) });
  const health = await http('/api/health');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const page = await http('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /href="\/demo"[^>]*>Live<\/a>/);
  const demo = await http('/demo');
  assert.equal(demo.status, 200);
  assert.match(await demo.text(), /<title>[^<]*Krikbuzz/i);
  const login = await http('/login?next=%2Fdemo');
  assert.equal(login.status, 200);
  assert.match(await login.text(), /id="credentials"/);
  const session = await http('/api/auth/session');
  assert.equal(session.status, 401, 'The preview should allow anonymous viewing without creating a session');
  const found = await (await http('/api/matches')).json();
  const match = found.matches.find(entry => entry.id === 'demo');
  assert.ok(match);
  const since = match.latestBall?.seq ?? 0;
  const fans = [];
  for (let offset = 0; offset < 50; offset += 10) {
    const batch = Array.from({ length: 10 }, () => subscribe(t, liveUrl, since));
    fans.push(...batch);
    await waitFor(fans, () => batch.every(client => client.readyAt !== null), 'Handshake for clients ' + (offset + 1) + '–' + (offset + 10));
  }
  const first = Math.max(...fans.map(client => client.readyAt)) + 1;
  await waitFor(fans, () => fans.every(client => client.balls.has(first + 2)), 'Delivery to all 50 clients');
  const deliveryTimes = [first, first + 1, first + 2].map(seq => Date.parse(fans[0].balls.get(seq).at));
  const gaps = [deliveryTimes[1] - deliveryTimes[0], deliveryTimes[2] - deliveryTimes[1]];
  assert.ok(gaps.every(gap => gap >= 0 && gap <= 3000), 'Consecutive demo deliveries must be at most 3 seconds apart');
  const latencies = fans.flatMap(client => [first, first + 1, first + 2].map(seq => {
    const ball = client.balls.get(seq);
    return ball.arrival - Date.parse(ball.at);
  }));
  assert.ok(latencies.every(Number.isFinite));
  const worst = Math.max(...latencies);
  t.diagnostic('50 anonymous clients × 3 deliveries. Worst end-to-end latency ' + worst + ' ms using the client and server clocks.');
  assert.ok(worst < 1000, 'Maximum end-to-end latency must stay below 1000 ms');
  const disconnected = fans.pop();
  const last = disconnected.lastSeq;
  disconnected.socket.terminate();
  await waitFor(fans, () => fans.every(client => client.balls.has(last + 2)));
  const resumed = subscribe(t, liveUrl, last);
  await waitFor([resumed], () => resumed.readyAt !== null);
  assert.ok(resumed.balls.has(last + 1));
  assert.ok(resumed.balls.has(last + 2));
  const history = await http('/api/matches/demo/balls?since=' + last);
  assert.equal(history.status, 200);
  assert.deepEqual((await history.json()).balls.slice(0, 2).map(ball => ball.seq), [last + 1, last + 2]);
});

test('deployed AI produces verified commentary while deliveries continue', {
  skip: (!liveUrl || !requireAi) && 'Set KRIKBUZZ_LIVE_URL and KRIKBUZZ_REQUIRE_AI=1 for the provider smoke test',
  timeout: 25_000,
}, async t => {
  const response = await fetch(new URL('/api/matches', liveUrl), { signal: AbortSignal.timeout(10_000) });
  assert.equal(response.status, 200);
  const match = (await response.json()).matches.find(entry => entry.id === 'demo');
  assert.equal(match?.aiEnabled, true, 'Configure a real LLM provider for the deployed demo');
  const client = subscribe(t, liveUrl, match.latestBall?.seq ?? 0);
  await waitFor([client], () => client.readyAt !== null);
  const hasGeneratedLine = () => [...client.balls.values(), ...client.commentary.values()]
    .some(event => event.seq > client.readyAt && event.commentarySource === 'llm' && event.commentary?.trim());
  await waitFor([client], hasGeneratedLine);
});
