import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import WebSocket from 'ws';
import { createMatchServer } from '../src/app.js';

const url = process.env.KRIKBUZZ_TEST_REDIS_URL;

async function listen(service) {
  service.server.listen(0, '127.0.0.1');
  await once(service.server, 'listening');
  return 'http://127.0.0.1:' + service.server.address().port;
}

function open(t, address, since = 0) {
  const socket = new WebSocket(address.replace('http:', 'ws:') + '/ws?matchId=demo&since=' + since);
  const client = { socket, balls: [], ready: false, error: null };
  t.after(() => socket.terminate());
  socket.on('error', error => { client.error = error; });
  socket.on('message', raw => {
    const event = JSON.parse(raw);
    if (event.type === 'ball') client.balls.push({ ...event, received: performance.now() });
    if (event.type === 'ready') client.ready = true;
  });
  return client;
}

async function poll(clients, predicate) {
  for (let iteration = 0; iteration < 400; iteration++) {
    for (const client of clients) if (client.error) throw client.error;
    if (clients.every(predicate)) return;
    await delay(10);
  }
  assert.fail('WebSocket gateways did not converge within 4 seconds');
}

test('two Redis gateways preserve live delivery and replay across a missed publish and instance restart', {
  skip: !url && 'Set KRIKBUZZ_TEST_REDIS_URL to run this Redis integration test',
  timeout: 20_000,
}, async t => {
  const { createRedisPublisher } = await import('../src/redis.js');
  const { createGateway } = await import('../src/gateway.js');
  const channel = 'krikbuzz-test-' + randomUUID();
  const publisher = createRedisPublisher({ url, channel });
  t.after(() => publisher.stop());
  await publisher.connected;
  const origin = await createMatchServer({
    autoSimulate: false,
    random: () => .4,
    relay: { publish: event => { if (event.type !== 'ball' || ![2, 6].includes(event.seq)) publisher.publish(event); } },
  });
  t.after(() => origin.stop());
  const originUrl = await listen(origin);
  const startGateway = async () => {
    const service = await createGateway({ url, channel, origin: originUrl });
    t.after(() => service.stop());
    return { service, address: await listen(service) };
  };
  const [first, second] = await Promise.all([startGateway(), startGateway()]);
  const clients = [
    ...Array.from({ length: 25 }, () => open(t, first.address)),
    ...Array.from({ length: 25 }, () => open(t, second.address)),
  ];
  await poll(clients, client => client.ready);
  const start = performance.now();
  origin.simulate();
  await poll(clients, client => client.balls.length === 1);
  const worst = Math.max(...clients.map(client => client.balls[0].received - start));
  t.diagnostic('Two Redis gateways × 25 clients. Worst local fan-out latency ' + worst.toFixed(1) + ' ms.');
  assert.ok(worst < 1000);
  origin.simulate();
  origin.simulate();
  await poll(clients, client => client.balls.length === 3);
  for (const client of clients) assert.deepEqual(client.balls.map(ball => ball.seq), [1, 2, 3]);
  await first.service.stop();
  origin.simulate();
  const replacement = await startGateway();
  const returned = open(t, replacement.address, 3);
  await poll([returned], client => client.ready);
  origin.simulate();
  await poll([returned], client => client.balls.length === 2);
  assert.deepEqual(returned.balls.map(ball => ball.seq), [4, 5]);
  await poll(clients.slice(25), client => client.balls.length === 5);
  origin.simulate();
  await poll([returned], client => client.balls.length === 3);
  assert.deepEqual(returned.balls.map(ball => ball.seq), [4, 5, 6]);
  await poll(clients.slice(25), client => client.balls.length === 6);
  const health = await fetch(replacement.address + '/health', { signal: AbortSignal.timeout(3000) });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const completed = await fetch(originUrl + '/api/matches/demo/balls?since=3', { signal: AbortSignal.timeout(3000) });
  assert.equal(completed.status, 200);
  assert.deepEqual((await completed.json()).balls.map(ball => ball.seq), [4, 5, 6]);
});
