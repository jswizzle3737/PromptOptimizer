/**
 * Storage management helper for PromptOptimizer.
 * Uses chrome.storage.local for keys, settings, and optimization history.
 *
 * Also the single place where persisted state is migrated forward. Anything
 * that changes shape between versions must be normalised here, because
 * chrome.storage.local outlives the code that wrote it — editing a default
 * constant alone will never reach an existing install.
 */

import { gatewayKey, privateHistoryText } from './secrets.js';
import { normalizePreferences, PROMPT_LANGUAGES } from './preferences.js';
import { hasIcon } from './icons.js';
import { isEngine } from './engines.js';
import { isMode, DEFAULT_MODE } from './modes.js';
import { isIntensity, DEFAULT_INTENSITY } from './intensity.js';
import { TARGET_PROFILES } from './target-profiles.js';
import { THEMES, DEFAULT_THEME, migrateTheme, LEGACY_THEME_IDS } from './theme-picker.js';

/* Theme metadata lives in theme-picker.js — single source of truth.
   Re-exported here so existing consumers keep working. */
export { THEMES, DEFAULT_THEME, migrateTheme, LEGACY_THEME_IDS, hasIcon };

/** Bump when persisted shapes change. Read by `migrateSettings`. */
export const SCHEMA_VERSION = 6;
export const LOCALES = PROMPT_LANGUAGES;
export const SITE_TONES = ['Default', 'Friendly', 'Professional', 'Direct', 'Casual'];

export const MAX_HISTORY_MIN = 5;
export const HISTORY_TEXT_LIMIT = 20000;
export const MAX_HISTORY_MAX = 100;

export function clampMaxHistory(value, fallback = 20) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MAX_HISTORY_MIN, Math.min(MAX_HISTORY_MAX, n));
}

/**
 * Normalise an OpenAI-compatible base URL (FreeLLMAPI gateway).
 * Strips trailing slashes and appends `/v1` only when no explicit path prefix
 * is present, returning '' for empty or non-HTTP(S) input.
 */
export function normalizeBaseUrl(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const cleanPath = url.pathname.replace(/\/+$/, '');
  return cleanPath ? `${url.origin}${cleanPath}` : `${url.origin}/v1`;
}

/**
 * Per-provider model defaults. The one place these live — the engine, the
 * Options page and its connection tests all read from here.
 * Presets audited against official provider documentation on 2026-12-03.
 * Retain existing defaults until live compatibility is verified.
 * GPT-4o mini is deprecated. Haiku 4.5 remains active; a retirement
 * floor is not an actual retirement date.
 */
export const PROVIDER_DEFAULTS = {
  gemini: { model: 'gemini-3.5-flash-lite' },
  openai: { model: 'gpt-4o-mini' },
  anthropic: { model: 'claude-sonnet-5-5' },
  openrouter: { model: 'openrouter/free' },
  freellmapi: { model: 'auto', baseUrl: 'http://127.0.0.1:31415/v1' }
};

/**
 * Curated quick presets for provider pickers in Options. Users can still
 * enter any custom model ID in the paired text field.
 */
export const PROVIDER_MODEL_PRESETS = {
  freellmapi: [
    { id: 'auto', name: 'Auto (server default)' },
  ],
  gemini: [
    { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite (Default / Fast)' },
    { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' },
    { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' },
    { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite (eligible existing accounts)' }
  ],
  openai: [
    { id: 'gpt-6-luna', name: 'GPT-6 Luna (current efficient model)' },
    { id: 'gpt-4o-mini', name: 'GPT-4o mini (legacy default; deprecated)' },
    { id: 'gpt-4.1', name: 'GPT-4.1 (deprecated)' },
    { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini (deprecated)' },
    { id: 'gpt-5-mini', name: 'GPT-5 mini (deprecated)' }
  ],
  anthropic: [
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5 (Default)' },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5' },
    { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5 (legacy active)' }
  ]
};

/**
 * Convenience list for the OpenRouter picker. Deliberately just the auto-router:
 * a hardcoded list of free models goes stale within weeks, and Options has a
 * "Fetch live models" button for the real, current set.
 */
export const OPENROUTER_FREE_MODELS = [
  { id: 'openrouter/free', name: 'OpenRouter Auto Free Router (best available free model)' }
];

// Model preset only. No credential, automatic provider selection or consent change.
export const OPENROUTER_MODEL_PRESETS = [
  { id: 'deepseek/deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017 (may incur charges)' },
  ...OPENROUTER_FREE_MODELS
];

// A model ID identifies a free route by convention; this is not live pricing verification.
export function isFreeOpenRouterModel(model) {
  const id = String(model ?? '').trim();
  return id === 'openrouter/free' || id.endsWith(':free');
}

/**
 * Retired defaults must migrate to a safe replacement. Never migrate an
 * OpenRouter selection to a potentially chargeable model. Preserve other
 * explicitly stored choices, including credentials.
 */
const RETIRED_MODEL_DEFAULTS = {
  geminiModel: ['gemini-1.5-flash'],
  anthropicModel: ['claude-3-5-haiku-latest'],
  openrouterModel: ['nex-agi/nex-n2.5-pro:free', 'inclusionai/ling-3.0-flash-vl:free', 'google/gemini-flash-1.5']
};

/**
 * SHA-256 of an OpenRouter credential that earlier builds shipped inside this
 * file. Only the hash is kept so the secret is not in source again, but installs
 * that still hold it can be recognised and cleared. Rotating the key at
 * OpenRouter is what actually revokes it.
 */
export const RETIRED_OPENROUTER_KEY_HASHES = new Set([
  'd2a01e526c5b075450e1f2d7569c87f54012343fcb42fde3a972a09ecbb9de77'
]);

export const DEFAULT_SETTINGS = {
  ...normalizePreferences(),
  schemaVersion: SCHEMA_VERSION,
  preferredEngine: 'freellmapi',
  replyLocale:'Auto', emailLocale:'Auto', toneChatGPT:'Default', toneClaude:'Default', toneGemini:'Default', toneCode:'Default', toneEmail:'Default',
  autoFramework: false, routeModels: false, fastModel: '', reasoningModel: '',
  preferredFramework: 'smart-expand',
  enableFloatingWidget: true,
  suggestedRepliesEnabled: true,
  repliesChatGPT: true, repliesGemini: true, repliesClaude: true,
  freellmapiTimeout: 45,
  replyProvider: 'freellmapi', replyTimeout: 30, replyLength: 'Medium', replyTone: 'Friendly', replyExample: '',
  quickRepairEnabled: true,
  allowCloudFallback: false,
  fallback1Engine: '',
  fallback1Model: '',
  fallback2Engine: '',
  fallback2Model: '',
  geminiApiKey: '',
  geminiModel: PROVIDER_DEFAULTS.gemini.model,
  openaiApiKey: '',
  openaiModel: PROVIDER_DEFAULTS.openai.model,
  anthropicApiKey: '',
  anthropicModel: PROVIDER_DEFAULTS.anthropic.model,
  openrouterApiKey: '',
  openrouterModel: PROVIDER_DEFAULTS.openrouter.model,
  freellmapiBaseUrl: PROVIDER_DEFAULTS.freellmapi.baseUrl,
  freellmapiApiKey: '',
  freellmapiModel: PROVIDER_DEFAULTS.freellmapi.model,
  modeId: DEFAULT_MODE,
  preferredTarget: '',
  optimizationIntensity: DEFAULT_INTENSITY,
  customSystemPrompt: '',
  showDiffView: true,
  /** How many alternative rewrites to produce per optimization: 1-3. */
  variantCount: 1,
  /** Send the page's title, URL and selection along as context. Off: opt-in. */
  includePageContext: false,
  /** Set once the user dismisses the "connect an AI engine" card. */
  setupDismissed: false,
  theme: DEFAULT_THEME,
  maxHistoryItems: 20,
  recordHistory: true,
  /** Set once the first-run guide has been dismissed. */
  onboardingComplete: false
};

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Normalise a settings object read from storage.
 * Never throws — a corrupt value degrades to its default rather than breaking
 * every surface that calls getSettings().
 *
 * @param {object} [stored]
 * @param {Set<string>} [retiredKeyHashes]  Injectable so tests never need the real key.
 */
export async function migrateSettings(stored, retiredKeyHashes = RETIRED_OPENROUTER_KEY_HASHES) {
  const merged = { ...DEFAULT_SETTINGS, ...(stored || {}) };
  if (!isEngine(merged.preferredEngine)) merged.preferredEngine = DEFAULT_SETTINGS.preferredEngine;
  for (const name of ['preferredFramework', 'customSystemPrompt', 'fastModel', 'reasoningModel']) {
    if (typeof merged[name] !== 'string') merged[name] = DEFAULT_SETTINGS[name];
  }
  for (const provider of Object.keys(PROVIDER_DEFAULTS)) {
    const credential = provider + 'ApiKey';
    const model = provider + 'Model';
    if (typeof merged[credential] !== 'string') merged[credential] = '';
    const value = typeof merged[model] === 'string' ? merged[model].trim() : '';
    merged[model] = value || PROVIDER_DEFAULTS[provider].model;
  }
  for (const field of ['omnirouteApiKey', 'omnirouteBaseUrl', 'omnirouteEnabled', 'omnirouteModel']) delete merged[field];

  // v1 → v2: four themes retired. Anything that no longer exists resolves to
  // the default so no surface can be left unthemed.
  merged.theme = migrateTheme(merged.theme);

  // v2 → v3: builds up to 1.0.0 stored a developer-owned OpenRouter key as the
  // default credential. Clear it, and move anyone who was on that engine only
  // because it was the default over to the new default. A key the user typed
  // themselves never matches, so it is untouched.
  const key = typeof merged.openrouterApiKey === 'string' ? merged.openrouterApiKey.trim() : '';
  if (key && retiredKeyHashes.has(await sha256Hex(key))) {
    merged.openrouterApiKey = '';
    if (merged.preferredEngine === 'openrouter') merged.preferredEngine = DEFAULT_SETTINGS.preferredEngine;
  }

  // v2 → v3: model ids that were defaults and have since been retired.
  const providerKey = { geminiModel: 'gemini', anthropicModel: 'anthropic', openrouterModel: 'openrouter' };
  for (const [field, retired] of Object.entries(RETIRED_MODEL_DEFAULTS)) {
    if (retired.includes(merged[field])) {
      merged[field] = field === 'openrouterModel' ? 'openrouter/free' : PROVIDER_DEFAULTS[providerKey[field]].model;
    }
  }

  // Never reuse a custom gateway URL for the local credential.
  merged.freellmapiApiKey = gatewayKey(merged.freellmapiApiKey);
  merged.freellmapiBaseUrl = PROVIDER_DEFAULTS.freellmapi.baseUrl;
  merged.recordHistory = merged.recordHistory !== false;
  merged.includePageContext = merged.includePageContext === true;
  if (![1, 2, 3].includes(merged.variantCount)) merged.variantCount = 1;
  merged.maxHistoryItems = clampMaxHistory(merged.maxHistoryItems, DEFAULT_SETTINGS.maxHistoryItems);

  // v4 → v5: Ordered fallback slots (Fallback 1, Fallback 2). Clear unknown
  // engines and drop any model override paired with empty or offline slots.
  for (const idx of [1, 2]) {
    const eKey = `fallback${idx}Engine`;
    const mKey = `fallback${idx}Model`;
    const rawEngine = typeof merged[eKey] === 'string' ? merged[eKey].trim() : '';
    const validEngine = rawEngine && isEngine(rawEngine) ? rawEngine : '';
    merged[eKey] = validEngine;
    const rawModel = typeof merged[mKey] === 'string' ? merged[mKey].trim() : '';
    merged[mKey] = !validEngine || validEngine === 'offline' ? '' : rawModel;
    // Explicit retired OpenRouter overrides cannot inherit a possibly paid primary.
    if (validEngine === 'openrouter' && RETIRED_MODEL_DEFAULTS.openrouterModel.includes(rawModel)) {
      merged[mKey] = 'openrouter/free';
    }
  }

  // Earlier versions enabled cloud fallback by default, even with empty slots.
  // Keep an existing opt-in only when the user chose a provider in a slot.
  const hasNamedCloudFallback = [merged.fallback1Engine, merged.fallback2Engine]
    .some(engine => engine && engine !== 'offline');
  merged.allowCloudFallback = merged.allowCloudFallback === true &&
    (stored?.schemaVersion === SCHEMA_VERSION || hasNamedCloudFallback);

  merged.routeModels = merged.routeModels === true;
  merged.autoFramework = merged.autoFramework === true;
  merged.suggestedRepliesEnabled = merged.suggestedRepliesEnabled !== false;
  for (const flag of ['repliesChatGPT','repliesGemini','repliesClaude']) merged[flag] = merged[flag] !== false;
  for (const [name, choices] of Object.entries({
    replyLocale:LOCALES, emailLocale:LOCALES, toneChatGPT:SITE_TONES, toneClaude:SITE_TONES, toneGemini:SITE_TONES, toneCode:SITE_TONES, toneEmail:SITE_TONES,
    replyProvider:['freellmapi','openrouter'], replyLength:['Short','Medium','Detailed'],
    replyTone:['Professional','Casual','Direct','Friendly']
  })) if (!choices.includes(merged[name])) merged[name] = DEFAULT_SETTINGS[name];
  if (![30, 45, 60, 90, 120].includes(merged.freellmapiTimeout)) merged.freellmapiTimeout = DEFAULT_SETTINGS.freellmapiTimeout;
  if (![15, 30, 60, 90].includes(merged.replyTimeout)) merged.replyTimeout = DEFAULT_SETTINGS.replyTimeout;
  merged.replyExample = typeof merged.replyExample === 'string' ? merged.replyExample.trim().slice(0,600) : '';
  merged.quickRepairEnabled = merged.quickRepairEnabled !== false;

  // Additive settings use the existing schema. Keep the familiar layout for returning users.
  Object.assign(merged, optimizationPatch(merged), normalizePreferences(stored));
  merged.schemaVersion = SCHEMA_VERSION;
  return merged;
}

export async function getSettings() {
  const result = await chrome.storage.local.get('promptcraft_settings');
  return migrateSettings(result.promptcraft_settings);
}

/* Serialises settings writes. saveSettings is read-modify-write, so two writes
   in the same context would each read the same base and the second would
   overwrite the first's field (a lost update). Chaining every write onto one
   promise makes each read see the previous write. The chain is kept alive even
   when a write rejects, so one failure cannot wedge every later write.
   No read cache: popup, options, content and the worker are separate contexts,
   and a per-context cache would go stale the moment another one saved. */
let settingsWriteChain = Promise.resolve();

export async function saveSettings(partial) {
  const run = settingsWriteChain.then(async () => {
    const result = await chrome.storage.local.get('promptcraft_settings');
    const current = await migrateSettings(result.promptcraft_settings);
    const updated = await migrateSettings({ ...current, ...partial, schemaVersion: SCHEMA_VERSION });
    await chrome.storage.local.set({ promptcraft_settings: updated });
    return updated;
  });
  settingsWriteChain = run.then(() => {}, () => {});
  return run;
}

export async function getHistory() {
  const result = await chrome.storage.local.get('promptcraft_history');
  return Array.isArray(result.promptcraft_history) ? result.promptcraft_history : [];
}

let historyWriteChain = Promise.resolve();

function serializeHistoryWrite(fn) {
  const run = historyWriteChain.then(fn);
  historyWriteChain = run.then(() => {}, () => {});
  return run;
}

export async function protectHistory() {
  return serializeHistoryWrite(async () => {
    const old = await getHistory();
    const clean = old.map(item => {
      if (!item || typeof item !== 'object') return item;
      const copy = { ...item };
      for (const key of ['original','optimized']) if (typeof copy[key] === 'string') copy[key] = privateHistoryText(copy[key]);
      return copy;
    });
    if (JSON.stringify(clean) !== JSON.stringify(old)) await chrome.storage.local.set({promptcraft_history:clean});
  });
}

export async function addHistoryEntry(entry) {
  return serializeHistoryWrite(async () => {
    // Independent reads — fetch together so they overlap instead of serialising.
    const [history, settings] = await Promise.all([getHistory(), getSettings()]);
    if (!settings.recordHistory) return null;
    const max = clampMaxHistory(settings.maxHistoryItems, 20);

    const newEntry = {
      id: 'hist_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
      timestamp: Date.now(),
      // Cap stored text: storage.local is 10 MB shared with settings and library.
      original: privateHistoryText(entry.original).slice(0, HISTORY_TEXT_LIMIT),
      optimized: privateHistoryText(entry.optimized).slice(0, HISTORY_TEXT_LIMIT),
      engine: entry.engine,
      framework: entry.framework,
      degraded: Boolean(entry.degraded)
    };

    const updated = [
      newEntry,
      ...history.filter(h => !(h.original === newEntry.original && h.framework === entry.framework))
    ].slice(0, max);
    await chrome.storage.local.set({ promptcraft_history: updated });
    return newEntry;
  });
}

export async function removeHistoryEntry(id) {
  return serializeHistoryWrite(async () => {
    const history = await getHistory();
    const updated = history.filter(h => h.id !== id);
    await chrome.storage.local.set({ promptcraft_history: updated });
    return updated.length !== history.length;
  });
}

export async function clearHistory() {
  return serializeHistoryWrite(async () => {
    await chrome.storage.local.set({ promptcraft_history: [] });
  });
}

/* ------------------------------------------------------------------------ */
/* Per-site opt-in and the hand-off to the popup                              */
/* ------------------------------------------------------------------------ */

/** Origins the user has opted in to ("Show button on this site"). */
export const SITES_KEY = 'promptcraft_sites';

export async function getSites() {
  const { [SITES_KEY]: sites } = await chrome.storage.local.get(SITES_KEY);
  return Array.isArray(sites) ? sites : [];
}

const pendingKey = tabId => 'promptcraft_pending.' + tabId;
const PENDING_TTL_MS = 2 * 60 * 1000;

/**
 * Pages an extension cannot script (chrome://, the Web Store, the PDF viewer)
 * cannot host the in-page modal. The service worker parks the text here and
 * opens that tab's side panel. A different tab must never auto-run this text.
 */
export async function setPendingPrompt(tabId, { text = '', autoRun = false } = {}) {
  if (!Number.isInteger(tabId) || tabId < 0) throw new Error('Missing source tab');
  await chrome.storage.session.set({ [pendingKey(tabId)]: { text, autoRun, at: Date.now() } });
}

export function clearPendingPrompt(tabId) {
  return chrome.storage.session.remove(pendingKey(tabId));
}

/** Read and clear the parked prompt. Returns null if none, or if it has gone stale. */
export async function takePendingPrompt(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return null;
  const key = pendingKey(tabId);
  const { [key]: pending } = await chrome.storage.session.get(key);
  if (!pending) return null;
  await clearPendingPrompt(tabId);
  return Date.now() - pending.at <= PENDING_TTL_MS ? pending : null;
}

/** Only these three validated fields may be changed by the optimization controls.
 * Partial patches preserve changes made by another surface. */
export function optimizationPatch(value = {}) {
  const patch = {};
  if (Object.hasOwn(value, 'modeId')) patch.modeId = isMode(value.modeId) ? value.modeId : DEFAULT_MODE;
  if (Object.hasOwn(value, 'preferredTarget')) patch.preferredTarget = TARGET_PROFILES.some(p => p.id === value.preferredTarget) ? value.preferredTarget : '';
  if (Object.hasOwn(value, 'optimizationIntensity')) patch.optimizationIntensity = isIntensity(value.optimizationIntensity) ? value.optimizationIntensity : DEFAULT_INTENSITY;
  return patch;
}
