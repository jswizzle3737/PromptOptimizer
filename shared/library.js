/**
 * Saved-prompt library: prompts the user keeps, named and labelled.
 *
 * Stored in chrome.storage.local under one key. Everything here is plain data
 * handling so it can be tested without a browser; the UI lives in Options, with
 * "Save" entry points in the popup and the in-page modal.
 */

export const LIBRARY_KEY = 'promptcraft_library';
export const PRESETS_KEY = 'promptcraft_var_presets';
export const TOMBSTONES_KEY = 'promptcraft_tombstones';

export const LIMITS = {
  entries: 500,
  title: 120,
  text: 20000,
  labels: 10,
  label: 32
};

/* ------------------------------------------------------------------------ */
/* Pure helpers                                                              */
/* ------------------------------------------------------------------------ */

/**
 * Turn "code, Writing; #ideas" (or an array) into a clean label list.
 * Case-insensitive de-duplication keeps the first spelling.
 */
export function normalizeLabels(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,;\n]/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const label = item.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.label).trim();
    const key = label.toLowerCase();
    if (!label || seen.has(key)) continue;
    seen.add(key);
    out.push(label);
    if (out.length >= LIMITS.labels) break;
  }
  return out;
}

/** A readable default title: the first meaningful line, stripped of markdown. */
export function deriveTitle(text) {
  const lines = String(text ?? '').split('\n');
  for (const line of lines) {
    const cleaned = line
      .replace(/^[\s>#*\-+\d.)]+/, '')
      .replace(/[*_`"]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned) return cleaned.length > 60 ? `${cleaned.slice(0, 60).trimEnd()}…` : cleaned;
  }
  return 'Untitled prompt';
}

/** All labels in use with counts: most used first, then alphabetical. */
export function collectLabels(entries) {
  const counts = new Map();
  for (const entry of entries) {
    for (const label of entry.labels || []) {
      const key = label.toLowerCase();
      const hit = counts.get(key);
      if (hit) hit.count++;
      else counts.set(key, { label, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) =>
    b.count - a.count || a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
}

/** Narrow a list by free-text query (title, body, labels) and/or one exact label. */
export function filterLibrary(entries, { query = '', label = '' } = {}) {
  const q = String(query).trim().toLowerCase();
  const l = String(label).trim().toLowerCase();
  return entries.filter(entry => {
    if (l && !(entry.labels || []).some(x => x.toLowerCase() === l)) return false;
    if (!q) return true;
    return entry.title.toLowerCase().includes(q)
      || entry.text.toLowerCase().includes(q)
      || (entry.labels || []).some(x => x.toLowerCase().includes(q));
  });
}

/* ------------------------------------------------------------------------ */
/* Storage                                                                   */
/* ------------------------------------------------------------------------ */

function coerce(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (typeof entry.id !== 'string' || typeof entry.text !== 'string') return null;
  const createdAt = Number(entry.createdAt) || 0;
  const out = {
    id: entry.id,
    title: typeof entry.title === 'string' && entry.title.trim() ? entry.title : deriveTitle(entry.text),
    text: entry.text,
    original: typeof entry.original === 'string' ? entry.original : '',
    labels: normalizeLabels(entry.labels),
    framework: typeof entry.framework === 'string' ? entry.framework : '',
    engine: typeof entry.engine === 'string' ? entry.engine : '',
    createdAt,
    updatedAt: Number(entry.updatedAt) || createdAt
  };
  if (entry.pinned === true) out.pinned = true;
  if (Array.isArray(entry.versions) && entry.versions.length) {
    out.versions = entry.versions
      .filter(v => v && typeof v.text === 'string' && v.text.trim())
      .slice(0, VERSION_LIMIT);
  }
  return out;
}

export const VERSION_LIMIT = 12;

/** Sort entries with pinned favorites first, then newest updatedAt first. */
export function sortLibraryEntries(entries) {
  return [...(Array.isArray(entries) ? entries : [])].sort((a, b) => {
    const pinDiff = Number(Boolean(b?.pinned)) - Number(Boolean(a?.pinned));
    if (pinDiff !== 0) return pinDiff;
    return (Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0);
  });
}

/** Build a bounded version snapshot for a saved prompt before overwriting it. */
export function snapshotVersion(entry, note = '') {
  const text = String(entry?.text ?? '').slice(0, LIMITS.text);
  const savedAt = Date.now();
  return {
    id: `ver_${savedAt.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    title: String(entry?.title ?? deriveTitle(text)).slice(0, LIMITS.title),
    text,
    labels: normalizeLabels(entry?.labels),
    savedAt,
    note: String(note ?? '').trim().slice(0, 80)
  };
}

/** Prepend a snapshot, skipping exact duplicates of the current head, capped at maxVersions. */
export function appendVersion(versions, snapshot, maxVersions = VERSION_LIMIT) {
  const list = Array.isArray(versions) ? versions.slice() : [];
  if (!snapshot || !snapshot.text) return list.slice(0, maxVersions);
  const head = list[0];
  if (
    head
    && head.text === snapshot.text
    && head.title === snapshot.title
    && JSON.stringify(head.labels || []) === JSON.stringify(snapshot.labels || [])
  ) {
    return list.slice(0, maxVersions);
  }
  return [snapshot, ...list].slice(0, maxVersions);
}

/**
 * Add or remove labels across selected entries.
 * @param {Array} entries
 * @param {string[]} ids
 * @param {{add?: string|string[], remove?: string|string[]}} [options]
 */
export function applyBulkLabels(entries, ids, { add = [], remove = [] } = {}) {
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  const addList = normalizeLabels(add);
  const removeSet = new Set(normalizeLabels(remove).map(l => l.toLowerCase()));
  const now = Date.now();
  let changed = 0;

  const next = entries.map(entry => {
    if (!idSet.has(entry.id)) return entry;
    const base = normalizeLabels(entry.labels).filter(l => !removeSet.has(l.toLowerCase()));
    const merged = normalizeLabels([...base, ...addList]);
    if (JSON.stringify(merged) === JSON.stringify(entry.labels || [])) return entry;
    changed++;
    return { ...entry, labels: merged, updatedAt: Math.max(now, (Number(entry.updatedAt) || 0) + 1) };
  });
  return { entries: next, changed };
}

/** Validate and clamp a PromptOptimizer backup JSON object (v2, legacy { entries }, or bare array) before importing. */
export function validateBackupPayload(raw) {
  const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const data = Array.isArray(parsed) ? { library: parsed } : parsed;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Backup file must be a JSON object.');
  }

  const library = [];
  const rawLib = Array.isArray(data.library)
    ? data.library
    : (Array.isArray(data.entries) ? data.entries : []);
  for (const item of rawLib.slice(0, LIMITS.entries)) {
    if (!item || typeof item !== 'object') continue;
    const text = String(item.text ?? '').trim().slice(0, LIMITS.text);
    if (!text) continue;
    const createdAt = Number(item.createdAt) || Date.now();
    const updatedAt = Number(item.updatedAt) || createdAt;
    const id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim().slice(0, 128)
      : `lib_${createdAt.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const versions = Array.isArray(item.versions)
      ? item.versions
          .filter(v => v && typeof v.text === 'string' && v.text.trim())
          .slice(0, VERSION_LIMIT)
          .map((v, idx) => {
            const vText = v.text.trim().slice(0, LIMITS.text);
            const savedAt = Number(v.savedAt) || Math.max(0, updatedAt - (idx + 1) * 1000);
            return {
              id: typeof v.id === 'string' && v.id.trim()
                ? v.id.trim().slice(0, 128)
                : `ver_${savedAt.toString(36)}_${idx}`,
              title: (String(v.title ?? '').trim() || deriveTitle(vText)).slice(0, LIMITS.title),
              text: vText,
              labels: normalizeLabels(v.labels),
              note: String(v.note ?? '').trim().slice(0, 80),
              savedAt
            };
          })
      : [];
    library.push({
      id,
      title: (String(item.title ?? '').trim() || deriveTitle(text)).slice(0, LIMITS.title),
      text,
      original: String(item.original ?? '').trim().slice(0, LIMITS.text),
      labels: normalizeLabels(item.labels),
      framework: String(item.framework ?? '').slice(0, 64),
      engine: String(item.engine ?? 'offline').slice(0, 64),
      pinned: item.pinned === true,
      versions,
      createdAt,
      updatedAt
    });
  }

  const frameworks = Array.isArray(data.frameworks)
    ? data.frameworks
        .filter(fw => fw && typeof fw === 'object' && typeof fw.id === 'string' && fw.id.trim() && typeof fw.name === 'string' && fw.name.trim())
        .map(fw => ({
          id: fw.id.trim().slice(0, 64),
          name: fw.name.trim().slice(0, 80),
          tagline: String(fw.tagline ?? '').trim().slice(0, 240),
          icon: String(fw.icon ?? 'wand').trim().slice(0, 32) || 'wand',
          systemPrompt: String(fw.systemPrompt ?? '').trim().slice(0, 8000),
          template: String(fw.template ?? '').trim().slice(0, 8000),
          isDefault: fw.isDefault === true,
          updatedAt: Number(fw.updatedAt) || Date.now()
        }))
        .filter(fw => fw.systemPrompt || fw.template)
        .slice(0, 50)
    : [];

  const preferences = data.preferences && typeof data.preferences === 'object' && !Array.isArray(data.preferences)
    ? data.preferences
    : null;

  let presets = null;
  if (data.presets && typeof data.presets === 'object' && !Array.isArray(data.presets)) {
    const cleanPresets = {};
    for (const [promptId, list] of Object.entries(data.presets)) {
      const pid = String(promptId || '').trim().slice(0, 128);
      if (!pid || !Array.isArray(list)) continue;
      const items = list
        .filter(p => p && typeof p === 'object' && typeof p.name === 'string' && p.name.trim())
        .slice(0, 20)
        .map((p, idx) => {
          const updatedAt = Number(p.updatedAt) || Date.now();
          const rawValues = p.values && typeof p.values === 'object' && !Array.isArray(p.values) ? p.values : {};
          return {
            id: typeof p.id === 'string' && p.id.trim()
              ? p.id.trim().slice(0, 128)
              : `pre_${updatedAt.toString(36)}_${idx}`,
            name: p.name.trim().slice(0, 60),
            values: Object.fromEntries(
              Object.entries(rawValues)
                .map(([k, v]) => [String(k).trim().slice(0, 80), String(v ?? '').slice(0, 2000)])
                .filter(([k]) => Boolean(k))
            ),
            updatedAt
          };
        });
      if (items.length) cleanPresets[pid] = items;
    }
    if (Object.keys(cleanPresets).length) presets = cleanPresets;
  }

  const chains = Array.isArray(data.chains)
    ? data.chains
        .filter(ch => ch && typeof ch === 'object' && typeof ch.title === 'string' && ch.title.trim() && Array.isArray(ch.steps) && ch.steps.length)
        .slice(0, 100)
        .map((ch, cIdx) => {
          const createdAt = Number(ch.createdAt) || Date.now();
          const updatedAt = Number(ch.updatedAt) || createdAt;
          const id = typeof ch.id === 'string' && ch.id.trim()
            ? ch.id.trim().slice(0, 128)
            : `chain_${createdAt.toString(36)}_${cIdx}`;
          const steps = ch.steps
            .filter(st => st && typeof st === 'object' && typeof st.promptText === 'string' && st.promptText.trim())
            .slice(0, 10)
            .map((st, sIdx) => ({
              id: typeof st.id === 'string' && st.id.trim() ? st.id.trim().slice(0, 64) : `step_${sIdx + 1}`,
              title: (String(st.title ?? '').trim() || `Step ${sIdx + 1}`).slice(0, 80),
              promptText: st.promptText.trim().slice(0, 12000),
              framework: (String(st.framework ?? 'smart-expand').trim() || 'smart-expand').slice(0, 64),
              outputVar: (String(st.outputVar ?? `step${sIdx + 1}_output`).trim()
                .toLowerCase()
                .replace(/[^a-z0-9_]+/g, '_')
                .replace(/^_+|_+$/g, '') || `step${sIdx + 1}_output`).slice(0, 40)
            }));
          return {
            id,
            title: ch.title.trim().slice(0, 120),
            description: String(ch.description ?? '').trim().slice(0, 400),
            labels: normalizeLabels(ch.labels),
            pinned: ch.pinned === true,
            steps,
            createdAt,
            updatedAt
          };
        })
        .filter(ch => ch.steps.length > 0)
    : [];

  if (!library.length && !frameworks.length && !preferences && !presets && !chains.length) {
    throw new Error('No valid prompts, chains, frameworks, or preferences found in backup.');
  }
  return { library, frameworks, preferences, presets, chains };
}

/** Merge or replace variable presets per prompt without clobbering existing presets on the same promptId. */
export function mergeImportedPresets(existing = {}, incoming = {}, mode = 'merge') {
  const safeIncoming = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {};
  if (mode === 'replace') return { ...safeIncoming };
  const out = {};
  const base = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  for (const [pid, list] of Object.entries(base)) {
    if (Array.isArray(list) && list.length) out[pid] = list.map(p => ({ ...p }));
  }
  for (const [pid, list] of Object.entries(safeIncoming)) {
    if (!Array.isArray(list) || !list.length) continue;
    const byId = new Map((out[pid] || []).map(p => [p.id, p]));
    for (const pre of list) {
      if (!pre?.id || !pre?.name) continue;
      const prev = byId.get(pre.id);
      if (!prev || (Number(pre.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
        byId.set(pre.id, { ...pre });
      }
    }
    out[pid] = [...byId.values()]
      .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))
      .slice(0, 20);
  }
  return out;
}

/** Merge or replace library entries from a validated backup payload. */
export function mergeImportedLibrary(existing = [], incoming = [], mode = 'merge') {
  if (mode === 'replace') {
    const entries = sortLibraryEntries(incoming).slice(0, LIMITS.entries);
    return { entries, added: entries.length, updated: 0 };
  }
  const byId = new Map(existing.map(item => [item.id, { ...item }]));
  let added = 0;
  let updated = 0;
  const skipped = new Set();
  for (const item of incoming) {
    const prev = byId.get(item.id);
    if (!prev) {
      // Sorting before checking capacity can evict an existing saved prompt.
      if (byId.size >= LIMITS.entries) {
        skipped.add(item.id);
        continue;
      }
      byId.set(item.id, { ...item });
      added++;
    } else if ((Number(item.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
      byId.set(item.id, { ...prev, ...item });
      updated++;
    }
  }
  return {
    entries: sortLibraryEntries([...byId.values()]).slice(0, LIMITS.entries),
    added,
    updated,
    skipped
  };
}

async function readAll() {
  const { [LIBRARY_KEY]: stored } = await chrome.storage.local.get(LIBRARY_KEY);
  return Array.isArray(stored) ? stored.map(coerce).filter(Boolean) : [];
}

async function writeAll(entries) {
  await chrome.storage.local.set({ [LIBRARY_KEY]: entries });
}

function checkText(text) {
  const value = String(text ?? '').trim();
  if (!value) throw new Error('The prompt is empty.');
  if (value.length > LIMITS.text) {
    throw new Error(`The prompt is too long (the limit is ${LIMITS.text.toLocaleString('en-US')} characters).`);
  }
  return value;
}

/** Saved prompts, pinned first then most recently updated first. */
export async function getLibrary() {
  const entries = await readAll();
  return sortLibraryEntries(entries);
}

/**
 * Save a prompt. Only `text` is required; the title defaults to the first line.
 * @returns {Promise<object>} the stored entry
 */
export async function saveToLibrary({ title, text, original = '', labels, framework = '', engine = '' } = {}) {
  const body = checkText(text);
  const entries = await readAll();
  if (entries.length >= LIMITS.entries) {
    throw new Error(`The library is full (${LIMITS.entries} prompts). Delete some to save more.`);
  }

  const now = Date.now();
  const entry = {
    id: `lib_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    title: (String(title ?? '').trim() || deriveTitle(body)).slice(0, LIMITS.title),
    text: body,
    original: String(original ?? '').trim().slice(0, LIMITS.text),
    labels: normalizeLabels(labels),
    framework: String(framework ?? '').slice(0, 64),
    engine: String(engine ?? '').slice(0, 64),
    createdAt: now,
    updatedAt: now
  };

  await writeAll([entry, ...entries]);
  return entry;
}

/** Change an entry's title, text, labels or pinned state. Captures version snapshot on content edits. */
export async function updateLibraryEntry(id, patch = {}) {
  const entries = await readAll();
  const index = entries.findIndex(e => e.id === id);
  if (index < 0) throw new Error('That saved prompt no longer exists.');

  const current = entries[index];
  const next = { ...current };
  if ('text' in patch) next.text = checkText(patch.text);
  if ('title' in patch) next.title = (String(patch.title ?? '').trim() || deriveTitle(next.text)).slice(0, LIMITS.title);
  if ('labels' in patch) next.labels = normalizeLabels(patch.labels);
  if ('pinned' in patch) {
    if (patch.pinned) next.pinned = true;
    else delete next.pinned;
  }

  const contentChanged = next.text !== current.text
    || next.title !== current.title
    || JSON.stringify(next.labels || []) !== JSON.stringify(current.labels || []);
  if (contentChanged) {
    next.versions = appendVersion(current.versions, snapshotVersion(current, patch.versionNote || 'Edited'), VERSION_LIMIT);
  }
  next.updatedAt = Math.max(Date.now(), current.updatedAt + 1);

  entries[index] = next;
  await writeAll(entries);
  return next;
}

/** Roll back a saved prompt to a previous version snapshot. */
export async function restoreLibraryVersion(promptId, versionId) {
  const entries = await readAll();
  const current = entries.find(e => e.id === promptId);
  if (!current) throw new Error('That saved prompt no longer exists.');
  const ver = (current.versions || []).find(v => v.id === versionId);
  if (!ver) throw new Error('Selected version not found.');
  return updateLibraryEntry(promptId, {
    title: ver.title,
    text: ver.text,
    labels: ver.labels,
    versionNote: 'Before restore'
  });
}

/** Add/remove labels across multiple saved prompts. */
export async function bulkUpdateLibraryLabels(ids, opts = {}) {
  const entries = await readAll();
  const res = applyBulkLabels(entries, ids, opts);
  if (res.changed > 0) await writeAll(res.entries);
  return res.changed;
}

/** Pin or unpin multiple saved prompts. */
export async function bulkPinLibrary(ids, pinned = true) {
  const idSet = new Set(Array.isArray(ids) ? ids : []);
  const entries = await readAll();
  const now = Date.now();
  let changed = 0;
  const next = entries.map(e => {
    if (!idSet.has(e.id) || Boolean(e.pinned) === Boolean(pinned)) return e;
    changed++;
    const updated = { ...e, updatedAt: Math.max(now, (Number(e.updatedAt) || 0) + 1) };
    if (pinned) updated.pinned = true;
    else delete updated.pinned;
    return updated;
  });
  if (changed > 0) await writeAll(next);
  return changed;
}

/** @returns {Promise<boolean>} whether anything was removed */
export async function deleteLibraryEntry(id) {
  const entries = await readAll();
  const kept = entries.filter(e => e.id !== id);
  if (kept.length === entries.length) return false;
  await writeAll(kept);
  await recordTombstone('prompt', id);
  return true;
}

/** Restore one or more recently deleted prompts (for Undo delete) and clear their local tombstones. */
export async function restoreDeletedLibraryEntries(restored = []) {
  const incoming = (Array.isArray(restored) ? restored : []).map(coerce).filter(Boolean);
  if (!incoming.length) return [];
  const entries = await readAll();
  const byId = new Map(entries.map(e => [e.id, e]));
  const now = Date.now();
  for (const item of incoming) {
    byId.set(item.id, { ...item, updatedAt: Math.max(now, (Number(item.updatedAt) || 0) + 1) });
  }
  if (byId.size > LIMITS.entries) throw new Error(`Make room in your library before restoring prompts (limit ${LIMITS.entries}).`);
  const merged = sortLibraryEntries([...byId.values()]);
  await writeAll(merged);
  for (const item of incoming) await removeTombstone('prompt', item.id);
  return merged;
}

/* ------------------------------------------------------------------------ */
/* Variable Presets & Sync Tombstones (extension storage)                    */
/* ------------------------------------------------------------------------ */

export async function getPresets() {
  const { [PRESETS_KEY]: raw } = await chrome.storage.local.get(PRESETS_KEY);
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

export async function replaceAllPresets(map) {
  const clean = map && typeof map === 'object' && !Array.isArray(map) ? map : {};
  await chrome.storage.local.set({ [PRESETS_KEY]: clean });
  return clean;
}

export async function savePreset(promptId, name, values = {}) {
  const cleanName = String(name ?? '').trim().slice(0, 60);
  if (!cleanName) throw new Error('Preset name is required.');
  const all = await getPresets();
  const list = Array.isArray(all[promptId]) ? all[promptId].slice() : [];
  const existingIdx = list.findIndex(p => String(p.name || '').toLowerCase() === cleanName.toLowerCase());
  const now = Date.now();
  const preset = {
    id: existingIdx >= 0 ? list[existingIdx].id : `pre_${now.toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName,
    values: Object.fromEntries(Object.entries(values || {}).map(([k, v]) => [String(k).slice(0, 80), String(v ?? '').slice(0, 2000)])),
    updatedAt: now
  };
  if (existingIdx >= 0) list[existingIdx] = preset;
  else list.unshift(preset);
  all[promptId] = list.slice(0, 20);
  await chrome.storage.local.set({ [PRESETS_KEY]: all });
  return preset;
}

export async function deletePreset(promptId, presetId) {
  const all = await getPresets();
  if (!Array.isArray(all[promptId])) return false;
  const next = all[promptId].filter(p => p.id !== presetId);
  if (next.length === all[promptId].length) return false;
  if (next.length) all[promptId] = next;
  else delete all[promptId];
  await chrome.storage.local.set({ [PRESETS_KEY]: all });
  await recordTombstone('preset', presetId);
  return true;
}

export async function getTombstones() {
  const { [TOMBSTONES_KEY]: raw } = await chrome.storage.local.get(TOMBSTONES_KEY);
  return Array.isArray(raw) ? raw : [];
}

export async function replaceTombstones(items = []) {
  const clean = (Array.isArray(items) ? items : [])
    .filter(t => t && typeof t.entityType === 'string' && typeof t.entityId === 'string' && t.entityId)
    .sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0))
    .slice(0, 200);
  await chrome.storage.local.set({ [TOMBSTONES_KEY]: clean });
  return clean;
}

export async function recordTombstone(entityType, entityId) {
  if (!entityType || !entityId) return null;
  const [tomb] = await recordTombstonesBatch(entityType, [entityId]);
  return tomb || null;
}

export async function recordTombstonesBatch(entityType, entityIds = []) {
  const cleanIds = [...new Set((Array.isArray(entityIds) ? entityIds : []).map(id => String(id ?? '').trim()).filter(Boolean))];
  if (!entityType || !cleanIds.length) return [];
  const now = Date.now();
  const created = cleanIds.map(entityId => ({
    id: `${entityType}__${entityId.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 110)}`,
    entityType,
    entityId,
    deletedAt: now
  }));
  const idSet = new Set(cleanIds);
  const list = await getTombstones();
  const rest = list.filter(t => !(t.entityType === entityType && idSet.has(String(t.entityId))));
  await replaceTombstones([...created, ...rest]);
  return created;
}

export async function removeTombstone(entityType, entityId) {
  const list = await getTombstones();
  const kept = list.filter(t => !(t.entityType === entityType && t.entityId === String(entityId)));
  if (kept.length !== list.length) await replaceTombstones(kept);
}
