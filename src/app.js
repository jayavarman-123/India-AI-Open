import express from 'express';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createAI, groundedIntent, answerFromFacts } from './ai.js';
import { createAuth, emailAddress, publicUser, rateLimit, sessionTime, validPassword } from './auth.js';
import { buckets, bucketFor, delivery, maxOvers, predictionWindow, summaryLines, teams, topScorers } from './cricket.js';
import { createCommentary } from './commentary.js';
import { createHub, replayPageSize, sequence } from './hub.js';
import { createPushService } from './push.js';
import { createEmailVerification } from './email-verification.js';
import { createPasswordReset } from './password-reset.js';
import { createSocial } from './social-auth.js';
import { createCricketReference, demoSquads, matchSquads } from './cricket-reference.js';
import { createInternationalFeed } from './international-feed.js';
import { answerInternationalMatch, answerFixture, answerOvers, requestedOver } from './international-ask.js';
import { createCricketKnowledge } from './cricket-knowledge.js';
import { createCricketResearch } from './cricket-research.js';
import { answerCricketHistory } from './cricket-history.js';
import { createCricketHub } from './cricket-hub.js';
import { openStore } from './store.js';
import { createVoice, voiceLimit } from './voice.js';
import { createRecordCatalog } from './cricket-records.js';
import { demoOverBall, demoOvers } from '../public/over-data.js';

const matchId = 'demo';
const simulatorSquads = demoSquads();
const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const fail = (res, status, error) => res.status(status).json({ error });
const report = (event, error) => console.error(JSON.stringify({ event, error: error.message }));
const inputText = (value, max) => {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length && text.length <= max && !/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text) ? text : null;
};

export async function createMatchServer({
  databasePath = ':memory:', intervalMs = 2600, autoSimulate = true, random = Math.random,
  admin, fan, ai: aiConfig = {}, askAI: askAIConfig, publicOrigin, trustProxy = false, relay, push: pushConfig, email: emailConfig, social: socialConfig, worldRankingsPath, rankings, international: internationalConfig, voice: voiceConfig, records: recordConfig, knowledge: knowledgeConfig,
} = {}) {
  const store = openStore(databasePath);
  const { db, sql, transaction, readBall } = store;
  const auth = createAuth(store);
  const ai = createAI({ baseUrl: 'https://api.groq.com/openai/v1', ...aiConfig });
  const askAI = askAIConfig ? createAI({ baseUrl: 'https://api.groq.com/openai/v1', ...askAIConfig }) : ai;
  const commentary = createCommentary(store, ai);
  const voice = createVoice(voiceConfig);

  const verification = createEmailVerification(store, emailConfig);
  const passwordReset = createPasswordReset(store, auth, emailConfig);
  let push;
  let social;
  try {
    social = createSocial(store, auth, verification, socialConfig, sessionFor);
    if (pushConfig?.provision && databasePath === ':memory:') throw new Error('Automatic push configuration requires a persistent SQLite file.');
    push = createPushService(store, pushConfig);
    for (const [role, config, name] of [['admin', admin, 'Demo Admin'], ['fan', fan, 'Demo Fan']]) {
      if (!config) continue;
      const email = emailAddress(config.email);
      if (!email || !validPassword(config.password, 12)) throw new Error('Invalid ' + role + ' bootstrap credentials');
      const existing = auth.find(email);
      if (existing && existing.role !== role) throw new Error('Bootstrap account already has a different role');
      const user = existing ?? await auth.add(email, config.password, name, role);
      auth.markVerified(user.id);
    }
  } catch (error) {
    db.close();
    throw error;
  }

  let latest = readBall(sql('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1').get(matchId));
  const cricket = createCricketHub(store, latest);
  const international = createInternationalFeed(store, internationalConfig);
  const reference = createCricketReference(worldRankingsPath, store, rankings);
  const records = createRecordCatalog(store, recordConfig);
  const knowledge = createCricketKnowledge(knowledgeConfig);
  const research = createCricketResearch({ ...knowledgeConfig, ai: askAI });
  let lastTick = Date.now();
  let stopping = false;
  const codeLimit = rateLimit(25, 60_000);
  const resetSendLimit = rateLimit(10, 5 * 60_000);
  const resetConfirmLimit = rateLimit(20, 5 * 60_000);
  const authLimit = rateLimit(20, 60_000);
  const chatLimit = rateLimit(5, 10_000);
  const roomChatLimit = rateLimit(24, 10_000);
  const askLimit = rateLimit(15, 60_000);
  const voiceRate = rateLimit(6, 60_000);
  const predictLimit = rateLimit(30, 60_000);
  const pushLimit = rateLimit(15, 60_000);
  const simulateLimit = rateLimit(10, 10_000);

  const readAfter = (since, through) => sql(`
    SELECT * FROM balls WHERE match_id = ? AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?
  `).all(matchId, since, through, replayPageSize).map(readBall);
  const readGameDeliveries = game => game ? sql('SELECT * FROM balls WHERE match_id = ? AND innings BETWEEN ? AND ? ORDER BY seq')
    .all(matchId, 2 * game - 1, 2 * game).map(row => demoOverBall(readBall(row))) : [];
  const summaryFromRow = row => row ? {
    innings: row.innings, highlights: JSON.parse(row.highlights), source: row.source,
  } : null;

  function leaderboard() {
    const rows = sql(`
      SELECT users.id AS userId, users.name, SUM(predictions.points) AS points,
        SUM(predictions.points = 10) AS correct, COUNT(*) AS scored
      FROM predictions JOIN users ON users.id = predictions.user_id
      WHERE predictions.match_id = ? AND predictions.points IS NOT NULL
      GROUP BY users.id ORDER BY points DESC, correct DESC, users.id LIMIT 50
    `).all(matchId);
    let rank = 0;
    return rows.map((row, index) => {
      const previous = rows[index - 1];
      if (!previous || row.points !== previous.points || row.correct !== previous.correct) rank = index + 1;
      return { ...row, rank };
    });
  }

  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', trustProxy);
  const server = createServer(app);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 7_500;
  const hub = createHub(server, {
    getLatest: () => latest?.seq ?? 0, readAfter, publicOrigin,
    onError: error => report('ws_replay_failed', error),
  });

  function broadcast(event) {
    hub.broadcast(event);
    relay?.publish(event);
  }

  async function enrichCommentary(ball) {
    const line = await commentary.generate(ball);
    if (!line || stopping) return;
    const commentarySource = 'llm';
    sql('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?')
      .run(line, commentarySource, matchId, ball.seq);
    if (latest.seq === ball.seq) latest = { ...latest, commentary: line, commentarySource };
    broadcast({ type: 'commentary', seq: ball.seq, commentary: line, commentarySource });
  }

  async function enrichSummary(ball, highlights) {
    if (!ai.configured) return;
    const situation = !ball.score.chasing ? 'target_set'
      : ball.score.runs >= ball.score.target ? 'chase_won'
      : ball.score.target - ball.score.runs === 1 ? 'tie' : 'defended';
    const lead = await ai.summary(highlights, situation);
    if (!lead || stopping) return;
    const index = ['scoreboard', 'batting', 'situation'].indexOf(lead);
    const sorted = [highlights[index], ...highlights.filter((_, offset) => offset !== index)];
    const summary = { innings: ball.innings, highlights: sorted, source: 'llm' };
    sql('UPDATE innings_summaries SET highlights = ?, source = ? WHERE match_id = ? AND innings = ?')
      .run(JSON.stringify(sorted), summary.source, matchId, ball.innings);
    broadcast({ type: 'summary', summary });
  }

  function simulate() {
    const ball = delivery(latest, random);
    const highlights = ball.ended ? summaryLines(ball.score) : null;
    Object.assign(ball, commentary.line(ball));
    const settled = transaction(() => {
      sql('INSERT INTO balls VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(matchId, ball.seq, ball.innings, ball.over, ball.runs, JSON.stringify(ball), ball.commentary, ball.commentarySource);
      cricket.record(ball);
      if (highlights) {
        sql('INSERT INTO innings_summaries VALUES (?, ?, ?, ?)')
          .run(matchId, ball.innings, JSON.stringify(highlights), 'rules');
      }
      if (!ball.overComplete && !ball.ended) return 0;
      const actual = bucketFor(sql('SELECT SUM(runs) AS runs FROM balls WHERE match_id = ? AND innings = ? AND over = ?')
        .get(matchId, ball.innings, ball.over).runs);
      if (ball.ended) {
        sql('UPDATE predictions SET voided = 1 WHERE match_id = ? AND innings = ? AND over > ?')
          .run(matchId, ball.innings, ball.over);
      }
      return sql(`
        UPDATE predictions SET points = CASE ABS(bucket - ?) WHEN 0 THEN 10 WHEN 1 THEN 3 ELSE 0 END
        WHERE match_id = ? AND innings = ? AND over = ? AND points IS NULL
      `).run(actual, matchId, ball.innings, ball.over).changes;
    });
    latest = ball;
    lastTick = Date.now();
    broadcast(ball);
    push.publish(ball);
    if (settled) broadcast({ type: 'leaderboard', leaderboard: leaderboard() });
    if (highlights) {
      broadcast({ type: 'summary', summary: { innings: ball.innings, highlights, source: 'rules' } });
      void enrichSummary(ball, highlights).catch(error => report('summary_enrichment_failed', error));
    }
    if (ai.configured && ball.commentarySource === 'rules') {
      void enrichCommentary(ball).catch(error => report('commentary_enrichment_failed', error));
    }
    return ball;
  }

  function sameOrigin(req) {
    const origin = req.get('origin');
    return Boolean(origin && (origin === publicOrigin || origin === req.protocol + '://' + req.get('host')));
  }

  const cookieName = 'krikbuzz_session';
  const cookieOptions = req => ({
    httpOnly: true, sameSite: 'lax', secure: req.secure || publicOrigin?.startsWith('https:') === true, path: '/api',
  });
  const saveBrowserSession = (req, res, token) => {
    res.cookie(cookieName, token, { ...cookieOptions(req), maxAge: sessionTime });
  };

  function identify(req, res, next) {
    const cookie = /(?:^|;\s*)krikbuzz_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(req.get('cookie') ?? '')?.[1];
    const header = req.get('authorization');
    if (header === undefined && cookie && !['GET', 'HEAD'].includes(req.method) && !sameOrigin(req)) {
      return fail(res, 403, 'This request must come from Krikbuzz.');
    }
    req.sessionHeader = header ?? (cookie ? 'Bearer ' + cookie : undefined);
    req.user = auth.lookup(req.sessionHeader);
    if (!req.user) return fail(res, 401, 'Sign in to continue.');
    next();
  }

  function authenticate(req, res, next) {
    identify(req, res, () => {
      if (verification.enabled && !req.user.email_verified_at) {
        return res.status(403).json({ code: 'email_verification_required', error: 'Verify your email to continue.' });
      }
      next();
    });
  }

  function sessionDetails(user) {
    return { user: publicUser(user), verificationRequired: verification.enabled && !user.email_verified_at };
  }

  function sessionFor(user, req, res) {
    const session = { ...auth.issue(user), ...sessionDetails(user) };
    if (sameOrigin(req)) saveBrowserSession(req, res, session.token);
    return session;
  }

  function limit(req, res, limiter, key) {
    const retryAfter = limiter.take(key ?? req.ip);
    if (!retryAfter) return false;
    res.set('Retry-After', String(retryAfter));
    fail(res, 429, 'Too many requests. Try again in ' + retryAfter + ' seconds.');
    return true;
  }

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    });
    next();
  });
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, express.json({ limit: '8kb' }));
  app.get('/api/health', (_req, res) => {
    if (stopping || (autoSimulate && Date.now() - lastTick > intervalMs * 3)) return fail(res, 503, 'Match service unavailable.');
    sql('SELECT 1 AS ok').get();
    res.json({ status: 'ok' });
  });
  app.get('/api/voice', (_req, res) => res.json({ enabled: voice.enabled }));
  app.post('/api/voice', (req, res, next) => {
    if (limit(req, res, voiceRate)) return;
    if (!req.is('audio/wav')) return fail(res, 415, 'Send a WAV voice recording.');
    next();
  }, express.raw({ type: 'audio/wav', limit: voiceLimit, inflate: false }), async (req, res) => {
    const upload = new AbortController();
    res.once('close', () => upload.abort());
    const { status, ...result } = await voice.transcribe(req.body, upload.signal);
    if (!upload.signal.aborted) res.status(status).json(result);
  });

  app.get('/api/auth/options', (_req, res) => res.json({
    emailVerification: verification.enabled, passwordReset: passwordReset.enabled,
    localMailbox: verification.local, providers: social.providers,
    socialSignIn: { origin: social.origin, statuses: social.statuses },
  }));
  app.get('/api/auth/session', identify, (req, res) => res.json(sessionDetails(req.user)));
  app.post('/api/auth/session', identify, (req, res) => {
    const header = req.get('authorization');
    if (!header || !sameOrigin(req)) return fail(res, 403, 'This request must come from Krikbuzz.');
    saveBrowserSession(req, res, header.slice(7));
    res.json(sessionDetails(req.user));
  });
  app.use('/api/auth/social', (req, res, next) => {
    if (!limit(req, res, authLimit)) next();
  }, social.router);
  app.post('/api/auth/email/send', identify, async (req, res) => {
    if (limit(req, res, codeLimit)) return;
    const result = await verification.issue(req.user);
    if (result.seconds) res.set('Retry-After', String(result.seconds));
    if (result.status === 'limited') return fail(res, 429, 'Wait before requesting another code.');
    if (result.status === 'unavailable') return fail(res, 503, 'The email service could not deliver a code. Try again shortly.');
    if (result.status === 'disabled') return fail(res, 503, 'Email verification is unavailable.');
    res.json({ status: result.status, retryAfter: result.seconds ?? 0 });
  });
  app.post('/api/auth/email/verify', identify, (req, res) => {
    if (limit(req, res, codeLimit)) return;
    const result = verification.verify(req.user, req.body?.code);
    if (result === 'expired') return fail(res, 410, 'That code has expired. Request a new code.');
    if (result === 'locked') return fail(res, 429, 'Too many guesses. Request a new code.');
    if (result !== 'verified') return fail(res, 400, 'Enter the correct six-digit code.');
    const updated = auth.byId(req.user.id);
    const session = sessionFor(updated, req, res);
    auth.revoke(req.sessionHeader);
    res.json(session);
  });

  app.post('/api/auth/password/forgot', (req, res) => {
    if (limit(req, res, resetSendLimit)) return;
    const email = emailAddress(req.body?.email);
    if (!email) return fail(res, 400, 'Enter a valid email address.');
    if (!passwordReset.enabled) return fail(res, 503, 'Password reset emails are unavailable right now.');
    res.status(202).json({ status: 'accepted' });
    setImmediate(() => {
      if (stopping) return;
      void passwordReset.issue(email).catch(() => console.warn(JSON.stringify({ event: 'password_reset_issue_failed' })));
    });
  });
  app.post('/api/auth/password/reset', async (req, res) => {
    if (limit(req, res, resetConfirmLimit)) return;
    if (!passwordReset.enabled) return fail(res, 503, 'Password reset emails are unavailable right now.');
    const email = emailAddress(req.body?.email);
    const { code, password } = req.body ?? {};
    if (!email || typeof code !== 'string' || !/^\d{8}$/.test(code) || !validPassword(password)) {
      return fail(res, 400, 'Enter your email, eight-digit code and a password of 10–128 characters.');
    }
    if (!await passwordReset.reset(email, code, password)) return fail(res, 400, 'That code is invalid or expired. Request a new code if needed.');
    res.clearCookie(cookieName, cookieOptions(req));
    res.status(204).end();
  });

  app.post('/api/auth/signup', async (req, res) => {
    if (limit(req, res, authLimit)) return;
    const email = emailAddress(req.body?.email);
    const password = req.body?.password;
    const name = inputText(req.body?.name, 40);
    if (!email || !validPassword(password) || !name) return fail(res, 400, 'Enter an email, a name, and a password of 10–128 characters.');
    const user = await auth.add(email, password, name);
    if (!user) return fail(res, 409, 'An account already exists for that email.');
    res.status(201).json(sessionFor(user, req, res));
  });
  app.post('/api/auth/login', async (req, res) => {
    if (limit(req, res, authLimit)) return;
    const email = emailAddress(req.body?.email);
    const password = req.body?.password;
    if (!email || !validPassword(password, 1)) return fail(res, 401, 'Email or password is incorrect.');
    const user = await auth.check(email, password);
    if (!user || auth.byId(user.id)?.password_hash !== user.password_hash) return fail(res, 401, 'Email or password is incorrect.');
    res.json(sessionFor(user, req, res));
  });
  app.post('/api/auth/logout', identify, (req, res) => {
    auth.revoke(req.sessionHeader);
    res.clearCookie(cookieName, cookieOptions(req));
    res.status(204).end();
  });

  const cacheReference = res => res.set('Cache-Control', 'public, max-age=300, stale-while-revalidate=900');
  app.get('/api/cricket/rankings', (_req, res) => cacheReference(res).json(reference.overview));
  app.get('/api/cricket/records', (_req, res) => cacheReference(res).json({ scopes: records.scopes }));
  app.get('/api/cricket/teams/:code', (req, res) => {
    const team = reference.team(req.params.code);
    if (!team) return fail(res, 404, 'Team profile not found.');
    cacheReference(res).json(team);
  });

  app.get('/api/international', (_req, res) => res.json(international.overview()));
  const internationalId = /^(?:wiki-[a-f0-9]{20}|(?:cs|sr)-\d{1,20})$/;
  app.get('/api/international/:id', (req, res) => {
    const match = internationalId.test(req.params.id) ? international.match(req.params.id) : null;
    if (!match) return fail(res, 404, 'Match not found.');
    res.json({ ...match, squads: matchSquads(match) });
  });
  const answerReference = async (question, checkSource) => {
    const historical = answerCricketHistory(question);
    if (historical) return historical;
    const record = await records.answer(question, checkSource);
    if (!record) return reference.answer(question, true);
    const { needsLookup, ...answer } = record;
    if (needsLookup && !checkSource) return await research.answer(question) ?? answer;
    return answer;
  };
  const answerKnowledge = async question => await knowledge.answer(question) ?? await research.answer(question);
  app.post(['/api/international/ask', '/api/international/:id/ask'], async (req, res) => {
    if (limit(req, res, askLimit)) return;
    const question = inputText(req.body?.question, 300);
    if (!question) return fail(res, 400, 'Enter a question of 1–300 characters.');
    const id = req.params.id;
    const match = id && internationalId.test(id) ? international.match(id) : null;
    if (id && !match) return fail(res, 404, 'Match not found.');
    const referenceAnswer = await answerReference(question, req.body?.checkSource === true);
    if (referenceAnswer) return res.json(referenceAnswer);
    const fixture = answerFixture(question, international.overview);
    if (fixture) return res.json(fixture);
    const matchAnswer = match && answerInternationalMatch(question, match, matchSquads(match));
    if (matchAnswer) return res.json({ answer: matchAnswer });
    const topic = await answerKnowledge(question);
    res.json(topic ?? { answer: 'I don’t have enough cricket data to answer that. Select an international match for match statistics, or ask about a ranking, record, player, tournament, ground or cricket rule.' });
  });

  app.get('/api/cricket', (_req, res) => res.json(cricket.overview()));
  app.get('/api/matches', (_req, res) => {
    const summary = sql('SELECT * FROM innings_summaries WHERE match_id = ? ORDER BY innings DESC LIMIT 1').get(matchId);
    res.json({ matches: [{
      id: matchId, status: 'live', teams: teams.map(({ code, name, bowlers }) => ({ code, name, bowlers })),
      squads: simulatorSquads,
      maxOvers, latestBall: latest ?? null, predictionWindow: predictionWindow(latest),
      latestSummary: summaryFromRow(summary), aiEnabled: ai.configured,
    }] });
  });

  const matches = express.Router();
  app.use('/api/matches/:id', (req, res, next) => {
    if (req.params.id !== matchId) return fail(res, 404, 'Match not found.');
    next();
  }, matches);

  matches.get('/head', (_req, res) => res.json({ seq: latest?.seq ?? 0 }));
  matches.get('/overs', (_req, res) => {
    const game = latest?.score.game ?? 0;
    res.json({ game, deliveries: readGameDeliveries(game) });
  });
  matches.get('/balls', (req, res) => {
    const head = latest?.seq ?? 0;
    const requestedThrough = sequence(req.query.through ?? String(head));
    if (requestedThrough === null) return fail(res, 400, 'Through must be a non-negative integer.');
    const through = Math.min(requestedThrough, head);
    if (req.query.since === undefined && req.query.limit !== undefined) {
      const count = sequence(req.query.limit);
      if (!count || count > 100) return fail(res, 400, 'Limit must be between 1 and 100.');
      const balls = sql('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT ?')
        .all(matchId, count).map(readBall).reverse();
      return res.json({ balls });
    }
    const since = sequence(req.query.since ?? '0');
    if (since === null) return fail(res, 400, 'Since must be a non-negative integer.');
    if (since >= through) return res.json({ balls: [] });
    function* pages() {
      yield '{"balls":[';
      let cursor = since;
      while (cursor < through) {
        const page = readAfter(cursor, through);
        if (!page.length) break;
        yield (cursor === since ? '' : ',') + page.map(ball => JSON.stringify(ball)).join(',');
        cursor = page.at(-1).seq;
      }
      yield ']}';
    }
    res.type('json');
    const stream = Readable.from(pages());
    res.on('close', () => stream.destroy());
    stream.on('error', error => {
      report('http_replay_failed', error);
      res.destroy(error);
    });
    stream.pipe(res);
  });

  matches.get('/push', (_req, res) => res.json({ publicKey: push.publicKey }));
  matches.post('/push', authenticate, (req, res) => {
    if (limit(req, res, pushLimit, req.user.id)) return;
    const result = push.subscribe(req.user.id, req.body);
    if (result === 'unavailable') return fail(res, 503, 'Wicket alerts are unavailable.');
    if (result === 'invalid') return fail(res, 400, 'This browser did not supply a supported push subscription.');
    if (result === 'conflict') return fail(res, 409, 'Turn off this browser’s existing alerts before enabling them for this account.');
    if (result === 'capacity') return fail(res, 409, 'The wicket alert subscription limit has been reached.');
    res.status(204).end();
  });
  matches.delete('/push', (req, res) => {
    if (limit(req, res, pushLimit)) return;
    if (!push.unsubscribe(req.body)) return fail(res, 400, 'Invalid push subscription.');
    res.status(204).end();
  });

  matches.get('/leaderboard', (_req, res) => res.json({ leaderboard: leaderboard() }));
  matches.get('/predictions', authenticate, (req, res) => {
    const rows = sql(`
      SELECT innings, over, bucket, points, voided FROM predictions
      WHERE match_id = ? AND user_id = ? ORDER BY innings DESC, over DESC LIMIT 50
    `).all(matchId, req.user.id);
    res.json({ predictions: rows.map(({ voided, ...row }) => ({ ...row, bucket: buckets[row.bucket], ...(voided ? { voided: true } : {}) })) });
  });
  matches.post('/predictions', authenticate, (req, res) => {
    if (limit(req, res, predictLimit, req.user.id)) return;
    const { innings, over, bucket } = req.body ?? {};
    const choice = buckets.indexOf(bucket);
    if (!Number.isSafeInteger(innings) || innings < 1 || !Number.isInteger(over) || over < 1 || over > maxOvers || choice < 0) {
      return fail(res, 400, 'Choose a valid innings, over, and runs bucket.');
    }
    const available = predictionWindow(latest);
    if (innings !== available.innings || over !== available.over) return fail(res, 409, 'Predictions are open only for the upcoming over.');
    const result = sql(`
      INSERT INTO predictions(match_id, innings, over, user_id, bucket) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(match_id, innings, over, user_id) DO NOTHING
    `).run(matchId, innings, over, req.user.id, choice);
    if (!result.changes) return fail(res, 409, 'You already predicted this over.');
    res.status(201).json({ prediction: { innings, over, bucket, points: null } });
  });

  matches.get('/chat', (_req, res) => {
    const messages = sql(`
      SELECT chat.id, chat.user_id AS userId, users.name, chat.text, chat.at
      FROM chat JOIN users ON chat.user_id = users.id WHERE chat.match_id = ? ORDER BY chat.id DESC LIMIT 50
    `).all(matchId).reverse();
    res.json({ messages });
  });
  matches.post('/chat', authenticate, async (req, res) => {
    const text = inputText(req.body?.text, 400);
    if (!text) return fail(res, 400, 'Enter a message of 1–400 characters.');
    if (limit(req, res, chatLimit, req.user.id)) return;
    const decision = await ai.moderation(text);
    if (decision === 'block') return fail(res, 422, 'That message didn’t pass moderation.');
    if (decision !== 'allow') return fail(res, 503, 'Moderation is temporarily unavailable.');
    if (limit(req, res, roomChatLimit, matchId)) return;
    const at = new Date().toISOString();
    const id = sql('INSERT INTO chat(match_id, user_id, text, at) VALUES(?, ?, ?, ?)')
      .run(matchId, req.user.id, text, at).lastInsertRowid;
    const message = { id, userId: req.user.id, name: req.user.name, text, at };
    broadcast({ type: 'chat', message });
    res.status(201).json({ message });
  });
  matches.post('/ask', async (req, res) => {
    if (limit(req, res, askLimit)) return;
    const question = inputText(req.body?.question, 300);
    if (!question) return fail(res, 400, 'Enter a question of 1–300 characters.');
    const referenceAnswer = await answerReference(question, req.body?.checkSource === true);
    if (referenceAnswer) return res.json(referenceAnswer);
    const fixture = answerFixture(question, international.overview);
    if (fixture) return res.json(fixture);
    const over = requestedOver(question);
    if (over && !/\b(?:will|would|predict|prediction|odds)\b/i.test(question)) {
      const innings = demoOvers(readGameDeliveries(latest?.score.game)).map(row => ({
        ...row, team: teams.find(team => team.code === row.team)?.name ?? row.team,
      }));
      return res.json({ answer: answerOvers(question, innings, over) });
    }
    const classified = await groundedIntent(askAI, question);
    if (classified === 'unsupported') {
      const topic = await answerKnowledge(question);
      if (topic) return res.json(topic);
    }
    const ball = latest;
    const scores = ball ? [ball.score, ball.score.firstInnings].filter(Boolean) : [];
    res.json({ answer: answerFromFacts(classified, ball, topScorers(scores)) });
  });
  matches.post('/simulate', authenticate, (req, res) => {
    if (req.user.role !== 'admin') return fail(res, 403, 'Admin access is required.');
    if (limit(req, res, simulateLimit, req.user.id)) return;
    res.json({ ball: simulate() });
  });

  app.use('/api', (_req, res) => fail(res, 404, 'Endpoint not found.'));
  app.get('/login', (_req, res) => res.sendFile('login.html', { root: publicDir }));
  app.get(['/rankings', '/rankings.html'], (_req, res) => {
    res.links({ describedby: 'https://github.com/jayavarman-123/India-AI-Open#national-squads-and-world-rankings' });
    res.sendFile('rankings.html', { root: publicDir });
  });
  app.get('/teams/:code', (req, res) => {
    const team = reference.team(req.params.code);
    if (!team) return res.status(404).send('Team profile not found.');
    res.sendFile('team.html', { root: publicDir });
  });
  app.get(['/', '/cricket', '/cricket.html'], (_req, res) => {
    res.links({ describedby: 'https://github.com/jayavarman-123/India-AI-Open#international-match-centre' });
    res.sendFile('cricket.html', { root: publicDir });
  });
  app.get('/demo', (_req, res) => res.sendFile('index.html', { root: publicDir }));
  app.use(express.static(publicDir, { maxAge: 0 }));
  app.use((_req, res) => res.status(404).send('Page not found.'));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'Malformed JSON.');
    if (error.type === 'entity.too.large') return fail(res, 413, 'Request body is too large.');
    report('request_failed', error);
    return fail(res, 500, 'Something went wrong. Try again shortly.');
  });

  const maintenance = setInterval(() => {
    const now = Date.now();
    for (const limiter of [authLimit, codeLimit, resetSendLimit, resetConfirmLimit, chatLimit, roomChatLimit, askLimit, voiceRate, predictLimit, pushLimit, simulateLimit]) limiter.clean(now);
    try {
      auth.clean(now);
      verification.clean(now);
      passwordReset.clean(now);
      social.clean(now);
      push.expire(now);
    } catch (error) {
      report('session_cleanup_failed', error);
    }
  }, 60_000);
  maintenance.unref();

  let timer;
  if (autoSimulate) {
    if (!latest) simulate();
    timer = setInterval(() => {
      try {
        simulate();
      } catch (error) {
        report('simulation_failed', error);
      }
    }, intervalMs);
    timer.unref();
  }

  return {
    server, simulate,
    async stop() {
      if (stopping) return;
      stopping = true;
      clearInterval(timer);
      clearInterval(maintenance);
      commentary.stop();
      hub.stop();
      push.stop();
      international.stop();
      reference.stop();
      records.stop();
      if (server.listening) {
        const closed = new Promise(resolve => server.close(resolve));
        const deadline = setTimeout(() => server.closeAllConnections(), 4000);
        await closed;
        clearTimeout(deadline);
      }
      db.close();
    },
  };
}
