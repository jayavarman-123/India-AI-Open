import assert from 'node:assert/strict';
import test from 'node:test';
import { answerFromFacts, createAI, localIntent } from '../src/ai.js';
import { bucketFor, commentaryLines, delivery, predictionWindow, summaryLines, topScorers } from '../src/cricket.js';
import { demoBowling, demoOverBall } from '../public/over-data.js';

const bowl = (last, roll) => delivery(last, () => roll);

test('extras add runs while only legal balls progress an over', () => {
  const wide = bowl(null, .02);
  const noBall = bowl(wide, .08);
  const boundary = bowl(noBall, .8);
  const wicket = bowl(boundary, .15);
  assert.deepEqual([wide.seq, noBall.seq, boundary.seq, wicket.seq], [1, 2, 3, 4]);
  assert.deepEqual([wide.ball, noBall.ball, boundary.ball, wicket.ball], [1, 1, 1, 2]);
  assert.deepEqual([wide.score.overs, noBall.score.overs, boundary.score.overs, wicket.score.overs], ['0.0', '0.0', '0.1', '0.2']);
  assert.deepEqual([wicket.score.runs, wicket.score.wickets, wicket.score.extras, wicket.score.runRate], [6, 1, 2, 18]);
  assert.deepEqual(wicket.score.batters[wicket.batter], { runs: 4, balls: 2, out: true });
  assert.match(commentaryLines(wide)[0], /Wide/);
  assert.match(commentaryLines(wicket)[0], /is out/);
});

test('strike rotates on an odd run and at the over boundary', () => {
  const single = bowl(null, .4);
  const dot = bowl(single, .25);
  assert.notEqual(single.batter, dot.batter);
  let last = dot;
  for (let balls = 2; balls < 6; balls++) last = bowl(last, .25);
  assert.equal(last.overComplete, true);
  assert.equal(last.score.overs, '1.0');
  assert.equal(bowl(last, .25).batter, single.batter);
});

test('scorecard bowling charges extras, counts legal balls and separates innings', () => {
  const balls = [];
  let last;
  for (const roll of [.02, .08, .8, .15, ...Array(16).fill(.25), .15, .8]) {
    last = bowl(last, roll);
    balls.push(demoOverBall(last));
  }
  assert.deepEqual(demoBowling(balls, 1), [
    { name: 'M. Starc', legal: 6, overs: '1.0', runs: 6, wickets: 1 },
    { name: 'P. Cummins', legal: 6, overs: '1.0', runs: 0, wickets: 0 },
    { name: 'J. Hazlewood', legal: 6, overs: '1.0', runs: 0, wickets: 0 },
  ]);
  assert.deepEqual(demoBowling(balls, 2), [
    { name: 'J. Bumrah', legal: 2, overs: '0.2', runs: 4, wickets: 1 },
  ]);
  assert.deepEqual(demoBowling([{ ...balls[0], bowler: undefined }], 1), []);
});

test('completed two-innings games loop with a continuous sequence and unique prediction keys', () => {
  let last;
  assert.deepEqual(predictionWindow(last), { innings: 1, over: 1 });
  for (let i = 0; i < 18; i++) last = bowl(last, .25);
  assert.equal(last.score.overs, '3.0');
  assert.equal(last.ended, true);
  assert.deepEqual(predictionWindow(last), { innings: 2, over: 1 });
  assert.equal(summaryLines(last.score).length, 3);
  last = bowl(last, .8);
  assert.equal(last.seq, 19);
  assert.deepEqual([last.score.team, last.score.target, last.score.result], ['AUS', 1, 'Australia won by 10 wickets']);
  assert.equal(last.overComplete, false);
  assert.equal(last.ended, true);
  assert.deepEqual(predictionWindow(last), { innings: 3, over: 1 });
  const next = bowl(last, .25);
  assert.deepEqual([next.seq, next.innings, next.over, next.score.game], [20, 3, 1, 2]);
  assert.deepEqual([0, 5, 6, 10, 11, 27].map(bucketFor), [0, 0, 1, 1, 2, 2]);
});

test('answers are rendered from server facts and unknown intents refuse', () => {
  const first = bowl(null, .8);
  const second = bowl(first, .4);
  const top = topScorers([second.score]);
  assert.deepEqual(top, { names: [first.batter], runs: 5 });
  assert.equal(localIntent('Who is the top scorer?'), 'top_scorer');
  assert.equal(answerFromFacts('top_scorer', second, top), first.batter + ' leads with 5 runs.');
  assert.equal(answerFromFacts('score', second), 'IND are 5/0 after 0.2 overs.');
  assert.equal(answerFromFacts('run_rate', second), 'IND are scoring at 15.00 runs per over.');
  assert.match(answerFromFacts('unsupported', second), /don’t have data/);
  assert.match(answerFromFacts('score', undefined), /No deliveries/);
});

test('configured AI accepts fixed decision labels and cannot return its own numbers', async () => {
  const calls = [];
  const mock = createAI({
    key: 'mock-key',
    model: 'mock-model',
    baseUrl: 'https://llm.invalid/v1/',
    fetcher: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      const replies = ['To the boundary. A boundary adds four for {batter}.', '{batter} scores 999 runs.',
        'score is 999', 'block', 'top_scorer', 'scoreboard'];
      return Response.json({ choices: [{ message: { content: replies[calls.length - 1] } }] });
    },
  });
  const ball = bowl(null, .8);
  const grammar = {
    delivery: { outcome: ball.outcome, runs: ball.runs, legal: ball.legal },
    openings: ['', 'To the boundary. '],
    statements: commentaryLines({ ...ball, batter: '{batter}' }),
  };
  assert.equal(await mock.commentary(grammar), 'To the boundary. A boundary adds four for {batter}.');
  assert.equal(await mock.commentary(grammar), null);
  assert.equal(await mock.intent('Make up the score'), null);
  assert.equal(await mock.moderation('Mock provider blocks this label'), 'block');
  assert.equal(await mock.intent('Show the leading batter'), 'top_scorer');
  assert.equal(await mock.summary(summaryLines(ball.score)), 'scoreboard');
  assert.equal(calls[0].url, 'https://llm.invalid/v1/chat/completions');
  assert.deepEqual(JSON.parse(calls[0].body.messages[1].content), grammar);
  assert.equal(await mock.moderation('you idiot'), 'block');
  assert.equal(calls.length, 6);
});

test('structured commentary verifies both schema output and exact delivery facts', async () => {
  const line = '{batter} adds a single.';
  const replies = [JSON.stringify({ line }), JSON.stringify({ line: '{batter} score: 999.' })];
  const ai = createAI({
    key: 'mock-key', model: 'mock-model', baseUrl: 'https://llm.invalid/v1', structuredCommentary: true,
    fetcher: async (_url, init) => {
      const { response_format: format } = JSON.parse(init.body);
      assert.equal(format.type, 'json_schema');
      assert.deepEqual(format.json_schema.schema.properties.line.enum, [line]);
      return Response.json({ choices: [{ message: { content: replies.shift() } }] });
    },
  });
  const grammar = { delivery: { outcome: '1', runs: 1, legal: true }, openings: [''], statements: [line] };
  assert.equal(await ai.commentary(grammar), line);
  assert.equal(await ai.commentary(grammar), null);
});
