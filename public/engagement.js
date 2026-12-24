export function setupVoice({ button, input, status, Recognition }) {
  if (!Recognition) return;
  button.hidden = false;
  let recognition;
  let stopTimer;

  button.addEventListener('click', () => {
    if (recognition) {
      recognition.stop();
      return;
    }
    const initialText = input.value;
    const current = new Recognition();
    recognition = current;
    current.lang = 'en-IN';
    current.interimResults = false;
    current.maxAlternatives = 1;
    let completed = false;
    const finish = () => {
      if (recognition !== current) return;
      clearTimeout(stopTimer);
      recognition = null;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', 'Dictate question');
    };
    current.onresult = event => {
      if (recognition !== current) return;
      const text = event.results[event.resultIndex]?.[0]?.transcript?.trim();
      if (!text) return;
      completed = true;
      if (input.value !== initialText) {
        status('The question changed while listening. Dictate again to replace it.');
        return;
      }
      input.value = text.slice(0, input.maxLength);
      input.focus();
      status('Review the dictated question, then send it.');
    };
    current.onerror = event => {
      if (recognition !== current) return;
      completed = true;
      status(event.error === 'not-allowed' || event.error === 'service-not-allowed'
        ? 'Microphone access is blocked. You can still type your question.'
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
      button.setAttribute('aria-pressed', 'true');
      button.setAttribute('aria-label', 'Stop listening');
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
