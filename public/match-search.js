const teamCodes = {
  afghanistan: 'afg', australia: 'aus', bangladesh: 'ban', england: 'eng', india: 'ind',
  ireland: 'ire', nepal: 'nep', netherlands: 'ned', 'new zealand': 'nz nzc',
  pakistan: 'pak', scotland: 'sco', 'south africa': 'sa rsa', 'sri lanka': 'sl',
  'united arab emirates': 'uae', 'united states': 'us usa', 'west indies': 'wi win', zimbabwe: 'zim',
};
const aliases = new Set(Object.values(teamCodes).flatMap(codes => codes.split(' ')));
const ignored = new Set(['vs', 'v', 'versus', 'against', 'and', 'of', 'the']);
const words = value => String(value ?? '').normalize('NFKD')
  .replace(/\p{Diacritic}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];

export function findInternationalMatches(lists, phase, { format, division, query }) {
  const terms = words(query).filter(term => !ignored.has(term));
  const matches = match => {
    if ((format && match.format !== format) || (division && match.division !== division)) return false;
    if (!terms.length) return true;
    const names = match.teams.map(name => words(name).join(' '));
    const fields = words([match.series, match.label, ...names, ...names.map(name => teamCodes[name])].join(' '));
    return terms.every(term => fields.some(field => aliases.has(term) ? field === term : field.startsWith(term)));
  };
  const current = lists[phase].filter(matches);
  if (current.length || !terms.length) return { rows: current, outsideView: false };
  const others = ['live', 'upcoming', 'results'].filter(key => key !== phase).flatMap(key => lists[key].filter(matches));
  const unique = new Map();
  for (const match of others) if (!unique.has(match.id)) unique.set(match.id, match);
  return { rows: [...unique.values()], outsideView: unique.size > 0 };
}
