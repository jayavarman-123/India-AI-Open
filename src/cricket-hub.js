import { teams, maxOvers } from './cricket.js';

const matchId = 'demo';
const day = 86_400_000;
const fixtures = [
  { id: 'demo-cup-1', offset: 1, title: 'Demo Cup · Round 1', venue: 'Mumbai', home: 'IND', away: 'AUS' },
  { id: 'demo-cup-2', offset: 3, title: 'Demo Cup · Round 2', venue: 'Melbourne', home: 'AUS', away: 'IND' },
  { id: 'demo-cup-3', offset: 5, title: 'Demo Cup · Round 3', venue: 'Bengaluru', home: 'IND', away: 'AUS' },
];
const guides = [
  {
    id: 'following-the-innings', category: 'Explainer', title: 'Reading the live scorecard',
    summary: 'Follow legal balls, the required runs and the batting order as the chase develops.',
    body: 'The number before the decimal is the count of completed overs. The number after it is the count of legal deliveries in the current over. Wides and no-balls add to the total without advancing that count. In the chase, the second innings ends as soon as the batting side reaches the target.',
  },
  {
    id: 'prediction-guide', category: 'Fan guide', title: 'How the next-over game works',
    summary: 'Pick a runs range for the next over and track your points as the match plays out.',
    body: 'Make one pick before the first delivery of the offered over. The exact bucket earns ten points. A neighboring bucket earns three. Extras count toward the total and a pick is void if the innings ends before that over starts.',
  },
];

function innings(score) {
  return {
    team: score.team, runs: score.runs, wickets: score.wickets, overs: score.overs, extras: score.extras,
    batters: Object.entries(score.batters).map(([name, stats]) => ({ name, ...stats })),
  };
}

function resultFromBall(ball) {
  const { score } = ball;
  return {
    game: score.game, seq: ball.seq, at: ball.at, result: score.result,
    scorecards: [innings(score.firstInnings), innings(score)],
  };
}

function standingsFrom(results) {
  const table = new Map(teams.map(({ code, name }) => [code, { code, name, played: 0, won: 0, lost: 0, tied: 0, points: 0 }]));
  for (const { scorecards: [first, second] } of results) {
    const home = table.get(first.team);
    const away = table.get(second.team);
    home.played++;
    away.played++;
    if (first.runs === second.runs) {
      home.tied++;
      away.tied++;
      home.points++;
      away.points++;
    } else {
      const [winner, loser] = first.runs > second.runs ? [home, away] : [away, home];
      winner.won++;
      loser.lost++;
      winner.points += 2;
    }
  }
  return [...table.values()].sort((a, b) => b.points - a.points || b.won - a.won || a.code.localeCompare(b.code));
}

function battingFrom(results) {
  const players = new Map();
  for (const result of results) {
    for (const scorecard of result.scorecards) {
      for (const batter of scorecard.batters) {
        if (!batter.balls) continue;
        const key = scorecard.team + ':' + batter.name;
        const row = players.get(key) ?? { name: batter.name, team: scorecard.team, innings: 0, runs: 0, balls: 0, high: 0 };
        row.innings++;
        row.runs += batter.runs;
        row.balls += batter.balls;
        row.high = Math.max(row.high, batter.runs);
        players.set(key, row);
      }
    }
  }
  return [...players.values()].sort((a, b) => b.runs - a.runs || b.high - a.high || a.name.localeCompare(b.name))
    .map(row => ({ ...row, strikeRate: Math.round(1000 * row.runs / row.balls) / 10 }));
}

export function createCricketHub({ sql, transaction }, latest) {
  function record(ball) {
    if (!ball.ended || !ball.score.result) return;
    const result = resultFromBall(ball);
    sql('INSERT OR IGNORE INTO match_archive VALUES (?, ?, ?, ?, ?)')
      .run(matchId, result.game, result.seq, result.at, JSON.stringify(result));
  }
  if (latest) {
    // Populate the recent archive for databases created before match projections existed.
    const saved = sql('SELECT MAX(seq) AS seq FROM match_archive WHERE match_id = ?').get(matchId).seq ?? 0;
    if (saved < latest.seq) {
      const rows = sql(`
        SELECT payload FROM balls WHERE match_id = ? AND seq > ? AND seq <= ?
          AND json_type(payload, '$.score.result') = 'text' ORDER BY seq
      `).all(matchId, Math.max(saved, latest.seq - 1800), latest.seq);
      if (rows.length) transaction(() => { for (const row of rows) record(JSON.parse(row.payload)); });
    }
  }

  function overview(now = Date.now()) {
    const results = sql('SELECT scorecard FROM match_archive WHERE match_id = ? ORDER BY game DESC LIMIT 30')
      .all(matchId).map(row => JSON.parse(row.scorecard));
    const recaps = results.slice(0, 5).map(({ game, result, at, scorecards }) => {
      const [first, second] = scorecards;
      return {
        id: 'recap-' + game, category: 'Demo match report', title: result, at,
        summary: 'India ' + first.runs + '/' + first.wickets + ' · Australia ' + second.runs + '/' + second.wickets,
        body: 'In simulated game ' + game + ', India batted first and scored ' + first.runs + ' in ' + first.overs +
          ' overs. Australia replied with ' + second.runs + '/' + second.wickets + ' in ' + second.overs + ' overs.',
      };
    });
    const today = Math.floor(now / day) * day;
    return {
      dataSource: 'simulated', maxOvers,
      fixtures: fixtures.map(({ offset, ...row }) => ({ ...row, startsAt: new Date(today + offset * day + 14 * 3_600_000).toISOString() })),
      results: results.slice(0, 10), standings: standingsFrom(results), batting: battingFrom(results),
      sampleSize: results.length, news: [...recaps, ...guides],
    };
  }

  return { record, overview };
}
