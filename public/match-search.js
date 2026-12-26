const teamCodes = {
  afghanistan: 'afg afghan', australia: 'aus australian aussies', bangladesh: 'ban bangladeshi',
  england: 'eng english', india: 'ind indian', ireland: 'ire irish', nepal: 'nep nepalese',
  netherlands: 'ned dutch', 'new zealand': 'nz nzl nzc kiwi kiwis',
  pakistan: 'pak pakistani', scotland: 'sco scottish', 'south africa': 'sa rsa proteas',
  'sri lanka': 'sl sri lankan', 'united arab emirates': 'uae', 'united states': 'us usa',
  'west indies': 'wi win windies west indian', zimbabwe: 'zim zimbabwean',
};
const aliases = new Set(Object.values(teamCodes).flatMap(codes => codes.split(' ')).filter(code => code.length <= 3));
const formats = { test: 'test tests', odi: 'odi odis one day international', t20i: 't20 t20i t20is twenty20 international' };
const divisions = { mens: 'men mens male m', womens: 'women womens female w' };
const ignored = new Set(['vs', 'v', 'versus', 'against', 'and', 'of', 'the']);
const words = value => String(value ?? '').normalize('NFKD')
  .replace(/\p{Diacritic}/gu, '').replace(/['’]s\b/gi, 's').toLowerCase().match(/[a-z0-9]+/g) ?? [];

function queryTerms(query) {
  const normalized = query.replace(/\b([a-z]{2,3})w\b/gi, (word, code) =>
    aliases.has(code.toLowerCase()) ? code + ' w' : word);
  return [...new Set(words(normalized).filter(term => !ignored.has(term)))];
}

export function findInternationalMatches(lists, phase, { format, division, query = '' }) {
  const terms = queryTerms(query);
  const matches = match => {
    if ((format && match.format !== format) || (division && match.division !== division)) return false;
    if (!terms.length) return true;
    const names = match.teams.map(name => words(name).join(' '));
    const fields = words([
      match.series, match.label, match.venue, match.date, formats[match.format], divisions[match.division],
      ...names, ...names.map(name => Object.hasOwn(teamCodes, name) ? teamCodes[name] : ''),
    ].join(' '));
    return terms.every(term => fields.some(field => aliases.has(term) || term.length === 1 ? field === term : field.startsWith(term)));
  };
  if (!terms.length) return { rows: lists[phase].filter(matches), groups: [], searching: false };
  const seen = new Set();
  const groups = [...new Set([phase, 'live', 'results', 'upcoming'])].flatMap(key => {
    const rows = lists[key].filter(match => {
      if (seen.has(match.id) || !matches(match)) return false;
      seen.add(match.id);
      return true;
    });
    return rows.length ? [{ phase: key, rows }] : [];
  });
  return { rows: groups.flatMap(group => group.rows), groups, searching: true };
}
