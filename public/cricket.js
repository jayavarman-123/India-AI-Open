import { $, dateLabel, element, formatNames } from './reference-ui.js';
import { setupAsk } from './ask.js';
import { setupMatchTabs, showOvers, squadView } from './match-details.js';
import { currentAccount } from './browser-account.js';
import { findInternationalMatches } from './match-search.js';

const divisions = { mens: 'Men’s', womens: 'Women’s' };
const statuses = {
  live: 'Live', scheduled: 'Scheduled', completed: 'Result', pending: 'Awaiting update', postponed: 'Postponed',
};
const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const matchIdFormat = /^(?:wiki-[a-f0-9]{20}|(?:cs|sr)-\d{1,20})$/;
const params = new URLSearchParams(location.search);
const fromLink = params.get('match');
let selected = matchIdFormat.test(fromLink ?? '') ? fromLink : null;
let phase = ['upcoming', 'results'].includes(params.get('view')) ? params.get('view') : 'live';
let data;
let offlineCopy = false;
let timer;
let detail;
let detailOffline = false;
let detailRequest = 0;
let loading = false;
let lastFeed = '';
let lastRows = '';
const selectDetailTab = setupMatchTabs($('international-detail-tabs'));

async function readMatchFeed(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Match data is temporarily unavailable.');
  return { body: await response.json(), offline: response.headers.get('X-Krikbuzz-Offline') === '1' };
}

function saveLocation() {
  const url = new URL(location.href);
  url.searchParams.set('view', phase);
  if (selected) url.searchParams.set('match', selected);
  else url.searchParams.delete('match');
  history.replaceState(null, '', url);
}

function label(match) {
  return divisions[match.division] + ' ' + formatNames[match.format];
}

function scoreText(row) {
  if (row.forfeited) return 'Forfeited';
  if (!Number.isInteger(row.runs)) return '';
  return row.runs + (row.wickets == null ? '' : '/' + row.wickets) + (row.declared ? 'd' : '') +
    (row.superOver ? ' (SO)' : '');
}

function dateText(match) {
  if (match.startsAt) return timeFormat.format(new Date(match.startsAt));
  return match.date === match.endDate ? dateLabel(match.date) : dateLabel(match.date) + ' – ' + dateLabel(match.endDate);
}

function cardFor(match) {
  const card = element('article', undefined, 'international-card');
  const button = element('button');
  button.type = 'button';
  button.dataset.match = match.id;
  button.setAttribute('aria-expanded', String(match.id === selected));
  button.setAttribute('aria-controls', 'match-detail');

  const top = element('div', undefined, 'match-card-top');
  const state = element('span', statuses[match.status], 'status-label');
  state.dataset.status = match.status;
  top.append(element('span', label(match) + (match.label ? ' · ' + match.label : '')), state);

  const teams = element('div', undefined, 'card-teams');
  for (const name of match.teams) {
    const row = element('p', undefined, 'card-team');
    const totals = (match.score ?? []).filter(score => score.team === name).map(scoreText).filter(Boolean);
    row.append(element('span', name));
    if (totals.length) row.append(element('strong', totals.join(' & '), 'card-totals'));
    teams.append(row);
  }
  button.append(top, teams);
  if (match.result || match.liveDetail) {
    const result = element('p', match.result || match.liveDetail, 'card-result');
    result.dataset.status = match.status;
    button.append(result);
  }
  button.append(element('p', dateText(match) + (match.venue ? ' · ' + match.venue : ''), 'card-meta'));
  button.addEventListener('click', () => selectMatch(match));
  card.append(button);
  return card;
}

function renderList(force = false) {
  $('matches-heading').textContent = { live: 'Live matches', upcoming: 'Schedule', results: 'Results' }[phase];
  for (const button of document.querySelectorAll('[data-phase]')) {
    button.setAttribute('aria-pressed', String(button.dataset.phase === phase));
  }
  if (!data) return;
  const liveAvailable = !offlineCopy && data.status.liveConfigured && !data.status.live.stale;
  const live = liveAvailable ? data.live : [];
  $('live-count').hidden = !liveAvailable;
  $('live-count').textContent = live.length;
  const format = $('match-format').value;
  const division = $('match-division').value;
  const query = $('match-search').value.trim();
  const { rows, outsideView } = findInternationalMatches({ ...data, live }, phase, { format, division, query });
  if (outsideView) $('matches-heading').textContent = 'Search results';
  const key = JSON.stringify([phase, selected, rows]);
  if (force || lastRows !== key) {
    const focused = document.activeElement?.dataset.match;
    $('match-list').replaceChildren(...rows.map(cardFor));
    if (focused) [...$('match-list').querySelectorAll('button')].find(button => button.dataset.match === focused)?.focus();
    lastRows = key;
  }
  const message = $('match-state');
  message.hidden = rows.length > 0 && !query;
  if (outsideView) {
    message.textContent = 'No matches in this tab. Showing ' + rows.length + (rows.length === 1 ? ' match' : ' matches') + ' from other tabs.';
    return;
  }
  if (query && rows.length) {
    message.textContent = rows.length + (rows.length === 1 ? ' match found' : ' matches found') + ' in this tab.';
    return;
  }
  if (rows.length) return;
  if (query) message.textContent = 'No published matches fit this search and the selected filters.';
  else if (phase === 'live' && !liveAvailable) message.textContent = 'Live international scores are currently unavailable.';
  else if (format || division) message.textContent = 'No matches fit these filters.';
  else if (phase === 'live') message.textContent = 'No international matches are live right now.';
  else if (data.status.syncing) message.textContent = 'Syncing international matches…';
  else if (data.status.calendar.stale && !data.status.calendar.updatedAt) message.textContent = 'The source is temporarily unavailable. The next refresh will retry.';
  else message.textContent = phase === 'results' ? 'No recent international results are available.' : 'No fixtures are available in this schedule window.';
}

function showFeedStatus(message) {
  $('feed-indicator').hidden = !message;
  $('feed-indicator').dataset.delayed = 'true';
  $('source-status').textContent = message;
}

async function renderAccount() {
  try {
    const account = await currentAccount();
    const link = $('hub-account');
    const signedIn = account && !account.verificationRequired;
    link.hidden = Boolean(signedIn);
    link.textContent = account?.verificationRequired ? 'Verify email' : 'Sign in';
    $('hub-signout').hidden = !signedIn;
  } catch {}
}
window.addEventListener('pageshow', renderAccount);
$('hub-signout').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST', signal: AbortSignal.timeout(8000) });
    if (!response.ok && response.status !== 401) throw new Error('Sign-out failed.');
    await renderAccount();
  } catch {
    button.textContent = 'Retry sign-out';
  } finally {
    button.disabled = false;
  }
});

function table(headers, rows, name) {
  const scroll = element('div', undefined, 'score-table');
  scroll.tabIndex = 0;
  scroll.setAttribute('role', 'region');
  scroll.setAttribute('aria-label', name);
  const output = element('table');
  const head = output.createTHead().insertRow();
  for (const field of headers) {
    const th = element('th', field);
    th.scope = 'col';
    head.append(th);
  }
  const body = output.createTBody();
  for (const columns of rows) {
    const row = body.insertRow();
    for (const column of columns) row.insertCell().textContent = column;
  }
  scroll.append(output);
  return scroll;
}

function inningsLabel(innings) {
  const ov = innings.overs == null ? '' : ' (' + innings.overs + ' ov)';
  return innings.team + ' ' + scoreText(innings) + ov;
}

function inningsCard(innings, index, open) {
  const card = element('details', undefined, 'innings-card');
  card.dataset.innings = String(index);
  card.open = open;
  card.append(element('summary', inningsLabel(innings)));
  if (innings.batters?.length) card.append(
    element('h3', 'Batting'),
    table(['Batter', 'R', 'B', '4s', '6s', 'Dismissal'], innings.batters.map(row => [
      row.name, row.runs, row.balls, row.fours, row.sixes, row.dismissal ?? 'not out',
    ]), innings.team + ' batting'),
  );
  if (innings.bowlers?.length) card.append(
    element('h3', 'Bowling'),
    table(['Bowler', 'O', 'R', 'W'], innings.bowlers.map(row => [
      row.name, row.overs, row.runs, row.wickets,
    ]), 'Bowling figures'),
  );
  if (Number.isInteger(innings.extras)) card.append(element('p', 'Extras ' + innings.extras, 'card-meta'));
  return card;
}

function facts(match) {
  const list = element('dl', undefined, 'detail-facts');
  const rows = [
    ['Match', label(match)], ['Series', match.series], ['Date', dateText(match)], ['Venue', match.venue],
    ['Player of the match', match.playerOfMatch?.join(', ')],
    ['Toss', match.toss ? match.toss.team + ' elected to ' + match.toss.decision : null],
  ];
  for (const [term, definition] of rows) {
    if (!definition) continue;
    const row = element('div');
    row.append(element('dt', term), element('dd', definition));
    list.append(row);
  }
  return list;
}

function sourceAnchor(source, caption = source.name) {
  const url = URL.parse(source.url);
  if (url?.protocol !== 'https:') return null;
  const link = element('a', caption);
  link.href = url.href;
  return link;
}

function updateAskContext(teams) {
  $('ask-context').textContent = teams ? 'Selected match · ' + teams.join(' vs ') : 'Match stats, rankings, rules and cricket history';
  for (const chip of document.querySelectorAll('[data-match-question]')) chip.hidden = !teams;
}

function renderDetail(announce) {
  const currentInnings = [...$('detail-body').querySelectorAll('details[open]')].map(element => element.dataset.innings);
  $('match-detail').hidden = false;
  $('detail-title').textContent = detail.teams.join(' vs ');
  $('detail-content').hidden = false;
  $('detail-status').hidden = true;
  $('detail-offline').hidden = !detailOffline;
  updateAskContext(detail.teams);
  const status = element('p', detail.result || (detail.status === 'pending' ? 'Result awaiting publication' : statuses[detail.status]), 'card-result');
  status.dataset.status = detail.status;
  const body = [status, facts(detail)];
  if (detail.scorecard.length) {
    const cards = detail.scorecard.map((innings, index) => inningsCard(innings, index,
      currentInnings.length ? currentInnings.includes(String(index)) : index === 0));
    body.push(...cards);
  } else if (detail.score.length) {
    body.push(...detail.score.map(innings => element('p', inningsLabel(innings), 'card-result')));
    body.push(element('p', 'Innings totals are available. Detailed batting and bowling figures depend on source coverage.', 'card-meta'));
  } else {
    body.push(element('p', 'Scores will appear when supplied by the match sources.', 'card-meta'));
  }
  const sources = [];
  for (const source of detail.sources) {
    const anchor = sourceAnchor(source);
    if (anchor) sources.push(anchor);
  }
  if (detail.scorecardUrl) {
    const official = sourceAnchor({ url: detail.scorecardUrl }, 'Match source scorecard ↗');
    if (official) sources.push(official);
  }
  $('detail-body').replaceChildren(...body);
  $('detail-squads').replaceChildren(detail.squads?.length ? squadView(detail.squads)
    : element('p', 'Squad data is unavailable for this match.', 'empty'));
  showOvers($('detail-overs'), detail.scorecard, detail.id);
  $('detail-sources').replaceChildren(...sources);
  if (announce) $('detail-title').focus();
}

async function loadDetails(id, announce = false) {
  const request = ++detailRequest;
  if (announce) {
    $('match-detail').hidden = false;
    $('detail-title').textContent = 'Match details';
    $('detail-content').hidden = true;
    $('detail-status').hidden = false;
    $('detail-status').textContent = 'Loading match details…';
  }
  try {
    const { body: next, offline } = await readMatchFeed('/api/international/' + encodeURIComponent(id));
    if (request !== detailRequest || selected !== id) return;
    if (JSON.stringify(detail) !== JSON.stringify(next) || detailOffline !== offline || announce) {
      detail = next;
      detailOffline = offline;
      renderDetail(announce);
    }
  } catch {
    if (request !== detailRequest || selected !== id || (!announce && detail)) return;
    $('detail-status').hidden = false;
    $('detail-status').textContent = 'Match details are temporarily unavailable. Select the match again to retry.';
  }
}

function selectMatch({ id, teams }) {
  if (id !== selected) selectDetailTab('international-score-tab');
  selected = id;
  detail = null;
  updateAskContext(teams);
  saveLocation();
  renderList();
  void loadDetails(id, true);
}

function clearSelection() {
  detailRequest++;
  selected = null;
  detail = null;
  updateAskContext();
  $('match-detail').hidden = true;
}

$('close-detail').addEventListener('click', () => {
  const previous = selected;
  clearSelection();
  saveLocation();
  renderList();
  [...$('match-list').querySelectorAll('button')].find(button => button.dataset.match === previous)?.focus();
});

async function load() {
  if (loading) return;
  loading = true;
  clearTimeout(timer);
  $('retry-matches').hidden = true;
  try {
    const { body: fresh, offline } = await readMatchFeed('/api/international');
    const key = JSON.stringify([offline, fresh]);
    const changed = key !== lastFeed;
    data = fresh;
    offlineCopy = offline;
    showFeedStatus(!offline && data.status.calendar.stale ? 'Schedule refresh delayed' : '');
    if (changed) {
      lastFeed = key;
      renderList();
    }
    if (selected) await loadDetails(selected, $('match-detail').hidden);
  } catch {
    showFeedStatus('Could not reach the match feed.');
    offlineCopy = true;
    lastFeed = '';
    if (data) renderList();
    if (!data) {
      $('match-state').hidden = false;
      $('match-state').textContent = 'Match data is temporarily unavailable.';
    }
    $('retry-matches').hidden = false;
  } finally {
    loading = false;
    if (!document.hidden) timer = setTimeout(load, data?.status.syncing ? 3000 : 30_000);
  }
}

for (const button of document.querySelectorAll('[data-phase]')) {
  button.addEventListener('click', () => {
    if (button.dataset.phase === phase) return;
    clearSelection();
    phase = button.dataset.phase;
    saveLocation();
    renderList();
  });
}
$('match-format').addEventListener('change', () => renderList());
$('match-division').addEventListener('change', () => renderList());
$('match-search').addEventListener('input', () => renderList());
$('retry-matches').addEventListener('click', load);
$('ask-selected-match').addEventListener('click', () => $('question').focus());
setupAsk(() => selected ? '/api/international/' + encodeURIComponent(selected) + '/ask' : '/api/international/ask');
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer);
  else void load();
});
window.addEventListener('online', () => void load());
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/service-worker.js').catch(() => {});
renderList();
void load();
