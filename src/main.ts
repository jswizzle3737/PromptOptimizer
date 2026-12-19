import '../shared/theme.css';
import '../shared/base.css';
import '../shared/components.css';
import '../options/options.css';
import './companion.css';

import * as firebaseClient from './firebase';
import { createFirebaseSync, formatFirebaseUserError } from '../shared/firebase-sync-core.js';
import { THEMES, migrateTheme } from '../shared/theme-picker.js';
import { icon, hydrateIcons, iconValue } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import { collectLabels, filterLibrary, validateBackupPayload } from '../shared/library.js';
import {
  generateOfflineOptimization,
  chooseFramework,
  detectPromptIntent,
  recommendFramework
} from '../shared/frameworks.js';
import {
  scorePrompt,
  contractTraitIds,
  rankVariants,
  suggestImprovements,
  summarizeChanges,
  computeLineDiff
} from '../shared/scorer.js';
import { parseTemplateVariables, fillTemplate } from '../shared/templates.js';
import { getOfflineClarifyQuestions, withAnswers } from '../shared/clarify.js';
import { compareTokenCounts } from '../shared/estimate.js';
import { detectSecrets } from '../shared/secrets.js';
import { MODES } from '../shared/modes.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import { PROMPT_LANGUAGES } from '../shared/preferences.js';
import {
  ensureSeeded,
  loadSettings,
  saveLocalSettings,
  loadLibrary,
  saveLocalLibrary,
  createLocalPrompt,
  updateLocalPrompt,
  restoreLocalPromptVersion,
  duplicateLocalPrompt,
  togglePinLocalPrompt,
  bulkApplyTagsLocal,
  bulkPinLocal,
  deleteLocalPrompt,
  restoreDeletedPrompts,
  loadFrameworks,
  saveLocalFrameworks,
  upsertLocalFramework,
  deleteLocalFramework,
  loadHistory,
  saveLocalHistory,
  appendLocalHistory,
  loadTombstones,
  saveLocalTombstones,
  recordLocalTombstone,
  recordLocalTombstonesBatch,
  loadAllPresets,
  saveAllPresets,
  loadPresetsForPrompt,
  savePresetForPrompt,
  deletePresetForPrompt,
  applyBackupImport,
  type SavedPromptItem,
  type FrameworkItem,
  type SyncTombstoneItem,
  type VariablePreset
} from './local-store';

const cloudSync = createFirebaseSync(firebaseClient);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const AUTO_SYNC_KEY = 'po_companion_auto_sync';
const AUTO_SYNC_DELAY_MS = 2000;
const FOCUS_SYNC_COOLDOWN_MS = 30000;

let currentUser: any = null;
let authReady = false;
let syncBusy = false;
let lastSyncAt = 0;
let autoSyncEnabled = (() => {
  try {
    return localStorage.getItem(AUTO_SYNC_KEY) !== '0';
  } catch {
    return true;
  }
})();
let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;
let autoSyncQueued = false;
let localSettingsDirty = false;

let activeLabel = '';
let pinnedOnlyFilter = false;
const selectedIds = new Set<string>();

let lastOptimized: { original: string; optimized: string; framework: string; targetName?: string } | null = null;
let currentVariants: Array<{ label: string; framework: string; text: string; score: number | null; targetName?: string }> = [];
let activeVariantIndex = 0;
let outputViewMode: 'preview' | 'edit' | 'diff' = 'preview';
let activeFillTemplate: SavedPromptItem | null = null;
let currentClarifyQuestions: string[] = [];
let activeVersionPromptId = '';
let selectedVersionId = '';
let pendingBackup: ReturnType<typeof validateBackupPayload> | null = null;

interface CommandItem {
  id: string;
  group: string;
  title: string;
  meta: string;
  search: string;
  run: () => void;
}
let cmdResults: CommandItem[] = [];
let cmdActiveIndex = 0;

/* ------------------------------------------------------------------ Toast */
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(
  message: string,
  tone: 'success' | 'danger' | 'neutral' = 'success',
  opts: { actionLabel?: string; onAction?: () => void; durationMs?: number } = {}
) {
  const el = $('toast');
  const iconName = ({ success: 'check', danger: 'alert', neutral: 'info' } as const)[tone];
  el.innerHTML = `${icon(iconName, { size: 13 })}<span>${escapeHtml(message)}</span>`;
  if (opts.actionLabel && opts.onAction) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pc-toast__action';
    btn.textContent = opts.actionLabel;
    btn.addEventListener('click', () => {
      clearTimeout(toastTimer);
      el.classList.remove('is-visible');
      try { opts.onAction?.(); }
      catch (error) { toast((error as Error).message, 'danger'); }
    });
    el.appendChild(btn);
  }
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  const timeout = opts.durationMs ?? (opts.actionLabel ? 6000 : 2800);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), timeout);
}

/* --------------------------------------------------------------- Themeing */
function applyThemeId(id: string) {
  const safe = migrateTheme(id);
  document.documentElement.dataset.theme = safe;
  const select = $<HTMLSelectElement>('companion-theme');
  if (select && select.value !== safe) select.value = safe;
}

function initThemeSelector() {
  const select = $<HTMLSelectElement>('companion-theme');
  select.innerHTML = THEMES.map(
    t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} (${t.mode})</option>`
  ).join('');
  applyThemeId(loadSettings().theme);

  select.addEventListener('change', () => {
    const nextTheme = select.value;
    applyThemeId(nextTheme);
    saveLocalSettings({ theme: nextTheme });
    localSettingsDirty = true;
    scheduleAutoSync('theme change');
  });
}

/* -------------------------------------------------------------- Tab Nav */
const TABS = ['optimizer', 'library', 'frameworks', 'history', 'preferences'] as const;
type TabId = (typeof TABS)[number];

function activateTab(tabId: TabId) {
  for (const id of TABS) {
    const btn = $(`tab-${id}`);
    const panel = $(`panel-${id}`);
    const active = id === tabId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
    panel.hidden = !active;
  }
}

/* -------------------------------------------------------------- Counters */
function updateNavCounts() {
  $('nav-count-library').textContent = String(loadLibrary().length);
  $('nav-count-frameworks').textContent = String(loadFrameworks().length);
  $('nav-count-history').textContent = String(loadHistory().length);
}

/* ------------------------------------------------------------ Auth / Sync */
type DotState = 'local' | 'pending' | 'syncing' | 'ok' | 'error' | 'offline';

function setSyncStatus(text: string, dotState: DotState = 'ok') {
  const statusEl = $('sync-status-text');
  const dotEl = $('sync-dot');
  statusEl.textContent = text;
  statusEl.dataset.state = dotState === 'error' || dotState === 'offline' ? 'error' : 'ok';
  dotEl.dataset.state = dotState;
}

function setSyncBusy(nextBusy: boolean) {
  syncBusy = nextBusy;
  const disabled = nextBusy || !authReady;
  for (const id of [
    'card-signin-btn',
    'card-sync-btn',
    'card-pull-btn',
    'card-push-btn',
    'card-signout-btn'
  ]) {
    const btn = $<HTMLButtonElement>(id);
    if (btn) btn.disabled = disabled;
  }
}

function renderAuthUI() {
  const signedIn = Boolean(authReady && currentUser);
  $('sync-signed-out').hidden = signedIn;
  $('sync-signed-in').hidden = !signedIn;
  $<HTMLInputElement>('auto-sync-toggle').checked = autoSyncEnabled;

  const nameEl = $('account-name');
  const avatar = $<HTMLImageElement>('account-avatar');
  if (signedIn) {
    nameEl.textContent = currentUser.displayName || 'Signed in';
    nameEl.title = currentUser.email || '';
    nameEl.hidden = false;
    if (currentUser.photoURL) {
      avatar.src = currentUser.photoURL;
      avatar.hidden = false;
    } else {
      avatar.hidden = true;
    }
  } else {
    nameEl.hidden = true;
    nameEl.title = '';
    avatar.hidden = true;
  }
  setSyncBusy(syncBusy);
}

function scheduleAutoSync(reason = 'edit') {
  if (!authReady || !currentUser || !autoSyncEnabled) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    autoSyncQueued = true;
    setSyncStatus(`Offline · pending ${reason} will sync when reconnected.`, 'offline');
    return;
  }
  clearTimeout(autoSyncTimer);
  if (!syncBusy) {
    setSyncStatus(`Pending ${reason} sync…`, 'pending');
  }
  autoSyncTimer = setTimeout(() => {
    if (syncBusy) {
      autoSyncQueued = true;
      return;
    }
    void runCloudSync('both', { silent: true });
  }, AUTO_SYNC_DELAY_MS);
}

async function runCloudSync(direction: 'both' | 'pull' | 'push' = 'both', opts: { silent?: boolean } = {}) {
  if (!authReady || !currentUser || syncBusy) return;
  clearTimeout(autoSyncTimer);
  autoSyncQueued = false;
  setSyncBusy(true);
  setSyncStatus(
    direction === 'pull' ? 'Pulling from Firestore…' : direction === 'push' ? 'Pushing to Firestore…' : 'Syncing with Firestore…',
    'syncing'
  );
  try {
    const preferLocalSettings = localSettingsDirty && direction !== 'pull';
    const report = await cloudSync.syncAll({
      user: currentUser,
      direction,
      localState: {
        settings: loadSettings(),
        library: loadLibrary(),
        frameworks: loadFrameworks(),
        history: loadHistory(),
        tombstones: loadTombstones(),
        presets: loadAllPresets(),
        preferLocalSettings
      },
      writeLocal: {
        saveSettings: async patch => saveLocalSettings(patch),
        saveLibrary: async items => saveLocalLibrary(items as SavedPromptItem[]),
        saveFrameworks: async items => saveLocalFrameworks(items as FrameworkItem[]),
        saveHistory: async items => saveLocalHistory(items as any[]),
        saveTombstones: async items => saveLocalTombstones(items as SyncTombstoneItem[]),
        savePresets: async map => saveAllPresets(map as Record<string, VariablePreset[]>)
      }
    });
    if (preferLocalSettings || direction === 'pull' || direction === 'push') {
      localSettingsDirty = false;
    }
    lastSyncAt = report.syncedAt;
    const timeStr = new Date(report.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const extras: string[] = [];
    if (report.counts.versions) extras.push(`${report.counts.versions} versions`);
    if (report.counts.presets) extras.push(`${report.counts.presets} presets`);
    if (report.counts.deletedRemote) extras.push(`${report.counts.deletedRemote} deleted`);
    const extraText = extras.length ? ` · ${extras.join(', ')}` : '';
    setSyncStatus(
      `Synced ${timeStr} · ${report.counts.prompts} prompts, ${report.counts.frameworks} frameworks, ${report.counts.history} history${extraText}`,
      'ok'
    );
    applyThemeId(loadSettings().theme);
    renderAllViews();
    if (!opts.silent) toast('Cloud sync complete');
  } catch (error) {
    const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
    setSyncStatus(msg, 'error');
    if (!opts.silent) toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
    if (autoSyncQueued && autoSyncEnabled && authReady && currentUser) {
      autoSyncQueued = false;
      scheduleAutoSync('queued change');
    }
  }
}

async function handleSignIn() {
  if (!authReady || syncBusy) return;
  setSyncBusy(true);
  setSyncStatus('Opening Google sign-in…', 'syncing');
  try {
    const cred = await cloudSync.signInWithGoogle();
    if (cred?.user) {
      currentUser = cred.user;
      await cloudSync.ensureUserProfile(cred.user);
      renderAuthUI();
      setSyncBusy(false);
      await runCloudSync('both');
      return;
    }
  } catch (error) {
    const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
    setSyncStatus(msg, 'error');
    toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
  }
}

async function handleSignOut() {
  if (!authReady || syncBusy) return;
  clearTimeout(autoSyncTimer);
  autoSyncQueued = false;
  setSyncBusy(true);
  try {
    await cloudSync.logOut();
    currentUser = null;
    renderAuthUI();
    setSyncStatus('Signed out · Local browser storage active.', 'local');
    toast('Signed out', 'neutral');
  } catch (error) {
    const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
    setSyncStatus(msg, 'error');
    toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
  }
}

/* ----------------------------------------------------------- Library UI */
function renderBulkBar(filteredIds: string[]) {
  const bar = $('lib-bulk-bar');
  const count = selectedIds.size;
  bar.hidden = count === 0;
  $('lib-bulk-count').textContent = `${count} selected`;

  const selAllBtn = $<HTMLButtonElement>('lib-select-all-btn');
  const allFilteredSelected = filteredIds.length > 0 && filteredIds.every(id => selectedIds.has(id));
  selAllBtn.textContent = allFilteredSelected ? 'Deselect all' : 'Select all';
  selAllBtn.disabled = filteredIds.length === 0;

  const entries = loadLibrary();
  const anyUnpinned = [...selectedIds].some(id => !entries.find(e => e.id === id)?.pinned);
  $('lib-bulk-pin').textContent = anyUnpinned ? 'Pin' : 'Unpin';
}

function renderLibrary() {
  const entries = loadLibrary();
  const existingIdSet = new Set(entries.map(e => e.id));
  for (const id of [...selectedIds]) {
    if (!existingIdSet.has(id)) selectedIds.delete(id);
  }

  const query = $<HTMLInputElement>('lib-search').value;
  const labels = collectLabels(entries);
  if (activeLabel && !labels.some(l => l.label.toLowerCase() === activeLabel.toLowerCase())) {
    activeLabel = '';
  }

  const pinnedCount = entries.filter(e => e.pinned).length;
  const labelContainer = $('lib-labels');
  labelContainer.innerHTML = '';
  if (entries.length) {
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'pc-label-chip';
    allChip.textContent = `All (${entries.length})`;
    allChip.setAttribute('aria-pressed', String(!activeLabel && !pinnedOnlyFilter));
    allChip.addEventListener('click', () => {
      activeLabel = '';
      pinnedOnlyFilter = false;
      renderLibrary();
    });
    labelContainer.appendChild(allChip);

    if (pinnedCount > 0 || pinnedOnlyFilter) {
      const pinChip = document.createElement('button');
      pinChip.type = 'button';
      pinChip.className = 'pc-label-chip';
      pinChip.innerHTML = `${icon('pin', { size: 11 })}<span>Pinned (${pinnedCount})</span>`;
      pinChip.setAttribute('aria-pressed', String(pinnedOnlyFilter));
      pinChip.addEventListener('click', () => {
        pinnedOnlyFilter = !pinnedOnlyFilter;
        renderLibrary();
      });
      labelContainer.appendChild(pinChip);
    }

    for (const item of labels) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'pc-label-chip';
      chip.textContent = `${item.label} (${item.count})`;
      const pressed = activeLabel.toLowerCase() === item.label.toLowerCase();
      chip.setAttribute('aria-pressed', String(pressed));
      chip.addEventListener('click', () => {
        activeLabel = pressed ? '' : item.label;
        renderLibrary();
      });
      labelContainer.appendChild(chip);
    }
  }

  let filtered = filterLibrary(entries, { query, label: activeLabel });
  if (pinnedOnlyFilter) {
    filtered = filtered.filter(item => Boolean(item.pinned));
  }

  renderBulkBar(filtered.map(item => item.id));

  $('lib-summary').textContent = entries.length
    ? `${entries.length} saved prompt${entries.length === 1 ? '' : 's'}${pinnedCount ? ` · ${pinnedCount} pinned` : ''} · ${currentUser ? 'Cloud sync enabled' : 'Saved locally in this browser'}`
    : 'No saved prompts yet. Add your first reusable prompt to start building your library.';

  const listEl = $('lib-list');
  listEl.innerHTML = '';

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'pc-library__empty';
    empty.innerHTML = entries.length
      ? '<strong>No matching prompts</strong>Try a different search term or clear the active filter.'
      : '<strong>Your prompt library is empty</strong>Click “New prompt” above or save an output from the Quick optimizer.';
    listEl.appendChild(empty);
    updateNavCounts();
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = `pc-saved${item.pinned ? ' is-pinned' : ''}${selectedIds.has(item.id) ? ' is-selected' : ''}`;
    const labelBadges = (item.labels || [])
      .map(l => `<span class="pc-badge pc-badge--mono">${escapeHtml(l)}</span>`)
      .join('');
    const updatedStr = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : '';

    const vars = parseTemplateVariables(item.text);
    const varBadge = vars.length
      ? `<span class="pc-var-tag" title="Typed variables: ${escapeHtml(vars.map(v => v.raw).join(', '))}">${vars.length} var${vars.length === 1 ? '' : 's'}</span>`
      : '';
    const verCount = Array.isArray(item.versions) ? item.versions.length : 0;
    const verBadge = verCount > 0
      ? `<span class="pc-ver-tag" title="${verCount} saved snapshot${verCount === 1 ? '' : 's'}">v${verCount + 1}</span>`
      : '';

    card.innerHTML = `
      <div class="pc-saved__head">
        <div class="pc-saved__lead">
          <input type="checkbox" class="pc-saved__check" data-act="select" ${selectedIds.has(item.id) ? 'checked' : ''} aria-label="Select '${escapeHtml(item.title)}'">
          <div class="pc-saved__title-block">
            <h3 class="pc-saved__title">${escapeHtml(item.title)}</h3>
            <span class="pc-saved__meta">${escapeHtml(item.framework || 'custom')}${updatedStr ? ` · ${escapeHtml(updatedStr)}` : ''} ${varBadge} ${verBadge}</span>
          </div>
        </div>
        <div class="pc-saved__actions">
          ${vars.length ? `<button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="fill">Fill</button>` : ''}
          <button type="button" class="pc-icon-btn${item.pinned ? ' is-pinned' : ''}" data-act="pin" aria-label="${item.pinned ? 'Unpin' : 'Pin'} '${escapeHtml(item.title)}'" aria-pressed="${Boolean(item.pinned)}" title="${item.pinned ? 'Unpin' : 'Pin favorite'}">
            ${icon('pin', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="versions" aria-label="Version history for '${escapeHtml(item.title)}'" title="Versions${verCount ? ` (${verCount})` : ''}">
            ${icon('clock', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="duplicate" aria-label="Duplicate '${escapeHtml(item.title)}'" title="Duplicate">
            ${icon('plus', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="copy" aria-label="Copy '${escapeHtml(item.title)}'" title="Copy">
            ${icon('copy', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="edit" aria-label="Edit '${escapeHtml(item.title)}'" title="Edit">
            ${icon('edit', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete '${escapeHtml(item.title)}'" title="Delete">
            ${icon('trash', { size: 14 })}
          </button>
        </div>
      </div>
      ${labelBadges ? `<div class="pc-saved__labels">${labelBadges}</div>` : ''}
      <p class="pc-saved__text">${escapeHtml(String(item.text ?? '').replace(/\n{2,}/g, '\n'))}</p>
    `;

    card.querySelector<HTMLInputElement>('[data-act="select"]')!.addEventListener('change', e => {
      const checked = (e.currentTarget as HTMLInputElement).checked;
      if (checked) selectedIds.add(item.id);
      else selectedIds.delete(item.id);
      card.classList.toggle('is-selected', checked);
      renderBulkBar(filtered.map(f => f.id));
    });

    card.querySelector('[data-act="fill"]')?.addEventListener('click', () => openVarModal(item));
    card.querySelector('[data-act="pin"]')!.addEventListener('click', () => {
      const next = togglePinLocalPrompt(item.id);
      renderLibrary();
      toast(next.pinned ? 'Pinned to top' : 'Unpinned', 'neutral');
      scheduleAutoSync('pin update');
    });
    card.querySelector('[data-act="versions"]')!.addEventListener('click', () => openVersionModal(item));
    card.querySelector('[data-act="duplicate"]')!.addEventListener('click', () => {
      let copy;
      try { copy = duplicateLocalPrompt(item.id); }
      catch (error) { toast((error as Error).message, 'danger'); return; }
      renderLibrary();
      toast(`Duplicated as "${copy.title}"`);
      scheduleAutoSync('duplicate');
    });
    card.querySelector('[data-act="copy"]')!.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.text);
        toast('Prompt copied to clipboard');
      } catch {
        toast('Could not access clipboard', 'neutral');
      }
    });
    card.querySelector('[data-act="edit"]')!.addEventListener('click', () => openPromptModal(item));
    card.querySelector('[data-act="delete"]')!.addEventListener('click', () => {
      const deletedCopy = { ...item };
      deleteLocalPrompt(item.id);
      selectedIds.delete(item.id);
      renderLibrary();
      toast(`Deleted "${item.title}"`, 'neutral', {
        actionLabel: 'Undo',
        onAction: () => {
          restoreDeletedPrompts([deletedCopy]);
          renderLibrary();
          toast(`Restored "${deletedCopy.title}"`);
          scheduleAutoSync('prompt restore');
        }
      });
      scheduleAutoSync('prompt deletion');
    });

    listEl.appendChild(card);
  }
  updateNavCounts();
}

function openPromptModal(entry: SavedPromptItem | null = null) {
  const errEl = $('prompt-form-error');
  errEl.hidden = true;
  errEl.textContent = '';

  $('prompt-modal-title').textContent = entry ? `Edit · ${entry.title}` : 'New saved prompt';
  $<HTMLInputElement>('prompt-edit-id').value = entry?.id || '';
  $<HTMLInputElement>('prompt-title-input').value = entry?.title || '';
  $<HTMLInputElement>('prompt-labels-input').value = (entry?.labels || []).join(', ');
  $<HTMLTextAreaElement>('prompt-text-input').value = entry?.text || '';

  $('prompt-modal-backdrop').hidden = false;
  $<HTMLInputElement>('prompt-title-input').focus();
}

function closePromptModal() {
  $('prompt-modal-backdrop').hidden = true;
}

/* ------------------------------------------- Typed Template Vars & Presets */
function readVarValuesFromModal(): Record<string, string> {
  const values: Record<string, string> = {};
  $('var-fields').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-var]').forEach(el => {
    values[el.dataset.var!] = el.value;
  });
  return values;
}

function applyVarValuesToModal(values: Record<string, string>) {
  $('var-fields').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-var]').forEach(el => {
    const key = el.dataset.var!;
    if (Object.hasOwn(values, key)) el.value = values[key];
  });
}

function renderPresetSelect(promptId: string, activePresetId = '') {
  const presets = loadPresetsForPrompt(promptId);
  const sel = $<HTMLSelectElement>('var-preset-select');
  sel.innerHTML = [
    '<option value="">Load preset…</option>',
    ...presets.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
  ].join('');
  sel.value = activePresetId && presets.some(p => p.id === activePresetId) ? activePresetId : '';
  $('var-preset-delete').hidden = !sel.value;
}

function openVarModal(item: SavedPromptItem) {
  const vars = parseTemplateVariables(item.text);
  if (!vars.length) return;
  activeFillTemplate = item;
  $('var-modal-title').textContent = `Fill · ${item.title}`;
  $<HTMLInputElement>('var-preset-name').value = '';
  renderPresetSelect(item.id);

  const container = $('var-fields');
  container.innerHTML = '';

  const updatePreview = () => {
    $('var-preview').textContent = fillTemplate(item.text, readVarValuesFromModal());
  };

  for (const v of vars) {
    const field = document.createElement('div');
    field.className = 'pc-field';
    const id = `var-inp-${v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const labelHtml = `<label class="pc-field__label" for="${id}">${escapeHtml(v.name)}${v.defaultValue ? ` <span class="pc-field__hint">· default: ${escapeHtml(v.defaultValue)}</span>` : ''}</label>`;

    let control: HTMLElement;
    if (v.type === 'select' && v.options.length) {
      const sel = document.createElement('select');
      sel.id = id;
      sel.className = 'pc-input';
      sel.dataset.var = v.name;
      sel.innerHTML = v.options.map(opt => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join('');
      sel.value = v.defaultValue || v.options[0];
      sel.addEventListener('change', updatePreview);
      control = sel;
    } else if (v.type === 'textarea') {
      const ta = document.createElement('textarea');
      ta.id = id;
      ta.className = 'pc-textarea';
      ta.rows = 3;
      ta.dataset.var = v.name;
      ta.value = v.defaultValue;
      ta.placeholder = `Enter ${v.name}…`;
      ta.addEventListener('input', updatePreview);
      control = ta;
    } else {
      const inp = document.createElement('input');
      inp.type = v.type === 'number' ? 'number' : v.type === 'date' ? 'date' : 'text';
      inp.id = id;
      inp.className = 'pc-input';
      inp.dataset.var = v.name;
      inp.value = v.defaultValue;
      inp.autocomplete = 'off';
      if (v.type === 'text') inp.placeholder = `Value for {{${v.name}}}`;
      inp.addEventListener('input', updatePreview);
      control = inp;
    }

    field.innerHTML = labelHtml;
    field.appendChild(control);
    container.appendChild(field);
  }
  updatePreview();
  $('var-modal-backdrop').hidden = false;
  container.querySelector<HTMLElement>('input, textarea, select')?.focus();
}

function closeVarModal() {
  activeFillTemplate = null;
  $('var-modal-backdrop').hidden = true;
}

/* ------------------------------------------- Version History & Rollback UI */
function renderVersionModalBody(prompt: SavedPromptItem) {
  const versions = Array.isArray(prompt.versions) ? prompt.versions : [];
  const emptyEl = $('ver-empty');
  const layoutEl = $('ver-layout');
  const restoreBtn = $<HTMLButtonElement>('ver-restore-btn');

  if (!versions.length) {
    emptyEl.hidden = false;
    layoutEl.hidden = true;
    restoreBtn.disabled = true;
    return;
  }
  emptyEl.hidden = true;
  layoutEl.hidden = false;
  if (!versions.some(v => v.id === selectedVersionId)) {
    selectedVersionId = versions[0].id;
  }

  const listEl = $('ver-list');
  listEl.innerHTML = '';
  versions.forEach((ver, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'option';
    const isActive = ver.id === selectedVersionId;
    btn.className = `pc-ver-item${isActive ? ' is-active' : ''}`;
    btn.setAttribute('aria-selected', String(isActive));
    const dateStr = new Date(ver.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    btn.innerHTML = `
      <strong>Snapshot ${versions.length - idx}${ver.note ? ` · ${escapeHtml(ver.note)}` : ''}</strong>
      <small>${escapeHtml(dateStr)} · ${escapeHtml(ver.title)}</small>
    `;
    btn.addEventListener('click', () => {
      selectedVersionId = ver.id;
      renderVersionModalBody(prompt);
    });
    listEl.appendChild(btn);
  });

  const activeVer = versions.find(v => v.id === selectedVersionId) || versions[0];
  const lines = computeLineDiff(prompt.text, activeVer.text);
  const added = lines.filter(l => l.type === 'add').length;
  const removed = lines.filter(l => l.type === 'del').length;
  $('ver-diff-meta').textContent = `+${added} / -${removed} lines`;
  $('ver-diff-view').innerHTML = lines
    .map(l => {
      const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
      return `<div class="pc-diff-line" data-type="${l.type}">${escapeHtml(prefix + l.text)}</div>`;
    })
    .join('');
  restoreBtn.disabled = false;
}

function openVersionModal(item: SavedPromptItem) {
  activeVersionPromptId = item.id;
  selectedVersionId = item.versions?.[0]?.id || '';
  $('ver-modal-title').textContent = `Versions · ${item.title}`;
  renderVersionModalBody(item);
  $('ver-modal-backdrop').hidden = false;
}

function closeVersionModal() {
  activeVersionPromptId = '';
  selectedVersionId = '';
  $('ver-modal-backdrop').hidden = true;
}

/* ----------------------------------------------------- Backup Import Modal */
function closeImportModal() {
  pendingBackup = null;
  $('import-modal-backdrop').hidden = true;
  $<HTMLInputElement>('lib-import-file').value = '';
}

function openImportModalWithFile(file: File) {
  const errEl = $('import-error');
  const sumEl = $('import-summary');
  const mergeBtn = $<HTMLButtonElement>('import-merge-btn');
  const replaceBtn = $<HTMLButtonElement>('import-replace-btn');
  errEl.hidden = true;
  errEl.textContent = '';

  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = validateBackupPayload(String(reader.result || ''));
      pendingBackup = parsed;
      const parts: string[] = [];
      if (parsed.library.length) parts.push(`${parsed.library.length} prompt${parsed.library.length === 1 ? '' : 's'}`);
      if (parsed.frameworks.length) parts.push(`${parsed.frameworks.length} framework${parsed.frameworks.length === 1 ? '' : 's'}`);
      if (parsed.preferences) parts.push('portable preferences');
      if (parsed.presets) parts.push(`${Object.keys(parsed.presets).length} preset group${Object.keys(parsed.presets).length === 1 ? '' : 's'}`);
      sumEl.textContent = `Found ${parts.join(', ')} in “${file.name}”. Choose how to restore.`;
      mergeBtn.disabled = false;
      replaceBtn.disabled = false;
      $('import-modal-backdrop').hidden = false;
    } catch (err) {
      pendingBackup = null;
      sumEl.textContent = `Could not parse “${file.name}”.`;
      errEl.textContent = err instanceof Error ? err.message : 'Invalid backup JSON.';
      errEl.hidden = false;
      mergeBtn.disabled = true;
      replaceBtn.disabled = true;
      $('import-modal-backdrop').hidden = false;
    }
  };
  reader.onerror = () => {
    toast('Could not read backup file', 'danger');
  };
  reader.readAsText(file);
}

/* ---------------------------------------------------------- Optimizer UI */
function renderOptimizerSelectors() {
  const frameworks = loadFrameworks();
  const fwSelect = $<HTMLSelectElement>('opt-framework');
  const prevFw = fwSelect.value;
  fwSelect.innerHTML = [
    '<option value="auto">Auto</option>',
    ...frameworks.map(fw => `<option value="${escapeHtml(fw.id)}">${escapeHtml(fw.name)}</option>`)
  ].join('');
  if (prevFw === 'auto' || frameworks.some(f => f.id === prevFw)) fwSelect.value = prevFw || 'auto';
  else fwSelect.value = 'auto';

  const modeSelect = $<HTMLSelectElement>('opt-mode');
  if (!modeSelect.options.length) {
    modeSelect.innerHTML = MODES.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.id === 'auto' ? 'Auto' : m.name)}</option>`).join('');
  }

  const targetSelect = $<HTMLSelectElement>('opt-target');
  if (!targetSelect.options.length) {
    targetSelect.innerHTML = [
      '<option value="">Any model</option>',
      ...TARGET_PROFILES.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    ].join('');
    const savedTarget = String(loadSettings().preferredTarget || '');
    if (savedTarget && TARGET_PROFILES.some(p => p.id === savedTarget)) {
      targetSelect.value = savedTarget;
    }
  }
}

function getSelectedTargetProfile() {
  const id = $<HTMLSelectElement>('opt-target')?.value || '';
  return TARGET_PROFILES.find(p => p.id === id) || null;
}

function updateLiveDraftFeedback() {
  const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
  const selectedFw = $<HTMLSelectElement>('opt-framework').value;
  const scoreEl = $('opt-draft-score');
  const fillEl = $('opt-draft-meter-fill');
  const tipsEl = $('opt-draft-tips');
  const warnEl = $('opt-secret-warning');
  const intentBar = $('opt-intent-bar');
  const applyModeBtn = $<HTMLButtonElement>('opt-apply-mode-btn');

  if (!draft) {
    scoreEl.textContent = 'Score —';
    fillEl.style.width = '0%';
    delete fillEl.dataset.tier;
    tipsEl.innerHTML = '';
    warnEl.hidden = true;
    intentBar.hidden = true;
    intentBar.innerHTML = '';
    applyModeBtn.hidden = true;
    return;
  }

  const frameworks = loadFrameworks();
  const rec = recommendFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand');
  const intent = detectPromptIntent(draft, frameworks, frameworks[0]?.id || 'smart-expand');
  const resolvedId = selectedFw === 'auto' ? rec.frameworkId : selectedFw;
  const scored = scorePrompt(draft, { traitIds: contractTraitIds(resolvedId) });
  const scoreVal = scored.score;

  if (scoreVal === null) {
    scoreEl.textContent = `Auto · ${resolvedId}`;
    fillEl.style.width = '100%';
    fillEl.dataset.tier = 'high';
  } else {
    scoreEl.textContent = `${selectedFw === 'auto' ? `Auto (${resolvedId}) · ` : ''}${scoreVal}/100`;
    fillEl.style.width = `${scoreVal}%`;
    fillEl.dataset.tier = scoreVal < 40 ? 'low' : scoreVal < 75 ? 'mid' : 'high';
  }

  const tags: string[] = [
    `<span class="pc-intent-pill" data-kind="intent">${escapeHtml(intent.intent)}</span>`,
    `<span class="pc-intent-pill">${escapeHtml(intent.complexity)}</span>`
  ];
  if (intent.signal) tags.push(`<span class="pc-intent-pill" data-kind="domain">${escapeHtml(intent.signal)}</span>`);
  if (intent.reasons.length) {
    tags.push(`<span class="pc-intent-reason">${escapeHtml(intent.reasons[0])}</span>`);
  }
  intentBar.innerHTML = tags.join('');
  intentBar.hidden = false;

  const currentMode = $<HTMLSelectElement>('opt-mode').value;
  const recModeObj = MODES.find(m => m.id === rec.modeId);
  if (recModeObj && rec.modeId !== currentMode) {
    applyModeBtn.textContent = `Switch to ${recModeObj.name}`;
    applyModeBtn.dataset.modeId = rec.modeId;
    applyModeBtn.hidden = false;
  } else {
    applyModeBtn.hidden = true;
  }

  const tips = suggestImprovements(draft, { frameworkId: resolvedId });
  tipsEl.innerHTML = '';
  for (const t of tips.slice(0, 3)) {
    const chip = document.createElement('span');
    chip.className = 'pc-tip-note';
    chip.title = t.tip;
    chip.textContent = `Add ${t.label.toLowerCase()}`;
    tipsEl.appendChild(chip);
  }

  const secrets = detectSecrets(draft);
  if (secrets.length) {
    warnEl.textContent = `Privacy check: detected ${secrets.join(', ')}. Redact before sharing externally.`;
    warnEl.hidden = false;
  } else {
    warnEl.hidden = true;
  }
}

function updateOutputMetaAndChanges() {
  if (!lastOptimized) {
    $('opt-result-meta').textContent = '';
    $('opt-changes').hidden = true;
    return;
  }
  const { original, optimized, framework, targetName } = lastOptimized;
  const traitIds = contractTraitIds(framework);
  const before = scorePrompt(original, { traitIds }).score;
  const after = scorePrompt(optimized, { traitIds }).score;
  const tok = compareTokenCounts(original, optimized);
  const parts = [framework];
  if (targetName) parts.push(`for ${targetName}`);
  if (before !== null && after !== null) parts.push(`Score ${before} → ${after}`);
  parts.push(`${tok.before} → ${tok.after} tok`);
  $('opt-result-meta').textContent = parts.join(' · ');

  const changes = summarizeChanges(original, optimized, { frameworkId: framework });
  const changesEl = $('opt-changes');
  changesEl.innerHTML = '';
  changesEl.hidden = !changes.length;
  for (const c of changes) {
    const chip = document.createElement('span');
    chip.className = 'pc-change-note';
    chip.dataset.kind = c.kind;
    chip.title = c.detail;
    chip.textContent = c.label;
    changesEl.appendChild(chip);
  }
}

function setOutputViewMode(nextMode: 'preview' | 'edit' | 'diff') {
  outputViewMode = nextMode;
  const hasOutput = Boolean(lastOptimized);
  const previewBtn = $<HTMLButtonElement>('opt-view-preview');
  const editBtn = $<HTMLButtonElement>('opt-view-edit');
  const diffBtn = $<HTMLButtonElement>('opt-view-diff');

  previewBtn.classList.toggle('is-active', nextMode === 'preview');
  previewBtn.setAttribute('aria-pressed', String(nextMode === 'preview'));
  editBtn.classList.toggle('is-active', nextMode === 'edit');
  editBtn.setAttribute('aria-pressed', String(nextMode === 'edit'));
  diffBtn.classList.toggle('is-active', nextMode === 'diff');
  diffBtn.setAttribute('aria-pressed', String(nextMode === 'diff'));
  editBtn.disabled = !hasOutput;
  diffBtn.disabled = !hasOutput;

  const outEl = $('opt-output');
  const editEl = $<HTMLTextAreaElement>('opt-output-edit');
  const diffEl = $('opt-diff-view');

  outEl.hidden = nextMode !== 'preview';
  editEl.hidden = !hasOutput || nextMode !== 'edit';
  diffEl.hidden = !hasOutput || nextMode !== 'diff';

  if (hasOutput && lastOptimized) {
    outEl.textContent = lastOptimized.optimized;
    if (nextMode === 'edit' && editEl.value !== lastOptimized.optimized) {
      editEl.value = lastOptimized.optimized;
    }
    if (nextMode === 'diff') {
      const lines = computeLineDiff(lastOptimized.original, lastOptimized.optimized);
      diffEl.innerHTML = lines
        .map(l => {
          const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
          return `<div class="pc-diff-line" data-type="${l.type}">${escapeHtml(prefix + l.text)}</div>`;
        })
        .join('');
    }
  }
}

function renderOptimizationResult(draft: string, output: string, frameworkId: string, targetName?: string) {
  lastOptimized = { original: draft, optimized: output, framework: frameworkId, targetName };
  $<HTMLTextAreaElement>('opt-output-edit').value = output;
  $<HTMLButtonElement>('opt-save-btn').disabled = false;
  $<HTMLButtonElement>('opt-copy-btn').disabled = false;
  $<HTMLButtonElement>('opt-clear-btn').disabled = false;
  updateOutputMetaAndChanges();
  setOutputViewMode(outputViewMode);
}

function clearOptimizerOutput() {
  lastOptimized = null;
  currentVariants = [];
  $('opt-variants-box').hidden = true;
  $('opt-output').textContent = 'Write a draft on the left and click Optimize to generate structured output.';
  $<HTMLTextAreaElement>('opt-output-edit').value = '';
  $<HTMLButtonElement>('opt-save-btn').disabled = true;
  $<HTMLButtonElement>('opt-copy-btn').disabled = true;
  $<HTMLButtonElement>('opt-clear-btn').disabled = true;
  updateOutputMetaAndChanges();
  setOutputViewMode('preview');
}

function renderVariantTabs(draft: string) {
  const box = $('opt-variants-box');
  box.innerHTML = '';
  if (currentVariants.length <= 1) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  currentVariants.forEach((v, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.role = 'tab';
    btn.className = 'pc-label-chip';
    btn.setAttribute('aria-selected', String(idx === activeVariantIndex));
    btn.setAttribute('aria-pressed', String(idx === activeVariantIndex));
    btn.textContent = `${v.label}${v.score !== null ? ` (${v.score})` : ''}`;
    btn.addEventListener('click', () => {
      activeVariantIndex = idx;
      renderVariantTabs(draft);
      renderOptimizationResult(draft, v.text, v.framework, v.targetName);
    });
    box.appendChild(btn);
  });
}

/* --------------------------------------------------------- Frameworks UI */
function renderFrameworks() {
  const frameworks = loadFrameworks();
  const listEl = $('fw-list');
  listEl.innerHTML = '';

  for (const fw of frameworks) {
    const only = frameworks.length <= 1;
    const card = document.createElement('div');
    card.className = 'pc-framework';
    card.innerHTML = `
      <span class="pc-framework__glyph">${icon(iconValue(fw.icon), { size: 16 })}</span>
      <div class="pc-framework__body">
        <div class="pc-framework__title">
          <span class="pc-framework__name">${escapeHtml(fw.name)}</span>
          <span class="pc-framework__id">${escapeHtml(fw.id)}</span>
        </div>
        <div class="pc-framework__tagline">${escapeHtml(fw.tagline || '—')}</div>
        ${fw.systemPrompt ? `<div class="pc-framework__snippet">${escapeHtml(fw.systemPrompt)}</div>` : ''}
      </div>
      <div class="pc-framework__actions">
        <button type="button" class="pc-icon-btn" data-act="edit" aria-label="Edit framework '${escapeHtml(fw.name)}'" title="Edit">
          ${icon('edit', { size: 14 })}
        </button>
        <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete framework '${escapeHtml(fw.name)}'" title="Delete" ${only ? 'disabled' : ''}>
          ${icon('trash', { size: 14 })}
        </button>
      </div>
    `;

    card.querySelector('[data-act="edit"]')!.addEventListener('click', () => openFrameworkModal(fw));
    const delBtn = card.querySelector('[data-act="delete"]') as HTMLButtonElement;
    if (!only) {
      delBtn.addEventListener('click', () => {
        try {
          deleteLocalFramework(fw.id);
          renderFrameworks();
          renderOptimizerSelectors();
          toast(`Deleted "${fw.name}"`, 'neutral');
          scheduleAutoSync('framework deletion');
        } catch (err) {
          toast(err instanceof Error ? err.message : String(err), 'danger');
        }
      });
    }
    listEl.appendChild(card);
  }
  updateNavCounts();
}

function openFrameworkModal(fw: FrameworkItem | null = null) {
  const errEl = $('fw-form-error');
  errEl.hidden = true;
  errEl.textContent = '';

  $('fw-modal-title').textContent = fw ? `Edit · ${fw.name}` : 'New framework';
  $<HTMLInputElement>('fw-edit-id').value = fw?.id || '';
  $<HTMLInputElement>('fw-name-input').value = fw?.name || '';
  $<HTMLInputElement>('fw-tagline-input').value = fw?.tagline || '';
  $<HTMLTextAreaElement>('fw-system-input').value = fw?.systemPrompt || '';
  $<HTMLTextAreaElement>('fw-template-input').value = fw?.template || '';

  $('fw-modal-backdrop').hidden = false;
  $<HTMLInputElement>('fw-name-input').focus();
}

function closeFrameworkModal() {
  $('fw-modal-backdrop').hidden = true;
}

/* ------------------------------------------------------------ History UI */
function renderHistory() {
  const entries = loadHistory();
  const listEl = $('hist-list');
  listEl.innerHTML = '';

  if (!entries.length) {
    listEl.innerHTML = `
      <div class="pc-library__empty">
        <strong>No optimization history yet</strong>
        Run a prompt in Quick optimizer or pull your synced history from Firebase.
      </div>
    `;
    updateNavCounts();
    return;
  }

  for (const item of entries) {
    const card = document.createElement('article');
    card.className = 'pc-saved';
    const timeStr = new Date(item.timestamp).toLocaleString();
    card.innerHTML = `
      <div class="pc-saved__head">
        <div class="pc-history-entry__meta">
          <span class="pc-badge pc-badge--accent pc-badge--mono">${escapeHtml(item.framework || 'smart-expand')}</span>
          <span class="pc-badge pc-badge--mono">${escapeHtml(item.engine || 'offline')}</span>
          <span class="pc-saved__meta">${escapeHtml(timeStr)}</span>
        </div>
        <div class="pc-saved__actions">
          <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-act="reuse">Reuse</button>
          <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete history entry from ${escapeHtml(timeStr)}" title="Delete">
            ${icon('trash', { size: 14 })}
          </button>
        </div>
      </div>
      <div class="pc-history-entry__grid">
        <div class="pc-history-entry__pane">
          <span class="pc-history-entry__label">Original</span>
          <p class="pc-saved__text">${escapeHtml(String(item.original ?? '').replace(/\n{2,}/g, '\n'))}</p>
        </div>
        <div class="pc-history-entry__pane">
          <span class="pc-history-entry__label">Optimized</span>
          <p class="pc-saved__text">${escapeHtml(String(item.optimized ?? '').replace(/\n{2,}/g, '\n'))}</p>
        </div>
      </div>
    `;
    card.querySelector('[data-act="reuse"]')!.addEventListener('click', () => {
      $<HTMLTextAreaElement>('opt-draft').value = item.original;
      activateTab('optimizer');
      updateLiveDraftFeedback();
      renderOptimizationResult(item.original, item.optimized, item.framework || 'smart-expand');
    });
    card.querySelector('[data-act="delete"]')!.addEventListener('click', () => {
      saveLocalHistory(loadHistory().filter(h => h.id !== item.id));
      recordLocalTombstone('history', item.id);
      renderHistory();
      toast('History entry removed', 'neutral');
      scheduleAutoSync('history deletion');
    });
    listEl.appendChild(card);
  }
  updateNavCounts();
}

/* -------------------------------------------------------- Preferences UI */
function renderPreferences() {
  const s = loadSettings();
  const langSelect = $<HTMLSelectElement>('pref-language');
  if (!langSelect.options.length) {
    langSelect.innerHTML = PROMPT_LANGUAGES.map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('');
  }
  $<HTMLSelectElement>('pref-ui-mode').value = s.uiMode || 'simple';
  $<HTMLSelectElement>('pref-intensity').value = s.optimizationIntensity || 'balanced';
  langSelect.value = s.outputLanguage || 'Auto';
  $<HTMLSelectElement>('pref-reply-tone').value = s.replyTone || 'Friendly';
  $<HTMLSelectElement>('pref-variant-count').value = String(s.variantCount || 1);
  $<HTMLInputElement>('pref-max-history').value = String(s.maxHistoryItems || 20);
  $<HTMLInputElement>('pref-floating-widget').checked = s.enableFloatingWidget !== false;
  $<HTMLInputElement>('pref-suggested-replies').checked = s.suggestedRepliesEnabled !== false;
  $<HTMLInputElement>('pref-record-history').checked = s.recordHistory !== false;
}

function renderAllViews() {
  renderLibrary();
  renderOptimizerSelectors();
  renderFrameworks();
  renderHistory();
  renderPreferences();
}

/* ------------------------------------------------------------- Bootstrap */
function boot() {
  ensureSeeded();
  hydrateIcons(document);
  initThemeSelector();
  activateTab('optimizer');

  for (const id of TABS) {
    $(`tab-${id}`).addEventListener('click', () => activateTab(id));
  }

  // Library search, selection, and bulk actions
  $('lib-search').addEventListener('input', () => renderLibrary());
  $('lib-select-all-btn').addEventListener('click', () => {
    const query = $<HTMLInputElement>('lib-search').value;
    let filtered = filterLibrary(loadLibrary(), { query, label: activeLabel });
    if (pinnedOnlyFilter) filtered = filtered.filter(e => Boolean(e.pinned));
    const allSelected = filtered.length > 0 && filtered.every(e => selectedIds.has(e.id));
    if (allSelected) {
      for (const e of filtered) selectedIds.delete(e.id);
    } else {
      for (const e of filtered) selectedIds.add(e.id);
    }
    renderLibrary();
  });

  $('lib-bulk-add-tag').addEventListener('click', () => {
    const tag = $<HTMLInputElement>('lib-bulk-tag-input').value.trim();
    if (!tag || !selectedIds.size) {
      toast('Enter a tag name first', 'neutral');
      return;
    }
    const changed = bulkApplyTagsLocal([...selectedIds], { add: tag });
    $<HTMLInputElement>('lib-bulk-tag-input').value = '';
    renderLibrary();
    toast(changed ? `Added “${tag}” to ${changed} prompt${changed === 1 ? '' : 's'}` : 'Tag already present', 'neutral');
    if (changed) scheduleAutoSync('bulk tag');
  });

  $('lib-bulk-rm-tag').addEventListener('click', () => {
    const tag = $<HTMLInputElement>('lib-bulk-tag-input').value.trim();
    if (!tag || !selectedIds.size) {
      toast('Enter a tag name to remove', 'neutral');
      return;
    }
    const changed = bulkApplyTagsLocal([...selectedIds], { remove: tag });
    $<HTMLInputElement>('lib-bulk-tag-input').value = '';
    renderLibrary();
    toast(changed ? `Removed “${tag}” from ${changed} prompt${changed === 1 ? '' : 's'}` : 'Tag not found on selected prompts', 'neutral');
    if (changed) scheduleAutoSync('bulk tag removal');
  });

  $('lib-bulk-pin').addEventListener('click', () => {
    if (!selectedIds.size) return;
    const entries = loadLibrary();
    const shouldPin = [...selectedIds].some(id => !entries.find(e => e.id === id)?.pinned);
    const changed = bulkPinLocal([...selectedIds], shouldPin);
    renderLibrary();
    toast(shouldPin ? `Pinned ${changed} prompt${changed === 1 ? '' : 's'}` : `Unpinned ${changed} prompt${changed === 1 ? '' : 's'}`, 'neutral');
    if (changed) scheduleAutoSync('bulk pin');
  });

  $('lib-bulk-delete').addEventListener('click', () => {
    if (!selectedIds.size) return;
    const all = loadLibrary();
    const deletedEntries = all.filter(item => selectedIds.has(item.id)).map(item => ({ ...item }));
    let deleted = 0;
    for (const item of deletedEntries) {
      if (deleteLocalPrompt(item.id)) deleted++;
    }
    selectedIds.clear();
    renderLibrary();
    if (deleted) {
      toast(`Deleted ${deleted} prompt${deleted === 1 ? '' : 's'}`, 'neutral', {
        actionLabel: 'Undo',
        onAction: () => {
          restoreDeletedPrompts(deletedEntries);
          renderLibrary();
          toast(`Restored ${deletedEntries.length} prompt${deletedEntries.length === 1 ? '' : 's'}`);
          scheduleAutoSync('bulk restore');
        }
      });
      scheduleAutoSync('bulk deletion');
    }
  });

  $('lib-bulk-clear').addEventListener('click', () => {
    selectedIds.clear();
    renderLibrary();
  });

  // Prompt Editor Modal
  $('new-prompt-btn').addEventListener('click', () => openPromptModal(null));
  $('prompt-modal-close').addEventListener('click', closePromptModal);
  $('prompt-modal-cancel').addEventListener('click', closePromptModal);
  $('prompt-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('prompt-modal-backdrop')) closePromptModal();
  });

  $('prompt-form').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = $('prompt-form-error');
    const editId = $<HTMLInputElement>('prompt-edit-id').value;
    const title = $<HTMLInputElement>('prompt-title-input').value;
    const labels = $<HTMLInputElement>('prompt-labels-input').value;
    const text = $<HTMLTextAreaElement>('prompt-text-input').value;

    try {
      if (editId) updateLocalPrompt(editId, { title, text, labels });
      else createLocalPrompt({ title, text, labels, framework: 'smart-expand', engine: 'offline' });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closePromptModal();
    renderLibrary();
    toast(editId ? 'Prompt updated (previous version saved)' : 'Prompt saved');
    scheduleAutoSync(editId ? 'prompt edit' : 'new prompt');
  });

  // Framework Modal
  $('new-framework-btn').addEventListener('click', () => openFrameworkModal(null));
  $('fw-modal-close').addEventListener('click', closeFrameworkModal);
  $('fw-modal-cancel').addEventListener('click', closeFrameworkModal);
  $('fw-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('fw-modal-backdrop')) closeFrameworkModal();
  });

  $('fw-form').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = $('fw-form-error');
    const id = $<HTMLInputElement>('fw-edit-id').value;
    const name = $<HTMLInputElement>('fw-name-input').value;
    const tagline = $<HTMLInputElement>('fw-tagline-input').value;
    const systemPrompt = $<HTMLTextAreaElement>('fw-system-input').value;
    const template = $<HTMLTextAreaElement>('fw-template-input').value;

    try {
      upsertLocalFramework({ id: id || undefined, name, tagline, systemPrompt, template });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closeFrameworkModal();
    renderFrameworks();
    renderOptimizerSelectors();
    toast(id ? 'Framework updated' : 'Framework created');
    scheduleAutoSync('framework edit');
  });

  // Backup Export & Import
  $('lib-export-btn').addEventListener('click', () => {
    try {
      const payload = {
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        library: loadLibrary(),
        frameworks: loadFrameworks(),
        preferences: loadSettings(),
        presets: loadAllPresets()
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `promptoptimizer-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Exported library, frameworks, presets & preferences');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Export failed', 'danger');
    }
  });

  $('lib-import-btn').addEventListener('click', () => {
    $<HTMLInputElement>('lib-import-file').click();
  });
  $('lib-import-file').addEventListener('change', e => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) openImportModalWithFile(file);
  });
  $('import-modal-close').addEventListener('click', closeImportModal);
  $('import-modal-cancel').addEventListener('click', closeImportModal);
  $('import-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('import-modal-backdrop')) closeImportModal();
  });
  const finishImport = (mode: 'merge' | 'replace') => {
    if (!pendingBackup) return;
    const hasPrefs = Boolean(pendingBackup.preferences);
    const summary = applyBackupImport(pendingBackup, mode);
    if (hasPrefs) localSettingsDirty = true;
    closeImportModal();
    applyThemeId(loadSettings().theme);
    renderAllViews();
    const skipped = summary.skippedPrompts ? `, ${summary.skippedPrompts} skipped at capacity` : '';
    toast(`Imported ${summary.addedPrompts} new prompts, ${summary.updatedPrompts} updated${skipped}`);
    scheduleAutoSync('backup import');
  };
  $('import-merge-btn').addEventListener('click', () => finishImport('merge'));
  $('import-replace-btn').addEventListener('click', () => finishImport('replace'));

  // Variable Filler & Presets Modal
  $('var-modal-close').addEventListener('click', closeVarModal);
  $('var-modal-cancel').addEventListener('click', closeVarModal);
  $('var-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('var-modal-backdrop')) closeVarModal();
  });
  $('var-preset-select').addEventListener('change', e => {
    if (!activeFillTemplate) return;
    const presetId = (e.currentTarget as HTMLSelectElement).value;
    $('var-preset-delete').hidden = !presetId;
    if (!presetId) return;
    const preset = loadPresetsForPrompt(activeFillTemplate.id).find((p: VariablePreset) => p.id === presetId);
    if (!preset) return;
    applyVarValuesToModal(preset.values);
    $('var-preview').textContent = fillTemplate(activeFillTemplate.text, readVarValuesFromModal());
    toast(`Loaded preset “${preset.name}”`, 'neutral');
  });
  $('var-preset-save').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const nameInput = $<HTMLInputElement>('var-preset-name');
    try {
      const saved = savePresetForPrompt(activeFillTemplate.id, nameInput.value, readVarValuesFromModal());
      nameInput.value = '';
      renderPresetSelect(activeFillTemplate.id, saved.id);
      toast(`Saved preset “${saved.name}”`);
      scheduleAutoSync('preset save');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Enter a preset name', 'danger');
    }
  });
  $('var-preset-delete').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const sel = $<HTMLSelectElement>('var-preset-select');
    if (!sel.value) return;
    deletePresetForPrompt(activeFillTemplate.id, sel.value);
    renderPresetSelect(activeFillTemplate.id);
    toast('Preset deleted', 'neutral');
    scheduleAutoSync('preset delete');
  });
  $('var-modal-use').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const filled = $('var-preview').textContent || '';
    $<HTMLTextAreaElement>('opt-draft').value = filled;
    closeVarModal();
    activateTab('optimizer');
    updateLiveDraftFeedback();
    toast('Loaded into Quick optimizer');
  });
  $('var-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (!activeFillTemplate) return;
    const text = $('var-preview').textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast('Filled prompt copied to clipboard');
      closeVarModal();
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  // Version History Modal
  $('ver-modal-close').addEventListener('click', closeVersionModal);
  $('ver-modal-cancel').addEventListener('click', closeVersionModal);
  $('ver-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('ver-modal-backdrop')) closeVersionModal();
  });
  $('ver-restore-btn').addEventListener('click', () => {
    if (!activeVersionPromptId || !selectedVersionId) return;
    try {
      restoreLocalPromptVersion(activeVersionPromptId, selectedVersionId);
      closeVersionModal();
      renderLibrary();
      toast('Restored selected version');
      scheduleAutoSync('version restore');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Restore failed', 'danger');
    }
  });

  // Optimizer Actions
  const runOptimize = (overrideDraft?: string) => {
    try {
      const draft = (overrideDraft ?? $<HTMLTextAreaElement>('opt-draft').value).trim();
      if (!draft) {
        toast('Enter a draft prompt first', 'danger');
        $<HTMLTextAreaElement>('opt-draft').focus();
        return;
      }
      const frameworks = loadFrameworks();
      const selectedFw = $<HTMLSelectElement>('opt-framework').value;
      const frameworkId = selectedFw === 'auto'
        ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
        : selectedFw;
      const modeId = $<HTMLSelectElement>('opt-mode').value;
      const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
      const targetProfile = getSelectedTargetProfile();
      const output = generateOfflineOptimization(draft, frameworkId, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      currentVariants = [];
      $('opt-variants-box').hidden = true;
      renderOptimizationResult(draft, output, frameworkId, targetProfile?.name);

      if (loadSettings().recordHistory !== false) {
        appendLocalHistory({
          original: draft,
          optimized: output,
          framework: frameworkId,
          engine: 'offline'
        });
        renderHistory();
        scheduleAutoSync('history');
      }
      const targetSuffix = targetProfile ? ` for ${targetProfile.name}` : '';
      toast(selectedFw === 'auto' ? `Auto-selected ${frameworkId}${targetSuffix}` : `Prompt structured${targetSuffix}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Optimization failed', 'danger');
    }
  };

  $('opt-draft').addEventListener('input', updateLiveDraftFeedback);
  $('opt-framework').addEventListener('change', updateLiveDraftFeedback);
  $('opt-mode').addEventListener('change', updateLiveDraftFeedback);
  $('opt-target').addEventListener('change', () => {
    const targetId = $<HTMLSelectElement>('opt-target').value;
    saveLocalSettings({ preferredTarget: targetId });
    const profile = getSelectedTargetProfile();
    if (profile) toast(`Tuned for ${profile.name}`, 'neutral');
  });
  $('opt-apply-mode-btn').addEventListener('click', () => {
    const modeId = $('opt-apply-mode-btn').dataset.modeId;
    if (!modeId) return;
    $<HTMLSelectElement>('opt-mode').value = modeId;
    updateLiveDraftFeedback();
    toast(`Mode switched to ${MODES.find(m => m.id === modeId)?.name || modeId}`, 'neutral');
  });
  $('opt-draft').addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      runOptimize();
    }
  });

  $('opt-run-btn').addEventListener('click', () => runOptimize());

  $('opt-variants-btn').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a draft prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }
    const frameworks = loadFrameworks();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const primaryId = selectedFw === 'auto'
      ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
      : selectedFw;
    const modeId = $<HTMLSelectElement>('opt-mode').value;
    const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
    const targetProfile = getSelectedTargetProfile();
    const ids = [primaryId, ...['smart-expand', 'chain-of-thought', 'concise', 'rtf'].filter(id => id !== primaryId && frameworks.some(f => f.id === id))].slice(0, 3);
    const built = ids.map(id => {
      const fw = frameworks.find(f => f.id === id);
      const text = generateOfflineOptimization(draft, id, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      return {
        label: fw?.name || id,
        framework: id,
        text,
        score: scorePrompt(text, { traitIds: contractTraitIds(id) }).score,
        targetName: targetProfile?.name
      };
    });
    currentVariants = [built[0], ...rankVariants(built.slice(1))];
    activeVariantIndex = 0;
    renderVariantTabs(draft);
    renderOptimizationResult(draft, currentVariants[0].text, currentVariants[0].framework, currentVariants[0].targetName);
    toast(`Generated ${currentVariants.length} alternative${currentVariants.length === 1 ? '' : 's'}`);
  });

  $('opt-clarify-btn').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a draft prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }
    currentClarifyQuestions = getOfflineClarifyQuestions(draft);
    const fields = $('opt-clarify-fields');
    fields.innerHTML = '';
    currentClarifyQuestions.forEach((q, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'pc-field';
      wrap.innerHTML = `
        <label class="pc-field__label" for="clarify-ans-${idx}">${escapeHtml(q)}</label>
        <input type="text" id="clarify-ans-${idx}" class="pc-input" placeholder="Optional answer…">
      `;
      fields.appendChild(wrap);
    });
    $('opt-clarify-box').hidden = false;
    fields.querySelector<HTMLInputElement>('input')?.focus();
  });

  $('opt-clarify-close').addEventListener('click', () => {
    $('opt-clarify-box').hidden = true;
  });

  $('opt-clarify-apply').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    const answers = currentClarifyQuestions.map((question, idx) => ({
      question,
      answer: ($<HTMLInputElement>(`clarify-ans-${idx}`)?.value || '').trim()
    }));
    const combined = withAnswers(draft, answers);
    $<HTMLTextAreaElement>('opt-draft').value = combined;
    $('opt-clarify-box').hidden = true;
    updateLiveDraftFeedback();
    runOptimize(combined);
  });

  $('opt-view-preview').addEventListener('click', () => setOutputViewMode('preview'));
  $('opt-view-edit').addEventListener('click', () => {
    if (lastOptimized) setOutputViewMode('edit');
  });
  $('opt-view-diff').addEventListener('click', () => {
    if (lastOptimized) setOutputViewMode('diff');
  });
  $('opt-output-edit').addEventListener('input', e => {
    if (!lastOptimized) return;
    const nextVal = (e.currentTarget as HTMLTextAreaElement).value;
    lastOptimized.optimized = nextVal;
    if (currentVariants[activeVariantIndex]) {
      currentVariants[activeVariantIndex].text = nextVal;
    }
    updateOutputMetaAndChanges();
  });

  $('opt-save-btn').addEventListener('click', () => {
    if (!lastOptimized) return;
    try {
      createLocalPrompt({
        text: lastOptimized.optimized,
        original: lastOptimized.original,
        framework: lastOptimized.framework,
        engine: 'offline',
        labels: [lastOptimized.framework]
      });
    } catch (error) { toast((error as Error).message, 'danger'); return; }
    renderLibrary();
    toast('Saved to prompt library');
    scheduleAutoSync('saved prompt');
  });

  $('opt-copy-btn').addEventListener('click', async () => {
    if (!lastOptimized) return;
    try {
      await navigator.clipboard.writeText(lastOptimized.optimized);
      toast('Copied optimized prompt');
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  $('opt-clear-btn').addEventListener('click', clearOptimizerOutput);

  $('clear-hist-btn').addEventListener('click', () => {
    const current = loadHistory();
    if (!current.length) return;
    recordLocalTombstonesBatch('history', current.map(item => item.id));
    saveLocalHistory([]);
    renderHistory();
    toast('History cleared', 'neutral');
    scheduleAutoSync('history clear');
  });

  $('pref-save-btn').addEventListener('click', () => {
    saveLocalSettings({
      uiMode: $<HTMLSelectElement>('pref-ui-mode').value,
      optimizationIntensity: $<HTMLSelectElement>('pref-intensity').value,
      outputLanguage: $<HTMLSelectElement>('pref-language').value,
      replyTone: $<HTMLSelectElement>('pref-reply-tone').value,
      variantCount: Number($<HTMLSelectElement>('pref-variant-count').value),
      maxHistoryItems: Number($<HTMLInputElement>('pref-max-history').value),
      enableFloatingWidget: $<HTMLInputElement>('pref-floating-widget').checked,
      suggestedRepliesEnabled: $<HTMLInputElement>('pref-suggested-replies').checked,
      recordHistory: $<HTMLInputElement>('pref-record-history').checked
    });
    localSettingsDirty = true;
    renderPreferences();
    toast('Preferences saved');
    scheduleAutoSync('preferences');
  });

  $('auto-sync-toggle').addEventListener('change', e => {
    autoSyncEnabled = (e.currentTarget as HTMLInputElement).checked;
    try {
      localStorage.setItem(AUTO_SYNC_KEY, autoSyncEnabled ? '1' : '0');
    } catch { /* ignore storage errors */ }
    toast(autoSyncEnabled ? 'Auto-sync enabled' : 'Auto-sync paused', 'neutral');
    if (autoSyncEnabled && autoSyncQueued) {
      scheduleAutoSync('queued change');
    }
  });

  window.addEventListener('online', () => {
    if (authReady && currentUser && autoSyncEnabled && autoSyncQueued) {
      scheduleAutoSync('reconnected changes');
    }
  });

  // Background sync on tab focus (throttled >= 30s to protect Firestore quota)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (!authReady || !currentUser || !autoSyncEnabled || syncBusy) return;
    if (Date.now() - lastSyncAt >= FOCUS_SYNC_COOLDOWN_MS) {
      void runCloudSync('both', { silent: true });
    }
  });

  $('card-signin-btn').addEventListener('click', handleSignIn);
  $('card-sync-btn').addEventListener('click', () => runCloudSync('both'));
  $('card-pull-btn').addEventListener('click', () => runCloudSync('pull'));
  $('card-push-btn').addEventListener('click', () => runCloudSync('push'));
  $('card-signout-btn').addEventListener('click', handleSignOut);

  // Command Palette (⌘K / Ctrl+K) & Quick Library Search (/)
  const buildCommands = (): CommandItem[] => {
    const items: CommandItem[] = [
      {
        id: 'act-new-prompt',
        group: 'Actions',
        title: 'New saved prompt',
        meta: 'Library',
        search: 'new create add prompt library',
        run: () => { activateTab('library'); openPromptModal(null); }
      },
      {
        id: 'act-new-framework',
        group: 'Actions',
        title: 'New custom framework',
        meta: 'Frameworks',
        search: 'new create add framework persona',
        run: () => { activateTab('frameworks'); openFrameworkModal(null); }
      },
      {
        id: 'act-export',
        group: 'Actions',
        title: 'Export JSON backup',
        meta: 'Library & settings',
        search: 'export backup json download',
        run: () => $('lib-export-btn').click()
      },
      {
        id: 'act-import',
        group: 'Actions',
        title: 'Import JSON backup',
        meta: 'Restore',
        search: 'import restore backup json',
        run: () => { activateTab('library'); $('lib-import-btn').click(); }
      }
    ];

    if (authReady && currentUser) {
      items.push({
        id: 'act-sync',
        group: 'Actions',
        title: 'Sync with Firebase now',
        meta: 'Cloud sync',
        search: 'sync firebase cloud pull push',
        run: () => void runCloudSync('both')
      });
    }

    const tabNames: Record<TabId, string> = {
      optimizer: 'Quick optimizer',
      library: 'Prompt library',
      frameworks: 'Frameworks',
      history: 'Sanitized history',
      preferences: 'Portable preferences'
    };
    for (const tabId of TABS) {
      items.push({
        id: `tab-${tabId}`,
        group: 'Navigation',
        title: `Go to ${tabNames[tabId]}`,
        meta: 'Tab',
        search: `go tab open ${tabNames[tabId]} ${tabId}`,
        run: () => activateTab(tabId)
      });
    }

    for (const entry of loadLibrary()) {
      const vars = parseTemplateVariables(entry.text);
      const metaParts = [
        entry.pinned ? 'Pinned' : '',
        vars.length ? `${vars.length} var${vars.length === 1 ? '' : 's'}` : '',
        ...(entry.labels || []).slice(0, 2)
      ].filter(Boolean);
      items.push({
        id: `prompt-${entry.id}`,
        group: 'Saved prompts',
        title: entry.title,
        meta: metaParts.join(' · ') || 'Prompt',
        search: `${entry.title} ${entry.text} ${(entry.labels || []).join(' ')}`,
        run: () => {
          if (vars.length) {
            activateTab('library');
            openVarModal(entry);
          } else {
            $<HTMLTextAreaElement>('opt-draft').value = entry.text;
            activateTab('optimizer');
            updateLiveDraftFeedback();
            toast(`Loaded “${entry.title}”`);
          }
        }
      });
    }

    for (const profile of TARGET_PROFILES) {
      items.push({
        id: `target-${profile.id}`,
        group: 'Target AI models',
        title: `Tune for ${profile.name}`,
        meta: 'Target profile',
        search: `target model ai ${profile.name} ${profile.id}`,
        run: () => {
          $<HTMLSelectElement>('opt-target').value = profile.id;
          saveLocalSettings({ preferredTarget: profile.id });
          activateTab('optimizer');
          toast(`Tuned for ${profile.name}`, 'neutral');
        }
      });
    }

    for (const fw of loadFrameworks()) {
      items.push({
        id: `fw-${fw.id}`,
        group: 'Frameworks',
        title: `Use framework: ${fw.name}`,
        meta: fw.id,
        search: `framework ${fw.name} ${fw.id} ${fw.tagline || ''}`,
        run: () => {
          $<HTMLSelectElement>('opt-framework').value = fw.id;
          activateTab('optimizer');
          updateLiveDraftFeedback();
          toast(`Selected framework “${fw.name}”`, 'neutral');
        }
      });
    }

    return items;
  };

  const renderCommandList = () => {
    const q = $<HTMLInputElement>('cmd-input').value.trim().toLowerCase();
    const all = buildCommands();
    cmdResults = q
      ? all.filter(item => item.title.toLowerCase().includes(q) || item.search.toLowerCase().includes(q)).slice(0, 30)
      : all.slice(0, 24);
    if (cmdActiveIndex >= cmdResults.length) cmdActiveIndex = 0;

    const listEl = $('cmd-list');
    listEl.innerHTML = '';
    if (!cmdResults.length) {
      listEl.innerHTML = '<div class="pc-cmd-empty">No matching commands or prompts.</div>';
      return;
    }

    let lastGroup = '';
    cmdResults.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const head = document.createElement('div');
        head.className = 'pc-cmd-group';
        head.textContent = item.group;
        listEl.appendChild(head);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.className = `pc-cmd-item${idx === cmdActiveIndex ? ' is-active' : ''}`;
      btn.setAttribute('aria-selected', String(idx === cmdActiveIndex));
      btn.innerHTML = `
        <span class="pc-cmd-item__title">${escapeHtml(item.title)}</span>
        <span class="pc-cmd-item__meta">${escapeHtml(item.meta)}</span>
      `;
      btn.addEventListener('mouseenter', () => {
        cmdActiveIndex = idx;
        listEl.querySelectorAll('.pc-cmd-item').forEach((el, i) => {
          el.classList.toggle('is-active', i === idx);
          el.setAttribute('aria-selected', String(i === idx));
        });
      });
      btn.addEventListener('click', () => {
        closeCommandPalette();
        item.run();
      });
      listEl.appendChild(btn);
    });
  };

  const openCommandPalette = () => {
    $<HTMLInputElement>('cmd-input').value = '';
    cmdActiveIndex = 0;
    $('cmd-modal-backdrop').hidden = false;
    renderCommandList();
    $<HTMLInputElement>('cmd-input').focus();
  };

  const closeCommandPalette = () => {
    $('cmd-modal-backdrop').hidden = true;
  };

  $('cmd-palette-btn').addEventListener('click', openCommandPalette);
  $('cmd-modal-close').addEventListener('click', closeCommandPalette);
  $('cmd-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('cmd-modal-backdrop')) closeCommandPalette();
  });
  $('cmd-input').addEventListener('input', () => {
    cmdActiveIndex = 0;
    renderCommandList();
  });
  const updateCommandActiveItem = (scroll = false) => {
    const items = $('cmd-list').querySelectorAll<HTMLElement>('.pc-cmd-item');
    items.forEach((el, i) => {
      const active = i === cmdActiveIndex;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
      if (active && scroll) el.scrollIntoView({ block: 'nearest' });
    });
  };

  $('cmd-input').addEventListener('keydown', e => {
    if (!cmdResults.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cmdActiveIndex = (cmdActiveIndex + 1) % cmdResults.length;
      updateCommandActiveItem(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      cmdActiveIndex = (cmdActiveIndex - 1 + cmdResults.length) % cmdResults.length;
      updateCommandActiveItem(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = cmdResults[cmdActiveIndex];
      if (hit) {
        closeCommandPalette();
        hit.run();
      }
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('cmd-modal-backdrop').hidden) openCommandPalette();
      else closeCommandPalette();
      return;
    }
    const target = e.target as HTMLElement | null;
    const isEditable = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
      const anyModalOpen = [
        'prompt-modal-backdrop',
        'fw-modal-backdrop',
        'var-modal-backdrop',
        'ver-modal-backdrop',
        'import-modal-backdrop',
        'cmd-modal-backdrop'
      ].some(id => !$(id).hidden);
      if (!anyModalOpen) {
        e.preventDefault();
        activateTab('library');
        $<HTMLInputElement>('lib-search').focus();
      }
      return;
    }
    if (e.key === 'Escape') {
      if (!$('cmd-modal-backdrop').hidden) closeCommandPalette();
      if (!$('prompt-modal-backdrop').hidden) closePromptModal();
      if (!$('fw-modal-backdrop').hidden) closeFrameworkModal();
      if (!$('var-modal-backdrop').hidden) closeVarModal();
      if (!$('ver-modal-backdrop').hidden) closeVersionModal();
      if (!$('import-modal-backdrop').hidden) closeImportModal();
    }
  });

  renderAllViews();
  setSyncStatus('Connecting to Firebase…', 'local');
  setSyncBusy(true);

  cloudSync.onConnectionStateChange?.(state => {
    if (!authReady || currentUser || syncBusy) return;
    if (state === 'offline') {
      setSyncStatus('Offline · Local browser storage active.', 'offline');
    } else if (state === 'connected') {
      setSyncStatus('Local mode · Sign in to sync across devices.', 'local');
    }
  });

  cloudSync.subscribeAuth(
    user => {
      authReady = true;
      currentUser = user;
      setSyncBusy(false);
      renderAuthUI();
      if (user) {
        setSyncStatus('Connected · Ready to sync.', 'ok');
      } else {
        const conn = cloudSync.getConnectionState();
        setSyncStatus(
          conn === 'offline'
            ? 'Offline · Local browser storage active.'
            : 'Local mode · Sign in to sync across devices.',
          conn === 'offline' ? 'offline' : 'local'
        );
      }
    },
    err => {
      authReady = true;
      currentUser = null;
      setSyncBusy(false);
      renderAuthUI();
      setSyncStatus(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'error');
    }
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
