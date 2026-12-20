/**
 * Tab-scoped draft snapshots stored in the extension's private session area.
 * The content script uses the pure page/age helpers; only the worker persists.
 */
export const DRAFT_KEY_PREFIX = 'pc_private_draft_v1:';
export const LEGACY_DRAFT_KEY_PREFIX = 'pc_draft_v1:';
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const DRAFT_MAX_BYTES = 20 * 1024;
export const DRAFT_SAVE_DEBOUNCE_MS = 400;

const FUTURE_SKEW_MS = 60 * 1000;
const encoder = new TextEncoder();

export function draftPage(url) {
  try {
    const { protocol, origin, pathname } = new URL(url);
    return protocol === 'https:' || protocol === 'http:' ? origin + pathname : null;
  } catch { return null; }
}

function tabPrefix(tabId) {
  return Number.isSafeInteger(tabId) && tabId >= 0 ? DRAFT_KEY_PREFIX + tabId + ':' : null;
}

export function buildDraftKey(tabId, page) {
  const prefix = tabPrefix(tabId);
  const route = draftPage(page);
  return prefix && route ? prefix + route : null;
}

// A history.pushState navigation can retain the original document URL in
// MessageSender. Authorize the extension frame and its origin first; the live
// tabs.get result, not the sender's cached pathname, selects the draft route.
export function authorizedDraftSender(sender, runtimeId, page) {
  if (!runtimeId || sender?.id !== runtimeId || sender.frameId !== 0 ||
      !tabPrefix(sender.tab?.id) || sender.tab.incognito ||
      (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active')) return false;
  if (typeof page !== 'string' || draftPage(page) !== page || !draftPage(sender.url) ||
      !draftPage(sender.tab.url)) return false;
  const origin = new URL(page).origin;
  return new URL(sender.url).origin === origin && new URL(sender.tab.url).origin === origin &&
    (sender.origin === undefined || sender.origin === origin);
}

export function senderDraftKey(sender, runtimeId, page, liveTab) {
  if (!authorizedDraftSender(sender, runtimeId, page) || !liveTab ||
      liveTab.id !== sender.tab.id || liveTab.incognito || draftPage(liveTab.url) !== page) return null;
  return buildDraftKey(liveTab.id, draftPage(liveTab.url));
}

export async function clearDraftSnapshot(storage, key) {
  if (!storage || !key) return { ok: false, reason: 'unavailable' };
  try {
    await storage.remove(key);
    return { ok: true };
  } catch {
    return { ok: false, reason: 'storage-error' };
  }
}

export async function clearTabDraftSnapshots(storage, tabId) {
  const prefix = tabPrefix(tabId);
  if (!storage || !prefix) return;
  const keys = (await storage.getKeys()).filter(key => key.startsWith(prefix));
  if (keys.length) await storage.remove(keys);
}

export async function saveDraftSnapshot(storage, key, text, now = Date.now()) {
  if (!storage || !key || typeof text !== 'string') return { ok: false, reason: 'unavailable' };
  if (!text.trim()) {
    const cleared = await clearDraftSnapshot(storage, key);
    return cleared.ok ? { ok: true, cleared: true } : cleared;
  }
  const bytes = encoder.encode(text).length;
  if (bytes > DRAFT_MAX_BYTES) {
    return { ok: false, reason: 'too-large', bytes, maxBytes: DRAFT_MAX_BYTES };
  }
  try {
    await storage.set({ [key]: { v: 1, text, savedAt: now } });
    return { ok: true, bytes, savedAt: now };
  } catch (err) {
    const isQuota = err?.name === 'QuotaExceededError' || err?.code === 22 ||
      err?.code === 1014 || /quota/i.test(err?.message || '');
    return { ok: false, reason: isQuota ? 'quota' : 'storage-error' };
  }
}

// Validate the timestamp again when a user accepts an already displayed offer.
export function isFreshDraft(snapshot, now = Date.now()) {
  const savedAt = snapshot?.savedAt;
  return typeof savedAt === 'number' && Number.isFinite(savedAt) &&
    now - savedAt <= DRAFT_TTL_MS && savedAt <= now + FUTURE_SKEW_MS;
}

// Opportunistic cleanup on opening recovery, without a new alarm permission.
// Browser restart and tab-close cleanup are the remaining deletion boundaries.
export async function clearExpiredDraftSnapshots(storage, now = Date.now()) {
  const keys = (await storage.getKeys()).filter(key => key.startsWith(DRAFT_KEY_PREFIX));
  if (!keys.length) return;
  const values = await storage.get(keys);
  const expired = keys.filter(key => Object.hasOwn(values, key) && !isFreshDraft(values[key], now));
  if (expired.length) await storage.remove(expired);
}

export async function loadDraftSnapshot(storage, key, now = Date.now()) {
  if (!storage || !key) return null;
  const parsed = (await storage.get(key))[key];
  if (parsed === undefined) return null;
  if (
    !parsed ||
    parsed.v !== 1 ||
    typeof parsed.text !== 'string' ||
    !parsed.text.trim() ||
    encoder.encode(parsed.text).length > DRAFT_MAX_BYTES ||
    !isFreshDraft(parsed, now)
  ) {
    await clearDraftSnapshot(storage, key);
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
