import { setupVoice } from './engagement.js';
import { browserRecording } from './voice-recording.js';

export function setupAsk(endpoint) {
  const form = document.getElementById('ask-form');
  const section = document.getElementById('ask-match');
  const input = form.elements.question;
  const arrow = form.querySelector('button[type="submit"]');
  const dialog = document.createElement('dialog');
  dialog.className = 'ask-dialog';
  dialog.setAttribute('aria-label', 'Ask the Match answer');
  dialog.innerHTML = `<div class="ask-dialog-content">
    <button type="button" class="button button-quiet" aria-label="Close answer">Close</button>
    <p role="status" aria-atomic="true"></p>
    <a class="button button-quiet" data-record-source hidden>Record source ↗</a>
  </div>`;
  document.body.append(dialog);

  const answer = dialog.querySelector('p');
  const source = dialog.querySelector('[data-record-source]');
  const close = dialog.querySelector('button');
  const voice = section.querySelector('#voice-status');
  const uploadButton = document.createElement('button');
  uploadButton.type = 'button';
  uploadButton.className = 'text-button voice-upload';
  uploadButton.textContent = 'Use audio file';
  uploadButton.hidden = true;
  const audioInput = document.createElement('input');
  audioInput.type = 'file';
  audioInput.accept = 'audio/*';
  audioInput.hidden = true;
  voice.after(uploadButton, audioInput);
  let request;
  let returnFocus;
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    request?.abort();
    returnFocus?.focus();
  });

  setupVoice({
    button: section.querySelector('#voice-question'), input,
    status: (message, error) => {
      voice.textContent = message;
      voice.hidden = !message;
      voice.dataset.error = String(Boolean(error));
    },
    Recognition: window.SpeechRecognition ?? window.webkitSpeechRecognition,
    recording: browserRecording(),
    uploadButton, audioInput,
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question) return input.focus();
    if (dialog.open) return;
    request?.abort();
    const controller = new AbortController();
    request = controller;
    returnFocus = section.contains(document.activeElement) ? document.activeElement : arrow;
    answer.textContent = '';
    source.hidden = true;
    dialog.showModal();
    close.focus();
    answer.textContent = 'Checking cricket data…';
    try {
      const response = await fetch(endpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
      });
      const data = await response.json();
      if (controller.signal.aborted || !dialog.open) return;
      answer.textContent = response.ok ? data.answer : data.error ?? 'The answer is temporarily unavailable.';
      const recordSource = data.source && URL.canParse(data.source) ? new URL(data.source) : null;
      if (response.ok && recordSource?.protocol === 'https:' && recordSource.hostname === 'en.wikipedia.org') {
        source.href = recordSource.href;
        source.hidden = false;
      }
    } catch {
      if (!controller.signal.aborted && dialog.open) answer.textContent = 'The answer is temporarily unavailable. Try asking again.';
    }
  });

  for (const chip of section.querySelectorAll('[data-question]')) {
    chip.addEventListener('click', () => {
      input.value = chip.dataset.question;
      form.requestSubmit();
    });
  }
}
