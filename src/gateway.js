import { createServer } from 'node:http';
import { createHub, replayPageSize } from './hub.js';
import { subscribeToMatch } from './redis.js';

const cacheSize = 512;

// The writer owns the durable sequence. Redis accelerates live delivery and
// polling reconciles gaps even if the last published event was lost.
export async function createGateway({ url, channel, origin, publicOrigin }) {
  if (!url || !origin) throw new Error('Set REDIS_URL and MATCH_ORIGIN to run a gateway.');
  async function originJson(path) {
    const response = await fetch(new URL(path, origin), { signal: AbortSignal.timeout(2000) });
    if (!response.ok) throw new Error('Writer returned HTTP ' + response.status);
    return response.json();
  }

  const recent = new Map();
  const reads = new Map();
  let head = (await originJson('/api/matches/demo/head')).seq;
  let lastWriterCheck = Date.now();
  let stopping = false;
  let reconciling = false;

  const server = createServer((req, res) => {
    const healthy = Date.now() - lastWriterCheck < 8000;
    if (req.url !== '/health') return res.writeHead(404).end();
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ status: healthy ? 'ok' : 'unavailable' }));
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 15_000;

  function readAfter(cursor, through) {
    const end = Math.min(through, cursor + replayPageSize);
    const cached = [];
    for (let seq = cursor + 1; seq <= end; seq++) {
      if (!recent.has(seq)) break;
      cached.push(recent.get(seq));
    }
    if (cached.length || cursor === end) return cached;
    const key = cursor + ':' + end;
    if (!reads.has(key)) {
      reads.set(key, originJson('/api/matches/demo/balls?since=' + cursor + '&through=' + end)
        .then(({ balls }) => balls).finally(() => reads.delete(key)));
    }
    return reads.get(key);
  }

  const hub = createHub(server, {
    getLatest: () => head, readAfter, publicOrigin,
    onError: error => console.warn(JSON.stringify({ event: 'gateway_replay_failed', error: error.message })),
  });

  function accept(ball) {
    if (ball.seq !== head + 1) return;
    head = ball.seq;
    recent.set(head, ball);
    if (recent.size > cacheSize) recent.delete(recent.keys().next().value);
    hub.broadcast(ball);
  }

  async function reconcile() {
    if (stopping || reconciling) return;
    reconciling = true;
    try {
      const { seq } = await originJson('/api/matches/demo/head');
      if (stopping) return;
      while (head < seq) {
        const startingHead = head;
        for (const ball of await readAfter(startingHead, seq)) {
          if (stopping) return;
          accept(ball);
        }
        if (startingHead === head) throw new Error('No committed deliveries returned for the missing sequence');
      }
      lastWriterCheck = Date.now();
    } catch {
      // Keep existing connections while the writer recovers; /health exposes prolonged failures.
    } finally {
      reconciling = false;
    }
  }

  let unsubscribe;
  try {
    unsubscribe = await subscribeToMatch({
      url, channel,
      onEvent(event) {
        if (stopping) return;
        if (event.type === 'ball') {
          if (event.seq === head + 1) accept(event);
          else if (event.seq > head + 1) void reconcile();
          return;
        }
        if (event.type === 'commentary') {
          if (event.seq > head) return;
          const ball = recent.get(event.seq);
          if (ball) recent.set(event.seq, { ...ball, commentary: event.commentary, commentarySource: event.commentarySource });
        }
        if (['chat', 'commentary', 'leaderboard', 'summary'].includes(event.type)) hub.broadcast(event);
      },
    });
  } catch (error) {
    hub.stop();
    throw error;
  }
  const poll = setInterval(() => { void reconcile(); }, 500);
  poll.unref();
  void reconcile();
  return {
    server,
    async stop() {
      stopping = true;
      clearInterval(poll);
      unsubscribe();
      hub.stop();
      if (server.listening) await new Promise(resolve => server.close(resolve));
    },
  };
}
