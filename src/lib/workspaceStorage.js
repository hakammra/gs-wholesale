const PREFIX = 'gs_workspace_v1:';

export function workspaceStorageKey(userId, staffId, name) {
  return `${PREFIX}${userId || 'guest'}:${staffId || 'locked'}:${name}`;
}

export function readWorkspaceValue(storage, key, initialValue) {
  try {
    const raw = storage?.getItem(key);
    if (raw != null) {
      const saved = JSON.parse(raw);
      if (saved?.version === 1 && Object.hasOwn(saved, 'value')) return saved.value;
    }
  } catch { /* A blocked or full storage area must not break a form. */ }
  return typeof initialValue === 'function' ? initialValue() : initialValue;
}

export function writeWorkspaceValue(storage, key, value) {
  try { storage?.setItem(key, JSON.stringify({ version: 1, value })); } catch { /* Keep the live draft in memory. */ }
}

export function clearWorkspaceValues(storage) {
  try {
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index));
    keys.filter(key => key?.startsWith(PREFIX)).forEach(key => storage.removeItem(key));
  } catch { /* Storage may be unavailable in private browsing. */ }
}

// Used only to distinguish auth sessions, never to authorize a request.
export function workspaceAuthSessionKey(session) {
  if (!session?.user?.id) return null;
  try {
    const encoded = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(encoded));
    if (claims.session_id) return `${session.user.id}:${claims.session_id}`;
  } catch { /* Older sessions may not expose the session_id claim. */ }
  return session.user.id;
}
