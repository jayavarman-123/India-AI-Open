import { setupAlerts, setupVoice } from './engagement.js';

const matchId = 'demo';
const matchApi = '/api/matches/' + matchId;
const $ = id => document.getElementById(id);
const state = {
  ball: null, balls: [], match: null, summary: null, connection: 'connecting',
  feedLoaded: false, chat: [], leaderboard: null, predictions: [], leaderboardVersion: 0,
};
const scoreCacheKey = 'krikbuzz-scorecard-v1';
const accountKey = 'krikbuzz-account-v1';
const outcomeNames = {
  W: 'Wicket', WD: 'Wide', NB: 'No-ball', 0: 'Dot ball',
  1: 'Single', 2: 'Two runs', 4: 'Four', 6: 'Six',
};
let session = readStorage(sessionStorage, accountKey);
let socket;
let reconnectTimer;
let reconnectDelay = 500;
let initialized = false;
let renderPending = false;
let snapshotTimeout;
let toastTimeout;
let predictionWorking = false;
let predictionFormKey = '';
let authMode = 'login';

function readStorage(storage, key) {
  try { return JSON.parse(storage.getItem(key)); } catch { return null; }
}

function writeStorage(storage, key, value) {
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // The live app also works when browser storage is unavailable.
  }
}

function element(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function notice(node, text, error = false) {
  node.textContent = text;
  node.hidden = !text;
  node.dataset.error = String(error);
}

function toast(message) {
  notice($('toast'), message);
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => notice($('toast'), ''), 4200);
}

async function api(path, { method = 'GET', body, auth = false } = {}) {
  const token = auth && session?.token;
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(path, { method, headers, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(8000) });
  const data = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    if (response.status === 401 && token && session?.token === token) {
      setSession(null);
      toast('Your session ended. Sign in again to continue.');
    }
    throw Object.assign(new Error(data.message ?? data.error?.message ??
      (typeof data.error === 'string' ? data.error : 'The request could not be completed. Try again.')),
    { status: response.status });
  }
  return data;
}

function errorText(error) {
  return error.status ? error.message : 'Could not reach the match server. Try again.';
}

function saveScorecard() {
  if (snapshotTimeout) return;
  snapshotTimeout = setTimeout(() => {
    snapshotTimeout = undefined;
    if (state.ball && initialized) {
      writeStorage(localStorage, scoreCacheKey, {
        ball: state.ball, balls: state.balls, summary: state.summary, match: state.match,
      });
    }
  }, 180);
}

function ballChip(ball) {
  const chip = element('span', ball.outcome === '0' ? '•' : ball.outcome, 'ball-chip');
  chip.dataset.outcome = ball.outcome;
  chip.setAttribute('aria-label', outcomeNames[ball.outcome] ?? 'Delivery');
  chip.title = outcomeNames[ball.outcome] ?? 'Delivery';
  return chip;
}

function showConnection(connection) {
  const texts = { connecting: 'Connecting', replay: 'Catching up', live: 'Live connection',
    reconnecting: 'Reconnecting', offline: 'Offline' };
  $('connection').dataset.state = connection;
  $('connection').querySelector('b').textContent = texts[connection];
  $('feed-tag').dataset.live = String(connection === 'live');
  $('feed-tag').lastChild.textContent = connection === 'live' ? ' Live feed'
    : state.ball ? ' Saved deliveries' : ' Waiting for feed';
  $('live-label').textContent = connection === 'live' ? 'Live scoreboard' : 'Scoreboard';
  const offline = $('offline-note');
  offline.hidden = connection !== 'offline' && connection !== 'reconnecting';
  if (!offline.hidden) {
    offline.textContent = state.ball
      ? 'Showing the last score received. New deliveries will replay when the connection returns.'
      : 'The match is temporarily unavailable. Reconnecting automatically.';
  }
}

function setConnection(connection) {
  if (state.connection === connection) return;
  state.connection = connection;
  showConnection(connection);
  renderPrediction();
}

function updateTeam(id, score, batting) {
  const team = $(id);
  team.dataset.batting = String(batting);
  team.querySelector('.score').textContent = score ? score.runs + '/' + score.wickets : '—';
  team.querySelector('.overs').textContent = score ? score.overs + ' overs' : 'Waiting to bat';
}

function renderHero() {
  const score = state.ball?.score;
  if (!score) {
    updateTeam('team-ind', null, false);
    updateTeam('team-aus', null, false);
    $('game-label').textContent = 'Demo match';
    $('run-rate').textContent = '—';
    $('match-note-label').textContent = 'Match status';
    $('match-note').textContent = 'Waiting for the first delivery';
    $('recent-balls').replaceChildren(element('li', '—', 'muted'));
    return;
  }
  updateTeam('team-ind', score.team === 'IND' ? score : score.firstInnings, score.team === 'IND');
  updateTeam('team-aus', score.team === 'AUS' ? score : null, score.team === 'AUS');
  $('game-label').textContent = 'Match ' + score.game + ' · Innings ' + (score.chasing ? 2 : 1);
  $('run-rate').textContent = score.legal ? score.runRate.toFixed(2) : '—';
  $('match-note-label').textContent = score.result ? 'Result' : score.chasing ? 'Chase' : 'Match status';
  $('match-note').textContent = score.result ??
    (score.chasing ? 'Australia need ' + (score.target - score.runs) + ' from ' +
      ((state.match?.maxOvers ?? 3) * 6 - score.legal) + ' balls'
      : state.ball.ended ? 'Australia need ' + (score.runs + 1) + ' to win' : 'India batting');
  const recent = state.balls.filter(ball => ball.innings === score.innings).slice(-6);
  $('recent-balls').replaceChildren(...recent.map(ball => {
    const entry = element('li');
    entry.append(ballChip(ball));
    return entry;
  }));
}

function renderFeed() {
  const entries = state.balls.toReversed().map(ball => {
    const row = element('li');
    const time = element('span', (ball.over - 1) + '.' + ball.ball + (ball.legal ? '' : '*'), 'timeline-time');
    time.setAttribute('aria-label', 'Over ' + ball.over + ', delivery ' + ball.ball + (ball.legal ? '' : ', extra'));
    const detail = element('div', undefined, 'timeline-content');
    const description = element('div');
    const title = element('span', (outcomeNames[ball.outcome] ?? 'Delivery') + ' · ' + ball.batter, 'timeline-outcome');
    if (ball.commentarySource === 'llm') title.append(element('span', 'AI', 'timeline-ai'));
    description.append(title, element('p', ball.commentary ?? 'Delivery recorded.', 'timeline-text'));
    detail.append(ballChip(ball), description);
    row.append(time, detail);
    return row;
  });
  if (!entries.length) {
    entries.push(element('li', state.feedLoaded ? 'New deliveries will appear here.' : 'Loading the latest deliveries…', 'empty'));
  }
  const timeline = $('timeline');
  const scroll = timeline.scrollTop;
  const height = timeline.scrollHeight;
  timeline.replaceChildren(...entries);
  if (scroll > 30) timeline.scrollTop = scroll + Math.max(0, timeline.scrollHeight - height);
}

function battingTable(score) {
  const caption = element('h3', (score.team === 'IND' ? 'India' : 'Australia') + ' · ' + score.runs + '/' + score.wickets + ' (' + score.overs + ' ov)');
  const entries = Object.entries(score.batters).filter(([, batter]) => batter.balls > 0);
  const wrap = element('div', undefined, 'table-wrap');
  if (entries.length) {
    const table = element('table');
    table.setAttribute('aria-label', (score.team === 'IND' ? 'India' : 'Australia') + ' batting');
    const head = table.createTHead().insertRow();
    for (const heading of ['Batter', 'Runs', 'Balls', 'Strike rate']) {
      const column = element('th', heading);
      column.scope = 'col';
      head.append(column);
    }
    const body = table.createTBody();
    for (const [name, stats] of entries) {
      const row = body.insertRow();
      const batter = element('th', name + (stats.out ? '' : ' *'));
      batter.scope = 'row';
      row.append(batter, element('td', stats.runs), element('td', stats.balls),
        element('td', (stats.runs * 100 / stats.balls).toFixed(1)));
    }
    wrap.append(table);
  }
  wrap.append(element('small', 'Extras: ' + score.extras + (entries.length ? ' · * Not out' : '')));
  return [caption, wrap];
}

function renderScorecard() {
  const score = state.ball?.score;
  $('scorecard-caption').textContent = score ? 'Match ' + score.game : 'Waiting for the first delivery';
  const innings = score ? [score.firstInnings, score].filter(Boolean) : [];
  $('scorecard').replaceChildren(...(innings.length ? innings.flatMap(battingTable)
    : [element('p', 'Batting figures will appear when play starts.', 'empty')]));
  $('summary').hidden = !state.summary;
  if (state.summary) {
    $('summary-title').textContent = (state.summary.source === 'llm' ? 'AI innings highlights' : 'Innings highlights') +
      ' · Match ' + Math.ceil(state.summary.innings / 2);
    $('summary-lines').replaceChildren(...state.summary.highlights.map(line => element('li', line)));
  }
}

function renderLeaderboard() {
  const board = $('board-content');
  if (!state.leaderboard?.length) {
    board.replaceChildren(element('p', state.leaderboard ? 'Rankings appear after fans score their first predictions.' : 'Loading rankings…', 'empty'));
    return;
  }
  const table = element('table');
  table.setAttribute('aria-label', 'Fan rankings');
  const head = table.createTHead().insertRow();
  for (const label of ['Rank · Fan', 'Correct', 'Points']) {
    const th = element('th', label);
    th.scope = 'col';
    head.append(th);
  }
  const body = table.createTBody();
  for (const rank of state.leaderboard) {
    const row = body.insertRow();
    const name = element('td', undefined, 'rank-name');
    name.append(element('span', '#' + rank.rank), element('b', rank.name));
    row.append(name, element('td', rank.correct + '/' + rank.scored), element('td', rank.points, 'rank-points'));
  }
  board.replaceChildren(table);
}

function updateMessages(messages) {
  const chat = $('chat-log');
  const wasAtEnd = chat.scrollHeight - chat.scrollTop - chat.clientHeight < 12;
  const previous = new Set(state.chat.map(message => message.id));
  const latest = new Map(state.chat.map(message => [message.id, message]));
  for (const message of messages) if (message?.id !== undefined) latest.set(message.id, message);
  state.chat = [...latest.values()].sort((a, b) => Number(a.id) - Number(b.id)).slice(-40);
  const chatItem = message => {
    const row = element('div', undefined, 'chat-item');
    const stamp = new Date(message.at);
    const time = element('time', Number.isNaN(Number(stamp)) ? '' : stamp.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    if (!Number.isNaN(Number(stamp))) time.dateTime = stamp.toISOString();
    row.dataset.chatId = message.id;
    row.append(element('strong', message.name), time, element('p', message.text));
    return row;
  };
  if (!state.chat.length) {
    chat.replaceChildren(element('p', 'No messages yet. Start the conversation.', 'empty'));
  } else if (previous.size && state.chat.every(message => !previous.has(message.id) || chat.querySelector('[data-chat-id="' + CSS.escape(String(message.id)) + '"]'))) {
    const retained = new Set(state.chat.map(message => String(message.id)));
    for (const row of chat.children) {
      if (!retained.has(row.dataset.chatId)) row.remove();
    }
    for (const message of state.chat) {
      if (!previous.has(message.id)) {
        const next = [...chat.children].find(row => Number(row.dataset.chatId) > Number(message.id));
        chat.insertBefore(chatItem(message), next ?? null);
      }
    }
  } else {
    chat.replaceChildren(...state.chat.map(chatItem));
  }
  if (wasAtEnd) chat.scrollTop = chat.scrollHeight;
}

function windowForBall() {
  const last = state.ball;
  if (!last) return state.match?.predictionWindow;
  if (last.ended) return { innings: last.innings + 1, over: 1 };
  if (last.overComplete || last.over < (state.match?.maxOvers ?? 3)) return { innings: last.innings, over: last.over + 1 };
  return { innings: last.innings + 1, over: 1 };
}

function renderPrediction() {
  const window = windowForBall();
  const key = window ? window.innings + '/' + window.over : '';
  const form = $('prediction-form');
  const badge = $('prediction-badge');
  const button = $('prediction-submit');
  const saved = state.predictions.find(prediction => prediction.innings === window?.innings && prediction.over === window?.over);
  const online = state.connection === 'live';
  if (key !== predictionFormKey) {
    form.reset();
    predictionFormKey = key;
    notice($('prediction-feedback'), '');
  }
  const last = state.predictions.find(prediction => prediction.points !== null && prediction.points !== undefined);
  $('prediction-rule').textContent = last
    ? 'Last scored prediction: +' + last.points + ' pts · 10 exact, 3 adjacent'
    : '10 pts exact · 3 pts adjacent bucket';
  $('prediction-window').textContent = window
    ? 'Match ' + Math.ceil(window.innings / 2) + ' · ' + (window.innings % 2 ? 'IND' : 'AUS') + ' over ' + window.over
    : 'Waiting for the next over';
  $('prediction-choices').disabled = !window || !online || Boolean(saved) || predictionWorking;
  if (saved) {
    const choice = [...form.elements.bucket].find(option => option.value === saved.bucket);
    if (choice) choice.checked = true;
  }
  badge.hidden = !window || !online;
  badge.textContent = saved ? 'Entered' : 'Open';
  badge.dataset.state = saved ? 'saved' : 'open';
  button.disabled = predictionWorking || !window || !online || Boolean(saved);
  button.textContent = predictionWorking ? 'Submitting…' : saved ? 'Prediction submitted'
    : session ? 'Submit prediction' : 'Sign in to predict';
}

function renderMatch() {
  renderPending = false;
  renderHero();
  renderFeed();
  renderScorecard();
  renderPrediction();
}

function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(renderMatch);
}

function setSession(next) {
  session = next;
  state.predictions = [];
  writeStorage(sessionStorage, accountKey, next);
  $('account-button').textContent = session ? 'Sign out · ' + session.user.name : 'Sign in ↗';
  $('admin-simulate').hidden = session?.user.role !== 'admin';
  $('chat-text').placeholder = session ? 'Write a message…' : 'Sign in to post a message';
  if (session) void refreshPredictions();
  renderPrediction();
}

async function refreshPredictions() {
  const token = session?.token;
  if (!token) return;
  try {
    const result = await api(matchApi + '/predictions', { auth: true });
    if (session?.token === token) {
      state.predictions = result.predictions.toSorted((a, b) => b.innings - a.innings || b.over - a.over);
      renderPrediction();
    }
  } catch (error) {
    if (error.status !== 401) notice($('prediction-feedback'), errorText(error), true);
  }
}

async function refreshSidePanels() {
  const version = state.leaderboardVersion;
  await Promise.allSettled([
    api(matchApi + '/chat').then(result => updateMessages(result.messages)).catch(() => {
      if (!state.chat.length) $('chat-log').replaceChildren(element('p', 'Chat will load when the connection returns.', 'empty'));
    }),
    api(matchApi + '/leaderboard').then(result => {
      if (version === state.leaderboardVersion) {
        state.leaderboard = result.leaderboard;
        renderLeaderboard();
      }
    }).catch(() => {
      if (!state.leaderboard) $('board-content').replaceChildren(element('p', 'Rankings will load when the connection returns.', 'empty'));
    }),
    refreshPredictions(),
  ]);
}

function mergeCommentary(balls) {
  const bySeq = new Map(balls.map(ball => [ball.seq, ball]));
  state.balls = state.balls.map(ball => {
    const updated = bySeq.get(ball.seq);
    return updated?.commentarySource === 'llm' || ball.commentarySource !== 'llm' ? updated ?? ball : ball;
  });
  const freshest = state.balls.at(-1);
  if (freshest?.seq === state.ball?.seq) state.ball = freshest;
}

function updateSummary(next) {
  if (!next || next.innings < (state.summary?.innings ?? 0)) return;
  if (next.innings === state.summary?.innings && state.summary.source === 'llm') return;
  state.summary = next;
  requestRender();
  saveScorecard();
}

function handleMessage(message, activeSocket) {
  switch (message.type) {
    case 'ball':
      if (message.seq <= (state.ball?.seq ?? 0)) return;
      if (message.seq !== (state.ball?.seq ?? 0) + 1) {
        activeSocket.close(4000, 'Sequence gap');
        return;
      }
      state.ball = message;
      state.balls = [...state.balls.slice(-39), message];
      state.feedLoaded = true;
      requestRender();
      saveScorecard();
      break;
    case 'commentary':
      mergeCommentary(state.balls.filter(ball => ball.seq === message.seq)
        .map(ball => ({ ...ball, commentary: message.commentary, commentarySource: message.commentarySource })));
      requestRender();
      saveScorecard();
      break;
    case 'chat':
      updateMessages([message.message]);
      break;
    case 'leaderboard':
      state.leaderboardVersion++;
      state.leaderboard = message.leaderboard;
      renderLeaderboard();
      void refreshPredictions();
      break;
    case 'summary':
      updateSummary(message.summary);
      break;
    case 'ready':
      if (message.seq !== (state.ball?.seq ?? 0)) {
        activeSocket.close(4000, 'Incomplete replay');
        return;
      }
      reconnectDelay = 500;
      setConnection('live');
      void refreshSidePanels();
      void api('/api/matches').then(({ matches }) => {
        updateSummary(matches.find(item => item.id === matchId)?.latestSummary);
      }).catch(() => {});
      void api(matchApi + '/balls?limit=24').then(({ balls }) => {
        mergeCommentary(balls);
        requestRender();
        saveScorecard();
      }).catch(() => {});
      break;
  }
}

function scheduleReconnect(delay = reconnectDelay) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    if (initialized) connect();
    else void bootstrap();
  }, delay);
  reconnectDelay = Math.min(reconnectDelay * 2, 10000);
}

function connect() {
  if (socket && socket.readyState < WebSocket.CLOSING) return;
  if (!navigator.onLine) {
    setConnection('offline');
    return;
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const url = new URL('/ws', protocol + '//' + location.host);
  url.search = new URLSearchParams({ matchId, since: String(state.ball?.seq ?? 0) });
  const activeSocket = new WebSocket(url);
  socket = activeSocket;
  const watchdog = setTimeout(() => activeSocket.close(4000, 'Connection timed out'), 16000);
  activeSocket.addEventListener('open', () => setConnection('replay'));
  activeSocket.addEventListener('message', event => {
    if (socket !== activeSocket) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'ready') clearTimeout(watchdog);
    handleMessage(message, activeSocket);
  });
  activeSocket.addEventListener('close', () => {
    clearTimeout(watchdog);
    if (socket !== activeSocket) return;
    socket = undefined;
    setConnection(navigator.onLine ? 'reconnecting' : 'offline');
    if (navigator.onLine) scheduleReconnect();
  });
}

async function bootstrap() {
  if (!navigator.onLine) {
    setConnection('offline');
    return;
  }
  try {
    const [matchResult, history] = await Promise.all([api('/api/matches'), api(matchApi + '/balls?limit=24')]);
    const match = matchResult.matches.find(item => item.id === matchId);
    if (!match) throw new Error('The demo match is unavailable.');
    state.match = match;
    state.summary = match.latestSummary ?? null;
    state.balls = history.balls;
    const snapshot = match.latestBall;
    if (snapshot && snapshot.seq > (state.balls.at(-1)?.seq ?? 0)) state.balls.push(snapshot);
    state.ball = state.balls.at(-1) ?? null;
    state.feedLoaded = true;
    initialized = true;
    requestRender();
    showConnection(state.connection);
    saveScorecard();
    connect();
  } catch {
    setConnection(navigator.onLine ? 'reconnecting' : 'offline');
    if (navigator.onLine) scheduleReconnect();
  }
}

function configureAuth(mode) {
  authMode = mode;
  const signup = mode === 'signup';
  const title = signup ? 'Create your account' : 'Sign in';
  const form = $('auth-form');
  $('auth-title').textContent = title;
  $('auth-submit').textContent = title;
  $('auth-mode-prompt').textContent = signup ? 'Already have an account?' : 'New to Krikbuzz Live?';
  $('auth-toggle').textContent = signup ? 'Sign in' : 'Create an account';
  $('auth-name-label').hidden = !signup;
  form.elements.name.required = signup;
  form.elements.password.autocomplete = signup ? 'new-password' : 'current-password';
  form.elements.password.minLength = signup ? 10 : 0;
  notice($('auth-feedback'), '');
}

function signIn() {
  configureAuth('login');
  $('auth-dialog').showModal();
  $('auth-form').elements.email.focus();
}

$('account-button').addEventListener('click', async () => {
  if (!session) {
    signIn();
    return;
  }
  try { await api('/api/auth/logout', { method: 'POST', auth: true }); }
  catch (error) { if (error.status !== 401) toast('Signed out on this device. Server sign-out could not be confirmed.'); }
  finally { setSession(null); }
});
$('auth-close').addEventListener('click', () => $('auth-dialog').close());
$('auth-toggle').addEventListener('click', () => {
  configureAuth(authMode === 'login' ? 'signup' : 'login');
  (authMode === 'signup' ? $('auth-form').elements.name : $('auth-form').elements.email).focus();
});
$('auth-dialog').addEventListener('close', () => $('auth-form').reset());
$('auth-form').addEventListener('submit', async event => {
  event.preventDefault();
  const mode = authMode;
  const form = event.currentTarget;
  const fields = Object.fromEntries(new FormData(form));
  const body = { email: fields.email.trim(), password: fields.password };
  if (mode === 'signup') body.name = fields.name.trim();
  $('auth-submit').disabled = true;
  $('auth-toggle').disabled = true;
  notice($('auth-feedback'), 'Connecting…');
  try {
    const result = await api('/api/auth/' + mode, { method: 'POST', body });
    setSession(result);
    $('auth-dialog').close();
    toast('You’re signed in, ' + result.user.name + '.');
  } catch (error) {
    notice($('auth-feedback'), errorText(error), true);
  } finally {
    $('auth-submit').disabled = false;
    $('auth-toggle').disabled = false;
  }
});

$('prediction-submit').addEventListener('click', event => {
  if (session) return;
  event.preventDefault();
  signIn();
});
$('prediction-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!session) return signIn();
  const window = windowForBall();
  const bucket = new FormData(event.currentTarget).get('bucket');
  if (!window || !bucket || predictionWorking) return;
  predictionWorking = true;
  notice($('prediction-feedback'), '');
  renderPrediction();
  try {
    await api(matchApi + '/predictions', { method: 'POST', auth: true, body: { ...window, bucket } });
    state.predictions = [{ ...window, bucket, points: null },
      ...state.predictions.filter(prediction => prediction.innings !== window.innings || prediction.over !== window.over)];
    notice($('prediction-feedback'), 'Prediction saved for over ' + window.over + '.');
  } catch (error) {
    notice($('prediction-feedback'), errorText(error), true);
    if (error.status === 409) void refreshPredictions();
  } finally {
    predictionWorking = false;
    renderPrediction();
  }
});

$('ask-form').addEventListener('submit', async event => {
  event.preventDefault();
  const question = $('question').value.trim();
  if (!question) return $('question').focus();
  const button = event.currentTarget.querySelector('button[type=submit]');
  if (button.disabled) return;
  button.disabled = true;
  notice($('voice-status'), '');
  for (const chip of document.querySelectorAll('[data-question]')) chip.disabled = true;
  notice($('answer'), 'Checking the recorded match data…');
  try {
    const data = await api(matchApi + '/ask', { method: 'POST', body: { question } });
    notice($('answer'), data.answer);
  } catch (error) {
    notice($('answer'), errorText(error), true);
  } finally {
    button.disabled = false;
    for (const chip of document.querySelectorAll('[data-question]')) chip.disabled = false;
  }
});
for (const chip of document.querySelectorAll('[data-question]')) {
  chip.addEventListener('click', () => {
    $('question').value = chip.dataset.question;
    $('ask-form').requestSubmit();
  });
}

$('chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!session) return signIn();
  const input = $('chat-text');
  const text = input.value.trim();
  if (!text) return input.focus();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  notice($('chat-feedback'), 'Sending…');
  try {
    const result = await api(matchApi + '/chat', { method: 'POST', auth: true, body: { text } });
    if (input.value.trim() === text) input.value = '';
    notice($('chat-feedback'), '');
    if (result.message) updateMessages([result.message]);
  } catch (error) {
    notice($('chat-feedback'), errorText(error), true);
  } finally {
    button.disabled = false;
  }
});

$('admin-simulate').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api(matchApi + '/simulate', { method: 'POST', auth: true, body: {} });
    toast('Delivery simulated.');
  } catch (error) {
    toast(errorText(error));
  } finally {
    button.disabled = false;
  }
});

const tabs = [$('feed-tab'), $('score-tab')];
function selectTab(next, focus) {
  tabs.forEach((tab, index) => {
    const current = next === index;
    tab.setAttribute('aria-selected', String(current));
    tab.tabIndex = current ? 0 : -1;
    $(tab.getAttribute('aria-controls')).hidden = !current;
    if (current && focus) tab.focus();
  });
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectTab(index, false));
  tab.addEventListener('keydown', event => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + 1) % tabs.length;
    selectTab(next, true);
  });
});

const saved = readStorage(localStorage, scoreCacheKey);
if (saved?.ball && Array.isArray(saved.balls)) {
  Object.assign(state, saved, { feedLoaded: true });
  renderMatch();
}
setSession(session?.token && session.user ? session : null);
window.addEventListener('online', () => {
  clearTimeout(reconnectTimer);
  if (initialized) connect();
  else void bootstrap();
});
window.addEventListener('offline', () => {
  clearTimeout(reconnectTimer);
  socket?.close();
  setConnection('offline');
});
setupVoice({
  button: $('voice-question'), input: $('question'),
  status: (message, error) => notice($('voice-status'), message, error),
  Recognition: window.SpeechRecognition ?? window.webkitSpeechRecognition,
});
const worker = 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('/service-worker.js').then(() => navigator.serviceWorker.ready).catch(() => null)
  : null;
setupAlerts({
  button: $('wicket-toggle'), status: (message, error) => notice($('wicket-status'), message, error),
  worker, api: options => api(matchApi + '/push', options), signedIn: () => Boolean(session), signIn,
});
void bootstrap();
