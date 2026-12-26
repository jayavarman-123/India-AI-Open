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
    <div class="record-source-actions">
      <a class="button button-quiet" data-record-source hidden>Record source ↗</a>
      <button type="button" class="button button-quiet" data-source-check hidden>Check with ICC</button>
      <a class="button button-quiet" data-publisher-source hidden>ICC publication ↗</a>
    </div>
    <div class="record-source-status" role="status" data-source-status hidden></div>
    <div class="ask-citations" data-citations hidden></div>
  </div>`;
  document.body.append(dialog);

  const answer = dialog.querySelector('p');
  const source = dialog.querySelector('[data-record-source]');
  const check = dialog.querySelector('[data-source-check]');
  const publisher = dialog.querySelector('[data-publisher-source]');
  const sourceStatus = dialog.querySelector('[data-source-status]');
  const citations = dialog.querySelector('[data-citations]');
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
  let currentQuestion;
  let returnFocus;
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    request?.abort();
    returnFocus?.focus();
  });

  function showCitations(data) {
    if (!Array.isArray(data.citations)) return;
    const allowed = new Set(['en.wikipedia.org', 'www.icc-cricket.com', 'www.lords.org']);
    const links = [];
    for (const item of data.citations.slice(0, 3)) {
      if (typeof item?.name !== 'string' || typeof item.url !== 'string') continue;
      const url = URL.parse(item.url, location.origin);
      if (!url || url.username || url.password) continue;
      const local = url.origin === location.origin && url.pathname === '/cricket';
      if (!local && (url.protocol !== 'https:' || !allowed.has(url.hostname))) continue;
      const link = document.createElement('a');
      link.href = url.href;
      link.textContent = item.name;
      links.push(link);
      if (item.license === 'https://creativecommons.org/licenses/by-sa/4.0/') {
        const license = document.createElement('a');
        license.href = item.license;
        license.textContent = 'CC BY-SA 4.0';
        links.push(license);
      }
    }
    if (!links.length) return;
    const label = document.createElement('span');
    label.textContent = data.excerpt ? 'Excerpt from' : 'Sources';
    citations.replaceChildren(label, ...links);
    citations.hidden = false;
  }

  async function fetchAnswer(question, controller, checkSource = false) {
    const response = await fetch(question.path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: question.text, ...(checkSource ? { checkSource: true } : {}) }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
    });
    return { response, data: await response.json() };
  }

  check.addEventListener('click', async () => {
    const controller = new AbortController();
    request = controller;
    check.disabled = true;
    publisher.hidden = true;
    sourceStatus.hidden = false;
    sourceStatus.textContent = 'Checking the ICC publication…';
    try {
      const { data } = await fetchAnswer(currentQuestion, controller, true);
      if (controller.signal.aborted || !dialog.open) return;
      const result = data.publisherCheck;
      const url = result?.source && URL.canParse(result.source) ? new URL(result.source) : null;
      if (url?.protocol === 'https:' && url.hostname === 'www.icc-cricket.com' && result.status !== 'unavailable') {
        publisher.href = url.href;
        publisher.hidden = false;
      }
      sourceStatus.textContent = result?.status === 'confirmed' ? 'The ICC publication confirms this figure.'
        : result?.status === 'different' ? 'The ICC publication lists a different figure. Open both sources to compare.'
          : 'The ICC figure could not be checked. The record table is still available.';
    } catch {
      if (!controller.signal.aborted) sourceStatus.textContent = 'The ICC source is temporarily unavailable.';
    } finally {
      if (request === controller) check.disabled = false;
    }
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
    currentQuestion = { text: question, path: endpoint() };
    returnFocus = section.contains(document.activeElement) ? document.activeElement : arrow;
    answer.textContent = '';
    source.hidden = true;
    publisher.hidden = true;
    check.hidden = true;
    check.disabled = false;
    sourceStatus.hidden = true;
    citations.hidden = true;
    answer.classList.remove('ask-answer-detail');
    dialog.showModal();
    close.focus();
    answer.textContent = 'Checking cricket data…';
    try {
      const { response, data } = await fetchAnswer(currentQuestion, controller);
      if (controller.signal.aborted || !dialog.open) return;
      answer.textContent = response.ok ? data.answer : data.error ?? 'The answer is temporarily unavailable.';
      answer.classList.toggle('ask-answer-detail', answer.textContent.length > 160 || answer.textContent.includes('\n'));
      if (response.ok) showCitations(data);
      check.hidden = !(response.ok && data.publisherCheckAvailable === true);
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
