import { $, categoryNames, dateLabel, element, formatNames, getReference, option, sourceLink } from './reference-ui.js';

const divisionLabels = { mens: 'Men’s', womens: 'Women’s' };
const teamLinks = { India: 'IND', Australia: 'AUS' };
const selection = {
  division: 'mens', format: 'test', category: 'team',
};
const params = new URLSearchParams(location.search);
for (const key of Object.keys(selection)) {
  if (params.has(key)) selection[key] = params.get(key);
}
let data;
let recordScopes;

function formatOptions() {
  return [...new Set(data.groups.filter(group => group.division === selection.division).map(group => group.format))];
}

function filterGroup() {
  return data.groups.find(group => group.division === selection.division &&
    group.format === selection.format && group.category === selection.category);
}

function renderLeaders() {
  const tables = data.groups.filter(group => group.division === selection.division && group.category === selection.category);
  $('format-leaders').replaceChildren(...tables.map(group => {
    const button = element('button', undefined, 'leader-card');
    button.type = 'button';
    button.dataset.format = group.format;
    button.setAttribute('aria-pressed', String(group.format === selection.format));
    const leading = group.rows.filter(row => row.rank === 1);
    button.append(
      element('span', formatNames[group.format] + ' · No. 1', 'leader-format'),
      element('strong', leading.map(row => row.name).join(' / ')),
      element('span', leading[0].rating + ' rating', 'reference-meta'),
    );
    button.addEventListener('click', () => {
      selection.format = group.format;
      render();
      $('format-leaders').querySelector('[data-format="' + group.format + '"]').focus();
    });
    return button;
  }));
}

function renderRows() {
  const group = filterGroup();
  const isTeam = group.category === 'team';
  const query = $('ranking-search').value.trim().toLocaleLowerCase();
  const rows = group.rows.filter(row => (row.name + ' ' + row.team).toLocaleLowerCase().includes(query));
  $('ranking-name-column').textContent = isTeam ? 'Team' : 'Player';
  $('ranking-team-column').hidden = isTeam;
  $('visible-count').textContent = query
    ? rows.length + ' of ' + group.rows.length + ' shown' : group.rows.length + ' ranked entries';
  if (!rows.length) {
    const tr = element('tr');
    const cell = element('td', 'No names match this search.', 'empty-table');
    cell.colSpan = isTeam ? 3 : 4;
    tr.append(cell);
    $('ranking-rows').replaceChildren(tr);
    return;
  }
  $('ranking-rows').replaceChildren(...rows.map(row => {
    const tr = element('tr', undefined, row.rank === 1 ? 'leader-row' : undefined);
    const name = element('td');
    const teamCode = Object.hasOwn(teamLinks, row.name) ? teamLinks[row.name] : null;
    if (isTeam && group.division === 'mens' && teamCode) {
      name.append(sourceLink('/teams/' + teamCode + '?format=' + group.format, row.name));
    } else {
      name.textContent = row.name;
    }
    tr.append(element('td', row.rank), name);
    if (!isTeam) tr.append(element('td', row.team));
    tr.append(element('td', row.rating));
    return tr;
  }));
}

function renderRecords() {
  const division = $('record-division').value;
  const format = $('record-format').value;
  const scope = recordScopes.find(row => row.division === division && row.format === format);
  const select = $('record-metric');
  const groups = scope?.groups ?? [];
  const group = groups.find(row => row.metric === select.value)
    ?? groups.find(row => row.metric === 'centuries') ?? groups[0];
  select.replaceChildren(...groups.map(item => option(item.metric, item.title)));
  $('record-table').hidden = !group;
  $('record-attribution').hidden = !group;
  select.disabled = !group;
  if (!group) {
    $('records-context').textContent = 'No published record table is available for this format.';
    return;
  }
  select.value = group.metric;
  $('records-context').textContent = group.rows.length + ' published entries · ' + dateLabel(group.capturedAt ?? scope.capturedAt);
  $('record-source').href = group.source;
  $('record-value-heading').textContent = group.unit[0].toUpperCase() + group.unit.slice(1);
  $('world-records').replaceChildren(...group.rows.map(record => {
    const row = element('tr');
    const player = element('th', record.name);
    player.scope = 'row';
    const context = [record.team, record.context].filter(Boolean).join(' · ');
    if (context) player.append(element('small', context, 'record-context'));
    row.append(element('td', record.rank), player, element('td', record.value));
    return row;
  }));
}

async function loadRecords() {
  try {
    const result = await getReference('/api/cricket/records');
    recordScopes = result.scopes;
    $('record-controls').hidden = false;
    renderRecords();
  } catch {
    $('records-context').textContent = 'Record tables are temporarily unavailable. Reload to try again.';
  }
}

function render() {
  if (!Object.hasOwn(divisionLabels, selection.division)) selection.division = 'mens';
  if (!Object.hasOwn(categoryNames, selection.category)) selection.category = 'team';
  const validFormats = formatOptions();
  if (!validFormats.includes(selection.format)) selection.format = validFormats[0];
  $('ranking-division').value = selection.division;
  $('ranking-format').replaceChildren(...validFormats.map(format => option(format, formatNames[format])));
  $('ranking-format').value = selection.format;
  $('ranking-category').value = selection.category;
  $('ranking-search').value = '';
  const group = filterGroup();
  const title = divisionLabels[selection.division] + ' ' + formatNames[selection.format] + ' · ' + categoryNames[selection.category];
  $('rank-title').textContent = title;
  $('ranking-edition').textContent = data.publisher + (group.publishedAt
    ? ' · ranking dated ' + dateLabel(group.publishedAt)
    : ' · snapshot captured ' + dateLabel(data.capturedAt));
  $('ranking-source').href = group.source;
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(selection)) url.searchParams.set(key, value);
  history.replaceState(null, '', url);
  renderLeaders();
  renderRows();
}

async function load() {
  $('rank-retry').hidden = true;
  $('rank-status').hidden = false;
  $('rank-status').textContent = 'Loading world rankings…';
  try {
    data = await getReference('/api/cricket/rankings');
    render();
    $('rank-content').hidden = false;
    $('rank-status').hidden = true;
  } catch {
    $('rank-status').textContent = 'The rankings could not load. Check your connection and try again.';
    $('rank-retry').hidden = false;
  }
}

for (const key of Object.keys(selection)) {
  $('ranking-' + key).addEventListener('change', event => {
    selection[key] = event.currentTarget.value;
    if (data) render();
  });
}
$('ranking-search').addEventListener('input', () => { if (data) renderRows(); });
$('rank-retry').addEventListener('click', load);
for (const filter of ['division', 'format', 'metric']) $('record-' + filter).addEventListener('change', renderRecords);
void load();
void loadRecords();
