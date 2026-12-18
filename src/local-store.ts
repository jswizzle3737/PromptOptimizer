/**
 * Deterministic localStorage persistence layer for the PromptOptimizer Cloud Sync companion.
 * Mirrors the Chrome extension's data shapes so local edits merge seamlessly with Firestore.
 */

import { DEFAULT_FRAMEWORKS } from '../shared/frameworks.js';
import { DEFAULT_SETTINGS, clampMaxHistory } from '../shared/storage.js';
import { normalizeLabels, deriveTitle, LIMITS as LIBRARY_LIMITS } from '../shared/library.js';
import { privateHistoryText } from '../shared/secrets.js';

const KEYS = {
  settings: 'po_companion_settings',
  library: 'po_companion_library',
  frameworks: 'po_companion_frameworks',
  history: 'po_companion_history',
  seeded: 'po_companion_seeded_v1'
};

export interface SavedPromptItem {
  id: string;
  title: string;
  text: string;
  original: string;
  labels: string[];
  framework: string;
  engine: string;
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

const STARTER_PROMPTS: SavedPromptItem[] = [
  {
    id: 'lib_starter_nda',
    title: 'Mutual NDA clause review',
    text: '### Role\nAct as a neutral commercial counsel reviewing the supplied NDA.\n\n### Context\nReview the attached mutual non-disclosure agreement before signature. Preserve defined terms and flag missing governing law.\n\n### Task\n1. Check confidentiality exclusions and compelled disclosure duties.\n2. Compare the agreement term with surviving obligations.\n3. Identify non-standard indemnity or injunctive relief language.\n\n### Format\nRank material issues by impact. Pair each with a clause quote, practical consequence, and suggested revision.',
    original: 'Check this mutual NDA for risks before we sign it.',
    labels: ['legal', 'review', 'favorite'],
    framework: 'gc-review',
    engine: 'offline',
    createdAt: 1734000000000,
    updatedAt: 1734000000000
  },
  {
    id: 'lib_starter_rfc',
    title: 'Engineering migration RFC brief',
    text: '### Goal\nProduce a concise technical RFC for migrating our session store with zero downtime.\n\n### Scope\n- Keep backward compatibility with active sessions during rollout.\n- Compare dual-write vs. shadow-read cutover strategies.\n- Define measurable rollback triggers and acceptance checks.',
    original: 'Write an RFC to migrate our session store without downtime',
    labels: ['engineering', 'architecture'],
    framework: 'smart-expand',
    engine: 'offline',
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
  return Array.isArray(list) ? list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : [];
}

export function saveLocalLibrary(entries: SavedPromptItem[]): SavedPromptItem[] {
  const sorted = entries
    .slice(0, LIBRARY_LIMITS.entries)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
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
    createdAt: now,
    updatedAt: now
  };
  saveLocalLibrary([entry, ...loadLibrary()]);
  return entry;
}

export function updateLocalPrompt(id: string, patch: { title?: string; text?: string; labels?: string | string[] }): SavedPromptItem {
  const list = loadLibrary();
  const idx = list.findIndex(item => item.id === id);
  if (idx < 0) throw new Error('Prompt not found.');
  const current = list[idx];
  const nextText = patch.text !== undefined ? String(patch.text).trim() : current.text;
  if (!nextText) throw new Error('Prompt text is required.');
  const next: SavedPromptItem = {
    ...current,
    text: nextText.slice(0, LIBRARY_LIMITS.text),
    title: (String(patch.title ?? current.title).trim() || deriveTitle(nextText)).slice(0, LIBRARY_LIMITS.title),
    labels: patch.labels !== undefined ? normalizeLabels(patch.labels) : current.labels,
    updatedAt: Math.max(Date.now(), current.updatedAt + 1)
  };
  list[idx] = next;
  saveLocalLibrary(list);
  return next;
}

export function deleteLocalPrompt(id: string): boolean {
  const list = loadLibrary();
  const next = list.filter(item => item.id !== id);
  if (next.length === list.length) return false;
  saveLocalLibrary(next);
  return true;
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
    isDefault: existingIdx >= 0 ? Boolean(list[existingIdx].isDefault) : false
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
