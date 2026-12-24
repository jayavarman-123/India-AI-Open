import { createMatchServer } from './app.js';
import { createRedisPublisher } from './redis.js';

const env = process.env;
const credentials = prefix => env[prefix + '_EMAIL'] || env[prefix + '_PASSWORD'] ? {
  email: env[prefix + '_EMAIL'], password: env[prefix + '_PASSWORD'],
} : undefined;
if (Boolean(env.AI_API_KEY) !== Boolean(env.AI_MODEL)) {
  throw new Error('Set both AI_API_KEY and AI_MODEL to enable AI services.');
}
const relay = env.REDIS_URL ? createRedisPublisher({ url: env.REDIS_URL, channel: env.REDIS_CHANNEL }) : undefined;
const config = {
  relay,
  databasePath: env.DATABASE_PATH || './data/krikbuzz.sqlite',
  admin: credentials('ADMIN'), fan: credentials('FAN'), publicOrigin: env.PUBLIC_ORIGIN,
  trustProxy: env.TRUST_PROXY_HOPS ? Number(env.TRUST_PROXY_HOPS) : false,
  push: { publicKey: env.PUSH_PUBLIC_KEY, privateKey: env.PUSH_PRIVATE_KEY, subject: env.PUSH_SUBJECT },
  ai: {
    key: env.AI_API_KEY, model: env.AI_MODEL,
    baseUrl: env.AI_BASE_URL || 'https://api.groq.com/openai/v1',
  },
};

const port = Number(env.PORT || 3000);
const runtime = await createMatchServer(config);
runtime.server.listen(port, '0.0.0.0', () => {
  console.log(JSON.stringify({ event: 'listening', port, ai: Boolean(config.ai.key) }));
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  relay?.stop();
  void runtime.stop().catch(error => {
    console.error(JSON.stringify({ event: 'shutdown_failed', error: error.message }));
    process.exitCode = 1;
  });
});
