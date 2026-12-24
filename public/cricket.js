const $ = id => document.getElementById(id);
const names = { IND: 'India', AUS: 'Australia' };
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function node(tag, value, className) {
  const result = document.createElement(tag);
  if (className) result.className = className;
  if (value !== undefined) result.textContent = value;
  return result;
}

function table(labels, rows, name) {
  const viewport = node('div', undefined, 'table-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', name);
  const table = node('table');
  const head = table.createTHead().insertRow();
  labels.forEach(label => {
    const th = node('th', label);
    th.scope = 'col';
    head.append(th);
  });
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    row.forEach(value => tr.insertCell().textContent = value);
  }
  viewport.append(table);
  return viewport;
}

function render(data) {
  $('fixture-list').replaceChildren(...data.fixtures.map(fixture => {
    const card = node('article', undefined, 'fixture-card');
    card.append(
      node('p', fixture.title, 'hub-label'),
      node('h3', names[fixture.home] + ' vs ' + names[fixture.away]),
      node('p', fixture.venue + ' · ' + dateFormat.format(new Date(fixture.startsAt)), 'result-meta'),
    );
    return card;
  }));

  const results = data.results.map(result => {
    const card = node('details', undefined, 'result-card');
    const summary = node('summary');
    const caption = result.scorecards.map(score => score.team + ' ' + score.runs + '/' + score.wickets).join(' · ');
    summary.append(node('strong', result.result), node('p', 'Game ' + result.game + ' · ' + caption, 'result-meta'));
    const scorecards = node('div', undefined, 'result-scorecards');
    for (const score of result.scorecards) {
      const innings = node('section');
      innings.append(
        node('h3', names[score.team] + ' · ' + score.runs + '/' + score.wickets),
        table(['Batter', 'Runs', 'Balls', 'Status'], score.batters.map(row => [
          row.name, row.runs, row.balls, row.out ? 'Out' : 'Not out',
        ]), names[score.team] + ' batting'),
        node('p', score.overs + ' overs · ' + score.extras + ' extras', 'result-meta'),
      );
      scorecards.append(innings);
    }
    card.append(summary, scorecards);
    return card;
  });
  $('result-list').replaceChildren(...(results.length ? results : [node('p', 'Results will appear after the first completed game.', 'result-meta')]));

  $('sample-caption').textContent = data.sampleSize ? 'Based on the most recent ' + data.sampleSize + ' completed demo games.' : 'Stats update after the first completed game.';
  $('standings-table').replaceChildren(table(['Team', 'P', 'W', 'L', 'T', 'Pts'], data.standings.map(row => [
    row.name, row.played, row.won, row.lost, row.tied, row.points,
  ]), 'Series standings'));
  $('batting-table').replaceChildren(data.batting.length
    ? table(['Batter', 'Inns', 'Runs', 'High', 'SR'], data.batting.slice(0, 10).map(row => [
      row.name + ' (' + row.team + ')', row.innings, row.runs, row.high, row.strikeRate.toFixed(1),
    ]), 'Batting leaders')
    : node('p', 'Batting figures are available after play concludes.', 'result-meta'));

  $('report-list').replaceChildren(...data.news.map(report => {
    const card = node('details', undefined, 'report-card');
    const summary = node('summary');
    summary.append(node('small', report.category, 'hub-label'), node('strong', report.title));
    card.append(summary, node('p', report.summary), node('p', report.body));
    return card;
  }));
}

async function load() {
  $('hub-status').hidden = false;
  $('hub-status').textContent = 'Loading cricket data…';
  $('retry-hub').hidden = true;
  try {
    const response = await fetch('/api/cricket', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error('Cricket data unavailable');
    render(await response.json());
    $('hub-content').hidden = false;
    $('hub-status').hidden = true;
  } catch {
    $('hub-status').textContent = 'Could not load cricket data. Check your connection and try again.';
    $('retry-hub').hidden = false;
  }
}

$('retry-hub').addEventListener('click', load);
void load();
