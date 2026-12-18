/**
 * Pure schema builders, validators, and merge helpers for PromptOptimizer Firestore sync.
 * Constants and patterns mirror firebase-blueprint.json and firestore.rules verbatim.
 * Zero Firebase SDK or DOM dependencies so this module can be unit-tested directly in Node.
 */

import { privateHistoryText } from './secrets.js';
import { normalizeLabels, deriveTitle, LIMITS as LIBRARY_LIMITS } from './library.js';
import { QUICK_ACTIONS, PROMPT_LANGUAGES } from './preferences.js';
import { THEMES, DEFAULT_THEME, migrateTheme } from './theme-picker.js';
import { MODES, DEFAULT_MODE } from './modes.js';
import { DEFAULT_INTENSITY } from './intensity.js';
import { clampMaxHistory, DEFAULT_SETTINGS } from './storage.js';
import { iconValue } from './icons.js';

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
  SYNC_HISTORY_LIMIT: 100
});

const ALLOWED_UI_MODES = new Set(['simple', 'advanced']);
const ALLOWED_INTENSITIES = new Set(['light', 'balanced', 'aggressive']);
const ALLOWED_REPLY_TONES = new Set(['Professional', 'Casual', 'Direct', 'Friendly']);
const ALLOWED_REPLY_LENGTHS = new Set(['Short', 'Medium', 'Detailed']);
const ALLOWED_ACTIONS = new Set(QUICK_ACTIONS.map(a => a.id));
const ALLOWED_THEMES = new Set(THEMES.map(t => t.id));
const ALLOWED_MODES = new Set(MODES.map(m => m.id));
const ALLOWED_LANGUAGES = new Set(PROMPT_LANGUAGES);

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
  const photoURL = String(user?.photoURL ?? '').trim().slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX);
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

/**
 * Extract only safe portable settings from a cloud UserPreferences document for local apply.
 */
export function extractPortablePatch(cloudDoc) {
  if (!cloudDoc || typeof cloudDoc !== 'object') return {};
  const normalized = buildPreferencesPayload('placeholder', cloudDoc, { isNew: false, serverTime: null });
  const { updatedAt: _ignored, ...patch } = normalized;
  return patch;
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

  if (isNew) {
    return {
      uid: safeUid,
      title,
      text,
      original,
      labels,
      framework,
      engine,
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
      createdAt: Number(cloud.clientCreatedAt ?? cloud.createdAt) || 0,
      updatedAt: Number(cloud.clientUpdatedAt ?? cloud.updatedAt) || 0
    };
    const existing = byId.get(normalized.id);
    if (!existing || normalized.updatedAt >= (Number(existing.updatedAt) || 0)) {
      byId.set(normalized.id, normalized);
    }
  }
  return [...byId.values()]
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
    .slice(0, LIBRARY_LIMITS.entries);
}

/**
 * Merge local and cloud Frameworks cleanly (preserving local order and appending cloud additions).
 */
export function mergeFrameworks(localFrameworks = [], cloudFrameworks = []) {
  const result = localFrameworks.map(f => ({ ...f }));
  const indexById = new Map(result.map((f, i) => [f.id, i]));
  for (const cloud of cloudFrameworks) {
    if (!cloud?.id || !cloud?.name) continue;
    const mapped = {
      id: cloud.id,
      name: cloud.name,
      tagline: cloud.tagline || '',
      icon: iconValue(cloud.icon, 'wand'),
      systemPrompt: cloud.systemPrompt || '',
      template: cloud.template || '',
      isDefault: cloud.isDefault === true
    };
    if (indexById.has(mapped.id)) {
      result[indexById.get(mapped.id)] = { ...result[indexById.get(mapped.id)], ...mapped };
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
