import { commentaryLines } from './cricket.js';

const prefixes = {
  WD: 'An extra. ', NB: 'An extra. ', W: 'A breakthrough. ', 0: 'No run taken. ',
  1: 'A scoring shot. ', 2: 'A scoring shot. ', 4: 'To the boundary. ', 6: 'Over the boundary. ',
};
const templateKey = ball => [ball.outcome, ball.runs, ball.legal].join(':');
const cacheVersion = 1;

function grammar(ball) {
  const { outcome, runs, legal } = ball;
  return {
    delivery: { outcome, runs, legal },
    openings: ['', prefixes[outcome]],
    statements: commentaryLines({ batter: '{batter}', outcome }),
  };
}

export function createCommentary({ sql }, ai) {
  const cache = new Map();
  for (const row of sql('SELECT facts, line FROM generated_commentary WHERE version = ?').all(cacheVersion)) {
    cache.set(row.facts, row.line);
  }
  const nextTry = new Map();
  let stopped = false;
  return {
    line(ball) {
      const cached = cache.get(templateKey(ball));
      return cached ? { commentary: cached.replaceAll('{batter}', ball.batter), commentarySource: 'llm' }
        : { commentary: commentaryLines(ball)[0], commentarySource: 'rules' };
    },
    async generate(ball) {
      if (!ai.configured || stopped || ball.commentarySource === 'llm') return null;
      const facts = templateKey(ball);
      if (Date.now() < (nextTry.get(facts) ?? 0)) return null;
      nextTry.set(facts, Date.now() + 60_000);
      const line = await ai.commentary(grammar(ball));
      if (!line || stopped) return null;
      sql('INSERT OR REPLACE INTO generated_commentary(version, facts, line) VALUES (?, ?, ?)').run(cacheVersion, facts, line);
      cache.set(facts, line);
      nextTry.delete(facts);
      return line.replaceAll('{batter}', ball.batter);
    },
    stop() { stopped = true; },
  };
}
