import { parse } from 'parse5';
import { walk, words } from './international-calendar.js';
import { getBytes } from './international-feed.js';

const icc = 'https://www.icc-cricket.com';
const tendulkar = '/hall-of-fame/hall-of-famers/hall-of-famer-sachin-tendulkar';
const muralitharan = '/hall-of-fame/hall-of-famers/hall-of-famer-muttiah-muralitharan';
const sources = {
  'mens/odi/centuries': {
    player: 'Virat Kohli',
    path: '/news/gill-hails-kohli-s-mature-knock-after-series-triumph',
    figure: /\bKohli\b.{0,100}?\bhis (\d{1,3})(?:st|nd|rd|th) in ODI cricket\b/i,
  },
  'mens/odi/individual': {
    player: 'Rohit Sharma',
    path: '/news/rohit-sharma-enters-elite-odi-run-club',
    figure: /\bunbeaten (\d{2,3}) against Sri Lanka\b.{0,130}?\bhighest individual score\b/i,
  },
  'mens/odi/runs': {
    player: 'Sachin Tendulkar', path: tendulkar, figure: /\bODIs\s*\(([\d,]+) runs\)/i,
  },
  'mens/test/runs': {
    player: 'Sachin Tendulkar', path: tendulkar, figure: /\bTests\s*\(([\d,]+) runs\)/i,
  },
  'mens/test/centuries': {
    player: 'Sachin Tendulkar', path: tendulkar, figure: /\b(\d+) centuries in Tests\b/i,
  },
  'mens/test/wickets': {
    player: 'Muttiah Muralitharan', path: muralitharan, figure: /\bin Tests\b.{0,80}?\b([\d,]+) wickets\b/i,
  },
  'mens/odi/wickets': {
    player: 'Muttiah Muralitharan', path: muralitharan, figure: /\bin ODIs\b.{0,110}?\b([\d,]+) (?:wickets|scalps)\b/i,
  },
  'mens/t20i/wickets': {
    player: 'Rashid Khan',
    path: '/news/rashid-makes-t20i-history-in-afghanistan-s-epic-comeback',
    figure: /\bRashid Khan\b.{0,100}?\b([\d,]+) T20I wickets\b/i,
  },
  'womens/odi/runs': {
    player: 'Mithali Raj',
    path: '/news/mithali-raj-the-record-breaker',
    figure: /\bat ([\d,]+) runs in \d+ matches, Raj is the highest run-scorer\b/i,
  },
  'womens/odi/wickets': {
    player: 'Jhulan Goswami',
    path: '/news/icc-congratulates-jhulan-goswami-for-an-excellent-career',
    figure: /\bGoswami\b.{0,100}?\b([\d,]+) wickets in \d+ ODIs\b/i,
  },
};

function recordEvidence({ division, format, metric, rows }) {
  const source = sources[[division, format, metric].join('/')];
  if (!source || rows.length !== 1 || rows[0].name !== source.player) return null;
  return { source, value: Number(rows[0].value.replace(/,/g, '')) };
}

export function createRecordVerifier({ fetcher = fetch, now = Date.now } = {}) {
  const saved = new Map();
  const pending = new Map();
  const tenMinutes = 10 * 60 * 1000;

  function retrieve(path) {
    const previous = saved.get(path);
    if (previous && previous.expires > now()) return Promise.resolve(previous);
    if (pending.has(path)) return pending.get(path);
    if (pending.size >= 2) return Promise.resolve(null);
    const deadline = AbortSignal.timeout(4000);
    const fetchWithinDeadline = (url, options) => fetcher(url, {
      ...options, signal: AbortSignal.any([options.signal, deadline]),
    });
    const request = getBytes(icc + path, 950_000, fetchWithinDeadline).then(bytes => {
      const article = parse(bytes.toString('utf8'));
      const paragraphs = [...walk(article, node => ['script', 'style', 'nav', 'footer'].includes(node.tagName))]
        .filter(node => /^(?:p|li|h[1-4])$/.test(node.tagName ?? '')).map(node => words(node));
      const checkedAt = now();
      const fetched = { paragraphs, checkedAt, expires: checkedAt + tenMinutes };
      saved.set(path, fetched);
      return fetched;
    }).catch(() => {
      saved.set(path, { paragraphs: [], expires: now() + 30_000 });
      return null;
    }).finally(() => pending.delete(path));
    pending.set(path, request);
    return request;
  }

  return {
    supported: record => Boolean(recordEvidence(record)),
    async check(record) {
      const evidence = recordEvidence(record);
      if (!evidence) return null;
      const { source, value } = evidence;
      const fetched = await retrieve(source.path);
      const article = icc + source.path;
      const match = fetched?.paragraphs.map(text => source.figure.exec(text)).find(Boolean);
      if (!match) return { status: 'unavailable', source: article };
      const figure = Number(match[1].replace(/,/g, ''));
      return {
        status: figure === value ? 'confirmed' : 'different',
        source: article, figure, checkedAt: new Date(fetched.checkedAt).toISOString(),
      };
    },
  };
}
