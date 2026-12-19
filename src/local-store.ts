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

const KEYS = {
  settings: 'po_companion_settings',
  library: 'po_companion_library',
  frameworks: 'po_companion_frameworks',
  history: 'po_companion_history',
  tombstones: 'po_companion_tombstones',
  presets: 'po_companion_var_presets',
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

export interface SyncTombstoneItem {
  id: string;
  entityType: 'prompt' | 'framework' | 'history' | 'preset';
  entityId: string;
  deletedAt: number;
}

export interface VariablePreset {
  id: string;
  name: string;
  values: Record<string, string>;
  updatedAt?: number;
}

const STARTER_PROMPTS: SavedPromptItem[] = [
  {
    id: 'lib_starter_nda',
    title: 'Mutual NDA clause review',
    text: '### Role\nAct as a neutral commercial counsel reviewing the supplied NDA for {{party=receiving party}}.\n\n### Context\nReview the attached mutual non-disclosure agreement before signature. Jurisdiction: {{jurisdiction=California}}.\n\n### Task\n1. Check confidentiality exclusions and compelled disclosure duties.\n2. Compare the agreement term with surviving obligations.\n3. Identify non-standard indemnity or injunctive relief language.\n\n### Format\nTone: {{tone:select=Direct|Neutral|Executive}}. Rank material issues by impact. Pair each with a clause quote, practical consequence, and suggested revision.',
    original: 'Check this mutual NDA for risks before we sign it.',
    labels: ['legal', 'review', 'favorite'],
    framework: 'gc-review',
    engine: 'offline',
    pinned: true,
    versions: [],
    createdAt: 1734000000000,
    updatedAt: 1734000000000
  },
  {
    id: 'lib_starter_rfc',
    title: 'Engineering migration RFC brief',
    text: '### Goal\nProduce a concise technical RFC for migrating {{system=session store}} with zero downtime.\n\n### Scope\n- Keep backward compatibility with active sessions during rollout.\n- Compare dual-write vs. shadow-read cutover strategies.\n- Target audience: {{audience:select=Staff Engineers|Platform Lead|Leadership}}.\n- Define measurable rollback triggers and acceptance checks.',
    original: 'Write an RFC to migrate our session store without downtime',
    labels: ['engineering', 'architecture'],
    framework: 'smart-expand',
    engine: 'offline',
    pinned: false,
    versions: [],
    createdAt: 1734000100000,
    updatedAt: 1734000100000
  }
];

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function ensureSeeded() {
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

export function loadHistory(): HistoryItem[] {
  const list = readJson<HistoryItem[]>(KEYS.history, []);
  return Array.isArray(list) ? list.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0)) : [];
}

export function saveLocalHistory(entries: HistoryItem[]): HistoryItem[] {
  const cap = clampMaxHistory(loadSettings().maxHistoryItems, 20);
  const clean = entries.slice(0, cap).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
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
  entityType: 'prompt' | 'framework' | 'history' | 'preset',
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

export function recordLocalTombstone(entityType: 'prompt' | 'framework' | 'history' | 'preset', entityId: string): SyncTombstoneItem {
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

export function removeLocalTombstone(entityType: 'prompt' | 'framework' | 'history' | 'preset', entityId: string): void {
  const list = loadTombstones();
  const kept = list.filter(t => !(t.entityType === entityType && t.entityId === entityId));
  if (kept.length !== list.length) saveLocalTombstones(kept);
}

function clearImportedTombstones(pairs: Array<{ entityType: 'prompt' | 'framework' | 'history' | 'preset'; entityId: string }>): void {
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
  const revived: Array<{ entityType: 'prompt' | 'framework' | 'history' | 'preset'; entityId: string }> = [];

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
  return { addedPrompts, updatedPrompts, skippedPrompts: skipped.size, frameworksCount: validated.frameworks.length };
}
