import { readFileSync } from 'node:fs';
import { teams as demoTeams } from './cricket.js';
import { teamProfiles, worldRecords } from './reference/profiles.js';

const checkedIn = new URL('./reference/rankings.json', import.meta.url);
const formatLabels = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
const categories = ['team', 'batting', 'bowling', 'allrounder'];
const formats = { mens: ['test', 'odi', 't20i'], womens: ['odi', 't20i'] };
const expected = new Set(Object.entries(formats).flatMap(([division, matches]) =>
  matches.flatMap(format => categories.map(category => [division, format, category].join('/')))));
const text = (value, length) => typeof value === 'string' && value.trim() === value && value.length > 0 &&
  value.length <= length && !/[\u0000-\u001f]/.test(value);
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;

function safeSource(value) {
  if (!text(value, 500)) return false;
  const parsed = URL.parse(value);
  return parsed?.protocol === 'https:' && !parsed.username && !parsed.password;
}

export function validateRankingSnapshot(value) {
  if (!value || !isoDate(value.capturedAt) || !text(value.publisher, 100) ||
      !safeSource(value.overview) || !Array.isArray(value.groups) || value.groups.length !== expected.size) {
    throw new Error('Invalid world ranking snapshot metadata.');
  }
  const seen = new Set();
  const groups = value.groups.map(({ division, format, category, source, rows }) => {
    const key = [division, format, category].join('/');
    if (!expected.has(key) || seen.has(key) || !safeSource(source) ||
        !Array.isArray(rows) || !rows.length || rows.length > 250) {
      throw new Error('Invalid ranking table: ' + key);
    }
    seen.add(key);
    const names = new Set();
    const normalized = rows.map(({ rank, name, team, rating }, index) => {
      const previousRank = rows[index - 1]?.rank;
      const previousRating = rows[index - 1]?.rating;
      const identity = team + '/' + name;
      const validPlace = rank === index + 1 || (index > 0 && rank === previousRank);
      if (!validPlace || !Number.isInteger(rating) || rating < 0 || (index > 0 && rating > previousRating) ||
          !text(name, 100) || !text(team, 80) || names.has(identity)) {
        throw new Error('Invalid ranking row in ' + key + ' at index ' + index);
      }
      names.add(identity);
      return { rank, name, team, rating };
    });
    return { division, format, category, source, rows: normalized };
  });
  return { capturedAt: value.capturedAt, publisher: value.publisher, overview: value.overview, groups };
}

function readSnapshot(path) {
  return validateRankingSnapshot(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
}

function leaderAnswer(snapshot, question) {
  const query = question.toLowerCase().replace(/[’']/g, '');
  if (!/\b(?:number\s*(?:one|1)|no\.?\s*1|top|best)(?!\s*\d)\b|#1\b/.test(query)) return null;
  // A ranking answer is available only when both format and category are explicit.
  const format = /\b(?:t20i?|twenty20)\b/.test(query) ? 't20i'
    : /\b(?:odis?|one[ -]day)\b/.test(query) ? 'odi'
    : /\btests?\b/.test(query) ? 'test' : null;
  const category = /\ball[ -]?rounders?\b/.test(query) ? 'allrounder'
    : /\bbowl(?:ers?|ing)\b/.test(query) ? 'bowling'
    : /\b(?:batters?|batting|batsm[ae]n)\b/.test(query) ? 'batting'
    : /\bteams?\b/.test(query) ? 'team' : null;
  if (!format || !category) return null;
  const division = /\b(?:womens?|female)\b/.test(query) ? 'womens' : 'mens';
  const gender = division === 'mens' ? 'men’s' : 'women’s';
  const group = snapshot.groups.find(item => item.format === format && item.division === division && item.category === category);
  if (!group) return 'The ICC snapshot does not include ' + gender + ' ' + formatLabels[format] + ' rankings.';
  const leaders = group.rows.filter(row => row.rank === 1);
  const names = leaders.map(row => category === 'team' ? row.name : row.name + ' (' + row.team + ')').join(' and ');
  return 'In the ICC snapshot captured ' + snapshot.capturedAt + ', ' + names +
    (leaders.length === 1 ? ' is' : ' share') + ' No. 1 in ' + gender + ' ' + formatLabels[format] + ' ' +
    (category === 'allrounder' ? 'all-rounder' : category) + ' rankings with a rating of ' + leaders[0].rating + '.';
}

export function createCricketReference(path) {
  let snapshot = readSnapshot(checkedIn);
  if (path) {
    try {
      const supplied = readSnapshot(path);
      if (supplied.capturedAt < snapshot.capturedAt) throw new Error('An older edition cannot replace the bundled snapshot.');
      snapshot = supplied;
    } catch {
      console.warn(JSON.stringify({ event: 'world_rankings_override_rejected' }));
    }
  }
  return {
    overview: { ...snapshot, records: worldRecords },
    answer: question => leaderAnswer(snapshot, question),
    team(code) {
      if (typeof code !== 'string' || !/^[a-z]{3}$/i.test(code)) return null;
      const normalized = code.toUpperCase();
      if (!Object.hasOwn(teamProfiles, normalized)) return null;
      const profile = teamProfiles[normalized];
      const squads = profile.squads.map(squad => {
        const bench = squad.xi ? squad.squad.filter(name => !squad.xi.includes(name)).map(name =>
          ({ name, status: squad.unavailable?.[name] ?? 'Outside the XI' })) : null;
        const { unavailable, ...display } = squad;
        return { ...display, bench };
      });
      const ranks = snapshot.groups.filter(group => group.division === 'mens' && group.category === 'team')
        .map(group => {
          const row = group.rows.find(entry => entry.name === profile.name);
          return { format: group.format, rank: row?.rank ?? null, rating: row?.rating ?? null, source: group.source };
        });
      const demo = demoTeams.find(entry => entry.code === normalized);
      return {
        ...profile, squads, ranks, rankingsDate: snapshot.capturedAt,
        demoLineup: demo.players,
      };
    },
  };
}
