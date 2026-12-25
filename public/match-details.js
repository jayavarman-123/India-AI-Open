import { element } from './reference-ui.js';

export function setupMatchTabs(group, onChange = () => {}) {
  const tabs = [...group.querySelectorAll('[role="tab"]')];
  function select(id, focus = false) {
    for (const tab of tabs) {
      const active = tab.id === id;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
      if (active && focus) tab.focus();
    }
    onChange(id);
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => select(tab.id));
    tab.addEventListener('keydown', event => {
      const offsets = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1 };
      if (!Object.hasOwn(offsets, event.key)) return;
      event.preventDefault();
      select(tabs[offsets[event.key]].id, true);
    });
  });
  return select;
}

function link(label, href) {
  const node = element('a', label, 'detail-link');
  node.href = href;
  return node;
}

function playerList(title, players) {
  const group = element('section', undefined, 'match-roster');
  const header = element('h4', title);
  header.append(element('span', players.length, 'roster-count'));
  const names = element('ul');
  for (const { name, status } of players) {
    const row = element('li', name);
    if (status) row.append(element('small', status));
    names.append(row);
  }
  group.append(header, names);
  return group;
}

export function squadView(squads) {
  const grid = element('div', undefined, 'match-squads');
  for (const { team, xi, bench, recorded, coach, coachLabel, captain, keeperNames, lineupSource } of squads) {
    const card = element('article', undefined, 'match-detail-card');
    card.append(element('h3', team));
    const coachLine = element('p', undefined, 'detail-coach');
    coachLine.append(element('span', coachLabel ?? 'Head coach', 'detail-kicker'));
    coachLine.append(coach ? link(coach.name, coach.source) : element('span', 'Unavailable'));
    card.append(coachLine);
    if (xi.length) {
      card.append(playerList('Playing XI', xi.map(name => ({
        name, status: [name === captain ? 'Captain' : '', keeperNames?.includes(name) ? 'WK' : ''].filter(Boolean).join(' · '),
      }))));
    } else if (recorded?.length) {
      card.append(playerList('Recorded participants', recorded.map(name => ({ name }))));
      card.append(element('p', 'Includes replacements where recorded.', 'detail-note'));
    } else {
      card.append(element('p', 'Playing XI unavailable for this match.', 'detail-note'));
    }
    if (bench) {
      const reserves = bench.filter(player => player.status === 'Outside the XI');
      const unavailable = bench.filter(player => player.status !== 'Outside the XI');
      card.append(reserves.length ? playerList('Bench', reserves)
        : element('p', 'No bench players listed.', 'detail-note'));
      if (unavailable.length) card.append(playerList('Unavailable', unavailable));
    } else {
      card.append(element('p', 'Bench selection unavailable for this match.', 'detail-note'));
    }
    if (lineupSource) card.append(link('Lineup source', lineupSource));
    grid.append(card);
  }
  return grid;
}

const extras = { WD: 'Wide', NB: 'No-ball', B: 'Byes', LB: 'Leg byes', P: 'Penalty runs' };

function runsText(runs) {
  return runs + (runs === 1 ? ' run' : ' runs');
}

function overCard(over) {
  const row = element('li', undefined, 'over-row match-detail-card');
  const header = element('div', undefined, 'over-row-title');
  header.append(element('h4', 'Over ' + over.number), element('span', runsText(over.runs) + ' · ' +
    over.wickets + (over.wickets === 1 ? ' wicket' : ' wickets')));
  const people = element('dl', undefined, 'over-people');
  people.append(element('dt', 'Bowled'), element('dd', over.bowlers.join(', ') || 'Unavailable'),
    element('dt', 'Batted'), element('dd', over.batters.join(', ') || 'Unavailable'));
  const plays = element('div', undefined, 'over-balls');
  plays.setAttribute('aria-label', 'Deliveries in order');
  const stats = element('span', over.legalBalls + ' legal ' + (over.legalBalls === 1 ? 'ball' : 'balls') +
    (over.extras ? ' · ' + runsText(over.extras) + ' in extras' : ''), 'detail-note');
  for (const { outcome, runs, wickets } of over.balls) {
    const label = outcome === '0' ? '•' : outcome === 'R' ? String(runs) : outcome;
    const chip = element('span', label, 'ball-chip');
    chip.dataset.outcome = outcome;
    chip.setAttribute('aria-label', [
      extras[outcome], wickets ? 'Wicket' : '', outcome === '0' ? 'Dot ball' : runsText(runs),
    ].filter(Boolean).join(', '));
    plays.append(chip);
  }
  row.append(header, people, plays, stats);
  return row;
}

export function showOvers(container, innings, key) {
  const sameMatch = container.dataset.matchKey === key;
  const previous = sameMatch ? [...container.querySelectorAll('details[data-over-innings]')] : [];
  const standing = new Map(previous.map(section => [section.dataset.overInnings, section]));
  const focused = container.contains(document.activeElement)
    ? document.activeElement.closest('details[data-over-innings]')?.dataset.overInnings : null;
  const available = innings.filter(item => item.overDetails?.length);
  const sections = available.map(({ team, overs, overDetails, superOver }, index) => {
    const id = String(index);
    const prior = standing.get(id);
    const section = element('details', undefined, 'over-innings');
    section.dataset.overInnings = id;
    section.open = prior?.open ?? index === available.length - 1;
    const label = team + (superOver ? ' · Super Over' : ' · Innings ' + (index + 1));
    section.append(element('summary', label + (overs == null ? '' : ' · ' + overs + ' ov')));
    const list = element('ol', undefined, 'over-list');
    const rows = overDetails.slice().reverse();
    let display = Number(prior?.dataset.visibleOvers) || 12;
    const more = element('button', 'Show earlier overs', 'button button-quiet');
    more.type = 'button';
    function appendOvers(start) {
      list.append(...rows.slice(start, display).map(overCard));
      section.dataset.visibleOvers = String(display);
      more.hidden = display >= rows.length;
    }
    more.addEventListener('click', () => {
      const start = display;
      display += 12;
      appendOvers(start);
      if (more.hidden) section.querySelector('summary').focus();
    });
    appendOvers(0);
    section.append(list, more);
    return section;
  });
  container.dataset.matchKey = key;
  container.replaceChildren(...(sections.length ? sections : [
    element('p', 'Over-by-over deliveries are unavailable for this match.', 'empty'),
  ]));
  if (focused != null) sections.find(section => section.dataset.overInnings === focused)?.querySelector('summary').focus();
}
