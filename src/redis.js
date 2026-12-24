import { createClient } from 'redis';

function redisClient(url) {
  const client = createClient({ url, disableOfflineQueue: true, commandsQueueMaxLength: 100 });
  client.on('error', error => console.warn(JSON.stringify({ event: 'redis_unavailable', code: error.code ?? 'connection' })));
  return client;
}

export function createRedisPublisher({ url, channel = 'krikbuzz:demo' }) {
  const client = redisClient(url);
  const connected = client.connect();
  connected.catch(() => {});
  return {
    connected,
    publish(event) {
      if (client.isReady) {
        void client.publish(channel, JSON.stringify(event)).catch(() => {
          console.warn(JSON.stringify({ event: 'redis_publish_failed', type: event.type }));
        });
      }
    },
    stop() {
      if (client.isOpen) client.destroy();
    },
  };
}

export async function subscribeToMatch({ url, channel = 'krikbuzz:demo', onEvent }) {
  const client = redisClient(url);
  const timeout = setTimeout(() => {
    if (client.isOpen) client.destroy();
  }, 5000);
  try {
    await client.connect();
    await client.subscribe(channel, value => {
      try {
        onEvent(JSON.parse(value));
      } catch {
        console.warn(JSON.stringify({ event: 'redis_match_event_invalid' }));
      }
    });
  } catch (error) {
    if (client.isOpen) client.destroy();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  return () => { if (client.isOpen) client.destroy(); };
}
