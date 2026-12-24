export const formatNames = { test: 'Test', odi: 'ODI', t20i: 'T20I' };
export const categoryNames = { team: 'Teams', batting: 'Batting', bowling: 'Bowling', allrounder: 'All-rounders' };
const formatDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });

export const dateLabel = date => formatDate.format(new Date(date + 'T00:00:00Z'));
export const $ = id => document.getElementById(id);

export function element(tag, label, className) {
  const node = document.createElement(tag);
  if (label !== undefined) node.textContent = label;
  if (className) node.className = className;
  return node;
}

export function sourceLink(url, label) {
  const anchor = element('a', label, 'reference-link');
  anchor.href = url;
  return anchor;
}

export function option(value, label) {
  const item = element('option', label);
  item.value = value;
  return item;
}

export async function getReference(path) {
  const response = await fetch(path, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Reference data unavailable.');
  return response.json();
}
