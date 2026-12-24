import assert from 'node:assert/strict';
import test from 'node:test';
import { setupVoice } from '../public/engagement.js';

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
