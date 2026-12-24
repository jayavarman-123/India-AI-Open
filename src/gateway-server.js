import { createGateway } from './gateway.js';

const port = Number(process.env.PORT || 3001);
const gateway = await createGateway({
  url: process.env.REDIS_URL, channel: process.env.REDIS_CHANNEL,
  origin: process.env.MATCH_ORIGIN, publicOrigin: process.env.PUBLIC_ORIGIN,
});
gateway.server.listen(port, '0.0.0.0', () => console.log(JSON.stringify({ event: 'gateway_listening', port })));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  void gateway.stop().catch(error => {
    console.error(JSON.stringify({ event: 'gateway_stop_failed', error: error.message }));
    process.exitCode = 1;
  });
});
