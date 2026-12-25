import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('offline match cards and scorecards come from a bounded public cache', async () => {
  const origin = 'https://krikbuzz.example.test';
  const handlers = new Map();
  const cache = new Map();
  let online = true;
  const storage = {
    async put(path, value) { cache.set(origin + path, value); },
    async match(path) { return cache.get(origin + path)?.clone(); },
    async keys() { return [...cache.keys()].map(url => new Request(url)); },
    async delete(request) { return cache.delete(request.url); },
  };
  const source = await readFile(new URL('../public/service-worker.js', import.meta.url), 'utf8');
  runInNewContext(source, {
    self: { location: { origin }, addEventListener: (name, handler) => handlers.set(name, handler) },
    caches: { open: async () => storage },
    fetch: async request => {
      if (!online) throw new TypeError('Offline');
      return Response.json({ url: request.url });
    },
    URL, Response, Headers, AbortSignal,
  });
  const handle = (path, method = 'GET') => {
    let promise;
    handlers.get('fetch')({ request: new Request(origin + path, { method }), respondWith(result) { promise = result; } });
    return promise;
  };

  const schedule = '/api/international';
  assert.equal((await handle(schedule)).status, 200);
  for (let id = 1; id <= 21; id++) {
    assert.equal((await handle(schedule + '/cs-' + id)).status, 200);
  }
  assert.equal(cache.size, 21);
  assert.ok(!cache.has(origin + schedule + '/cs-1'));
  assert.equal(handle(schedule + '/ask', 'POST'), undefined);
  assert.equal(handle('/api/matches/demo/chat'), undefined);
  assert.equal(handle('/api/auth/options'), undefined);
  online = false;
  const cachedSchedule = await handle(schedule);
  assert.equal(cachedSchedule.headers.get('X-Krikbuzz-Offline'), '1');
  assert.deepEqual(await cachedSchedule.json(), { url: origin + schedule });
  const cachedScorecard = await handle(schedule + '/cs-21');
  assert.equal(cachedScorecard.headers.get('X-Krikbuzz-Offline'), '1');
  assert.deepEqual(await cachedScorecard.json(), { url: origin + schedule + '/cs-21' });
  assert.equal((await handle(schedule + '/cs-1')).type, 'error');
});
