import { setupAlerts } from './engagement.js';
import { setupAsk } from './ask.js';
import { setupMatchTabs, showOvers, squadView } from './match-details.js';
import { demoBowling, demoOverBall, demoOvers } from './over-data.js';
import { currentAccount } from './browser-account.js';

const matchId = 'demo';
const matchApi = '/api/matches/' + matchId;
const $ = id => document.getElementById(id);
const state = {
  ball: null, balls: [], match: null, connection: 'connecting',
  feedLoaded: false, chat: [], leaderboard: null, predictions: [], leaderboardVersion: 0,
  overGame: 0, overBalls: [], overLoaded: false,
};
const scoreCacheKey = 'krikbuzz-scorecard-v1';
const outcomeNames = {
  W: 'Wicket', WD: 'Wide', NB: 'No-ball', 0: 'Dot ball',
  1: 'Single', 2: 'Two runs', 4: 'Four', 6: 'Six',
};
let session;
let accountRequest;
let socket;
let reconnectTimer;
let reconnectDelay = 500;
let initialized = false;
let renderPending = false;
let snapshotTimeout;
let toastTimeout;
let predictionWorking = false;
let predictionFormKey = '';
let oversFetching = false;
let displayedSquads;
let displayedOvers;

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
  const activeAccount = session;
  const headers = { Accept: 'application/json' };
  if (body) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, { method, headers, body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(8000) });
  const data = response.status === 204 ? {} : await response.json();
  if (!response.ok) {
    if (response.status === 401 && auth && activeAccount && session === activeAccount) {
      setSession(null);
      toast('Your session ended. Sign in again to continue.');
    }
    if (response.status === 403 && data.code === 'email_verification_required' && auth && session === activeAccount) {
      setSession(null);
      toast('Verify your email to use predictions, chat and alerts.');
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
        ball: state.ball, balls: state.balls, match: state.match,
        overGame: state.overGame, overBalls: state.overBalls, overLoaded: state.overLoaded,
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
    const matchup = ball.bowler ? ball.bowler + ' to ' + ball.batter : ball.batter;
    const title = element('span', (outcomeNames[ball.outcome] ?? 'Delivery') + ' · ' + matchup, 'timeline-outcome');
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

function bowlingTable(score) {
  const team = score.team === 'IND' ? 'Australia' : 'India';
  const deliveries = state.overGame === score.game ? state.overBalls : [];
  const figures = demoBowling(deliveries, score.innings);
  const caption = element('h3', team + ' bowling');
  if (!figures.length) {
    return [caption, element('p', oversFetching ? 'Loading bowling figures…' : 'No bowling figures available yet.', 'empty')];
  }
  const wrap = element('div', undefined, 'table-wrap');
  const table = element('table');
  table.setAttribute('aria-label', team + ' bowling');
  const head = table.createTHead().insertRow();
  for (const heading of ['Bowler', 'Overs', 'Runs', 'Wickets']) {
    const column = element('th', heading);
    column.scope = 'col';
    head.append(column);
  }
  const body = table.createTBody();
  for (const stats of figures) {
    const bowler = element('th', stats.name);
    bowler.scope = 'row';
    body.insertRow().append(bowler, element('td', stats.overs), element('td', stats.runs), element('td', stats.wickets));
  }
  wrap.append(table);
  if (figures.reduce((total, row) => total + row.legal, 0) < score.legal ||
      figures.reduce((total, row) => total + row.runs, 0) < score.runs) {
    wrap.append(element('small', 'Figures cover deliveries with recorded bowler data.'));
  }
  return [caption, wrap];
}

function renderScorecard() {
  const score = state.ball?.score;
  $('scorecard-caption').textContent = score ? 'Match ' + score.game : 'Waiting for the first delivery';
  const innings = score ? [score.firstInnings, score].filter(Boolean) : [];
  $('scorecard').replaceChildren(...(innings.length
    ? innings.flatMap(row => [...battingTable(row), ...bowlingTable(row)])
    : [element('p', 'Batting and bowling figures will appear when play starts.', 'empty')]));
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
  const bowlingTeam = window && (window.innings % 2 ? 'AUS' : 'IND');
  const bowler = state.match?.teams.find(team => team.code === bowlingTeam)?.bowlers?.[window.over - 1];
  $('prediction-bowler').hidden = !bowler;
  $('prediction-bowler').textContent = bowler ? 'Scheduled bowler · ' + bowler : '';
  $('prediction-choices').disabled = !window || !online || Boolean(saved) || predictionWorking;
  if (saved) {
    const choice = [...form.elements.bucket].find(option => option.value === saved.bucket);
    if (choice) choice.checked = true;
  }
  badge.hidden = !window || !online;
  badge.textContent = saved ? 'Entered' : 'Open';
  badge.dataset.state = saved ? 'saved' : 'open';
  button.disabled = predictionWorking || Boolean(accountRequest) || !window || !online || Boolean(saved);
  button.textContent = predictionWorking ? 'Submitting…' : saved ? 'Prediction submitted'
    : session ? 'Submit prediction' : 'Sign in to predict';
}

function renderMatch() {
  renderPending = false;
  renderHero();
  renderFeed();
  if (!$('score-panel').hidden) renderScorecard();
  renderPrediction();
  if (state.match?.squads && displayedSquads !== state.match.squads) {
    displayedSquads = state.match.squads;
    $('demo-squads').replaceChildren(squadView(displayedSquads));
  }
  if (!$('overs-panel').hidden) renderOvers();
}

function mergeOvers(game, deliveries) {
  if (!game || game < state.overGame) return;
  const known = new Map(game === state.overGame ? state.overBalls.map(ball => [ball.seq, ball]) : []);
  if (game !== state.overGame) state.overLoaded = false;
  for (const ball of deliveries) known.set(ball.seq, ball);
  state.overGame = game;
  state.overBalls = [...known.values()].sort((left, right) => left.seq - right.seq);
}

function renderOvers() {
  if (displayedOvers === state.overBalls) return;
  displayedOvers = state.overBalls;
  const scores = [state.ball?.score.firstInnings, state.ball?.score].filter(Boolean);
  const names = new Map(state.match?.teams.map(({ code, name }) => [code, name]));
  const innings = demoOvers(state.overBalls).map((row, index) => ({
    ...row, team: names.get(row.team) ?? row.team,
    overs: state.overGame === state.ball?.score.game && scores[index]?.team === row.team ? scores[index].overs : null,
  }));
  $('demo-overs-caption').textContent = state.overGame ? 'Demo match ' + state.overGame : 'Current demo match';
  showOvers($('demo-overs'), innings, String(state.overGame));
}

async function refreshOvers() {
  if (oversFetching || state.overLoaded || !navigator.onLine) return;
  oversFetching = true;
  requestRender();
  $('demo-overs-retry').hidden = true;
  $('demo-overs').hidden = !state.overBalls.length;
  notice($('demo-overs-status'), 'Loading over history…');
  try {
    const { game, deliveries } = await api(matchApi + '/overs');
    mergeOvers(game, deliveries);
    if (game === state.overGame) state.overLoaded = true;
    notice($('demo-overs-status'), '');
    requestRender();
    saveScorecard();
  } catch (error) {
    notice($('demo-overs-status'), errorText(error), true);
    $('demo-overs-retry').hidden = false;
  } finally {
    oversFetching = false;
    $('demo-overs').hidden = false;
    requestRender();
  }
}

function requestRender() {
  if (renderPending) return;
  renderPending = true;
  requestAnimationFrame(renderMatch);
}

function setSession(next) {
  session = next;
  state.predictions = [];
  $('account-button').textContent = session ? 'Sign out · ' + session.user.name : 'Sign in ↗';
  $('admin-simulate').hidden = session?.user.role !== 'admin';
  $('chat-text').placeholder = session ? 'Write a message…' : 'Sign in to post a message';
  if (session) void refreshPredictions();
  renderPrediction();
}

function checkAccount() {
  if (accountRequest || !navigator.onLine) return accountRequest;
  accountRequest = currentAccount().then(account => {
    const next = account?.verificationRequired ? null : account;
    if (session?.user.id !== next?.user.id || session?.user.name !== next?.user.name) setSession(next);
  }).catch(() => {}).finally(() => {
    accountRequest = undefined;
    $('account-button').disabled = false;
    renderPrediction();
  });
  $('account-button').disabled = true;
  renderPrediction();
  return accountRequest;
}

async function refreshPredictions() {
  const activeAccount = session;
  if (!activeAccount) return;
  try {
    const result = await api(matchApi + '/predictions', { auth: true });
    if (session === activeAccount) {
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

function handleMessage(message, activeSocket) {
  switch (message.type) {
    case 'ball':
      if (message.seq <= (state.ball?.seq ?? 0)) return;
      if (message.seq !== (state.ball?.seq ?? 0) + 1) {
        activeSocket.close(4000, 'Sequence gap');
        return;
      }
      const startingGame = message.score.game > state.overGame;
      mergeOvers(message.score.game, [demoOverBall(message)]);
      if (startingGame) state.overLoaded = true;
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
    case 'ready':
      if (message.seq !== (state.ball?.seq ?? 0)) {
        activeSocket.close(4000, 'Incomplete replay');
        return;
      }
      reconnectDelay = 500;
      setConnection('live');
      if (!$('overs-panel').hidden || !$('score-panel').hidden) void refreshOvers();
      void refreshSidePanels();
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
  const retryIn = Math.round(delay * (.8 + Math.random() * .4));
  reconnectTimer = setTimeout(() => {
    if (initialized) connect();
    else void bootstrap();
  }, retryIn);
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
    state.balls = history.balls;
    const snapshot = match.latestBall;
    if (snapshot && snapshot.seq > (state.balls.at(-1)?.seq ?? 0)) state.balls.push(snapshot);
    state.ball = state.balls.at(-1) ?? null;
    const game = state.ball?.score.game ?? 0;
    mergeOvers(game, state.balls.filter(ball => ball.score.game === game).map(demoOverBall));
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

function signIn(hash = location.hash) {
  location.href = '/login?next=' + encodeURIComponent('/demo' + hash);
}

$('account-button').addEventListener('click', async () => {
  if (accountRequest) await accountRequest;
  if (!session) {
    signIn();
    return;
  }
  try {
    await api('/api/auth/logout', { method: 'POST', auth: true });
    setSession(null);
  } catch (error) {
    if (error.status !== 401) toast('Could not sign out. Try again.');
  }
});
$('prediction-submit').addEventListener('click', event => {
  if (session) return;
  event.preventDefault();
  signIn('#predict');
});
$('prediction-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!session) return signIn('#predict');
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

$('chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (accountRequest) await accountRequest;
  if (!session) return signIn('#fan-chat');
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

setupMatchTabs($('demo-detail-tabs'), id => {
  if (id === 'score-tab') {
    renderScorecard();
    void refreshOvers();
  }
  if (id !== 'overs-tab') return;
  renderOvers();
  void refreshOvers();
});
$('demo-overs-retry').addEventListener('click', refreshOvers);

const saved = readStorage(localStorage, scoreCacheKey);
if (saved?.ball && Array.isArray(saved.balls)) {
  Object.assign(state, saved, { feedLoaded: true });
  renderMatch();
}
setSession(null);
void checkAccount();
window.addEventListener('focus', checkAccount);
window.addEventListener('online', () => {
  void checkAccount();
  clearTimeout(reconnectTimer);
  if (initialized) connect();
  else void bootstrap();
});
window.addEventListener('offline', () => {
  clearTimeout(reconnectTimer);
  socket?.close();
  setConnection('offline');
});
setupAsk(() => matchApi + '/ask');
const worker = 'serviceWorker' in navigator
  ? navigator.serviceWorker.register('/service-worker.js').then(() => navigator.serviceWorker.ready).catch(() => null)
  : null;
setupAlerts({
  button: $('wicket-toggle'), status: (message, error) => notice($('wicket-status'), message, error),
  worker, api: options => api(matchApi + '/push', options), signedIn: () => Boolean(session), signIn,
});
void bootstrap();
