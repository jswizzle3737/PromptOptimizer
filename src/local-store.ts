/**
 * Deterministic localStorage persistence layer for the PromptOptimizer Cloud Sync companion.
 * Mirrors the Chrome extension's data shapes so local edits merge seamlessly with Firestore.
 */

import { DEFAULT_FRAMEWORKS } from '../shared/frameworks.js';
import { DEFAULT_SETTINGS, clampMaxHistory } from '../shared/storage.js';
import {
  normalizeLabels,
  deriveTitle,
  sortLibraryEntries,
  snapshotVersion,
  appendVersion,
  applyBulkLabels,
  validateBackupPayload,
  mergeImportedLibrary,
  mergeImportedPresets,
  LIMITS as LIBRARY_LIMITS,
  VERSION_LIMIT
} from '../shared/library.js';
import { privateHistoryText } from '../shared/secrets.js';
import { buildTombstoneId, TOMBSTONE_TYPES } from '../shared/firebase-schema.js';
import { CHAIN_LIMITS, STARTER_CHAINS, sortChains, validateChain } from '../shared/chains.js';

const KEYS = {
  settings: 'po_companion_settings',
  library: 'po_companion_library',
  frameworks: 'po_companion_frameworks',
  history: 'po_companion_history',
  tombstones: 'po_companion_tombstones',
  presets: 'po_companion_var_presets',
  chains: 'po_companion_chains',
  customLlm: 'po_companion_custom_llm',
  providerKeys: 'po_companion_provider_keys',
  usage: 'po_companion_usage_v1',
  chainRuns: 'po_companion_chain_runs',
  seeded: 'po_companion_seeded_v1'
};

export interface PromptVersionItem {
  id: string;
  title: string;
  text: string;
  labels: string[];
  savedAt: number;
  note?: string;
}

export interface SavedPromptItem {
  id: string;
  title: string;
  text: string;
  original: string;
  labels: string[];
  framework: string;
  engine: string;
  pinned?: boolean;
  versions?: PromptVersionItem[];
  createdAt: number;
  updatedAt: number;
}

export interface FrameworkItem {
  id: string;
  name: string;
  tagline: string;
  icon: string;
  systemPrompt: string;
  template: string;
  isDefault?: boolean;
  updatedAt?: number;
}

export interface HistoryItem {
  id: string;
  timestamp: number;
  original: string;
  optimized: string;
  engine: string;
  framework: string;
  degraded: boolean;
}

export type TombstoneEntityType = 'prompt' | 'framework' | 'history' | 'preset' | 'chain';

export interface SyncTombstoneItem {
  id: string;
  entityType: TombstoneEntityType;
  entityId: string;
  deletedAt: number;
}

export interface VariablePreset {
  id: string;
  name: string;
  values: Record<string, string>;
  updatedAt?: number;
}

export interface StepBranchCondition {
  enabled: boolean;
  type: 'contains' | 'not_contains' | 'regex' | 'min_length' | 'is_json';
  value?: string;
  action: 'continue' | 'skip_to_step' | 'use_fallback';
  targetStepIndex?: number;
  fallbackText?: string;
}

export interface PromptChainStep {
  id: string;
  title: string;
  promptText: string;
  framework: string;
  outputVar: string;
  condition?: StepBranchCondition;
}

export interface PromptChainItem {
  id: string;
  title: string;
  description: string;
  labels: string[];
  steps: PromptChainStep[];
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

const STARTER_PROMPTS: SavedPromptItem[] = [
  {
    id: 'lib_starter_followup',
    title: 'Polite follow-up email',
    text: '### Role\nAct as a clear, thoughtful communication coach writing on behalf of {{sender_role=project lead}}.\n\n### Context\nWrite a polite follow-up email to {{recipient=a client}} who has not replied to {{topic=my proposal}} after {{wait_time=one week}}.\n\n### Format\nTone: {{tone:select=Warm|Direct|Executive}}. Keep it under 120 words with a friendly subject line, a clear low-pressure call to action, and zero guilt-tripping.',
    original: 'Write a polite follow-up email to a client who has not replied in a week.',
    labels: ['writing', 'email', 'favorite'],
    framework: 'rtf',
    engine: 'offline',
    pinned: true,
    versions: [],
    createdAt: 1734000000000,
    updatedAt: 1734000000000
  },
  {
    id: 'lib_starter_meeting',
    title: 'Meeting notes to action plan',
    text: '### Objective\nTurn the raw notes below into a crisp summary for {{audience:select=Team|Leadership|Client}}.\n\n### Structure\n1. Three-bullet executive summary\n2. Key decisions made\n3. Action items table (Owner, Next step, Due date)\n4. Open questions that still need follow-up\n\n### Notes\n{{notes:textarea}}',
    original: 'Summarize my messy meeting notes into decisions and action items.',
    labels: ['productivity', 'summary'],
    framework: 'smart-expand',
    engine: 'offline',
    pinned: false,
    versions: [],
    createdAt: 1734000100000,
    updatedAt: 1734000100000
  }
];

const jsonCache = new Map<string, { raw: string | null; parsed: unknown }>();

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', e => {
    if (e.key) jsonCache.delete(e.key);
    else jsonCache.clear();
  });
}

export function clearLocalStoreCache() {
  jsonCache.clear();
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    const cached = jsonCache.get(key);
    if (cached && cached.raw === raw) {
      return cached.parsed as T;
    }
    const parsed = raw ? JSON.parse(raw) : fallback;
    jsonCache.set(key, { raw, parsed });
    return parsed as T;
  } catch {
    return fallback;
  }
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError'
    || e.name === 'NS_ERROR_DOM_QUOTA_REACHED'
    || e.code === 22
    || e.code === 1014
  );
}

function writeJson(key: string, value: unknown) {
  const serialized = JSON.stringify(value);
  try {
    localStorage.setItem(key, serialized);
    jsonCache.set(key, { raw: serialized, parsed: value });
  } catch (err) {
    if (!isQuotaExceededError(err)) throw err;
    // Free space by trimming oldest history entries first, then retry
    const retryWithHistoryCap = (cap: number): boolean => {
      if (key === KEYS.history) return false;
      const existingHistory = readJson<unknown[]>(KEYS.history, []);
      if (!Array.isArray(existingHistory) || existingHistory.length <= cap) return false;
      const sorted = existingHistory
        .slice()
        .sort((a, b) => (Number((b as { timestamp?: number })?.timestamp) || 0) - (Number((a as { timestamp?: number })?.timestamp) || 0));
      const pruned = sorted.slice(0, cap);
      const prunedRaw = JSON.stringify(pruned);
      try {
        localStorage.setItem(KEYS.history, prunedRaw);
        jsonCache.set(KEYS.history, { raw: prunedRaw, parsed: pruned });
        return true;
      } catch {
        return false;
      }
    };
    retryWithHistoryCap(20);
    try {
      localStorage.setItem(key, serialized);
      jsonCache.set(key, { raw: serialized, parsed: value });
    } catch (retryErr) {
      if (isQuotaExceededError(retryErr) && retryWithHistoryCap(5)) {
        try {
          localStorage.setItem(key, serialized);
          jsonCache.set(key, { raw: serialized, parsed: value });
          return;
        } catch {
          // Fall through to user-facing full-storage message
        }
      }
      throw new Error('Browser storage is full. Export a JSON backup and clear old history or prompts to free space.');
    }
  }
}

export function ensureSeeded() {
  if (!localStorage.getItem(KEYS.chains)) {
    writeJson(KEYS.chains, STARTER_CHAINS);
  }
  if (localStorage.getItem(KEYS.seeded)) return;
  if (!localStorage.getItem(KEYS.library)) {
    writeJson(KEYS.library, STARTER_PROMPTS);
  }
  if (!localStorage.getItem(KEYS.frameworks)) {
    writeJson(KEYS.frameworks, DEFAULT_FRAMEWORKS);
  }
  if (!localStorage.getItem(KEYS.settings)) {
    writeJson(KEYS.settings, DEFAULT_SETTINGS);
  }
  if (!localStorage.getItem(KEYS.history)) {
    writeJson(KEYS.history, []);
  }
  if (!localStorage.getItem(KEYS.tombstones)) {
    writeJson(KEYS.tombstones, []);
  }
  if (!localStorage.getItem(KEYS.presets)) {
    writeJson(KEYS.presets, {});
  }
  localStorage.setItem(KEYS.seeded, '1');
}

export function loadSettings(): Record<string, any> {
  return { ...DEFAULT_SETTINGS, ...readJson<Record<string, any>>(KEYS.settings, {}) };
}

export function saveLocalSettings(patch: Record<string, any>): Record<string, any> {
  const next = { ...loadSettings(), ...patch };
  next.maxHistoryItems = clampMaxHistory(next.maxHistoryItems, 20);
  writeJson(KEYS.settings, next);
  return next;
}

export function loadLibrary(): SavedPromptItem[] {
  const list = readJson<SavedPromptItem[]>(KEYS.library, []);
  return Array.isArray(list) ? sortLibraryEntries(list) as SavedPromptItem[] : [];
}

export function saveLocalLibrary(entries: SavedPromptItem[]): SavedPromptItem[] {
  if (entries.length > LIBRARY_LIMITS.entries) throw new Error(`The library holds up to ${LIBRARY_LIMITS.entries} prompts. Make room and retry.`);
  const sorted = sortLibraryEntries(entries) as SavedPromptItem[];
  writeJson(KEYS.library, sorted);
  return sorted;
}

export function createLocalPrompt(input: {
  title?: string;
  text: string;
  original?: string;
  labels?: string | string[];
  framework?: string;
  engine?: string;
  pinned?: boolean;
}): SavedPromptItem {
  const body = String(input.text ?? '').trim();
  if (!body) throw new Error('Prompt text is required.');
  const now = Date.now();
  const entry: SavedPromptItem = {
    id: `lib_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    title: (String(input.title ?? '').trim() || deriveTitle(body)).slice(0, LIBRARY_LIMITS.title),
    text: body.slice(0, LIBRARY_LIMITS.text),
    original: String(input.original ?? '').trim().slice(0, LIBRARY_LIMITS.text),
    labels: normalizeLabels(input.labels),
    framework: String(input.framework ?? '').slice(0, 64),
    engine: String(input.engine ?? 'offline').slice(0, 64),
    pinned: input.pinned === true,
    versions: [],
    createdAt: now,
    updatedAt: now
  };
  saveLocalLibrary([entry, ...loadLibrary()]);
  return entry;
}

export function updateLocalPrompt(
  id: string,
  patch: { title?: string; text?: string; labels?: string | string[]; pinned?: boolean; versionNote?: string }
): SavedPromptItem {
  const list = loadLibrary();
  const idx = list.findIndex(item => item.id === id);
  if (idx < 0) throw new Error('Prompt not found.');
  const current = list[idx];
  const nextText = patch.text !== undefined ? String(patch.text).trim().slice(0, LIBRARY_LIMITS.text) : current.text;
  if (!nextText) throw new Error('Prompt text is required.');
  const nextTitle = (String(patch.title ?? current.title).trim() || deriveTitle(nextText)).slice(0, LIBRARY_LIMITS.title);
  const nextLabels = patch.labels !== undefined ? normalizeLabels(patch.labels) : current.labels;
  const contentChanged = nextText !== current.text || nextTitle !== current.title || JSON.stringify(nextLabels) !== JSON.stringify(current.labels);

  const versions = contentChanged
    ? appendVersion(current.versions, snapshotVersion(current, patch.versionNote || 'Edited'), VERSION_LIMIT)
    : (current.versions || []);

  const next: SavedPromptItem = {
    ...current,
    text: nextText,
    title: nextTitle,
    labels: nextLabels,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(current.pinned),
    versions,
    updatedAt: Math.max(Date.now(), current.updatedAt + 1)
  };
  list[idx] = next;
  saveLocalLibrary(list);
  return next;
}

export function restoreLocalPromptVersion(promptId: string, versionId: string): SavedPromptItem {
  const list = loadLibrary();
  const current = list.find(item => item.id === promptId);
  if (!current) throw new Error('Prompt not found.');
  const ver = (current.versions || []).find(v => v.id === versionId);
  if (!ver) throw new Error('Selected version not found.');
  return updateLocalPrompt(promptId, {
    title: ver.title,
    text: ver.text,
    labels: ver.labels,
    versionNote: 'Before restore'
  });
}

export function duplicateLocalPrompt(id: string): SavedPromptItem {
  const current = loadLibrary().find(item => item.id === id);
  if (!current) throw new Error('Prompt not found.');
  return createLocalPrompt({
    title: `${current.title} (copy)`.slice(0, LIBRARY_LIMITS.title),
    text: current.text,
    original: current.original,
    labels: current.labels,
    framework: current.framework,
    engine: current.engine,
    pinned: false
  });
}

export function togglePinLocalPrompt(id: string): SavedPromptItem {
  const current = loadLibrary().find(item => item.id === id);
  if (!current) throw new Error('Prompt not found.');
  return updateLocalPrompt(id, { pinned: !current.pinned });
}

export function bulkApplyTagsLocal(ids: string[], opts: { add?: string | string[]; remove?: string | string[] }): number {
  const list = loadLibrary();
  const { entries, changed } = applyBulkLabels(list, ids, opts);
  if (changed > 0) saveLocalLibrary(entries as SavedPromptItem[]);
  return changed;
}

export function bulkPinLocal(ids: string[], pinned: boolean): number {
  const idSet = new Set(ids);
  const list = loadLibrary();
  const now = Date.now();
  let changed = 0;
  const next = list.map(item => {
    if (!idSet.has(item.id) || Boolean(item.pinned) === pinned) return item;
    changed++;
    return { ...item, pinned, updatedAt: Math.max(now, item.updatedAt + 1) };
  });
  if (changed > 0) saveLocalLibrary(next);
  return changed;
}

export function deleteLocalPrompt(id: string): boolean {
  const list = loadLibrary();
  const next = list.filter(item => item.id !== id);
  if (next.length === list.length) return false;
  saveLocalLibrary(next);
  recordLocalTombstone('prompt', id);
  return true;
}

export function restoreDeletedPrompts(entries: SavedPromptItem[]): SavedPromptItem[] {
  if (!entries.length) return loadLibrary();
  const byId = new Map(loadLibrary().map(item => [item.id, item]));
  const now = Date.now();
  for (const item of entries) {
    byId.set(item.id, { ...item, updatedAt: Math.max(now, (Number(item.updatedAt) || 0) + 1) });
  }
  const saved = saveLocalLibrary([...byId.values()]);
  for (const item of entries) removeLocalTombstone('prompt', item.id);
  return saved;
}

export function loadFrameworks(): FrameworkItem[] {
  const list = readJson<FrameworkItem[]>(KEYS.frameworks, DEFAULT_FRAMEWORKS);
  return Array.isArray(list) && list.length ? list : DEFAULT_FRAMEWORKS.slice();
}

export function saveLocalFrameworks(frameworks: FrameworkItem[]): FrameworkItem[] {
  writeJson(KEYS.frameworks, frameworks);
  return frameworks;
}

export function upsertLocalFramework(input: {
  id?: string;
  name: string;
  tagline?: string;
  icon?: string;
  systemPrompt?: string;
  template?: string;
}): FrameworkItem {
  const name = String(input.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('Framework name is required.');
  const systemPrompt = String(input.systemPrompt ?? '').trim().slice(0, 8000);
  const template = String(input.template ?? '').trim().slice(0, 8000);
  if (!systemPrompt && !template) {
    throw new Error('Provide either a system directive or an offline template.');
  }
  const list = loadFrameworks();
  const slug = String(input.id || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/(^-|-$)/g, '') ||
    name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') ||
    `custom-${Date.now().toString(36)}`;

  const existingIdx = list.findIndex(f => f.id === slug);
  const item: FrameworkItem = {
    id: slug.slice(0, 64),
    name,
    tagline: String(input.tagline ?? '').trim().slice(0, 240),
    icon: input.icon || (existingIdx >= 0 ? list[existingIdx].icon : 'wand'),
    systemPrompt,
    template,
    isDefault: existingIdx >= 0 ? Boolean(list[existingIdx].isDefault) : false,
    updatedAt: Date.now()
  };
  if (existingIdx >= 0) list[existingIdx] = item;
  else list.push(item);
  saveLocalFrameworks(list);
  return item;
}

export function deleteLocalFramework(id: string): boolean {
  const list = loadFrameworks();
  if (list.length <= 1) throw new Error('At least one framework is required.');
  const next = list.filter(f => f.id !== id);
  if (next.length === list.length) return false;
  saveLocalFrameworks(next);
  recordLocalTombstone('framework', id);
  return true;
}

export function restoreDeletedFramework(item: FrameworkItem): FrameworkItem[] {
  const list = loadFrameworks();
  const existingIdx = list.findIndex(f => f.id === item.id);
  const restored: FrameworkItem = { ...item, updatedAt: Math.max(Date.now(), (Number(item.updatedAt) || 0) + 1) };
  if (existingIdx >= 0) list[existingIdx] = restored;
  else list.push(restored);
  const saved = saveLocalFrameworks(list);
  removeLocalTombstone('framework', item.id);
  return saved;
}

export function loadHistory(): HistoryItem[] {
  const list = readJson<HistoryItem[]>(KEYS.history, []);
  return Array.isArray(list) ? list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)) : [];
}

export function saveLocalHistory(entries: HistoryItem[]): HistoryItem[] {
  const cap = clampMaxHistory(loadSettings().maxHistoryItems, 20);
  const clean = entries
    .slice()
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
    .slice(0, cap);
  writeJson(KEYS.history, clean);
  return clean;
}

export function appendLocalHistory(entry: {
  original: string;
  optimized: string;
  framework: string;
  engine: string;
}): HistoryItem | null {
  const settings = loadSettings();
  if (settings.recordHistory === false) return null;
  const item: HistoryItem = {
    id: `hist_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    original: privateHistoryText(entry.original).slice(0, 20000),
    optimized: privateHistoryText(entry.optimized).slice(0, 20000),
    engine: entry.engine || 'offline',
    framework: entry.framework || 'smart-expand',
    degraded: false
  };
  saveLocalHistory([item, ...loadHistory()]);
  return item;
}

export function restoreDeletedHistory(entries: HistoryItem[]): HistoryItem[] {
  if (!entries.length) return loadHistory();
  const byId = new Map(loadHistory().map(h => [h.id, h]));
  for (const item of entries) {
    byId.set(item.id, { ...item });
    removeLocalTombstone('history', item.id);
  }
  return saveLocalHistory([...byId.values()]);
}

/* ----------------------------------------------------------- Tombstones */
export function loadTombstones(): SyncTombstoneItem[] {
  const list = readJson<SyncTombstoneItem[]>(KEYS.tombstones, []);
  return Array.isArray(list) ? list : [];
}

export function saveLocalTombstones(items: SyncTombstoneItem[]): SyncTombstoneItem[] {
  const trimmed = (Array.isArray(items) ? items : [])
    .filter(t => t && TOMBSTONE_TYPES.has(t.entityType) && t.entityId)
    .sort((a, b) => b.deletedAt - a.deletedAt)
    .slice(0, 200);
  writeJson(KEYS.tombstones, trimmed);
  return trimmed;
}

export function recordLocalTombstonesBatch(
  entityType: TombstoneEntityType,
  entityIds: string[]
): SyncTombstoneItem[] {
  const uniqueIds = [...new Set(entityIds.filter(Boolean))];
  if (!uniqueIds.length) return loadTombstones();
  const now = Date.now();
  const idSet = new Set(uniqueIds);
  const rest = loadTombstones().filter(t => !(t.entityType === entityType && idSet.has(t.entityId)));
  const added: SyncTombstoneItem[] = uniqueIds.map(entityId => ({
    id: buildTombstoneId(entityType, entityId),
    entityType,
    entityId,
    deletedAt: now
  }));
  return saveLocalTombstones([...added, ...rest]);
}

export function recordLocalTombstone(entityType: TombstoneEntityType, entityId: string): SyncTombstoneItem {
  const tomb: SyncTombstoneItem = {
    id: buildTombstoneId(entityType, entityId),
    entityType,
    entityId,
    deletedAt: Date.now()
  };
  const rest = loadTombstones().filter(t => !(t.entityType === entityType && t.entityId === entityId));
  saveLocalTombstones([tomb, ...rest]);
  return tomb;
}

export function removeLocalTombstone(entityType: TombstoneEntityType, entityId: string): void {
  const list = loadTombstones();
  const kept = list.filter(t => !(t.entityType === entityType && t.entityId === entityId));
  if (kept.length !== list.length) saveLocalTombstones(kept);
}

function clearImportedTombstones(pairs: Array<{ entityType: TombstoneEntityType; entityId: string }>): void {
  if (!pairs.length) return;
  const keys = new Set(pairs.map(p => `${p.entityType}__${p.entityId}`));
  const list = loadTombstones();
  const kept = list.filter(t => !keys.has(`${t.entityType}__${t.entityId}`));
  if (kept.length !== list.length) saveLocalTombstones(kept);
}

/* ------------------------------------------------------ Variable Presets */
export function loadAllPresets(): Record<string, VariablePreset[]> {
  const raw = readJson<Record<string, VariablePreset[]>>(KEYS.presets, {});
  return raw && typeof raw === 'object' ? raw : {};
}

export function saveAllPresets(map: Record<string, VariablePreset[]>): Record<string, VariablePreset[]> {
  const clean = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  writeJson(KEYS.presets, clean);
  return clean;
}

export function loadPresetsForPrompt(promptId: string): VariablePreset[] {
  const all = loadAllPresets();
  return Array.isArray(all[promptId]) ? all[promptId] : [];
}

export function savePresetForPrompt(promptId: string, name: string, values: Record<string, string>): VariablePreset {
  const cleanName = String(name ?? '').trim().slice(0, 60);
  if (!cleanName) throw new Error('Preset name is required.');
  const all = loadAllPresets();
  const list = Array.isArray(all[promptId]) ? all[promptId].slice() : [];
  const existingIdx = list.findIndex(p => p.name.toLowerCase() === cleanName.toLowerCase());
  const now = Date.now();
  const preset: VariablePreset = {
    id: existingIdx >= 0 ? list[existingIdx].id : `pre_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName,
    values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, String(v ?? '').slice(0, 2000)])),
    updatedAt: now
  };
  if (existingIdx >= 0) list[existingIdx] = preset;
  else list.unshift(preset);
  all[promptId] = list.slice(0, 20);
  writeJson(KEYS.presets, all);
  return preset;
}

export function deletePresetForPrompt(promptId: string, presetId: string): void {
  const all = loadAllPresets();
  if (!Array.isArray(all[promptId])) return;
  all[promptId] = all[promptId].filter(p => p.id !== presetId);
  if (!all[promptId].length) delete all[promptId];
  writeJson(KEYS.presets, all);
  recordLocalTombstone('preset', presetId);
}

/* ------------------------------------------------------- Backup / Import */
export function applyBackupImport(validated: ReturnType<typeof validateBackupPayload>, mode: 'merge' | 'replace' = 'merge') {
  let addedPrompts = 0;
  let updatedPrompts = 0;
  let skipped = new Set<string>();
  let chainsImported = 0;
  const revived: Array<{ entityType: 'prompt' | 'framework' | 'history' | 'preset' | 'chain'; entityId: string }> = [];

  if (validated.library.length || mode === 'replace') {
    const res = mergeImportedLibrary(loadLibrary(), validated.library, mode);
    saveLocalLibrary(res.entries as SavedPromptItem[]);
    addedPrompts = res.added;
    updatedPrompts = res.updated;
    skipped = res.skipped ?? skipped;
    for (const item of validated.library) {
      if (!skipped.has(item.id)) revived.push({ entityType: 'prompt', entityId: item.id });
    }
  }
  if (validated.chains && validated.chains.length) {
    if (mode === 'replace') {
      const next = (validated.chains as PromptChainItem[]).slice(0, CHAIN_LIMITS.MAX_CHAINS);
      saveLocalChains(next);
      chainsImported = next.length;
      for (const ch of next) revived.push({ entityType: 'chain', entityId: ch.id });
    } else {
      const existing = loadChains();
      const map = new Map(existing.map(c => [c.id, c]));
      for (const ch of validated.chains as PromptChainItem[]) {
        if (!map.has(ch.id) && map.size >= CHAIN_LIMITS.MAX_CHAINS) continue;
        map.set(ch.id, ch);
        revived.push({ entityType: 'chain', entityId: ch.id });
        chainsImported++;
      }
      saveLocalChains([...map.values()]);
    }
  }
  if (validated.frameworks.length) {
    if (mode === 'replace') {
      saveLocalFrameworks(validated.frameworks as FrameworkItem[]);
    } else {
      const existing = loadFrameworks();
      const map = new Map(existing.map(f => [f.id, f]));
      for (const fw of validated.frameworks) map.set(fw.id, fw as FrameworkItem);
      saveLocalFrameworks([...map.values()]);
    }
    for (const fw of validated.frameworks) {
      revived.push({ entityType: 'framework', entityId: fw.id });
    }
  }
  if (validated.preferences) {
    saveLocalSettings(validated.preferences);
  }
  if (validated.presets) {
    const presets = Object.fromEntries(Object.entries(validated.presets).filter(([id]) => !skipped.has(id)));
    const nextPresets = mergeImportedPresets(loadAllPresets(), presets, mode);
    writeJson(KEYS.presets, nextPresets);
    for (const list of Object.values(presets)) {
      if (!Array.isArray(list)) continue;
      for (const pre of list) {
        if (pre?.id) revived.push({ entityType: 'preset', entityId: pre.id });
      }
    }
  }
  clearImportedTombstones(revived);
  return { addedPrompts, updatedPrompts, skippedPrompts: skipped.size, frameworksCount: validated.frameworks.length, chainsCount: chainsImported };
}

/* --------------------------------------------------------- Prompt Chains */
export function loadChains(): PromptChainItem[] {
  const list = readJson<PromptChainItem[]>(KEYS.chains, []);
  return Array.isArray(list) ? sortChains(list) as PromptChainItem[] : [];
}

export function saveLocalChains(chains: PromptChainItem[]): PromptChainItem[] {
  if (chains.length > CHAIN_LIMITS.MAX_CHAINS) {
    throw new Error(`Up to ${CHAIN_LIMITS.MAX_CHAINS} prompt chains are supported. Delete one to make room.`);
  }
  const sorted = sortChains(chains) as PromptChainItem[];
  writeJson(KEYS.chains, sorted);
  return sorted;
}

export function createLocalChain(input: {
  title: string;
  description?: string;
  labels?: string | string[];
  steps: Array<Partial<PromptChainStep>>;
  pinned?: boolean;
}): PromptChainItem {
  const now = Date.now();
  const chain = validateChain({
    ...input,
    id: `chain_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    updatedAt: now
  }) as PromptChainItem;
  saveLocalChains([chain, ...loadChains()]);
  return chain;
}

export function updateLocalChain(
  id: string,
  patch: {
    title?: string;
    description?: string;
    labels?: string | string[];
    steps?: Array<Partial<PromptChainStep>>;
    pinned?: boolean;
  }
): PromptChainItem {
  const list = loadChains();
  const idx = list.findIndex(c => c.id === id);
  if (idx < 0) throw new Error('Prompt chain not found.');
  const current = list[idx];
  const updated = validateChain({
    ...current,
    ...patch,
    id: current.id,
    createdAt: current.createdAt,
    updatedAt: Math.max(Date.now(), (Number(current.updatedAt) || 0) + 1)
  }) as PromptChainItem;
  list[idx] = updated;
  saveLocalChains(list);
  return updated;
}

export function duplicateLocalChain(id: string): PromptChainItem {
  const current = loadChains().find(c => c.id === id);
  if (!current) throw new Error('Prompt chain not found.');
  return createLocalChain({
    title: `${current.title} (copy)`.slice(0, CHAIN_LIMITS.TITLE_MAX),
    description: current.description,
    labels: current.labels,
    steps: current.steps.map(s => ({ ...s })),
    pinned: false
  });
}

export function togglePinLocalChain(id: string): PromptChainItem {
  const current = loadChains().find(c => c.id === id);
  if (!current) throw new Error('Prompt chain not found.');
  return updateLocalChain(id, { pinned: !current.pinned });
}

export function deleteLocalChain(id: string): boolean {
  const list = loadChains();
  const next = list.filter(c => c.id !== id);
  if (next.length === list.length) return false;
  saveLocalChains(next);
  recordLocalTombstone('chain', id);
  return true;
}

export function restoreDeletedChains(chains: PromptChainItem[]): PromptChainItem[] {
  if (!chains.length) return loadChains();
  const byId = new Map(loadChains().map(c => [c.id, c]));
  const now = Date.now();
  for (const chain of chains) {
    byId.set(chain.id, { ...chain, updatedAt: Math.max(now, (Number(chain.updatedAt) || 0) + 1) });
  }
  const saved = saveLocalChains([...byId.values()]);
  for (const chain of chains) removeLocalTombstone('chain', chain.id);
  return saved;
}

/* ------------------------------------------- Custom LLM (local-only, unsynced) */
export interface CustomLlmConfig {
  mode: 'local' | 'server';
  name: string;
  baseUrl: string;
  model: string;
}

export const DEFAULT_CUSTOM_LLM_CONFIG: CustomLlmConfig = {
  mode: 'local',
  name: 'FreeLLMAPI',
  baseUrl: 'http://127.0.0.1:31415/v1',
  model: 'auto'
};

export function loadCustomLlmConfig(): CustomLlmConfig {
  const raw = readJson<Partial<CustomLlmConfig>>(KEYS.customLlm, {});
  const mode = raw?.mode === 'server' ? 'server' : 'local';
  const name = typeof raw?.name === 'string' && raw.name.trim()
    ? raw.name.trim().slice(0, 48)
    : DEFAULT_CUSTOM_LLM_CONFIG.name;
  const baseUrl = typeof raw?.baseUrl === 'string' && raw.baseUrl.trim()
    ? raw.baseUrl.trim().slice(0, 300)
    : DEFAULT_CUSTOM_LLM_CONFIG.baseUrl;
  const model = typeof raw?.model === 'string' && raw.model.trim()
    ? raw.model.trim().slice(0, 120)
    : DEFAULT_CUSTOM_LLM_CONFIG.model;
  return { mode, name, baseUrl, model };
}

export function saveCustomLlmConfig(patch: Partial<CustomLlmConfig>): CustomLlmConfig {
  const current = loadCustomLlmConfig();
  const next: CustomLlmConfig = {
    mode: patch.mode === 'server' ? 'server' : patch.mode === 'local' ? 'local' : current.mode,
    name: String(patch.name ?? current.name).trim().slice(0, 48) || DEFAULT_CUSTOM_LLM_CONFIG.name,
    baseUrl: String(patch.baseUrl ?? current.baseUrl).trim().slice(0, 300) || DEFAULT_CUSTOM_LLM_CONFIG.baseUrl,
    model: String(patch.model ?? current.model).trim().slice(0, 120) || DEFAULT_CUSTOM_LLM_CONFIG.model
  };
  writeJson(KEYS.customLlm, next);
  return next;
}

/* ------------------------------------------- Chain Runs (local-only, sanitized) */
export type WorkspaceEngineId = 'offline' | 'gemini' | 'anthropic' | 'openai' | 'custom';

function normalizeEngineId(raw: unknown): WorkspaceEngineId {
  if (raw === 'gemini' || raw === 'anthropic' || raw === 'openai' || raw === 'custom') return raw;
  return 'offline';
}

export interface ChainRunDraft {
  chainId: string;
  engine: WorkspaceEngineId;
  inputValues: Record<string, string>;
  outputs: string[];
  updatedAt: number;
}

export interface SavedChainRun {
  id: string;
  chainId: string;
  chainTitle: string;
  label: string;
  engine: WorkspaceEngineId;
  inputValues: Record<string, string>;
  outputs: string[];
  savedAt: number;
}

interface ChainRunsStore {
  drafts: Record<string, ChainRunDraft>;
  saved: SavedChainRun[];
}

const MAX_SAVED_CHAIN_RUNS = 25;

function readChainRunsStore(): ChainRunsStore {
  const raw = readJson<Partial<ChainRunsStore>>(KEYS.chainRuns, {});
  return {
    drafts: raw?.drafts && typeof raw.drafts === 'object' ? raw.drafts : {},
    saved: Array.isArray(raw?.saved) ? raw.saved : []
  };
}

function sanitizeMap(map: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(map || {})) {
    clean[String(k).slice(0, 64)] = privateHistoryText(String(v ?? '')).slice(0, 4000);
  }
  return clean;
}

function sanitizeOutputs(outputs: string[]): string[] {
  return (Array.isArray(outputs) ? outputs : [])
    .slice(0, CHAIN_LIMITS.STEPS_MAX)
    .map(item => privateHistoryText(String(item ?? '')).slice(0, 16000));
}

export function loadChainDraftRun(chainId: string): ChainRunDraft | null {
  const store = readChainRunsStore();
  return store.drafts[chainId] || null;
}

export function saveChainDraftRun(
  chainId: string,
  draft: Omit<ChainRunDraft, 'chainId' | 'updatedAt'>
): ChainRunDraft {
  const store = readChainRunsStore();
  const entry: ChainRunDraft = {
    chainId,
    engine: normalizeEngineId(draft.engine),
    inputValues: sanitizeMap(draft.inputValues),
    outputs: sanitizeOutputs(draft.outputs),
    updatedAt: Date.now()
  };
  store.drafts[chainId] = entry;
  // Cap draft map at 40 most recent chains
  const keys = Object.keys(store.drafts);
  if (keys.length > 40) {
    keys
      .sort((a, b) => (store.drafts[b].updatedAt || 0) - (store.drafts[a].updatedAt || 0))
      .slice(40)
      .forEach(k => delete store.drafts[k]);
  }
  writeJson(KEYS.chainRuns, store);
  return entry;
}

export function clearChainDraftRun(chainId: string): void {
  const store = readChainRunsStore();
  if (store.drafts[chainId]) {
    delete store.drafts[chainId];
    writeJson(KEYS.chainRuns, store);
  }
}

export function loadSavedChainRuns(chainId?: string): SavedChainRun[] {
  const store = readChainRunsStore();
  const list = chainId ? store.saved.filter(r => r.chainId === chainId) : store.saved;
  return list.slice().sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function saveChainRunSnapshot(input: {
  chainId: string;
  chainTitle: string;
  label?: string;
  engine: WorkspaceEngineId;
  inputValues: Record<string, string>;
  outputs: string[];
}): SavedChainRun {
  const store = readChainRunsStore();
  const now = Date.now();
  const cleanOutputs = sanitizeOutputs(input.outputs);
  if (!cleanOutputs.some(o => o.trim())) {
    throw new Error('Run at least one step before saving a snapshot.');
  }
  const entry: SavedChainRun = {
    id: `crun_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    chainId: input.chainId,
    chainTitle: String(input.chainTitle || 'Prompt chain').slice(0, 120),
    label: String(input.label || '').trim().slice(0, 80) || new Date(now).toLocaleString(),
    engine: normalizeEngineId(input.engine),
    inputValues: sanitizeMap(input.inputValues),
    outputs: cleanOutputs,
    savedAt: now
  };
  store.saved = [entry, ...store.saved].slice(0, MAX_SAVED_CHAIN_RUNS);
  writeJson(KEYS.chainRuns, store);
  return entry;
}

export function deleteSavedChainRun(runId: string): boolean {
  const store = readChainRunsStore();
  const next = store.saved.filter(r => r.id !== runId);
  if (next.length === store.saved.length) return false;
  store.saved = next;
  writeJson(KEYS.chainRuns, store);
  return true;
}

export function restoreSavedChainRun(run: SavedChainRun): SavedChainRun[] {
  const store = readChainRunsStore();
  const rest = store.saved.filter(r => r.id !== run.id);
  store.saved = [run, ...rest]
    .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0))
    .slice(0, MAX_SAVED_CHAIN_RUNS);
  writeJson(KEYS.chainRuns, store);
  return store.saved;
}

/* --------------------------------- Provider API Keys (local-only, never synced) */
export interface ProviderKeysConfig {
  anthropicApiKey: string;
  anthropicModel: string;
  openaiApiKey: string;
  openaiModel: string;
}

export const ANTHROPIC_MODEL_PRESETS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5 (Balanced)' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (Fast)' },
  { id: 'claude-opus-4-1-20250805', label: 'Claude Opus 4.1 (Deep reasoning)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }
];

export const OPENAI_MODEL_PRESETS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'gpt-4o-mini', label: 'GPT-4o mini (Fast & low cost)' },
  { id: 'gpt-4o', label: 'GPT-4o (Flagship)' },
  { id: 'gpt-4.1-mini', label: 'GPT-4.1 mini' },
  { id: 'gpt-5-mini', label: 'GPT-5 mini' }
];

export const DEFAULT_PROVIDER_KEYS_CONFIG: ProviderKeysConfig = {
  anthropicApiKey: '',
  anthropicModel: 'claude-sonnet-4-5-20250929',
  openaiApiKey: '',
  openaiModel: 'gpt-4o-mini'
};

function sanitizeLocalKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 512);
}

function sanitizeLocalModel(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim().slice(0, 120);
  return clean && /^[a-zA-Z0-9._:/-]+$/.test(clean) ? clean : fallback;
}

export function loadProviderKeys(): ProviderKeysConfig {
  const raw = readJson<Partial<ProviderKeysConfig>>(KEYS.providerKeys, {});
  return {
    anthropicApiKey: sanitizeLocalKey(raw?.anthropicApiKey),
    anthropicModel: sanitizeLocalModel(raw?.anthropicModel, DEFAULT_PROVIDER_KEYS_CONFIG.anthropicModel),
    openaiApiKey: sanitizeLocalKey(raw?.openaiApiKey),
    openaiModel: sanitizeLocalModel(raw?.openaiModel, DEFAULT_PROVIDER_KEYS_CONFIG.openaiModel)
  };
}

export function saveProviderKeys(patch: Partial<ProviderKeysConfig>): ProviderKeysConfig {
  const current = loadProviderKeys();
  const next: ProviderKeysConfig = {
    anthropicApiKey: patch.anthropicApiKey !== undefined
      ? sanitizeLocalKey(patch.anthropicApiKey)
      : current.anthropicApiKey,
    anthropicModel: patch.anthropicModel !== undefined
      ? sanitizeLocalModel(patch.anthropicModel, DEFAULT_PROVIDER_KEYS_CONFIG.anthropicModel)
      : current.anthropicModel,
    openaiApiKey: patch.openaiApiKey !== undefined
      ? sanitizeLocalKey(patch.openaiApiKey)
      : current.openaiApiKey,
    openaiModel: patch.openaiModel !== undefined
      ? sanitizeLocalModel(patch.openaiModel, DEFAULT_PROVIDER_KEYS_CONFIG.openaiModel)
      : current.openaiModel
  };
  writeJson(KEYS.providerKeys, next);
  return next;
}

export function clearProviderKey(provider: 'anthropic' | 'openai'): ProviderKeysConfig {
  return provider === 'anthropic'
    ? saveProviderKeys({ anthropicApiKey: '' })
    : saveProviderKeys({ openaiApiKey: '' });
}

/* ------------------------------------------- Usage Tracking (local-only, real) */
export interface EngineUsageBucket {
  runs: number;
  inputTokens: number;
  outputTokens: number;
}

export interface UsageStats {
  totalRuns: number;
  totalChainSteps: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  byEngine: Record<WorkspaceEngineId, EngineUsageBucket>;
  dailyCounts: Record<string, number>;
  firstUsedAt: number | null;
  lastUsedAt: number | null;
}

function emptyBucket(): EngineUsageBucket {
  return { runs: 0, inputTokens: 0, outputTokens: 0 };
}

export function createEmptyUsageStats(): UsageStats {
  return {
    totalRuns: 0,
    totalChainSteps: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    byEngine: {
      offline: emptyBucket(),
      gemini: emptyBucket(),
      anthropic: emptyBucket(),
      openai: emptyBucket(),
      custom: emptyBucket()
    },
    dailyCounts: {},
    firstUsedAt: null,
    lastUsedAt: null
  };
}

function clampNonNegInt(n: unknown): number {
  const v = Number(n);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export function loadUsageStats(): UsageStats {
  const raw = readJson<Partial<UsageStats>>(KEYS.usage, {});
  const base = createEmptyUsageStats();
  if (!raw || typeof raw !== 'object') return base;
  base.totalRuns = clampNonNegInt(raw.totalRuns);
  base.totalChainSteps = clampNonNegInt(raw.totalChainSteps);
  base.totalInputTokens = clampNonNegInt(raw.totalInputTokens);
  base.totalOutputTokens = clampNonNegInt(raw.totalOutputTokens);
  for (const eng of ['offline', 'gemini', 'anthropic', 'openai', 'custom'] as const) {
    const b = raw.byEngine?.[eng];
    if (b && typeof b === 'object') {
      base.byEngine[eng] = {
        runs: clampNonNegInt(b.runs),
        inputTokens: clampNonNegInt(b.inputTokens),
        outputTokens: clampNonNegInt(b.outputTokens)
      };
    }
  }
  if (raw.dailyCounts && typeof raw.dailyCounts === 'object') {
    const entries = Object.entries(raw.dailyCounts)
      .filter(([day]) => /^\d{4}-\d{2}-\d{2}$/.test(day))
      .sort(([a], [b]) => b.localeCompare(a))
      .slice(0, 60);
    base.dailyCounts = Object.fromEntries(entries.map(([d, c]) => [d, clampNonNegInt(c)]));
  }
  base.firstUsedAt = typeof raw.firstUsedAt === 'number' && Number.isFinite(raw.firstUsedAt) ? raw.firstUsedAt : null;
  base.lastUsedAt = typeof raw.lastUsedAt === 'number' && Number.isFinite(raw.lastUsedAt) ? raw.lastUsedAt : null;
  return base;
}

export function recordUsageEvent(input: {
  engine: WorkspaceEngineId;
  inputTokens?: number;
  outputTokens?: number;
  kind?: 'optimize' | 'chain_step';
  now?: number;
}): UsageStats {
  const stats = loadUsageStats();
  const eng = normalizeEngineId(input.engine);
  const inTok = clampNonNegInt(input.inputTokens);
  const outTok = clampNonNegInt(input.outputTokens);
  const ts = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now();
  const dayKey = new Date(ts).toISOString().slice(0, 10);

  stats.totalRuns += 1;
  if (input.kind === 'chain_step') stats.totalChainSteps += 1;
  stats.totalInputTokens += inTok;
  stats.totalOutputTokens += outTok;
  stats.byEngine[eng].runs += 1;
  stats.byEngine[eng].inputTokens += inTok;
  stats.byEngine[eng].outputTokens += outTok;
  stats.dailyCounts[dayKey] = (stats.dailyCounts[dayKey] || 0) + 1;

  // Keep only the 60 most recent active days to bound localStorage size
  const trimmedDays = Object.entries(stats.dailyCounts)
    .sort(([a], [b]) => b.localeCompare(a))
    .slice(0, 60);
  stats.dailyCounts = Object.fromEntries(trimmedDays);

  if (!stats.firstUsedAt) stats.firstUsedAt = ts;
  stats.lastUsedAt = ts;
  writeJson(KEYS.usage, stats);
  return stats;
}

export function resetUsageStats(): UsageStats {
  const empty = createEmptyUsageStats();
  writeJson(KEYS.usage, empty);
  return empty;
}

export function restoreUsageStats(snapshot: UsageStats): UsageStats {
  writeJson(KEYS.usage, snapshot);
  return loadUsageStats();
}

export interface WorkspaceStorageSummary {
  prompts: number;
  chains: number;
  frameworks: number;
  history: number;
  presets: number;
  estimatedBytes: number;
}

export function getWorkspaceStorageSummary(): WorkspaceStorageSummary {
  const library = loadLibrary();
  const chains = loadChains();
  const frameworks = loadFrameworks();
  const history = loadHistory();
  const presets = loadAllPresets();
  const presetCount = Object.values(presets).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);
  let bytes = 0;
  for (const key of Object.values(KEYS)) {
    if (key === KEYS.providerKeys) continue;
    try {
      const raw = localStorage.getItem(key);
      if (raw) bytes += raw.length * 2;
    } catch {
      // Ignore storage access errors in non-browser tests
    }
  }
  return {
    prompts: library.length,
    chains: chains.length,
    frameworks: frameworks.length,
    history: history.length,
    presets: presetCount,
    estimatedBytes: bytes
  };
}

/**
 * Strip any secret-bearing keys (such as *ApiKey) before exporting a portable JSON backup.
 * Guarantees API keys never leave the browser in backup files.
 */
export function buildSafePortablePreferencesForBackup(): Record<string, unknown> {
  const settings = loadSettings();
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (/apikey|secret|token|password/i.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}



