export const teams = [
  {
    code: 'IND', name: 'India',
    players: ['R. Sharma', 'S. Gill', 'V. Kohli', 'S. Yadav', 'H. Pandya', 'A. Patel', 'R. Jadeja', 'K. Yadav', 'J. Bumrah', 'M. Siraj', 'A. Singh'],
    bench: ['K. L. Rahul', 'R. Pant', 'S. Samson', 'W. Sundar'],
    bowlers: ['J. Bumrah', 'M. Siraj', 'A. Singh'],
  },
  {
    code: 'AUS', name: 'Australia',
    players: ['T. Head', 'M. Marsh', 'S. Smith', 'G. Maxwell', 'M. Stoinis', 'T. David', 'M. Wade', 'P. Cummins', 'M. Starc', 'A. Zampa', 'J. Hazlewood'],
    bench: ['J. Inglis', 'C. Green', 'N. Ellis', 'M. Kuhnemann'],
    bowlers: ['M. Starc', 'P. Cummins', 'J. Hazlewood'],
  },
];
export const maxOvers = 3;
export const buckets = ['0-5', '6-10', '11+'];
export const bucketFor = runs => runs <= 5 ? 0 : runs <= 10 ? 1 : 2;
export const oversText = legal => String(Math.floor(legal / 6)) + '.' + legal % 6;

export function inningsStart(last) {
  const innings = (last?.innings ?? 0) + 1;
  const chasing = innings % 2 === 0;
  return {
    innings, game: Math.ceil(innings / 2), chasing, team: teams[chasing ? 1 : 0].code,
    target: chasing ? last.score.runs + 1 : null,
    runs: 0, wickets: 0, legal: 0, striker: 0, partner: 1, nextPlayer: 2,
    batters: {}, extras: 0,
    firstInnings: chasing ? last.score : null,
  };
}

export function delivery(last, random = Math.random) {
  const score = !last || last.ended ? inningsStart(last) : structuredClone(last.score);
  const players = teams[score.chasing ? 1 : 0].players;
  const over = Math.floor(score.legal / 6) + 1;
  const ball = score.legal % 6 + 1;
  const batter = players[score.striker];
  const nonStriker = players[score.partner];
  const bowler = teams[score.chasing ? 0 : 1].bowlers[over - 1];
  const roll = random();
  const outcome = roll < .065 ? 'WD' : roll < .09 ? 'NB' : roll < .16 ? 'W'
    : roll < .33 ? '0' : roll < .64 ? '1' : roll < .77 ? '2' : roll < .94 ? '4' : '6';
  const legal = outcome !== 'WD' && outcome !== 'NB';
  const wicket = outcome === 'W';
  const batRuns = legal && !wicket ? Number(outcome) : 0;
  const runs = legal ? batRuns : 1;
  const batterStats = score.batters[batter] ??= { runs: 0, balls: 0, out: false };
  if (legal) {
    score.legal++;
    batterStats.balls++;
    batterStats.runs += batRuns;
  } else {
    score.extras++;
  }
  score.runs += runs;
  if (wicket) {
    score.wickets++;
    batterStats.out = true;
    score.striker = score.nextPlayer++;
  }
  if (batRuns % 2) [score.striker, score.partner] = [score.partner, score.striker];
  const overComplete = legal && score.legal % 6 === 0;
  if (overComplete) [score.striker, score.partner] = [score.partner, score.striker];
  score.overs = oversText(score.legal);
  score.runRate = score.legal ? Number((score.runs * 6 / score.legal).toFixed(2)) : 0;
  const ended = score.legal === maxOvers * 6 || score.wickets === 10 ||
    (score.target !== null && score.runs >= score.target);
  if (ended && score.chasing) {
    const margin = score.firstInnings.runs - score.runs;
    score.result = score.runs >= score.target ? 'Australia won by ' + (10 - score.wickets) + ' wickets'
      : margin === 0 ? 'Match tied' : 'India won by ' + margin + (margin === 1 ? ' run' : ' runs');
  }
  return {
    type: 'ball', matchId: 'demo', seq: (last?.seq ?? 0) + 1, innings: score.innings,
    over, ball, outcome, legal, runs, batRuns, wicket, batter, bowler, nonStriker, overComplete, ended, score,
    at: new Date().toISOString(),
  };
}

export function predictionWindow(last) {
  if (!last || last.ended) return { innings: (last?.innings ?? 0) + 1, over: 1 };
  if (last.overComplete) return { innings: last.innings, over: last.over + 1 };
  if (last.over < maxOvers) return { innings: last.innings, over: last.over + 1 };
  return { innings: last.innings + 1, over: 1 };
}

export function commentaryLines(ball) {
  const { batter, outcome } = ball;
  const lines = {
    WD: ['Wide called, and the batting side takes an extra.', 'A wide adds a run. The delivery will be bowled again.'],
    NB: ['No-ball called. An extra goes on the board.', 'A no-ball adds one without using up a legal delivery.'],
    W: [batter + ' is out! A wicket falls.', 'Breakthrough! ' + batter + ' has to go.'],
    0: ['Dot ball to ' + batter + '.', batter + ' gets no run from that delivery.'],
    1: [batter + ' adds a single.', 'One run to ' + batter + '.'],
    2: [batter + ' scores two.', 'Two more runs for ' + batter + '.'],
    4: ['Four! ' + batter + ' finds the boundary.', 'A boundary adds four for ' + batter + '.'],
    6: ['Six! ' + batter + ' clears the boundary.', batter + ' adds six with that delivery.'],
  };
  return lines[outcome];
}

export function topScorers(scores) {
  const batters = scores.flatMap(score => Object.entries(score.batters));
  const played = batters.filter(([, stats]) => stats.balls > 0);
  if (!played.length) return null;
  const runs = Math.max(...played.map(([, stats]) => stats.runs));
  return { runs, names: played.filter(([, stats]) => stats.runs === runs).map(([name]) => name) };
}

export function summaryLines(score) {
  const top = topScorers([score]);
  return [
    score.team + ' finished on ' + score.runs + '/' + score.wickets + ' in ' + score.overs + ' overs.',
    top ? top.names.join(' and ') + ' led the batting with ' + top.runs + ' runs' + (top.names.length > 1 ? ' each.' : '.')
      : 'No batter faced a legal delivery.',
    score.result ?? 'Australia need ' + (score.runs + 1) + ' runs to win.',
  ];
}
