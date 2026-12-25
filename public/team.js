import { $, dateLabel, element, formatNames, getReference, option, sourceLink } from './reference-ui.js';

const code = location.pathname.split('/').filter(Boolean).at(-1);
const nationalFlags = { IND: '/flag-india.svg', AUS: '/flag-australia.svg' };
let team;

function fact(label, value) {
  const item = element('div');
  item.append(element('dt', label), element('dd', value));
  return item;
}

function rosterGroup(title, players, squad) {
  const section = element('section', undefined, 'squad-group');
  section.append(element('h3', title));
  const list = element('ol');
  for (const { name, status } of players) {
    const row = element('li');
    const roles = [
      name === squad.captain ? 'Captain' : '',
      name === squad.viceCaptain ? 'Vice-captain' : '',
      squad.keepers.includes(name) ? 'Wicketkeeper' : '',
      status ?? '',
    ].filter(Boolean);
    row.append(element('span', name));
    if (roles.length) row.append(element('span', roles.join(' · '), 'squad-role'));
    list.append(row);
  }
  section.append(list);
  return section;
}

function renderSquad() {
  const squad = team.squads.find(item => item.format === $('squad-format').value);
  $('squad-event').textContent = squad.event + ' · ' + dateLabel(squad.date);
  const facts = [fact('National head coach', team.coach.name), fact('Captain', squad.captain), fact('Squad size', squad.squad.length)];
  if (squad.viceCaptain) facts.push(fact('Vice-captain', squad.viceCaptain));
  $('squad-facts').replaceChildren(...facts);
  $('squad-note').textContent = squad.note ?? '';
  $('squad-note').hidden = !squad.note;
  const grid = $('squad-columns');
  if (squad.xi) {
    const bench = rosterGroup('Bench and unavailable · ' + squad.bench.length, squad.bench, squad);
    if (!squad.bench.length) bench.append(element('p', 'No extra squad members were listed.', 'reference-meta'));
    grid.replaceChildren(rosterGroup('Playing XI · 11', squad.xi.map(name => ({ name })), squad), bench);
  } else {
    const unavailable = element('section', undefined, 'squad-group');
    unavailable.append(
      element('h3', 'Playing XI and bench'),
      element('p', 'This squad announcement did not include a match lineup.', 'reference-meta'),
    );
    grid.replaceChildren(rosterGroup('Announced squad · ' + squad.squad.length, squad.squad.map(name => ({ name })), squad), unavailable);
  }
  const sources = [sourceLink(squad.selection, 'Squad announcement ↗')];
  if (squad.lineup && squad.lineup !== squad.selection) sources.push(sourceLink(squad.lineup, 'Match scorecard ↗'));
  sources.push(sourceLink(team.coach.source, 'Coaching source ↗'));
  $('squad-sources').replaceChildren(...sources);
  const url = new URL(location.href);
  url.searchParams.set('format', squad.format);
  history.replaceState(null, '', url);
}

function render() {
  document.title = team.name + ' squad · Krikbuzz Live';
  const flag = $('profile-flag');
  if (Object.hasOwn(nationalFlags, team.code)) {
    flag.src = nationalFlags[team.code];
    flag.hidden = false;
  }
  $('profile-name').textContent = team.name;
  $('team-rank-date').textContent = 'ICC men’s team rankings';
  $('team-ranks').replaceChildren(...team.ranks.map(row => {
    const card = element('article', undefined, 'leader-card');
    card.append(
      element('span', formatNames[row.format], 'leader-format'),
      element('strong', row.rank === null ? 'Outside top five' : 'No. ' + row.rank),
      element('p', row.rating === null ? 'See the full ICC table' : row.rating + ' rating', 'reference-meta'),
      element('p', row.publishedAt ? 'Ranking dated ' + dateLabel(row.publishedAt)
        : 'Snapshot captured ' + dateLabel(team.rankingsDate), 'reference-meta'),
      sourceLink('/rankings?division=mens&format=' + row.format + '&category=team', 'Team rankings'),
    );
    return card;
  }));
  const format = new URLSearchParams(location.search).get('format');
  const select = $('squad-format');
  select.replaceChildren(...team.squads.map(squad => option(squad.format, formatNames[squad.format])));
  select.value = team.squads.some(squad => squad.format === format) ? format : team.squads[0].format;
  $('demo-squad-list').replaceChildren(...team.demoLineup.map(name => element('li', name)));
  renderSquad();
}

async function load() {
  $('team-retry').hidden = true;
  $('team-status').hidden = false;
  $('team-status').textContent = 'Loading team profile…';
  try {
    team = await getReference('/api/cricket/teams/' + encodeURIComponent(code));
    render();
    $('team-content').hidden = false;
    $('team-status').hidden = true;
  } catch {
    $('team-status').textContent = 'The team profile could not load. Check your connection and try again.';
    $('team-retry').hidden = false;
  }
}

$('squad-format').addEventListener('change', renderSquad);
$('team-retry').addEventListener('click', load);
void load();
