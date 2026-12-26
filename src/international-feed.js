import {
  applyTourSummaries, dayInMs, dayStamp, matchKey, parseCalendar, parseTour, seasonAt, wikiEndpoint,
} from './international-calendar.js';
import { archiveUrl, readCricsheetArchive } from './international-scorecards.js';
import { normalizeLiveEvent } from './international-live.js';

const agent = 'KrikbuzzLive/1.0 (https://github.com/jayavarman-123/India-AI-Open)';
const calendarMs = 5 * 60_000;
const archiveMs = 3 * 60 * 60_000;
const liveMs = 60_000;

export async function getBytes(url, limit, fetcher, headers = {}, timeoutMs = 9_000) {
  let current = new URL(url);
  const origin = current.origin;
  const signal = AbortSignal.timeout(timeoutMs);
  for (let attempts = 0; attempts < 3; attempts++) {
    const response = await fetcher(current, {
      redirect: 'manual', signal, headers: { 'User-Agent': agent, ...headers },
    });
    if (response.status >= 300 && response.status < 400) {
      const next = URL.parse(response.headers.get('location') ?? '', current);
      await response.body?.cancel();
      if (!next || next.origin !== origin) throw new Error('Unexpected feed redirect.');
      current = next;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Feed returned HTTP ' + response.status);
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel();
      throw new Error('Feed exceeds response size limit.');
    }
    const chunks = [];
    let size = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > limit) throw new Error('Feed exceeds response size limit.');
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return Buffer.concat(chunks, size);
  }
  throw new Error('Feed redirected too many times.');
}

async function fetchCalendar(now, fetcher) {
  const from = dayStamp(now - 18 * dayInMs);
  const to = dayStamp(now + 42 * dayInMs);
  const seasons = [
    ...new Map([from, dayStamp(now), to].map(seasonAt).map(season => [season.title, season])).values(),
  ];
  const seasonResults = await Promise.allSettled(seasons.map(async season => {
    const html = (await getBytes(wikiEndpoint(season.title), 2_500_000, fetcher)).toString('utf8');
    return parseCalendar(html, season, from, to);
  }));
  const matches = [...new Map(seasonResults.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    .map(match => [match.id, match])).values()];
  if (!matches.length) throw new Error('International calendar was empty or unavailable.');
  const candidates = matches.filter(match => match.tour && match.date >= dayStamp(now - 8 * dayInMs) &&
      match.date <= dayStamp(now + 8 * dayInMs))
    .sort((a, b) => Math.abs(Date.parse(a.date) - now) - Math.abs(Date.parse(b.date) - now));
  const tours = [...new Map(candidates.map(match => [match.tour, match])).values()].slice(0, 8);
  const details = new Map();
  // Keep the number of concurrent requests to Wikimedia small.
  for (let index = 0; index < tours.length; index += 2) {
    await Promise.allSettled(tours.slice(index, index + 2).map(async match => {
      const html = (await getBytes(wikiEndpoint(match.tour), 2_000_000, fetcher)).toString('utf8');
      details.set(match.tour, parseTour(html, match.tour, seasonAt(match.date)));
    }));
  }
  return applyTourSummaries(matches, details);
}

function mergeSources(calendar, archive, live) {
  const matches = new Map(calendar.map(match => [match.id, match]));
  const aliases = new Map();
  const byKey = new Map();
  const byProvider = new Map();
  for (const match of calendar) {
    const key = matchKey(match);
    const sameDay = byKey.get(key) ?? [];
    sameDay.push(match.id);
    byKey.set(key, sameDay);
    if (match.providerId) byProvider.set(match.providerId, match.id);
  }
  for (const document of [...archive, ...live]) {
    const candidates = byKey.get(matchKey(document));
    const id = byProvider.get(document.providerId) ?? (candidates?.length === 1 ? candidates[0] : document.id);
    const previous = matches.get(id);
    // Completed archive data takes precedence over a stale live status.
    const sourceStatus = previous?.status === 'completed' && document.status === 'live' ? 'completed' : document.status;
    const mainScores = document.scorecard?.length ? document.scorecard
      : previous?.scorecard?.length ? previous.scorecard
      : document.score?.length ? document.score : previous?.score;
    const merged = {
      ...previous, ...document, id, result: document.result || previous?.result || '',
      status: sourceStatus, score: mainScores ?? [], tour: previous?.tour ?? null,
      endDate: previous?.endDate > document.endDate ? previous.endDate : document.endDate,
      playerOfMatch: document.playerOfMatch?.length ? document.playerOfMatch : previous?.playerOfMatch ?? [],
      sources: [...new Map([...(previous?.sources ?? []), ...document.sources].map(source => [source.name, source])).values()],
    };
    matches.set(id, merged);
    aliases.set(document.id, id);
  }
  return { matches, aliases };
}

const summarize = match => {
  const { scorecard, participants, tour, providerId, sportEventId, sources, toss, ...rest } = match;
  const scores = (match.score ?? scorecard ?? []).map(({ team, runs, wickets, overs, superOver, declared, forfeited }) =>
    ({ team, runs, wickets, overs, superOver, declared, forfeited }));
  return { ...rest, score: scores, hasScorecard: Boolean(scorecard?.length) };
};

export function createInternationalFeed({ sql }, {
  enabled = false, liveKey, liveAccess = 't', fetcher = fetch, now = Date.now,
} = {}) {
  if (liveKey && !['t', 'p'].includes(liveAccess)) throw new Error('Set CRICKET_LIVE_ACCESS to t or p.');
  const saved = new Map();
  for (const row of sql("SELECT source, fetched_at, payload FROM international_feed WHERE source IN ('calendar', 'archive', 'live')").all()) {
    try {
      const entries = JSON.parse(row.payload);
      if (Array.isArray(entries)) saved.set(row.source, { time: row.fetched_at, entries });
    } catch { /* A corrupt cache can be rebuilt from its source. */ }
  }
  let stopped = false;
  const timers = new Set();
  let activeRefreshes = 0;
  let index;

  function current() {
    const live = saved.get('live');
    const showLive = Boolean(liveKey && live && now() - live.time < 5 * liveMs);
    if (!index || index.showLive !== showLive) {
      index = {
        ...mergeSources(saved.get('calendar')?.entries ?? [], saved.get('archive')?.entries ?? [], showLive ? live.entries : []),
        showLive,
      };
    }
    return index;
  }

  function persist(source, entries) {
    if (stopped) return;
    const time = now();
    if (source === 'calendar') {
      const previous = new Map((saved.get(source)?.entries ?? []).map(match => [match.id, match]));
      entries = entries.map(match => {
        const old = previous.get(match.id);
        if (!old?.score?.length || match.score?.length || old.status !== match.status || old.result !== match.result) return match;
        return {
          ...match, score: old.score, playerOfMatch: old.playerOfMatch, scorecardUrl: old.scorecardUrl,
          providerId: old.providerId, sources: old.sources,
        };
      });
    }
    sql(`
      INSERT INTO international_feed(source, fetched_at, payload) VALUES (?, ?, ?)
      ON CONFLICT(source) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload
    `).run(source, time, JSON.stringify(entries));
    saved.set(source, { time, entries });
    index = null;
  }

  function refresh(source, interval, read) {
    async function tick() {
      if (stopped) return;
      activeRefreshes++;
      let delay = interval;
      try {
        const entries = await read();
        persist(source, entries);
        if (source === 'live' && !entries.some(match => match.status === 'live')) delay = 5 * interval;
      } catch (error) {
        if (!stopped) console.warn(JSON.stringify({ event: 'international_feed_refresh_failed', source, error: error.message }));
      } finally {
        activeRefreshes--;
      }
      if (!stopped) schedule(delay);
    }
    function schedule(delay) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        void tick();
      }, delay);
      timer.unref();
      timers.add(timer);
    }
    const cached = saved.get(source);
    const legacyArchive = source === 'archive' && cached?.entries.some(entry => !Array.isArray(entry.participants));
    const age = cached && !legacyArchive ? Math.max(0, now() - cached.time) : interval;
    schedule(Math.max(0, interval - age));
  }

  if (enabled) {
    refresh('calendar', calendarMs, () => fetchCalendar(now(), fetcher));
    refresh('archive', archiveMs, async () => readCricsheetArchive(await getBytes(archiveUrl, 4_000_000, fetcher)));
    if (liveKey) {
      const base = 'https://api.sportradar.com/cricket-' + liveAccess + '2/en/';
      const read = async path => JSON.parse((await getBytes(base + path, 2_000_000, fetcher,
        { Accept: 'application/json', 'x-api-key': liveKey })).toString('utf8'));
      refresh('live', liveMs, async () => {
        const payload = await read('schedules/live/schedule.json');
        const rows = payload.sport_events ?? payload.schedules;
        if (!Array.isArray(rows)) throw new Error('Unexpected live schedule format.');
        const candidates = rows.map(entry => ({ entry, match: normalizeLiveEvent(entry) })).filter(item => item.match);
        const stamps = await Promise.allSettled(candidates.slice(0, 6).map(({ entry, match }) =>
          read('matches/' + encodeURIComponent(match.sportEventId) + '/summary.json')
            .then(summary => normalizeLiveEvent(entry, summary) ?? match)));
        return candidates.map(({ match }, index) => stamps[index]?.status === 'fulfilled' ? stamps[index].value : match);
      });
    }
  }

  function freshness(source, interval) {
    const cached = saved.get(source);
    return {
      updatedAt: cached ? new Date(cached.time).toISOString() : null,
      stale: !cached || now() - cached.time > interval,
    };
  }

  function withFreshStatus(match, today) {
    if (match.status === 'scheduled' && match.date < today) return { ...match, status: 'pending' };
    return match;
  }

  return {
    overview() {
      const today = dayStamp(now());
      const from = dayStamp(now() - 18 * dayInMs);
      const to = dayStamp(now() + 42 * dayInMs);
      const rows = [...current().matches.values()].filter(match => match.endDate >= from && match.date <= to)
        .map(match => withFreshStatus(match, today));
      const results = rows.filter(match => match.status === 'completed').sort((a, b) => b.date.localeCompare(a.date)).slice(0, 72);
      const fixtures = rows.filter(match => ['scheduled', 'pending', 'postponed'].includes(match.status))
        .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 72);
      const liveMatches = rows.filter(match => match.status === 'live');
      return {
        live: liveMatches.map(summarize), upcoming: fixtures.map(summarize), results: results.map(summarize),
        status: {
          enabled, syncing: enabled && !saved.get('calendar') && activeRefreshes > 0, liveConfigured: Boolean(liveKey),
          calendar: freshness('calendar', 3 * calendarMs), archive: freshness('archive', 3 * archiveMs),
          live: freshness('live', 5 * liveMs),
        },
      };
    },
    match(id) {
      const { matches, aliases } = current();
      const match = matches.get(id) ?? matches.get(aliases.get(id));
      return match ? { ...summarize(withFreshStatus(match, dayStamp(now()))), sources: match.sources,
        scorecard: match.scorecard ?? [], participants: match.participants ?? [], toss: match.toss ?? null } : null;
    },
    stop() {
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
  };
}
