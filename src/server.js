import { createMatchServer } from './app.js';
import { mailConfig } from './email-verification.js';
import { createRedisPublisher } from './redis.js';

const env = process.env;
const credentials = prefix => env[prefix + '_EMAIL'] || env[prefix + '_PASSWORD'] ? {
  email: env[prefix + '_EMAIL'], password: env[prefix + '_PASSWORD'],
} : undefined;
if (Boolean(env.AI_API_KEY) !== Boolean(env.AI_MODEL)) {
  throw new Error('Set both AI_API_KEY and AI_MODEL to enable AI services.');
}
if (Boolean(env.ASK_AI_API_KEY) !== Boolean(env.ASK_AI_MODEL)) {
  throw new Error('Set both ASK_AI_API_KEY and ASK_AI_MODEL to enable the separate Ask model.');
}
const relay = env.REDIS_URL ? createRedisPublisher({ url: env.REDIS_URL, channel: env.REDIS_CHANNEL }) : undefined;
const email = mailConfig(env);
const publicOrigin = env.PUBLIC_ORIGIN || env.RENDER_EXTERNAL_URL;
const provisionPush = env.PUSH_AUTOCONFIGURE === 'true';
const config = {
  email,
  relay,
  worldRankingsPath: env.CRICKET_RANKINGS_PATH,
  rankings: { enabled: env.CRICKET_RANKINGS_REFRESH !== 'false' },
  records: { enabled: env.CRICKET_RECORDS_REFRESH !== 'false' },
  knowledge: { enabled: env.CRICKET_KNOWLEDGE_LOOKUP !== 'false' },
  international: {
    enabled: env.INTERNATIONAL_FEED_ENABLED !== 'false',
    liveKey: env.CRICKET_LIVE_API_KEY, liveAccess: env.CRICKET_LIVE_ACCESS || 't',
  },
  voice: { url: env.VOICE_TRANSCRIBE_URL, key: env.VOICE_API_KEY, model: env.VOICE_MODEL },
  databasePath: env.DATABASE_PATH || './data/krikbuzz.sqlite',
  admin: credentials('ADMIN'), fan: credentials('FAN'), publicOrigin,
  trustProxy: env.TRUST_PROXY_HOPS ? Number(env.TRUST_PROXY_HOPS) : false,
  push: {
    provision: provisionPush, publicKey: env.PUSH_PUBLIC_KEY, privateKey: env.PUSH_PRIVATE_KEY,
    subject: env.PUSH_SUBJECT || (provisionPush ? publicOrigin : undefined),
  },
  ai: {
    key: env.AI_API_KEY, model: env.AI_MODEL,
    structuredCommentary: env.AI_STRUCTURED_COMMENTARY === 'true',
    baseUrl: env.AI_BASE_URL || 'https://api.groq.com/openai/v1',
  },
  askAI: env.ASK_AI_API_KEY ? {
    key: env.ASK_AI_API_KEY, model: env.ASK_AI_MODEL,
    baseUrl: env.ASK_AI_BASE_URL || 'https://api.groq.com/openai/v1',
  } : undefined,
};

const port = Number(env.PORT || 3000);
const host = env.HOST || (email.local ? '127.0.0.1' : '0.0.0.0');
if (email.local && !['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Local mail preview requires a loopback listener.');
const runtime = await createMatchServer(config);
runtime.server.listen(port, host, () => {
  console.log(JSON.stringify({ event: 'listening', port, ai: Boolean(config.ai.key) }));
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  relay?.stop();
  void runtime.stop().catch(error => {
    console.error(JSON.stringify({ event: 'shutdown_failed', error: error.message }));
    process.exitCode = 1;
  });
});
