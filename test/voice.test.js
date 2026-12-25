import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { setupVoice } from '../public/engagement.js';
import { createMatchServer } from '../src/app.js';

test('voice fills a reviewable question only after the user activates the control', () => {
  let click;
  let engine;
  const attributes = new Map();
  const button = {
    hidden: true,
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (type, handler) => { if (type === 'click') click = handler; },
  };
  const notes = [];
  const input = { value: '', maxLength: 300, focus() { this.focused = true; } };
  class Recognition {
    constructor() { engine = this; }
    start() { this.started = true; }
    stop() { this.onend(); }
  }

  setupVoice({ button, status: text => notes.push(text), input, Recognition });
  assert.equal(button.hidden, false);
  assert.equal(engine, undefined);
  click();
  assert.equal(engine.started, true);
  assert.equal(attributes.get('aria-pressed'), 'true');
  engine.onresult({ resultIndex: 0, results: [[{ transcript: 'Who is the top scorer?' }]] });
  engine.onend();
  assert.equal(attributes.get('aria-pressed'), 'false');
  assert.equal(input.value, 'Who is the top scorer?');
  assert.equal(input.focused, true);
  assert.match(notes.at(-1), /Review/);

  click();
  input.value = 'my typed edit';
  engine.onresult({ resultIndex: 0, results: [[{ transcript: 'Do not overwrite' }]] });
  engine.onend();
  assert.equal(input.value, 'my typed edit');

  click();
  engine.onerror({ error: 'not-allowed' });
  assert.match(notes.at(-1), /blocked/);
  assert.equal(attributes.get('aria-pressed'), 'false');
});

test('microphone recording fills the same question when native dictation is absent', async () => {
  let click;
  const notes = [];
  const attributes = new Map();
  const button = {
    hidden: true,
    setAttribute: (name, value) => attributes.set(name, value),
    addEventListener: (_type, handler) => { click = handler; },
  };
  const input = { value: '', maxLength: 300, focus() {} };
  const audio = Promise.withResolvers();
  const finished = Promise.withResolvers();
  const recording = {
    available: () => true,
    start: async () => ({ audio: audio.promise, stop() { audio.resolve('clip'); } }),
    transcribe: async clip => {
      assert.equal(clip, 'clip');
      return 'Who has the most ODI hundreds?';
    },
  };
  setupVoice({ button, input, recording, status: text => {
    notes.push(text);
    if (text.startsWith('Review')) finished.resolve();
  } });
  assert.equal(button.hidden, false);
  assert.deepEqual(notes, []);
  click();
  await Promise.resolve();
  assert.equal(attributes.get('aria-pressed'), 'true');
  click();
  await finished.promise;
  assert.equal(input.value, 'Who has the most ODI hundreds?');
  assert.equal(attributes.get('aria-pressed'), 'false');
});

test('a microphone denial still allows a recording to fill the question', async () => {
  const handlers = new Map();
  const notes = [];
  const button = {
    setAttribute() {},
    addEventListener: (type, handler) => handlers.set('voice-' + type, handler),
  };
  const uploadButton = {
    hidden: true,
    addEventListener: (type, handler) => handlers.set('upload-' + type, handler),
  };
  const clip = new Blob(['fixture'], { type: 'audio/wav' });
  const audioInput = {
    files: [clip],
    click() { this.opened = true; },
    addEventListener: (type, handler) => handlers.set('audio-' + type, handler),
  };
  const input = { value: '', maxLength: 300, focus() {} };
  setupVoice({
    button, input, uploadButton, audioInput, status: text => notes.push(text),
    recording: {
      available: () => true,
      async start() { throw new DOMException('Permission denied', 'NotAllowedError'); },
      async transcribe(file, { uploaded }) {
        assert.equal(file, clip);
        assert.equal(uploaded, true);
        return 'Most ODI hundreds?';
      },
    },
  });
  assert.equal(uploadButton.hidden, false);
  handlers.get('voice-click')();
  await Promise.resolve();
  assert.match(notes.at(-1), /Microphone access is blocked/);
  handlers.get('upload-click')();
  assert.equal(audioInput.opened, true);
  await handlers.get('audio-change')();
  assert.equal(input.value, 'Most ODI hundreds?');
});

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
