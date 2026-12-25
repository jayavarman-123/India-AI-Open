import { setupVoice } from './engagement.js';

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
  </div>`;
  document.body.append(dialog);

  const answer = dialog.querySelector('p');
  const close = dialog.querySelector('button');
  const voice = section.querySelector('#voice-status');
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
