const cases = [
  [/\b(?:world test championship|wtc)\b/i, 'wtc'],
  [/\b(?:champions trophy|icc knockout)\b/i, 'champions-trophy'],
  [/\basia cup\b/i, 'asia-cup'],
  [/\b(?:t20i?|twenty20)\b.*\bworld cups?\b|\bworld (?:twenty20|t20)\b/i, 't20-world-cup'],
  [/\bworld cups?\b/i, 'world-cup'],
];

export function competitionName(value) {
  if (/\b(?:under[ -]?19|qualifi\w*|warm[ -]?up|emerging|league [12]|region(?:al)? finals?|challenge league)\b/i.test(value)) return null;
  return cases.find(([pattern]) => pattern.test(value))?.[1] ?? null;
}

export const formats = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
export function eventTitle(competition, division, format) {
  const label = {
    'wtc': 'World Test Championship',
    'champions-trophy': 'Champions Trophy',
    'asia-cup': formats[format] + ' Asia Cup',
    't20-world-cup': 'T20 World Cup',
    'world-cup': 'ODI Cricket World Cup',
  }[competition];
  return label ? (division === 'womens' ? 'Women’s ' : 'Men’s ') + label : null;
}
