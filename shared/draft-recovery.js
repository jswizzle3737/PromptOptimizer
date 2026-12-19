/**
 * Tab-scoped draft snapshot helpers for the in-page optimizer modal.
 * Pure ES module with zero external dependencies and no chrome.storage schema impact.
 */

export const DRAFT_KEY_PREFIX = 'pc_draft_v1:';
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const DRAFT_MAX_BYTES = 20 * 1024;
export const DRAFT_SAVE_DEBOUNCE_MS = 400;

const FUTURE_SKEW_MS = 60 * 1000;
const encoder = new TextEncoder();

/**
 * Build a deterministic sessionStorage key scoped to origin + pathname.
 * Query strings and hashes are excluded so navigation params do not orphan drafts.
 */
export function buildDraftKey(origin, pathname = '/') {
  const cleanOrigin = String(origin ?? '').trim().replace(/\/+$/, '');
  if (!cleanOrigin) return null;
  const rawPath = String(pathname ?? '/').split(/[?#]/)[0] || '/';
  const cleanPath = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  return `${DRAFT_KEY_PREFIX}${cleanOrigin}${cleanPath}`;
}

export function clearDraftSnapshot(storage, key) {
  if (!storage || !key) return { ok: false, reason: 'unavailable' };
  try {
    storage.removeItem(key);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'storage-error', error: err?.name || 'Error' };
  }
}

export function saveDraftSnapshot(storage, key, text, now = Date.now()) {
  if (!storage || !key) return { ok: false, reason: 'unavailable' };
  const value = String(text ?? '');
  if (!value.trim()) {
    const cleared = clearDraftSnapshot(storage, key);
    return cleared.ok ? { ok: true, cleared: true } : cleared;
  }
  const bytes = encoder.encode(value).length;
  if (bytes > DRAFT_MAX_BYTES) {
    return { ok: false, reason: 'too-large', bytes, maxBytes: DRAFT_MAX_BYTES };
  }
  const payload = JSON.stringify({ v: 1, text: value, savedAt: now });
  try {
    storage.setItem(key, payload);
    return { ok: true, bytes, savedAt: now };
  } catch (err) {
    const isQuota = err?.name === 'QuotaExceededError' || err?.code === 22 || err?.code === 1014;
    return {
      ok: false,
      reason: isQuota ? 'quota' : 'storage-error',
      error: err?.name || 'Error'
    };
  }
}

export function loadDraftSnapshot(storage, key, now = Date.now()) {
  if (!storage || !key) return null;
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    clearDraftSnapshot(storage, key);
    return null;
  }
  if (
    !parsed ||
    parsed.v !== 1 ||
    typeof parsed.text !== 'string' ||
    !parsed.text.trim() ||
    typeof parsed.savedAt !== 'number' ||
    !Number.isFinite(parsed.savedAt)
  ) {
    clearDraftSnapshot(storage, key);
    return null;
  }
  if (now - parsed.savedAt > DRAFT_TTL_MS || parsed.savedAt > now + FUTURE_SKEW_MS) {
    clearDraftSnapshot(storage, key);
    return null;
  }
  return { text: parsed.text, savedAt: parsed.savedAt };
}

export function isRecoverableDraft(snapshot, currentText = '') {
  if (!snapshot || typeof snapshot.text !== 'string') return false;
  const saved = snapshot.text.trim();
  if (!saved) return false;
  return saved !== String(currentText ?? '').trim();
}

export function formatDraftAge(savedAt, now = Date.now()) {
  const diffMs = Math.max(0, now - Number(savedAt || 0));
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  return `${hours}h ago`;
}
