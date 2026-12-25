export function setupVoice({ button, input, status, Recognition, recording, uploadButton, audioInput }) {
  button.hidden = false;
  let recognition;
  let stopTimer;
  let activeRecording;
  let opening;
  let recordingBusy = false;

  function pressed(active) {
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', active ? 'Stop listening' : 'Dictate question');
  }

  function apply(text, initialText) {
    if (input.value !== initialText) {
      status('The question changed while listening. Dictate again to replace it.');
      return;
    }
    input.value = text.slice(0, input.maxLength);
    input.focus();
    status('Review the dictated question, then send it.');
  }

  function enableUpload(enabled) {
    if (uploadButton) uploadButton.disabled = !enabled;
  }

  async function transcribe(audio, initialText, uploaded = false) {
    button.disabled = true;
    pressed(false);
    status('Transcribing your question…');
    apply(await recording.transcribe(audio, { uploaded }), initialText);
  }

  function microphoneError(error) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') return 'Microphone access is blocked. Allow it in your browser or use an audio file.';
    if (error.name === 'NotFoundError') return 'No microphone was found. Connect one or use an audio file.';
    if (error.name === 'NotReadableError') return 'The microphone could not be opened. Close other apps using it or use an audio file.';
    if (error.name === 'TimeoutError') return 'The microphone did not start in time. Try again or use an audio file.';
    return error.message || 'Voice input is unavailable. You can still type your question.';
  }

  async function record(initialText) {
    const request = new AbortController();
    opening = request;
    recordingBusy = true;
    enableUpload(false);
    button.setAttribute('aria-label', 'Cancel microphone request');
    status('Opening your microphone…');
    try {
      if (!recording.available() && !await recording.ready?.()) throw new Error('The transcription service is unavailable. Try again or type your question.');
      request.signal.throwIfAborted();
      activeRecording = await recording.start(AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]));
      opening = null;
      pressed(true);
      status('Listening… Tap Voice again to finish.');
      stopTimer = setTimeout(() => activeRecording?.stop(), 9500);
      const audio = await activeRecording.audio;
      clearTimeout(stopTimer);
      activeRecording = null;
      await transcribe(audio, initialText);
    } catch (error) {
      status(request.signal.aborted ? 'Microphone request cancelled.' : microphoneError(error), !request.signal.aborted);
    } finally {
      clearTimeout(stopTimer);
      activeRecording?.stop();
      activeRecording = null;
      opening = null;
      recordingBusy = false;
      button.disabled = false;
      enableUpload(true);
      pressed(false);
    }
  }

  if (uploadButton && audioInput && recording) {
    const reveal = async () => { uploadButton.hidden = !(recording.available() || await recording.ready?.()); };
    void reveal();
    globalThis.addEventListener?.('online', reveal);
    uploadButton.addEventListener('click', () => audioInput.click());
    audioInput.addEventListener('change', async () => {
      const file = audioInput.files[0];
      audioInput.value = '';
      if (!file || recordingBusy || recognition) return;
      recordingBusy = true;
      enableUpload(false);
      try { await transcribe(file, input.value, true); }
      catch (error) { status(error.message || 'The audio file could not be transcribed.', true); }
      finally {
        recordingBusy = false;
        button.disabled = false;
        enableUpload(true);
      }
    });
  }

  button.addEventListener('click', () => {
    if (activeRecording) return activeRecording.stop();
    if (opening) {
      opening.abort();
      status('Microphone request cancelled.');
      return;
    }
    if (recordingBusy) return;
    if (recognition) {
      recognition.stop();
      return;
    }
    const initialText = input.value;
    if (recording && recording.canCapture !== false && (recording.available() || !Recognition)) return void record(initialText);
    if (!Recognition) {
      if (recording && uploadButton && !uploadButton.hidden) {
        status('This browser cannot start the microphone. Use an audio file or type your question.', true);
        uploadButton.focus();
      } else {
        status('Voice input is unavailable in this browser. You can still type your question.', true);
      }
      return;
    }
    let current;
    try { current = new Recognition(); }
    catch { return status('Voice input could not start. You can still type your question.', true); }
    recognition = current;
    current.lang = 'en-IN';
    current.interimResults = false;
    current.maxAlternatives = 1;
    let completed = false;
    const finish = () => {
      if (recognition !== current) return;
      clearTimeout(stopTimer);
      recognition = null;
      pressed(false);
      enableUpload(true);
    };
    current.onresult = event => {
      if (recognition !== current) return;
      const text = event.results[event.resultIndex]?.[0]?.transcript?.trim();
      if (!text) return;
      completed = true;
      apply(text, initialText);
    };
    current.onerror = event => {
      if (recognition !== current) return;
      completed = true;
      status(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'Microphone access is blocked. Use an audio file if available, or type your question.'
        : 'Voice input was unavailable. Try again or type your question.', true);
      finish();
    };
    current.onend = () => {
      if (recognition !== current) return;
      if (!completed) status('No speech was detected. Try again or type your question.');
      finish();
    };
    try {
      current.start();
      enableUpload(false);
      pressed(true);
      status('Listening…');
      stopTimer = setTimeout(() => current.stop(), 15_000);
    } catch {
      finish();
      status('Voice input could not start. You can still type your question.', true);
    }
  });
}

export function setupAlerts({ button, status, worker, api, signedIn, signIn }) {
  if (!worker || !('PushManager' in window) || !('Notification' in window)) return;
  let registration;
  let publicKey;
  let subscription;

  function render() {
    button.hidden = !subscription && !publicKey;
    button.textContent = subscription ? 'Turn off wicket alerts' : 'Enable wicket alerts';
    button.setAttribute('aria-pressed', String(Boolean(subscription)));
  }

  async function prepare() {
    if (button.disabled) return;
    try {
      const active = await worker;
      if (!active) return;
      const [existing, settings] = await Promise.all([
        active.pushManager.getSubscription(), api().catch(() => ({ publicKey: null })),
      ]);
      if (button.disabled) return;
      registration = active;
      subscription = existing;
      publicKey = settings.publicKey;
      render();
    } catch {
      // Scorecard and commentary remain usable if the browser's push API is unavailable.
    }
  }

  button.addEventListener('click', async () => {
    if (button.disabled) return;
    if (!subscription && !signedIn()) {
      status('Sign in to enable wicket alerts on this device.');
      signIn();
      return;
    }
    button.disabled = true;
    let created;
    try {
      if (subscription) {
        const unregister = api({ method: 'DELETE', body: subscription.toJSON() }).catch(() => {});
        if (!await subscription.unsubscribe() && await registration.pushManager.getSubscription()) {
          throw new Error('Browser subscription is still active');
        }
        subscription = null;
        status('Wicket alerts are off on this device.');
        await unregister;
      } else if (publicKey && Notification.permission !== 'denied') {
        created = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')),
            character => character.charCodeAt(0)),
        });
        await api({ method: 'POST', body: created.toJSON(), auth: true });
        subscription = created;
        status('Wicket alerts are on for this device.');
      } else {
        status('Allow notifications in your browser settings to receive wicket alerts.', true);
      }
    } catch (error) {
      if (created && subscription !== created) await created.unsubscribe().catch(() => {});
      const denied = Notification.permission === 'denied';
      status(denied ? 'Notifications are blocked in your browser settings.'
        : error.status ? error.message : 'Could not update wicket alerts. Try again.', true);
    } finally {
      button.disabled = false;
      render();
    }
  });

  window.addEventListener('online', prepare);
  void prepare();
}
