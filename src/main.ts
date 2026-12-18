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
import { collectLabels, filterLibrary } from '../shared/library.js';
import { generateOfflineOptimization, chooseFramework, analyzePromptSignals } from '../shared/frameworks.js';
import {
  scorePrompt,
  contractTraitIds,
  rankVariants,
  suggestImprovements,
  summarizeChanges,
  computeLineDiff
} from '../shared/scorer.js';
import { extractVariables, fillTemplate } from '../shared/templates.js';
import { getOfflineClarifyQuestions, withAnswers } from '../shared/clarify.js';
import { compareTokenCounts } from '../shared/estimate.js';
import { detectSecrets } from '../shared/secrets.js';
import { MODES } from '../shared/modes.js';
import { PROMPT_LANGUAGES } from '../shared/preferences.js';
import {
  ensureSeeded,
  loadSettings,
  saveLocalSettings,
  loadLibrary,
  saveLocalLibrary,
  createLocalPrompt,
  updateLocalPrompt,
  deleteLocalPrompt,
  loadFrameworks,
  saveLocalFrameworks,
  upsertLocalFramework,
  deleteLocalFramework,
  loadHistory,
  saveLocalHistory,
  appendLocalHistory,
  type SavedPromptItem,
  type FrameworkItem
} from './local-store';

const cloudSync = createFirebaseSync(firebaseClient);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let currentUser: any = null;
let authReady = false;
let syncBusy = false;
let authMode: 'signin' | 'signup' = 'signin';

/** Firestore rules require a verified email; Google accounts are always verified. */
function isVerifiedUser(user: any): boolean {
  return Boolean(user && user.emailVerified !== false);
}

function canSync(): boolean {
  return Boolean(authReady && currentUser && isVerifiedUser(currentUser));
}
let activeLabel = '';
let lastOptimized: { original: string; optimized: string; framework: string } | null = null;
let currentVariants: Array<{ label: string; framework: string; text: string; score: number | null }> = [];
let activeVariantIndex = 0;
let diffVisible = false;
let activeFillTemplate: SavedPromptItem | null = null;
let currentClarifyQuestions: string[] = [];

/* ------------------------------------------------------------------ Toast */
let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(message: string, tone: 'success' | 'danger' | 'neutral' = 'success') {
  const el = $('toast');
  const iconName = { success: 'check', danger: 'alert', neutral: 'info' }[tone];
  el.innerHTML = `${icon(iconName, { size: 13 })}<span>${escapeHtml(message)}</span>`;
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2800);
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

  select.addEventListener('change', async () => {
    const nextTheme = select.value;
    applyThemeId(nextTheme);
    const updated = saveLocalSettings({ theme: nextTheme });
    if (canSync()) {
      try {
        await cloudSync.pushPreferences(updated, currentUser);
      } catch (err) {
        toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
      }
    }
  });
}

/* -------------------------------------------------------------- Tab Nav */
const TABS = ['library', 'optimizer', 'frameworks', 'history', 'preferences'] as const;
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
function setSyncStatus(text: string, isError = false) {
  const statusEl = $('sync-status-text');
  statusEl.textContent = text;
  statusEl.dataset.state = isError ? 'error' : 'ok';
}

function setSyncBusy(nextBusy: boolean) {
  syncBusy = nextBusy;
  const disabled = nextBusy || !authReady;
  for (const id of [
    'header-signin-btn',
    'header-sync-btn',
    'card-signin-btn',
    'card-sync-btn',
    'card-pull-btn',
    'card-push-btn',
    'card-signout-btn',
    'sync-email-submit-btn',
    'sync-mode-btn',
    'sync-reset-btn',
    'sync-verify-check-btn',
    'sync-verify-resend-btn',
    'sync-verify-signout-btn',
    'sync-name',
    'sync-email',
    'sync-password'
  ]) {
    const el = $<HTMLButtonElement | HTMLInputElement>(id);
    if (el) el.disabled = disabled;
  }
}

function renderAuthUI() {
  const signedIn = Boolean(authReady && currentUser);
  const verified = signedIn && isVerifiedUser(currentUser);
  $('sync-signed-out').hidden = signedIn;
  $('sync-verify').hidden = !signedIn || verified;
  $('sync-signed-in').hidden = !verified;
  $('header-signin-btn').hidden = signedIn;
  $('header-sync-btn').hidden = !verified;

  if (signedIn && !verified) {
    $('sync-verify-email').textContent = currentUser.email || 'your email address';
  }

  if (verified) {
    $('account-name').textContent = currentUser.displayName || 'Signed in';
    $('account-email').textContent = currentUser.email || '';
    const avatar = $<HTMLImageElement>('account-avatar');
    if (currentUser.photoURL) {
      avatar.src = currentUser.photoURL;
      avatar.hidden = false;
    } else {
      avatar.hidden = true;
    }
  }
  setSyncBusy(syncBusy);
}

async function runCloudSync(direction: 'both' | 'pull' | 'push' = 'both') {
  if (!authReady || !currentUser || syncBusy) return;
  setSyncBusy(true);
  setSyncStatus(
    direction === 'pull' ? 'Pulling from Firestore…' : direction === 'push' ? 'Pushing to Firestore…' : 'Syncing with Firestore…'
  );
  try {
    const report = await cloudSync.syncAll({
      user: currentUser,
      direction,
      localState: {
        settings: loadSettings(),
        library: loadLibrary(),
        frameworks: loadFrameworks(),
        history: loadHistory()
      },
      writeLocal: {
        saveSettings: async patch => saveLocalSettings(patch),
        saveLibrary: async items => saveLocalLibrary(items as SavedPromptItem[]),
        saveFrameworks: async items => saveLocalFrameworks(items as FrameworkItem[]),
        saveHistory: async items => saveLocalHistory(items as any[])
      }
    });
    const timeStr = new Date(report.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setSyncStatus(
      `Synced at ${timeStr} · ${report.counts.prompts} prompts, ${report.counts.frameworks} frameworks, ${report.counts.history} history entries.`
    );
    applyThemeId(loadSettings().theme);
    renderAllViews();
    toast('Cloud sync complete');
  } catch (error) {
    const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
    setSyncStatus(msg, true);
    toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
  }
}

async function handleSignIn() {
  if (!authReady || syncBusy) return;
  setSyncBusy(true);
  setSyncStatus('Opening Google sign-in…');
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
    setSyncStatus(msg, true);
    toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
  }
}

function setAuthMode(next: 'signin' | 'signup') {
  authMode = next;
  const signup = next === 'signup';
  $('sync-name-field').hidden = !signup;
  $('sync-password-hint').hidden = !signup;
  $<HTMLInputElement>('sync-password').autocomplete = signup ? 'new-password' : 'current-password';
  $('sync-submit-label').textContent = signup ? 'Create account' : 'Sign in';
  $('sync-mode-btn').textContent = signup ? 'I already have an account' : 'Create an account';
  $('sync-reset-btn').hidden = signup;
}

function reportAuthError(error: unknown) {
  const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
  setSyncStatus(msg, true);
  toast(msg, 'danger');
}

async function finishEmailAuth(user: any, message: string) {
  currentUser = user;
  $<HTMLInputElement>('sync-password').value = '';
  renderAuthUI();
  toast(message);
  if (isVerifiedUser(user)) {
    await cloudSync.ensureUserProfile(user);
    setSyncBusy(false);
    await runCloudSync('both');
  } else {
    setSyncStatus('Check your inbox to confirm your email address.');
  }
}

async function handleEmailSubmit(event: Event) {
  event.preventDefault();
  if (!authReady || syncBusy) return;
  const email = $<HTMLInputElement>('sync-email').value;
  const password = $<HTMLInputElement>('sync-password').value;
  setSyncBusy(true);
  setSyncStatus(authMode === 'signup' ? 'Creating your account…' : 'Signing in…');
  try {
    if (authMode === 'signup') {
      const cred = await cloudSync.signUpWithEmail(email, password, $<HTMLInputElement>('sync-name').value);
      await finishEmailAuth(cred.user, 'Account created. Check your inbox to confirm your email.');
    } else {
      const cred = await cloudSync.signInWithEmail(email, password);
      await finishEmailAuth(cred.user, 'Signed in');
    }
  } catch (error) {
    reportAuthError(error);
  } finally {
    setSyncBusy(false);
  }
}

async function handlePasswordReset() {
  if (!authReady || syncBusy) return;
  const email = $<HTMLInputElement>('sync-email').value.trim();
  if (!email) {
    setSyncStatus('Enter your email above, then choose "Forgot password?" again.', true);
    $('sync-email').focus();
    return;
  }
  setSyncBusy(true);
  try {
    await cloudSync.sendPasswordReset(email);
    // Same wording whether or not the account exists, so the form cannot be used to probe emails.
    setSyncStatus(`If an account exists for ${email}, a reset link is on its way.`);
    toast('Password reset email sent');
  } catch (error) {
    reportAuthError(error);
  } finally {
    setSyncBusy(false);
  }
}

async function handleVerifyCheck() {
  if (!authReady || syncBusy || !currentUser) return;
  setSyncBusy(true);
  try {
    if (await cloudSync.refreshEmailVerification()) {
      await finishEmailAuth(currentUser, 'Email confirmed');
    } else {
      setSyncStatus('Your email is not confirmed yet. Open the link in the email we sent, then try again.', true);
    }
  } catch (error) {
    reportAuthError(error);
  } finally {
    setSyncBusy(false);
  }
}

async function handleVerifyResend() {
  if (!authReady || syncBusy || !currentUser) return;
  setSyncBusy(true);
  try {
    await cloudSync.resendVerificationEmail();
    setSyncStatus(`Sent a new confirmation link to ${currentUser.email || 'your email'}.`);
    toast('Confirmation email sent');
  } catch (error) {
    reportAuthError(error);
  } finally {
    setSyncBusy(false);
  }
}

async function handleSignOut() {
  if (!authReady || syncBusy) return;
  setSyncBusy(true);
  try {
    await cloudSync.logOut();
    currentUser = null;
    setAuthMode('signin');
    renderAuthUI();
    setSyncStatus('Signed out. Local changes stay saved in this browser until you sign in again.');
    toast('Signed out', 'neutral');
  } catch (error) {
    const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
    setSyncStatus(msg, true);
    toast(msg, 'danger');
  } finally {
    setSyncBusy(false);
  }
}

/* ----------------------------------------------------------- Library UI */
function renderLibrary() {
  const entries = loadLibrary();
  const query = $<HTMLInputElement>('lib-search').value;
  const labels = collectLabels(entries);
  if (activeLabel && !labels.some(l => l.label.toLowerCase() === activeLabel.toLowerCase())) {
    activeLabel = '';
  }

  const labelContainer = $('lib-labels');
  labelContainer.innerHTML = '';
  if (labels.length) {
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'pc-label-chip';
    allChip.textContent = `All (${entries.length})`;
    allChip.setAttribute('aria-pressed', String(!activeLabel));
    allChip.addEventListener('click', () => {
      activeLabel = '';
      renderLibrary();
    });
    labelContainer.appendChild(allChip);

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

  const filtered = filterLibrary(entries, { query, label: activeLabel });
  $('lib-summary').textContent = entries.length
    ? `${entries.length} saved prompt${entries.length === 1 ? '' : 's'} · ${currentUser ? 'Synced with Firebase' : 'Saved locally in this browser'}`
    : 'No saved prompts yet. Add your first reusable prompt to start building your library.';

  const listEl = $('lib-list');
  listEl.innerHTML = '';

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'pc-library__empty';
    empty.innerHTML = entries.length
      ? '<strong>No matching prompts</strong>Try a different search term or clear the active label filter.'
      : '<strong>Your prompt library is empty</strong>Click “New prompt” above or save an output from the Quick optimizer.';
    listEl.appendChild(empty);
    updateNavCounts();
    return;
  }

  for (const item of filtered) {
    const card = document.createElement('article');
    card.className = 'pc-saved';
    const labelBadges = (item.labels || [])
      .map(l => `<span class="pc-badge pc-badge--mono">${escapeHtml(l)}</span>`)
      .join('');
    const updatedStr = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : '';

    const vars = extractVariables(item.text);
    const varBadge = vars.length
      ? `<span class="pc-var-tag" title="Template variables: ${escapeHtml(vars.map(v => `{{${v}}}`).join(', '))}">${vars.length} var${vars.length === 1 ? '' : 's'}</span>`
      : '';

    card.innerHTML = `
      <div class="pc-saved__head">
        <div>
          <h3 class="pc-saved__title">${escapeHtml(item.title)}</h3>
          <span class="pc-saved__meta">${escapeHtml(item.framework || 'custom')}${updatedStr ? ` · Updated ${escapeHtml(updatedStr)}` : ''} ${varBadge}</span>
        </div>
        <div class="pc-saved__actions">
          ${vars.length ? `<button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="fill">Fill</button>` : ''}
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
      <div class="pc-saved__labels">${labelBadges}</div>
      <p class="pc-saved__text">${escapeHtml(String(item.text ?? '').replace(/\n{2,}/g, '\n'))}</p>
    `;

    card.querySelector('[data-act="fill"]')?.addEventListener('click', () => openVarModal(item));
    card.querySelector('[data-act="copy"]')!.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.text);
        toast('Prompt copied to clipboard');
      } catch {
        toast('Could not access clipboard', 'neutral');
      }
    });
    card.querySelector('[data-act="edit"]')!.addEventListener('click', () => openPromptModal(item));
    card.querySelector('[data-act="delete"]')!.addEventListener('click', async () => {
      deleteLocalPrompt(item.id);
      renderLibrary();
      toast(`Deleted "${item.title}"`, 'neutral');
      if (canSync()) {
        try {
          await cloudSync.deleteCloudPrompt(item.id, currentUser);
        } catch (err) {
          toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
        }
      }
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

function openVarModal(item: SavedPromptItem) {
  const vars = extractVariables(item.text);
  if (!vars.length) return;
  activeFillTemplate = item;
  $('var-modal-title').textContent = `Fill · ${item.title}`;
  const container = $('var-fields');
  container.innerHTML = '';

  const updatePreview = () => {
    const values: Record<string, string> = {};
    container.querySelectorAll<HTMLInputElement>('input[data-var]').forEach(inp => {
      values[inp.dataset.var!] = inp.value;
    });
    $('var-preview').textContent = fillTemplate(item.text, values);
  };

  for (const name of vars) {
    const field = document.createElement('div');
    field.className = 'pc-field';
    const id = `var-inp-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    field.innerHTML = `
      <label class="pc-field__label" for="${id}">${escapeHtml(name)}</label>
      <input type="text" id="${id}" class="pc-input" data-var="${escapeHtml(name)}" placeholder="Value for {{${escapeHtml(name)}}}" autocomplete="off">
    `;
    field.querySelector('input')!.addEventListener('input', updatePreview);
    container.appendChild(field);
  }
  updatePreview();
  $('var-modal-backdrop').hidden = false;
  container.querySelector<HTMLInputElement>('input')?.focus();
}

function closeVarModal() {
  activeFillTemplate = null;
  $('var-modal-backdrop').hidden = true;
}

/* ---------------------------------------------------------- Optimizer UI */
function renderOptimizerSelectors() {
  const frameworks = loadFrameworks();
  const fwSelect = $<HTMLSelectElement>('opt-framework');
  const prevFw = fwSelect.value;
  fwSelect.innerHTML = [
    '<option value="auto">Auto (detect best)</option>',
    ...frameworks.map(fw => `<option value="${escapeHtml(fw.id)}">${escapeHtml(fw.name)}</option>`)
  ].join('');
  if (prevFw === 'auto' || frameworks.some(f => f.id === prevFw)) fwSelect.value = prevFw || 'auto';
  else fwSelect.value = 'auto';

  const modeSelect = $<HTMLSelectElement>('opt-mode');
  if (!modeSelect.options.length) {
    modeSelect.innerHTML = MODES.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');
  }
}

function updateLiveDraftFeedback() {
  const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
  const selectedFw = $<HTMLSelectElement>('opt-framework').value;
  const scoreEl = $('opt-draft-score');
  const fillEl = $('opt-draft-meter-fill');
  const tipsEl = $('opt-draft-tips');
  const warnEl = $('opt-secret-warning');

  if (!draft) {
    scoreEl.textContent = 'Score —';
    fillEl.style.width = '0%';
    delete fillEl.dataset.tier;
    tipsEl.innerHTML = '';
    warnEl.hidden = true;
    return;
  }

  const frameworks = loadFrameworks();
  const resolvedId = selectedFw === 'auto'
    ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
    : selectedFw;
  const signal = analyzePromptSignals(draft).signal;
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

  const tips = suggestImprovements(draft, { frameworkId: resolvedId });
  tipsEl.innerHTML = '';
  if (signal) {
    const sigTag = document.createElement('span');
    sigTag.className = 'pc-tip-note';
    sigTag.textContent = `Detected: ${signal}`;
    tipsEl.appendChild(sigTag);
  }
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

function renderOptimizationResult(draft: string, output: string, frameworkId: string) {
  lastOptimized = { original: draft, optimized: output, framework: frameworkId };
  $('opt-output').textContent = output;
  $<HTMLButtonElement>('opt-save-btn').disabled = false;
  $<HTMLButtonElement>('opt-copy-btn').disabled = false;
  const diffBtn = $<HTMLButtonElement>('opt-diff-toggle');
  diffBtn.hidden = false;

  const traitIds = contractTraitIds(frameworkId);
  const before = scorePrompt(draft, { traitIds }).score;
  const after = scorePrompt(output, { traitIds }).score;
  const tok = compareTokenCounts(draft, output);
  const parts = [frameworkId];
  if (before !== null && after !== null) parts.push(`Score ${before} → ${after}`);
  parts.push(`${tok.before} → ${tok.after} tok`);
  $('opt-result-meta').textContent = parts.join(' · ');

  const changes = summarizeChanges(draft, output, { frameworkId });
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

  renderDiffView();
}

function renderDiffView() {
  const diffEl = $('opt-diff-view');
  const outEl = $('opt-output');
  const btn = $<HTMLButtonElement>('opt-diff-toggle');
  btn.setAttribute('aria-pressed', String(diffVisible));
  if (!diffVisible || !lastOptimized) {
    diffEl.hidden = true;
    outEl.hidden = false;
    return;
  }
  const lines = computeLineDiff(lastOptimized.original, lastOptimized.optimized);
  diffEl.innerHTML = lines
    .map(l => {
      const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
      return `<div class="pc-diff-line" data-type="${l.type}">${escapeHtml(prefix + l.text)}</div>`;
    })
    .join('');
  diffEl.hidden = false;
  outEl.hidden = true;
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
      renderOptimizationResult(draft, v.text, v.framework);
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
      delBtn.addEventListener('click', async () => {
        try {
          deleteLocalFramework(fw.id);
          renderFrameworks();
          renderOptimizerSelectors();
          toast(`Deleted "${fw.name}"`, 'neutral');
          if (canSync()) {
            await cloudSync.deleteCloudFramework(fw.id, currentUser);
          }
        } catch (err) {
          toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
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
    card.querySelector('[data-act="delete"]')!.addEventListener('click', async () => {
      saveLocalHistory(loadHistory().filter(h => h.id !== item.id));
      renderHistory();
      toast('History entry removed', 'neutral');
      if (canSync()) {
        try {
          await cloudSync.deleteCloudHistoryEntry(item.id, currentUser);
        } catch (err) {
          toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
        }
      }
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

  for (const id of TABS) {
    $(`tab-${id}`).addEventListener('click', () => activateTab(id));
  }

  $('lib-search').addEventListener('input', () => renderLibrary());
  $('new-prompt-btn').addEventListener('click', () => openPromptModal(null));
  $('prompt-modal-close').addEventListener('click', closePromptModal);
  $('prompt-modal-cancel').addEventListener('click', closePromptModal);
  $('prompt-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('prompt-modal-backdrop')) closePromptModal();
  });

  $('prompt-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = $('prompt-form-error');
    const editId = $<HTMLInputElement>('prompt-edit-id').value;
    const title = $<HTMLInputElement>('prompt-title-input').value;
    const labels = $<HTMLInputElement>('prompt-labels-input').value;
    const text = $<HTMLTextAreaElement>('prompt-text-input').value;

    let saved: SavedPromptItem;
    try {
      saved = editId
        ? updateLocalPrompt(editId, { title, text, labels })
        : createLocalPrompt({ title, text, labels, framework: 'smart-expand', engine: 'offline' });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closePromptModal();
    renderLibrary();
    toast(editId ? 'Prompt updated' : 'Prompt saved');
    if (canSync()) {
      try {
        await cloudSync.upsertCloudPrompt(saved, currentUser);
      } catch (err) {
        toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
      }
    }
  });

  $('new-framework-btn').addEventListener('click', () => openFrameworkModal(null));
  $('fw-modal-close').addEventListener('click', closeFrameworkModal);
  $('fw-modal-cancel').addEventListener('click', closeFrameworkModal);
  $('fw-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('fw-modal-backdrop')) closeFrameworkModal();
  });

  $('fw-form').addEventListener('submit', async e => {
    e.preventDefault();
    const errEl = $('fw-form-error');
    const id = $<HTMLInputElement>('fw-edit-id').value;
    const name = $<HTMLInputElement>('fw-name-input').value;
    const tagline = $<HTMLInputElement>('fw-tagline-input').value;
    const systemPrompt = $<HTMLTextAreaElement>('fw-system-input').value;
    const template = $<HTMLTextAreaElement>('fw-template-input').value;

    let saved: FrameworkItem;
    try {
      saved = upsertLocalFramework({ id: id || undefined, name, tagline, systemPrompt, template });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closeFrameworkModal();
    renderFrameworks();
    renderOptimizerSelectors();
    toast(id ? 'Framework updated' : 'Framework created');
    if (canSync()) {
      try {
        await cloudSync.upsertCloudFramework(saved, currentUser);
      } catch (err) {
        toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
      }
    }
  });

  $('lib-export-btn').addEventListener('click', () => {
    try {
      const payload = {
        schemaVersion: 1,
        exportedAt: new Date().toISOString(),
        library: loadLibrary(),
        frameworks: loadFrameworks(),
        preferences: loadSettings()
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `promptoptimizer-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Exported library, frameworks & preferences');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Export failed', 'danger');
    }
  });

  $('var-modal-close').addEventListener('click', closeVarModal);
  $('var-modal-cancel').addEventListener('click', closeVarModal);
  $('var-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('var-modal-backdrop')) closeVarModal();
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

  const runOptimize = async (overrideDraft?: string) => {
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
      const output = generateOfflineOptimization(draft, frameworkId, frameworks, { modeId });
      currentVariants = [];
      $('opt-variants-box').hidden = true;
      renderOptimizationResult(draft, output, frameworkId);

      if (loadSettings().recordHistory !== false) {
        const entry = appendLocalHistory({
          original: draft,
          optimized: output,
          framework: frameworkId,
          engine: 'offline'
        });
        renderHistory();
        if (entry && canSync()) {
          try {
            await cloudSync.pushCloudHistoryEntry(entry, currentUser);
          } catch (err) {
            toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
          }
        }
      }
      toast(selectedFw === 'auto' ? `Auto-selected ${frameworkId}` : 'Prompt structured');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Optimization failed', 'danger');
    }
  };

  $('opt-draft').addEventListener('input', updateLiveDraftFeedback);
  $('opt-framework').addEventListener('change', updateLiveDraftFeedback);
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
    const ids = [primaryId, ...['smart-expand', 'chain-of-thought', 'concise', 'rtf'].filter(id => id !== primaryId && frameworks.some(f => f.id === id))].slice(0, 3);
    const built = ids.map(id => {
      const fw = frameworks.find(f => f.id === id);
      const text = generateOfflineOptimization(draft, id, frameworks, { modeId });
      return {
        label: fw?.name || id,
        framework: id,
        text,
        score: scorePrompt(text, { traitIds: contractTraitIds(id) }).score
      };
    });
    currentVariants = [built[0], ...rankVariants(built.slice(1))];
    activeVariantIndex = 0;
    renderVariantTabs(draft);
    renderOptimizationResult(draft, currentVariants[0].text, currentVariants[0].framework);
    toast(`Generated ${currentVariants.length} alternatives`);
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

  $('opt-diff-toggle').addEventListener('click', () => {
    diffVisible = !diffVisible;
    renderDiffView();
  });

  $('opt-save-btn').addEventListener('click', async () => {
    if (!lastOptimized) return;
    const saved = createLocalPrompt({
      text: lastOptimized.optimized,
      original: lastOptimized.original,
      framework: lastOptimized.framework,
      engine: 'offline',
      labels: [lastOptimized.framework]
    });
    renderLibrary();
    toast('Saved to prompt library');
    if (canSync()) {
      try {
        await cloudSync.upsertCloudPrompt(saved, currentUser);
      } catch (err) {
        toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
      }
    }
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

  $('clear-hist-btn').addEventListener('click', async () => {
    const current = loadHistory();
    if (!current.length) return;
    saveLocalHistory([]);
    renderHistory();
    toast('History cleared', 'neutral');
    if (canSync()) {
      for (const item of current) {
        try {
          await cloudSync.deleteCloudHistoryEntry(item.id, currentUser);
        } catch { /* best-effort cloud clear */ }
      }
    }
  });

  $('pref-save-btn').addEventListener('click', async () => {
    const updated = saveLocalSettings({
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
    renderPreferences();
    toast('Preferences saved');
    if (canSync()) {
      try {
        await cloudSync.pushPreferences(updated, currentUser);
        toast('Preferences synced to Firebase');
      } catch (err) {
        toast(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'danger');
      }
    }
  });

  // Header button takes the user to the sign-in form (email or Google).
  $('header-signin-btn').addEventListener('click', () => {
    $('sync-signed-out').scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('sync-email').focus({ preventScroll: true });
  });
  $('card-signin-btn').addEventListener('click', handleSignIn);
  $('sync-auth-form').addEventListener('submit', handleEmailSubmit);
  $('sync-mode-btn').addEventListener('click', () => {
    setAuthMode(authMode === 'signup' ? 'signin' : 'signup');
    $('sync-email').focus();
  });
  $('sync-reset-btn').addEventListener('click', handlePasswordReset);
  $('sync-verify-check-btn').addEventListener('click', handleVerifyCheck);
  $('sync-verify-resend-btn').addEventListener('click', handleVerifyResend);
  $('sync-verify-signout-btn').addEventListener('click', handleSignOut);
  setAuthMode('signin');
  $('header-sync-btn').addEventListener('click', () => runCloudSync('both'));
  $('card-sync-btn').addEventListener('click', () => runCloudSync('both'));
  $('card-pull-btn').addEventListener('click', () => runCloudSync('pull'));
  $('card-push-btn').addEventListener('click', () => runCloudSync('push'));
  $('card-signout-btn').addEventListener('click', handleSignOut);

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!$('prompt-modal-backdrop').hidden) closePromptModal();
      if (!$('fw-modal-backdrop').hidden) closeFrameworkModal();
      if (!$('var-modal-backdrop').hidden) closeVarModal();
    }
  });

  renderAllViews();
  setSyncStatus('Connecting to Firebase…');
  setSyncBusy(true);

  cloudSync.onConnectionStateChange?.(state => {
    if (!authReady || currentUser || syncBusy) return;
    if (state === 'offline') {
      setSyncStatus('Firebase appears offline. Local mode is active.', true);
    } else if (state === 'connected') {
      setSyncStatus('Firebase ready. Sign in with email or Google to sync across devices.');
    }
  });

  cloudSync.subscribeAuth(
    user => {
      authReady = true;
      currentUser = user;
      setSyncBusy(false);
      renderAuthUI();
      if (user && !isVerifiedUser(user)) {
        setSyncStatus('Confirm your email address to turn on cloud sync.');
      } else if (user) {
        setSyncStatus('Connected to Firebase. Ready to sync.');
      } else {
        const conn = cloudSync.getConnectionState();
        setSyncStatus(
          conn === 'offline'
            ? 'Firebase appears offline. Local mode is active.'
            : 'Firebase ready. Sign in with email or Google to sync across devices.',
          conn === 'offline'
        );
      }
    },
    err => {
      authReady = true;
      currentUser = null;
      setSyncBusy(false);
      renderAuthUI();
      setSyncStatus(formatFirebaseUserError(err, cloudSync.firebaseConfig), true);
    }
  );
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
