import { WebSocket, WebSocketServer } from 'ws';

export const replayPageSize = 128;
const maxBuffered = 512 * 1024;

export function sequence(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

export function createHub(server, { getLatest, readAfter, publicOrigin, onError = console.error }) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const live = new Set();

  function closeSlow(socket) {
    socket.terminate();
  }

  function write(socket, payload) {
    if (socket.readyState !== WebSocket.OPEN) return false;
    if (socket.bufferedAmount > maxBuffered) {
      closeSlow(socket);
      return false;
    }
    socket.send(payload);
    return true;
  }

  async function catchUp(socket, cursor) {
    try {
      while (socket.readyState === WebSocket.OPEN) {
        const head = getLatest();
        if (cursor === head) {
          // Join the live set without an await after reading the head.
          if (write(socket, JSON.stringify({ type: 'ready', seq: cursor }))) live.add(socket);
          return;
        }
        const page = await readAfter(cursor, head);
        if (socket.readyState !== WebSocket.OPEN) return;
        if (!page.length || page.some((ball, index) => ball.seq !== cursor + index + 1 || ball.seq > head)) {
          socket.close(1011, 'Replay temporarily unavailable');
          return;
        }
        for (const ball of page) {
          if (!write(socket, JSON.stringify(ball))) return;
          cursor = ball.seq;
        }
        if (socket.bufferedAmount > maxBuffered / 2) {
          await new Promise(resolve => setTimeout(resolve, 25));
        } else {
          await new Promise(resolve => setImmediate(resolve));
        }
      }
    } catch (error) {
      onError(error);
      socket.close(1011, 'Replay temporarily unavailable');
    }
  }

  function reject(socket, status) {
    socket.end('HTTP/1.1 ' + status + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  }

  server.on('upgrade', (req, socket, head) => {
    const onSocketError = () => socket.destroy();
    socket.on('error', onSocketError);
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return reject(socket, '400 Bad Request');
    }
    if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== 'demo') return reject(socket, '404 Not Found');
    if (publicOrigin && req.headers.origin && req.headers.origin !== publicOrigin) return reject(socket, '403 Forbidden');
    const cursor = sequence(url.searchParams.get('since') ?? '0');
    if (cursor === null || cursor > getLatest()) return reject(socket, '400 Bad Request');
    hub.handleUpgrade(req, socket, head, connection => {
      socket.removeListener('error', onSocketError);
      connection.isAlive = true;
      connection.on('pong', () => { connection.isAlive = true; });
      connection.on('message', () => connection.close(1008, 'Read-only connection'));
      connection.on('error', () => connection.terminate());
      connection.on('close', () => live.delete(connection));
      void catchUp(connection, cursor);
    });
  });

  const heartbeat = setInterval(() => {
    for (const socket of hub.clients) {
      if (!socket.isAlive) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
  }, 25_000);
  heartbeat.unref();

  return {
    broadcast(event) {
      if (!live.size) return;
      const payload = JSON.stringify(event);
      for (const socket of live) write(socket, payload);
    },
    closeClients() {
      for (const socket of hub.clients) socket.terminate();
    },
    stop() {
      clearInterval(heartbeat);
      for (const socket of hub.clients) socket.terminate();
      hub.close();
    },
  };
}
