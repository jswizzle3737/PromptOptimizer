/**
 * Pure schema builders, validators, and merge helpers for PromptOptimizer Firestore sync.
 * Constants and patterns mirror firebase-blueprint.json and firestore.rules verbatim.
 * Zero Firebase SDK or DOM dependencies so this module can be unit-tested directly in Node.
 */

import { privateHistoryText } from './secrets.js';
import { normalizeLabels, deriveTitle, VERSION_LIMIT } from './library.js';
import { QUICK_ACTIONS, PROMPT_LANGUAGES } from './preferences.js';
import { THEMES, DEFAULT_THEME, migrateTheme } from './theme-picker.js';
import { MODES, DEFAULT_MODE } from './modes.js';
import { DEFAULT_INTENSITY } from './intensity.js';
import { clampMaxHistory, DEFAULT_SETTINGS } from './storage.js';
import { TARGET_PROFILES } from './target-profiles.js';
import { iconValue } from './icons.js';
import { CHAIN_LIMITS, normalizeChainStep, sortChains } from './chains.js';

/** Verbatim constraints from firebase-blueprint.json */
export const SCHEMA_LIMITS = Object.freeze({
  ID_PATTERN: /^[a-zA-Z0-9_-]+$/,
  SLUG_PATTERN: /^[a-z0-9-]+$/,
  ID_MAX: 128,
  EMAIL_MAX: 320,
  DISPLAY_NAME_MAX: 120,
  PHOTO_URL_MAX: 500,
  PROMPT_TITLE_MAX: 120,
  PROMPT_TEXT_MAX: 20000,
  PROMPT_LABELS_MAX: 10,
  PROMPT_LABEL_MAX: 32,
  FRAMEWORK_ID_MAX: 64,
  FRAMEWORK_NAME_MAX: 80,
  FRAMEWORK_TAGLINE_MAX: 240,
  FRAMEWORK_ICON_MAX: 32,
  FRAMEWORK_BODY_MAX: 8000,
  ENGINE_MAX: 64,
  HISTORY_TEXT_MAX: 20000,
  FAVORITE_ACTIONS_MAX: 11,
  SYNC_PROMPTS_LIMIT: 200,
  SYNC_FRAMEWORKS_LIMIT: 50,
  SYNC_HISTORY_LIMIT: 100,
  SYNC_TOMBSTONES_LIMIT: 200,
  SYNC_VERSIONS_LIMIT: 150,
  SYNC_PRESETS_LIMIT: 100,
  SYNC_CHAINS_LIMIT: 60,
  VERSION_NOTE_MAX: 80,
  PRESET_NAME_MAX: 60,
  PRESET_VALUES_JSON_MAX: 8000,
  CHAIN_TITLE_MAX: CHAIN_LIMITS.TITLE_MAX,
  CHAIN_DESCRIPTION_MAX: CHAIN_LIMITS.DESCRIPTION_MAX,
  CHAIN_STEPS_MAX: CHAIN_LIMITS.STEPS_MAX,
  CHAIN_STEPS_JSON_MAX: CHAIN_LIMITS.STEPS_JSON_MAX
});

export const TOMBSTONE_TYPES = new Set(['prompt', 'framework', 'history', 'preset', 'chain']);

const ALLOWED_UI_MODES = new Set(['simple', 'advanced']);
const ALLOWED_INTENSITIES = new Set(['light', 'balanced', 'aggressive']);
const ALLOWED_REPLY_TONES = new Set(['Professional', 'Casual', 'Direct', 'Friendly']);
const ALLOWED_REPLY_LENGTHS = new Set(['Short', 'Medium', 'Detailed']);
const ALLOWED_ACTIONS = new Set(QUICK_ACTIONS.map(a => a.id));
const ALLOWED_THEMES = new Set(THEMES.map(t => t.id));
const ALLOWED_MODES = new Set(MODES.map(m => m.id));
const ALLOWED_LANGUAGES = new Set(PROMPT_LANGUAGES);
const ALLOWED_TARGETS = new Set(['', ...TARGET_PROFILES.map(p => p.id)]);

/**
 * Guarantee a valid Firestore document ID matching `^[a-zA-Z0-9_\-]+$` and <= 128 chars.
 */
export function sanitizeDocId(raw, prefix = 'doc') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, SCHEMA_LIMITS.ID_MAX);
  if (cleaned && SCHEMA_LIMITS.ID_PATTERN.test(cleaned)) return cleaned;
  const fallback = `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  return fallback.slice(0, SCHEMA_LIMITS.ID_MAX);
}

/**
 * Build a UserProfile payload conforming to firebase-blueprint.json.
 */
export function buildUserProfilePayload(user, { isNew = true, serverTime } = {}) {
  const uid = sanitizeDocId(user?.uid, 'user');
  const email = String(user?.email ?? '').trim().slice(0, SCHEMA_LIMITS.EMAIL_MAX);
  const displayName = String(user?.displayName ?? '').trim().slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX);
  const rawPhoto = String(user?.photoURL ?? '').trim().slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX);
  const photoURL = /^https:\/\//i.test(rawPhoto) ? rawPhoto : '';
  if (isNew) {
    return {
      uid,
      email,
      displayName,
      photoURL,
      createdAt: serverTime,
      updatedAt: serverTime
    };
  }
  return {
    email,
    displayName,
    photoURL,
    updatedAt: serverTime
  };
}

/**
 * Build a portable UserPreferences payload.
 * Strictly allowlists non-secret settings — API keys and credentials are NEVER included.
 */
export function buildPreferencesPayload(uid, settings = {}, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const uiMode = ALLOWED_UI_MODES.has(settings.uiMode) ? settings.uiMode : 'simple';
  const migratedTheme = migrateTheme(settings.theme);
  const theme = ALLOWED_THEMES.has(migratedTheme) ? migratedTheme : DEFAULT_THEME;
  const modeId = ALLOWED_MODES.has(settings.modeId) ? settings.modeId : DEFAULT_MODE;
  const optimizationIntensity = ALLOWED_INTENSITIES.has(settings.optimizationIntensity)
    ? settings.optimizationIntensity
    : DEFAULT_INTENSITY;
  const outputLanguage = ALLOWED_LANGUAGES.has(settings.outputLanguage) ? settings.outputLanguage : 'Auto';
  const preferredFramework = sanitizeDocId(settings.preferredFramework || DEFAULT_SETTINGS.preferredFramework, 'smart-expand')
    .slice(0, SCHEMA_LIMITS.FRAMEWORK_ID_MAX);
  const preferredTarget = ALLOWED_TARGETS.has(settings.preferredTarget) ? settings.preferredTarget : '';
  const variantCount = [1, 2, 3].includes(Number(settings.variantCount)) ? Number(settings.variantCount) : 1;
  const maxHistoryItems = clampMaxHistory(settings.maxHistoryItems, DEFAULT_SETTINGS.maxHistoryItems);
  const replyLocale = ALLOWED_LANGUAGES.has(settings.replyLocale) ? settings.replyLocale : 'Auto';
  const emailLocale = ALLOWED_LANGUAGES.has(settings.emailLocale) ? settings.emailLocale : 'Auto';
  const replyTone = ALLOWED_REPLY_TONES.has(settings.replyTone) ? settings.replyTone : DEFAULT_SETTINGS.replyTone;
  const replyLength = ALLOWED_REPLY_LENGTHS.has(settings.replyLength) ? settings.replyLength : DEFAULT_SETTINGS.replyLength;
  const rawFavorites = Array.isArray(settings.favoriteActions) ? settings.favoriteActions : DEFAULT_SETTINGS.favoriteActions;
  const favoriteActions = [...new Set(rawFavorites.filter(id => ALLOWED_ACTIONS.has(id)))].slice(0, SCHEMA_LIMITS.FAVORITE_ACTIONS_MAX);

  const mutableFields = {
    uiMode,
    theme,
    modeId,
    optimizationIntensity,
    outputLanguage,
    preferredFramework,
    preferredTarget,
    variantCount,
    maxHistoryItems,
    recordHistory: settings.recordHistory !== false,
    enableFloatingWidget: settings.enableFloatingWidget !== false,
    quickRepairEnabled: settings.quickRepairEnabled !== false,
    suggestedRepliesEnabled: settings.suggestedRepliesEnabled !== false,
    showDiffView: settings.showDiffView !== false,
    autoFramework: settings.autoFramework === true,
    replyLocale,
    emailLocale,
    replyTone,
    replyLength,
    favoriteActions,
    updatedAt: serverTime
  };

  if (isNew) {
    return {
      uid: safeUid,
      ...mutableFields,
      createdAt: serverTime
    };
  }
  return mutableFields;
}

/** Convert a numeric epoch or Firestore Timestamp ({ toMillis } or { seconds, nanoseconds }) to ms. */
export function toMillis(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value.toMillis === 'function') {
    const ms = value.toMillis();
    return Number.isFinite(ms) ? ms : 0;
  }
  if (value && typeof value.seconds === 'number') {
    return Math.round(value.seconds * 1000 + (Number(value.nanoseconds) || 0) / 1e6);
  }
  return 0;
}

/**
 * Extract only safe portable settings from a cloud UserPreferences document for local apply.
 */
export function extractPortablePatch(cloudDoc) {
  if (!cloudDoc || typeof cloudDoc !== 'object') return {};
  const normalized = buildPreferencesPayload('placeholder', cloudDoc, { isNew: false, serverTime: null });
  const { updatedAt: _ignored, ...patch } = normalized;
  return patch;
}

/** Return true when two settings objects produce identical portable preference payloads. */
export function portablePreferencesEqual(a, b) {
  if (!a || !b) return false;
  return JSON.stringify(extractPortablePatch(a)) === JSON.stringify(extractPortablePatch(b));
}

/**
 * Build a SavedPrompt payload clamped to firebase-blueprint.json boundaries.
 */
export function buildSavedPromptPayload(uid, entry, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const text = String(entry?.text ?? '').trim().slice(0, SCHEMA_LIMITS.PROMPT_TEXT_MAX);
  if (!text) throw new Error('Prompt text cannot be empty.');
  const title = (String(entry?.title ?? '').trim() || deriveTitle(text)).slice(0, SCHEMA_LIMITS.PROMPT_TITLE_MAX);
  const original = String(entry?.original ?? '').trim().slice(0, SCHEMA_LIMITS.PROMPT_TEXT_MAX);
  const labels = normalizeLabels(entry?.labels)
    .slice(0, SCHEMA_LIMITS.PROMPT_LABELS_MAX)
    .map(l => l.slice(0, SCHEMA_LIMITS.PROMPT_LABEL_MAX));
  const framework = String(entry?.framework ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_ID_MAX);
  const engine = String(entry?.engine ?? '').trim().slice(0, SCHEMA_LIMITS.ENGINE_MAX);
  const now = Date.now();
  const clientCreatedAt = Number.isSafeInteger(entry?.createdAt) && entry.createdAt >= 0 ? entry.createdAt : now;
  const clientUpdatedAt = Number.isSafeInteger(entry?.updatedAt) && entry.updatedAt >= 0 ? entry.updatedAt : clientCreatedAt;

  const pinned = entry?.pinned === true;

  if (isNew) {
    return {
      uid: safeUid,
      title,
      text,
      original,
      labels,
      framework,
      engine,
      pinned,
      clientCreatedAt,
      clientUpdatedAt,
      createdAt: serverTime,
      updatedAt: serverTime
    };
  }
  return {
    title,
    text,
    original,
    labels,
    framework,
    engine,
    pinned,
    clientUpdatedAt,
    updatedAt: serverTime
  };
}

/**
 * Build a CustomFramework payload clamped to firebase-blueprint.json boundaries.
 */
export function buildFrameworkPayload(uid, fw, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const name = String(fw?.name ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_NAME_MAX);
  if (!name) throw new Error('Framework name cannot be empty.');
  const tagline = String(fw?.tagline ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_TAGLINE_MAX);
  const icon = String(iconValue(fw?.icon, 'wand')).slice(0, SCHEMA_LIMITS.FRAMEWORK_ICON_MAX);
  const systemPrompt = String(fw?.systemPrompt ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_BODY_MAX);
  const template = String(fw?.template ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_BODY_MAX);
  if (!systemPrompt && !template) {
    throw new Error('Framework requires a system directive or an offline template.');
  }
  const isDefault = fw?.isDefault === true;

  if (isNew) {
    return {
      uid: safeUid,
      name,
      tagline,
      icon,
      systemPrompt,
      template,
      isDefault,
      createdAt: serverTime,
      updatedAt: serverTime
    };
  }
  return {
    name,
    tagline,
    icon,
    systemPrompt,
    template,
    isDefault,
    updatedAt: serverTime
  };
}

/**
 * Build a sanitized HistoryEntry payload.
 * Scrubs recognized credentials and PII via privateHistoryText before cloud write.
 */
export function buildHistoryPayload(uid, entry, { serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const original = privateHistoryText(String(entry?.original ?? '')).slice(0, SCHEMA_LIMITS.HISTORY_TEXT_MAX);
  const optimized = privateHistoryText(String(entry?.optimized ?? '')).trim().slice(0, SCHEMA_LIMITS.HISTORY_TEXT_MAX);
  if (!optimized) throw new Error('History entry requires optimized text.');
  const engine = String(entry?.engine ?? 'offline').trim().slice(0, SCHEMA_LIMITS.ENGINE_MAX);
  const framework = String(entry?.framework ?? '').trim().slice(0, SCHEMA_LIMITS.FRAMEWORK_ID_MAX);
  const degraded = Boolean(entry?.degraded);
  const clientTimestamp = Number.isSafeInteger(entry?.timestamp) && entry.timestamp >= 0 ? entry.timestamp : Date.now();

  return {
    uid: safeUid,
    original,
    optimized,
    engine,
    framework,
    degraded,
    clientTimestamp,
    createdAt: serverTime
  };
}

/**
 * Merge local and cloud SavedPrompt lists deterministically (latest updatedAt wins).
 */
export function mergeSavedPrompts(localEntries = [], cloudEntries = []) {
  const byId = new Map();
  for (const item of localEntries) {
    if (!item?.id || !item?.text) continue;
    byId.set(item.id, { ...item });
  }
  for (const cloud of cloudEntries) {
    if (!cloud?.id || !cloud?.text) continue;
    const normalized = {
      id: cloud.id,
      title: cloud.title || deriveTitle(cloud.text),
      text: cloud.text,
      original: cloud.original || '',
      labels: normalizeLabels(cloud.labels),
      framework: cloud.framework || '',
      engine: cloud.engine || '',
      pinned: cloud.pinned === true,
      createdAt: toMillis(cloud.clientCreatedAt ?? cloud.createdAt),
      updatedAt: toMillis(cloud.clientUpdatedAt ?? cloud.updatedAt)
    };
    const existing = byId.get(normalized.id);
    if (!existing || normalized.updatedAt > (Number(existing.updatedAt) || 0)) {
      byId.set(normalized.id, existing?.versions ? { ...normalized, versions: existing.versions } : normalized);
    }
  }
  return [...byId.values()]
    .sort((a, b) => (Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))) || ((Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0)));
}

/**
 * Merge local and cloud Frameworks cleanly (preserving local order and keeping newer local edits).
 */
export function mergeFrameworks(localFrameworks = [], cloudFrameworks = []) {
  const result = localFrameworks.map(f => ({ ...f }));
  const indexById = new Map(result.map((f, i) => [f.id, i]));
  for (const cloud of cloudFrameworks) {
    if (!cloud?.id || !cloud?.name) continue;
    const cloudUpdated = toMillis(cloud.updatedAt);
    const mapped = {
      id: cloud.id,
      name: cloud.name,
      tagline: cloud.tagline || '',
      icon: iconValue(cloud.icon, 'wand'),
      systemPrompt: cloud.systemPrompt || '',
      template: cloud.template || '',
      isDefault: cloud.isDefault === true,
      updatedAt: cloudUpdated
    };
    if (indexById.has(mapped.id)) {
      const idx = indexById.get(mapped.id);
      const local = result[idx];
      const localUpdated = toMillis(local.updatedAt);
      // Preserve newer local edits instead of clobbering them with an older cloud doc.
      if (localUpdated > cloudUpdated) {
        result[idx] = { ...local, updatedAt: localUpdated };
      } else {
        result[idx] = { ...local, ...mapped, updatedAt: Math.max(localUpdated, cloudUpdated) };
      }
    } else {
      indexById.set(mapped.id, result.length);
      result.push(mapped);
    }
  }
  return result;
}

/**
 * Merge local and cloud History entries (deduped, newest first, capped at maxItems).
 */
export function mergeHistory(localHistory = [], cloudHistory = [], maxItems = 20) {
  const cap = clampMaxHistory(maxItems, 20);
  const byId = new Map();
  for (const item of [...localHistory, ...cloudHistory]) {
    if (!item?.id || !item?.optimized) continue;
    const normalized = {
      id: item.id,
      timestamp: Number(item.clientTimestamp ?? item.timestamp) || 0,
      original: privateHistoryText(String(item.original ?? '')).slice(0, SCHEMA_LIMITS.HISTORY_TEXT_MAX),
      optimized: privateHistoryText(String(item.optimized ?? '')).slice(0, SCHEMA_LIMITS.HISTORY_TEXT_MAX),
      engine: String(item.engine ?? 'offline').slice(0, SCHEMA_LIMITS.ENGINE_MAX),
      framework: String(item.framework ?? '').slice(0, SCHEMA_LIMITS.FRAMEWORK_ID_MAX),
      degraded: Boolean(item.degraded)
    };
    const prev = byId.get(normalized.id);
    if (!prev || normalized.timestamp >= prev.timestamp) {
      byId.set(normalized.id, normalized);
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, cap);
}

/** Deterministic Firestore doc ID for a deletion tombstone. */
export function buildTombstoneId(entityType, entityId) {
  const safeType = TOMBSTONE_TYPES.has(entityType) ? entityType : 'prompt';
  const safeEntity = sanitizeDocId(entityId, 'item').slice(0, 110);
  return sanitizeDocId(`${safeType}__${safeEntity}`, 'tomb');
}

/** Build a SyncTombstone payload conforming to firebase-blueprint.json. */
export function buildTombstonePayload(uid, tombstone, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const entityType = TOMBSTONE_TYPES.has(tombstone?.entityType) ? tombstone.entityType : null;
  if (!entityType) throw new Error('Invalid tombstone entityType.');
  const entityId = sanitizeDocId(tombstone?.entityId, 'item');
  const deletedAt = Number.isSafeInteger(tombstone?.deletedAt) && tombstone.deletedAt >= 0
    ? tombstone.deletedAt
    : Date.now();
  if (isNew) {
    return { uid: safeUid, entityType, entityId, deletedAt, createdAt: serverTime };
  }
  return { deletedAt };
}

/** Merge local and cloud tombstones keeping the latest deletedAt per (entityType, entityId). */
export function mergeTombstones(localList = [], cloudList = []) {
  const byKey = new Map();
  for (const item of [...localList, ...cloudList]) {
    if (!item || !TOMBSTONE_TYPES.has(item.entityType) || !item.entityId) continue;
    const entityId = sanitizeDocId(item.entityId, 'item');
    const id = item.id ? sanitizeDocId(item.id, 'tomb') : buildTombstoneId(item.entityType, entityId);
    const deletedAt = Number(item.deletedAt) || 0;
    const key = `${item.entityType}:${entityId}`;
    const prev = byKey.get(key);
    if (!prev || deletedAt > prev.deletedAt) {
      byKey.set(key, { id, entityType: item.entityType, entityId, deletedAt });
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .slice(0, SCHEMA_LIMITS.SYNC_TOMBSTONES_LIMIT);
}

/**
 * Filter out records shadowed by a deletion tombstone (deletedAt >= record timestamp).
 * Frameworks never drop the final remaining item so the optimizer always stays usable.
 */
export function applyTombstones({ prompts = [], frameworks = [], history = [], presets = {}, chains = [], tombstones = [] }) {
  const map = new Map();
  for (const t of tombstones) {
    if (!t || !TOMBSTONE_TYPES.has(t.entityType) || !t.entityId) continue;
    const key = `${t.entityType}:${sanitizeDocId(t.entityId, 'item')}`;
    const ts = Number(t.deletedAt) || 0;
    if (!map.has(key) || ts > map.get(key)) map.set(key, ts);
  }

  const keepPrompts = prompts.filter(p => {
    const key = `prompt:${sanitizeDocId(p?.id, 'lib')}`;
    if (!map.has(key)) return true;
    return (Number(p?.updatedAt) || 0) > map.get(key);
  });

  const filteredFw = frameworks.filter(f => {
    const key = `framework:${sanitizeDocId(f?.id, 'fw')}`;
    if (!map.has(key)) return true;
    const editedAt = Number(f?.updatedAt) || 0;
    return editedAt > map.get(key);
  });
  const keepFrameworks = filteredFw.length ? filteredFw : frameworks.slice(0, 1);

  const keepHistory = history.filter(h => {
    const key = `history:${sanitizeDocId(h?.id, 'hist')}`;
    if (!map.has(key)) return true;
    return (Number(h?.timestamp ?? h?.clientTimestamp) || 0) > map.get(key);
  });

  const keepPresets = {};
  if (presets && typeof presets === 'object') {
    for (const [promptId, list] of Object.entries(presets)) {
      if (!Array.isArray(list)) continue;
      const kept = list.filter(pre => {
        if (!pre?.id) return false;
        const key = `preset:${sanitizeDocId(pre.id, 'pre')}`;
        if (!map.has(key)) return true;
        return (Number(pre.updatedAt ?? pre.clientUpdatedAt) || 0) > map.get(key);
      });
      if (kept.length) keepPresets[promptId] = kept;
    }
  }

  const keepChains = (Array.isArray(chains) ? chains : []).filter(c => {
    if (!c?.id) return false;
    const key = `chain:${sanitizeDocId(c.id, 'chain')}`;
    if (!map.has(key)) return true;
    return (Number(c.updatedAt ?? c.clientUpdatedAt) || 0) > map.get(key);
  });

  return {
    prompts: keepPrompts,
    frameworks: keepFrameworks,
    history: keepHistory,
    presets: keepPresets,
    chains: keepChains,
    shadowedMap: map
  };
}

/**
 * Build an immutable PromptVersion payload conforming to firebase-blueprint.json.
 */
export function buildPromptVersionPayload(uid, promptId, version, { serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const safePromptId = sanitizeDocId(promptId, 'lib');
  const text = String(version?.text ?? '').trim().slice(0, SCHEMA_LIMITS.PROMPT_TEXT_MAX);
  if (!text) throw new Error('Prompt version text cannot be empty.');
  const title = (String(version?.title ?? '').trim() || deriveTitle(text)).slice(0, SCHEMA_LIMITS.PROMPT_TITLE_MAX);
  const labels = normalizeLabels(version?.labels)
    .slice(0, SCHEMA_LIMITS.PROMPT_LABELS_MAX)
    .map(l => l.slice(0, SCHEMA_LIMITS.PROMPT_LABEL_MAX));
  const note = String(version?.note ?? '').trim().slice(0, SCHEMA_LIMITS.VERSION_NOTE_MAX);
  const savedAt = Number.isSafeInteger(version?.savedAt) && version.savedAt >= 0 ? version.savedAt : Date.now();

  return {
    uid: safeUid,
    promptId: safePromptId,
    title,
    text,
    labels,
    note,
    savedAt,
    createdAt: serverTime
  };
}

/**
 * Build a VariablePreset payload conforming to firebase-blueprint.json.
 */
export function buildVariablePresetPayload(uid, promptId, preset, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const safePromptId = sanitizeDocId(promptId, 'lib');
  const name = String(preset?.name ?? '').trim().slice(0, SCHEMA_LIMITS.PRESET_NAME_MAX);
  if (!name) throw new Error('Preset name cannot be empty.');
  const rawValues = preset?.values && typeof preset.values === 'object' ? preset.values : {};
  const cleanValues = {};
  for (const [k, v] of Object.entries(rawValues)) {
    const key = String(k).trim().slice(0, 80);
    if (!key) continue;
    cleanValues[key] = String(v ?? '').slice(0, 2000);
  }
  let valuesJson = JSON.stringify(cleanValues);
  if (valuesJson.length > SCHEMA_LIMITS.PRESET_VALUES_JSON_MAX) {
    // Trim entries deterministically until within the 8000-byte rules cap
    const trimmed = {};
    for (const [k, v] of Object.entries(cleanValues)) {
      const candidate = JSON.stringify({ ...trimmed, [k]: v });
      if (candidate.length <= SCHEMA_LIMITS.PRESET_VALUES_JSON_MAX) trimmed[k] = v;
    }
    valuesJson = JSON.stringify(trimmed);
  }
  const clientUpdatedAt = Number.isSafeInteger(preset?.updatedAt ?? preset?.clientUpdatedAt) && (preset.updatedAt ?? preset.clientUpdatedAt) >= 0
    ? (preset.updatedAt ?? preset.clientUpdatedAt)
    : Date.now();

  if (isNew) {
    return {
      uid: safeUid,
      promptId: safePromptId,
      name,
      valuesJson,
      clientUpdatedAt,
      createdAt: serverTime,
      updatedAt: serverTime
    };
  }
  return {
    name,
    valuesJson,
    clientUpdatedAt,
    updatedAt: serverTime
  };
}

/**
 * Merge cloud PromptVersion snapshots onto merged prompts (deduped by id, newest savedAt first, capped at VERSION_LIMIT).
 */
export function mergePromptVersions(prompts = [], cloudVersions = []) {
  const byPrompt = new Map();
  for (const ver of cloudVersions) {
    if (!ver?.id || !ver?.promptId || !ver?.text) continue;
    const pid = sanitizeDocId(ver.promptId, 'lib');
    if (!byPrompt.has(pid)) byPrompt.set(pid, []);
    byPrompt.get(pid).push({
      id: sanitizeDocId(ver.id, 'ver'),
      title: String(ver.title || deriveTitle(ver.text)).slice(0, SCHEMA_LIMITS.PROMPT_TITLE_MAX),
      text: String(ver.text).slice(0, SCHEMA_LIMITS.PROMPT_TEXT_MAX),
      labels: normalizeLabels(ver.labels),
      note: String(ver.note ?? '').slice(0, SCHEMA_LIMITS.VERSION_NOTE_MAX),
      savedAt: Number(ver.savedAt) || 0
    });
  }

  return prompts.map(prompt => {
    const pid = sanitizeDocId(prompt?.id, 'lib');
    const incoming = byPrompt.get(pid) || [];
    const existing = Array.isArray(prompt?.versions) ? prompt.versions : [];
    if (!incoming.length && !existing.length) return prompt;
    const map = new Map();
    for (const v of [...existing, ...incoming]) {
      if (!v?.id || !v?.text) continue;
      const vid = sanitizeDocId(v.id, 'ver');
      if (!map.has(vid)) {
        map.set(vid, {
          id: vid,
          title: String(v.title || deriveTitle(v.text)).slice(0, SCHEMA_LIMITS.PROMPT_TITLE_MAX),
          text: String(v.text).slice(0, SCHEMA_LIMITS.PROMPT_TEXT_MAX),
          labels: normalizeLabels(v.labels),
          note: String(v.note ?? '').slice(0, SCHEMA_LIMITS.VERSION_NOTE_MAX),
          savedAt: Number(v.savedAt) || 0
        });
      }
    }
    const merged = [...map.values()]
      .sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0))
      .slice(0, VERSION_LIMIT);
    return { ...prompt, versions: merged };
  });
}

/**
 * Merge local Record<promptId, VariablePreset[]> with cloud VariablePreset docs (latest updatedAt wins).
 */
export function mergeVariablePresets(localPresetsMap = {}, cloudPresets = []) {
  const byPrompt = new Map();
  const put = (promptId, preset) => {
    if (!promptId || !preset?.id || !preset?.name) return;
    const pid = sanitizeDocId(promptId, 'lib');
    const preId = sanitizeDocId(preset.id, 'pre');
    if (!byPrompt.has(pid)) byPrompt.set(pid, new Map());
    const pMap = byPrompt.get(pid);
    const prev = pMap.get(preId);
    const updatedAt = Number(preset.updatedAt ?? preset.clientUpdatedAt) || 0;
    if (!prev || updatedAt > (Number(prev.updatedAt) || 0)) {
      pMap.set(preId, {
        id: preId,
        name: String(preset.name).trim().slice(0, SCHEMA_LIMITS.PRESET_NAME_MAX),
        values: preset.values && typeof preset.values === 'object' ? { ...preset.values } : {},
        updatedAt
      });
    }
  };

  if (localPresetsMap && typeof localPresetsMap === 'object') {
    for (const [pid, list] of Object.entries(localPresetsMap)) {
      if (!Array.isArray(list)) continue;
      for (const pre of list) put(pid, pre);
    }
  }

  for (const cloud of cloudPresets) {
    if (!cloud?.id || !cloud?.promptId || !cloud?.name) continue;
    let values = {};
    if (typeof cloud.valuesJson === 'string') {
      try {
        const parsed = JSON.parse(cloud.valuesJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) values = parsed;
      } catch {
        values = {};
      }
    } else if (cloud.values && typeof cloud.values === 'object') {
      values = cloud.values;
    }
    put(cloud.promptId, {
      id: cloud.id,
      name: cloud.name,
      values,
      updatedAt: Number(cloud.clientUpdatedAt ?? cloud.updatedAt) || 0
    });
  }

  const out = {};
  for (const [pid, pMap] of byPrompt.entries()) {
    out[pid] = [...pMap.values()]
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, 20);
  }
  return out;
}

/**
 * Build a PromptChain payload conforming to firebase-blueprint.json.
 */
export function buildChainPayload(uid, chain, { isNew = true, serverTime } = {}) {
  const safeUid = sanitizeDocId(uid, 'user');
  const title = String(chain?.title ?? '').trim().slice(0, SCHEMA_LIMITS.CHAIN_TITLE_MAX);
  if (!title) throw new Error('Chain title cannot be empty.');
  const description = String(chain?.description ?? '').trim().slice(0, SCHEMA_LIMITS.CHAIN_DESCRIPTION_MAX);
  const labels = normalizeLabels(chain?.labels)
    .slice(0, SCHEMA_LIMITS.PROMPT_LABELS_MAX)
    .map(l => l.slice(0, SCHEMA_LIMITS.PROMPT_LABEL_MAX));

  const rawSteps = Array.isArray(chain?.steps) ? chain.steps : [];
  const cleanSteps = rawSteps
    .slice(0, SCHEMA_LIMITS.CHAIN_STEPS_MAX)
    .map((s, idx) => normalizeChainStep(s, idx))
    .filter(s => s.promptText);
  if (!cleanSteps.length) throw new Error('Chain requires at least one step with prompt text.');

  let stepsJson = JSON.stringify(cleanSteps);
  if (stepsJson.length > SCHEMA_LIMITS.CHAIN_STEPS_JSON_MAX) {
    throw new Error('Chain steps exceed Firestore size limit.');
  }

  const now = Date.now();
  const clientCreatedAt = Number.isSafeInteger(chain?.createdAt) && chain.createdAt >= 0 ? chain.createdAt : now;
  const clientUpdatedAt = Number.isSafeInteger(chain?.updatedAt) && chain.updatedAt >= 0 ? chain.updatedAt : clientCreatedAt;
  const pinned = chain?.pinned === true;

  if (isNew) {
    return {
      uid: safeUid,
      title,
      description,
      labels,
      stepsJson,
      stepCount: cleanSteps.length,
      pinned,
      clientCreatedAt,
      clientUpdatedAt,
      createdAt: serverTime,
      updatedAt: serverTime
    };
  }
  return {
    title,
    description,
    labels,
    stepsJson,
    stepCount: cleanSteps.length,
    pinned,
    clientUpdatedAt,
    updatedAt: serverTime
  };
}

/**
 * Merge local and cloud PromptChain records deterministically (latest updatedAt wins).
 */
export function mergeChains(localChains = [], cloudChains = []) {
  const byId = new Map();
  for (const item of localChains) {
    if (!item?.id || !item?.title || !Array.isArray(item.steps) || !item.steps.length) continue;
    byId.set(sanitizeDocId(item.id, 'chain'), { ...item, id: sanitizeDocId(item.id, 'chain') });
  }
  for (const cloud of cloudChains) {
    if (!cloud?.id || !cloud?.title) continue;
    let steps = [];
    if (typeof cloud.stepsJson === 'string') {
      try {
        const parsed = JSON.parse(cloud.stepsJson);
        if (Array.isArray(parsed)) {
          steps = parsed.slice(0, SCHEMA_LIMITS.CHAIN_STEPS_MAX).map((s, idx) => normalizeChainStep(s, idx)).filter(s => s.promptText);
        }
      } catch {
        steps = [];
      }
    } else if (Array.isArray(cloud.steps)) {
      steps = cloud.steps.slice(0, SCHEMA_LIMITS.CHAIN_STEPS_MAX).map((s, idx) => normalizeChainStep(s, idx)).filter(s => s.promptText);
    }
    if (!steps.length) continue;

    const id = sanitizeDocId(cloud.id, 'chain');
    const normalized = {
      id,
      title: String(cloud.title).trim().slice(0, SCHEMA_LIMITS.CHAIN_TITLE_MAX),
      description: String(cloud.description ?? '').trim().slice(0, SCHEMA_LIMITS.CHAIN_DESCRIPTION_MAX),
      labels: normalizeLabels(cloud.labels),
      steps,
      pinned: cloud.pinned === true,
      createdAt: toMillis(cloud.clientCreatedAt ?? cloud.createdAt),
      updatedAt: toMillis(cloud.clientUpdatedAt ?? cloud.updatedAt)
    };
    const existing = byId.get(id);
    if (!existing || normalized.updatedAt > (Number(existing.updatedAt) || 0)) {
      byId.set(id, normalized);
    }
  }
  return sortChains([...byId.values()]).slice(0, SCHEMA_LIMITS.SYNC_CHAINS_LIMIT);
}

