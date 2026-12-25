const legacyKeys = ['krikbuzz-account-v1', 'krikbuzz-email-pending-v1'];

export async function currentAccount() {
  const path = '/api/auth/session';
  const signal = AbortSignal.timeout(5000);
  let response = await fetch(path, { signal });
  if (response.status === 401) {
    for (const key of legacyKeys) {
      let token;
      try { token = JSON.parse(sessionStorage.getItem(key))?.token; } catch {}
      if (!token) continue;
      response = await fetch(path, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, signal });
      if (response.status !== 401) break;
    }
  }
  if (!response.ok && response.status !== 401) throw new Error('Could not check sign-in status.');
  for (const key of legacyKeys) {
    try { sessionStorage.removeItem(key); } catch {}
  }
  return response.ok ? response.json() : null;
}
