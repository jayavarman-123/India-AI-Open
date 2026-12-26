import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createMatchServer } from '../src/app.js';

test('voice API validates WAV before invoking the configured transcription service', async t => {
  const calls = [];
  const app = await createMatchServer({ autoSimulate: false, voice: {
    url: 'http://127.0.0.1:18082/inference',
    fetcher: async (endpoint, { body, signal }) => {
      calls.push(endpoint.href);
      assert.equal(signal.aborted, false);
      assert.equal(body.get('file').type, 'audio/wav');
      assert.equal(body.get('model'), 'whisper-1');
      return Response.json({ text: ' Who has the most ODI hundreds? ' });
    },
  } });
  app.server.listen(0, '127.0.0.1');
  t.after(() => app.stop());
  await once(app.server, 'listening');
  const url = 'http://127.0.0.1:' + app.server.address().port + '/api/voice';
  const post = body => fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'audio/wav' } });
  assert.deepEqual(await (await fetch(url)).json(), { enabled: true });
  assert.equal((await post(Buffer.from('bad recording'))).status, 400);
  assert.equal(calls.length, 0);
  const wave = Buffer.alloc(46);
  wave.write('RIFF');
  wave.writeUInt32LE(wave.length - 8, 4);
  wave.write('WAVEfmt ', 8);
  wave.writeUInt32LE(16, 16);
  wave.writeUInt16LE(1, 20);
  wave.writeUInt16LE(1, 22);
  wave.writeUInt32LE(16_000, 24);
  wave.writeUInt32LE(32_000, 28);
  wave.writeUInt16LE(2, 32);
  wave.writeUInt16LE(16, 34);
  wave.write('data', 36);
  wave.writeUInt32LE(2, 40);
  const response = await post(wave);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: 'Who has the most ODI hundreds?' });
  assert.deepEqual(calls, ['http://127.0.0.1:18082/inference']);
});
