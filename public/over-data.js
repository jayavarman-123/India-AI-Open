export function demoOverBall({ seq, innings, over, score, batter, bowler, nonStriker, runs, batRuns, wicket, outcome, legal }) {
  return {
    seq, innings, over, team: score.team, batter, bowler, nonStriker, runs,
    extras: runs - batRuns, wickets: Number(wicket), outcome, legal,
  };
}

export function summarizeOver(number, deliveries) {
  const bowlers = new Set();
  const batters = new Set();
  let runs = 0;
  let wickets = 0;
  let extras = 0;
  let legalBalls = 0;
  const balls = deliveries.map(delivery => {
    if (delivery.bowler) bowlers.add(delivery.bowler);
    if (delivery.batter) batters.add(delivery.batter);
    if (delivery.nonStriker) batters.add(delivery.nonStriker);
    runs += delivery.runs;
    wickets += delivery.wickets;
    extras += delivery.extras;
    legalBalls += Number(delivery.legal);
    return { outcome: delivery.outcome, runs: delivery.runs, wickets: delivery.wickets };
  });
  return { number, runs, wickets, extras, legalBalls, bowlers: [...bowlers], batters: [...batters], balls };
}

export function demoOvers(deliveries) {
  const innings = new Map();
  for (const ball of deliveries) {
    if (!innings.has(ball.innings)) innings.set(ball.innings, { team: ball.team, overs: new Map() });
    const { overs } = innings.get(ball.innings);
    if (!overs.has(ball.over)) overs.set(ball.over, []);
    overs.get(ball.over).push(ball);
  }
  return [...innings.values()].map(({ team, overs }) => ({
    team, overDetails: [...overs].map(([number, balls]) => summarizeOver(number, balls)),
  }));
}

export function demoBowling(deliveries, innings) {
  const figures = new Map();
  for (const ball of deliveries) {
    if (ball.innings !== innings || !ball.bowler) continue;
    if (!figures.has(ball.bowler)) figures.set(ball.bowler, { name: ball.bowler, legal: 0, runs: 0, wickets: 0 });
    const bowler = figures.get(ball.bowler);
    bowler.legal += Number(ball.legal);
    bowler.runs += ball.runs;
    bowler.wickets += ball.wickets;
  }
  return [...figures.values()].map(stats => ({
    ...stats, overs: Math.floor(stats.legal / 6) + '.' + stats.legal % 6,
  }));
}
