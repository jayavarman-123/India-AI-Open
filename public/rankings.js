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
  const records = data.records.filter(record => record.division === selection.division && record.format === selection.format);
  $('records-context').textContent = divisionLabels[selection.division] + ' ' + formatNames[selection.format] +
    ' · published records and milestones';
  if (!records.length) {
    $('world-records').replaceChildren(element('p', 'No curated records are available for this filter.', 'reference-meta'));
    return;
  }
  $('world-records').replaceChildren(...records.map(record => {
    const card = element('article', undefined, 'record-card');
    card.append(
      element('h3', record.title),
      element('strong', record.value, 'record-value'),
      element('p', record.player + ' · ' + record.team),
      element('p', record.detail, 'reference-meta'),
      sourceLink(record.source, 'Record source ↗'),
    );
    return card;
  }));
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
  renderRecords();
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
void load();
