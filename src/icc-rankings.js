import { getBytes } from './international-feed.js';

const website = 'https://www.icc-cricket.com/rankings/bowling/mens/t20i';
const feed = 'https://assets-icc.sportz.io/cricket/v1/ranking';
const kinds = { team: 'team', batting: 'bat', bowling: 'bowl', allrounder: 'allrounder' };
const sixHours = 6 * 60 * 60_000;
const oneHour = 60 * 60_000;
const key = group => [group.division, group.format, group.category].join('/');

async function readTable(group, clientId, fetcher) {
  const url = new URL(feed);
  const format = group.format === 't20i' ? 't20' : group.format;
  url.search = new URLSearchParams({
    client_id: clientId, comp_type: format + (group.division === 'womens' ? 'w' : ''),
    lang: 'en', feed_format: 'json', type: kinds[group.category],
  });
  const json = JSON.parse((await getBytes(url, 512_000, fetcher, { Accept: 'application/json' })).toString('utf8'));
  const table = json.data?.['bat-rank'];
  if (!Array.isArray(table?.rank) || table.rank.length < 5 || typeof table.rank_date !== 'string') {
    throw new Error('Missing ICC ranking data.');
  }
  const isTeam = group.category === 'team';
  const rows = table.rank.filter((row, index) => index < 5 || Number(row.no) === 1).map(row => ({
    rank: Number(row.no),
    name: (isTeam ? row.Country : row['Player-name'])?.trim(),
    team: (isTeam ? row.Country : row.Country_name)?.trim(),
    rating: Number(isTeam ? row.Rating : row.Points),
  }));
  return { ...group, publishedAt: table.rank_date, rows };
}

export function startIccRankings({ sql, snapshot, validate, validateGroup, publish, fetcher = fetch, now = Date.now }) {
  const stored = sql("SELECT fetched_at, payload FROM international_feed WHERE source = 'icc-rankings'").get();
  let current = snapshot;
  let lastRead = 0;
  if (stored) {
    try {
      const cached = validate(JSON.parse(stored.payload));
      if (cached.capturedAt >= snapshot.capturedAt) {
        current = cached;
        publish(cached);
        lastRead = stored.fetched_at;
      }
    } catch { /* The next refresh can replace an invalid cache. */ }
  }

  let timer;
  let stopped = false;
  function schedule(delay) {
    timer = setTimeout(refresh, delay);
    timer.unref();
  }
  async function refresh() {
    let delay = sixHours;
    try {
      const html = (await getBytes(website, 900_000, fetcher)).toString('utf8').replaceAll('\\"', '"');
      // The publisher embeds a rotating public client identifier in its ranking widget.
      const clientId = html.match(/"clientId":"([a-z0-9+/=]{1,100})","siBaseUrl":"https:\/\/assets-icc\.sportz\.io\//i)?.[1];
      if (!clientId || stopped) throw new Error('ICC ranking widget unavailable.');
      const today = new Date(now()).toISOString().slice(0, 10);
      const groups = new Map(current.groups.map(group => [key(group), group]));
      let refreshed = 0;
      for (let index = 0; index < snapshot.groups.length && !stopped; index += 4) {
        await Promise.allSettled(snapshot.groups.slice(index, index + 4).map(async group => {
          const incoming = await readTable(group, clientId, fetcher);
          const previous = groups.get(key(group));
          if (incoming.publishedAt > today || incoming.publishedAt < (previous.publishedAt ?? '')) return;
          const normalized = validateGroup(incoming);
          groups.set(key(incoming), normalized);
          refreshed++;
        }));
      }
      if (stopped) return;
      if (!refreshed) throw new Error('No valid ICC ranking tables received.');
      const next = { ...snapshot, groups: [...groups.values()] };
      sql(`
        INSERT INTO international_feed(source, fetched_at, payload) VALUES ('icc-rankings', ?, ?)
        ON CONFLICT(source) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload
      `).run(now(), JSON.stringify(next));
      current = next;
      publish(next);
      if (refreshed < snapshot.groups.length) delay = oneHour;
    } catch (error) {
      if (!stopped) console.warn(JSON.stringify({ event: 'icc_rankings_refresh_failed', error: error.message }));
      delay = oneHour;
    } finally {
      if (!stopped) schedule(delay);
    }
  }
  schedule(lastRead ? Math.max(0, sixHours - Math.max(0, now() - lastRead)) : 0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
