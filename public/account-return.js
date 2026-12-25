export function safeAccountReturn(path) {
  if (typeof path !== 'string') return '/';
  return path === '/' || path === '/cricket' || /^\/demo(?:#(?:match|predict|leaderboard|fan-chat))?$/.test(path) ? path : '/';
}
