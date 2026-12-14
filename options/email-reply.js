import { mergeStyleTraits, checkEmail, styleFromEdit, createPartialReview, EMAIL_LIMITS, EMAIL_STYLE_KEY, normalizeEmailStyle } from '../shared/email-draft.js';
import { ENGINES, ENGINE_LABELS } from '../shared/engines.js';
import { getSettings } from '../shared/storage.js';
import { applyTheme, watchTheme } from '../shared/theme-picker.js';
import { hydrateIcons } from '../shared/icons.js';
import { createSendNotice } from '../shared/assist.js';
import { startRun, writeUserData } from '../shared/run-client.js';

import { requireProtectedStorageUI } from '../shared/storage-guard.js';

// Stop module evaluation before any private reads or provider controls are wired.
if (!(await requireProtectedStorageUI())) throw new Error('Protected storage unavailable.');

const byId = id => document.getElementById(id);
const style = byId('style-instructions');
const files = byId('sample-files');
const list = byId('sample-list');
const email = byId('incoming-email');
const notes = byId('reply-notes');
const result = byId('reply-result');
const engine = byId('reply-engine');
const draft = byId('draft-reply');
const cancel = byId('cancel-draft');
const copy = byId('copy-reply');
const styleStatus = byId('style-status');
const replyStatus = byId('reply-status');
byId('memory-email').onclick=async()=>{
  const text=[email.value,result.value].filter(Boolean).join('\n\n');
  const response=await chrome.runtime.sendMessage({type:'OPEN_MEMORY',input:{text,type:'Email',title:'Email excerpt'}});
  if (!response?.success) replyStatus.textContent='Could not open Memory.';
};
let samples = [];
let currentRun = null;
let tracking = false;
let savedStyle = '';

function status(element, message, isError = false) {
  element.textContent = message;
  element.dataset.error = String(isError);
  if (element === styleStatus && tracking) saveRecovery();
}

style.maxLength = EMAIL_LIMITS.instructions;
email.maxLength = EMAIL_LIMITS.email;
notes.maxLength = EMAIL_LIMITS.notes;
hydrateIcons(document);

const notice = createSendNotice({ labelForEngine: name => ENGINE_LABELS[name] });
byId('reply-approval').append(notice.element);

function renderSamples() {
  list.replaceChildren();
  for (const sample of samples) {
    const row = document.createElement('li');
    row.className = 'reply-sample-row';
    const use = document.createElement('input');
    use.type = 'checkbox';
    use.checked = sample.selected;
    use.addEventListener('change', () => {
      sample.selected = use.checked;
      status(styleStatus, 'Unsaved changes');
    });
    const label = document.createElement('label');
    label.append(use, sample.name);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'pc-btn pc-btn--ghost pc-btn--sm';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + sample.name);
    remove.addEventListener('click', () => {
      samples = samples.filter(item => item !== sample);
      renderSamples();
      files.focus();
      status(styleStatus, 'Unsaved changes');
    });
    row.append(label, remove);
    list.append(row);
  }
}

const saveStyle = byId('save-style');
const profileName = byId('profile-name');
let currentName = 'professional';
const profiles = new Map();
let generated = '', checkTimer;
for (const control of [style, files, saveStyle, draft]) control.disabled = true;
let styleLoaded = false;
try {
  const res = await chrome.runtime.sendMessage({ type: 'READ_EMAIL_STYLE' });
  if (!res?.success) throw new Error(res?.error || 'Unable to load profile.');
  style.value = res.data.instructions;
  samples = res.data.samples;
  renderSamples();
  const all = await chrome.storage.local.get(['active','professional','personal','technical'].map(k => EMAIL_STYLE_KEY+'.'+k));
  for (const option of profileName.options) profiles.set(option.value,normalizeEmailStyle(all[EMAIL_STYLE_KEY+'.'+option.value]));
  currentName = profiles.has(all[EMAIL_STYLE_KEY+'.active']) ? all[EMAIL_STYLE_KEY+'.active'] : 'professional';
  profileName.value = currentName;
  profiles.set(currentName, normalizeEmailStyle(res.data));
  savedStyle = styleSnapshot();
  // Delete only a verified equivalent legacy copy. A conflicting or unreadable
  // backup may contain user edits from a different installed version.
  try {
    const raw = localStorage.getItem(EMAIL_STYLE_KEY);
    if (raw !== null) {
      const legacy = JSON.parse(raw);
      if (JSON.stringify(normalizeEmailStyle(legacy)) === JSON.stringify(normalizeEmailStyle(res.data))) {
        localStorage.removeItem(EMAIL_STYLE_KEY);
      } else {
        status(styleStatus, 'Loaded the current saved style. A different older copy was retained.');
      }
    }
  } catch { status(styleStatus, 'Loaded the current saved style. An unreadable older copy was retained.'); }
  styleLoaded = true;
} catch {
  status(styleStatus, 'Could not load your saved writing style. Reload before editing or saving to avoid losing it.', true);
} finally {
  for (const control of [profileName, style, files, saveStyle, draft]) control.disabled = !styleLoaded;
}

style.addEventListener('input', () => status(styleStatus, 'Unsaved changes'));
files.addEventListener('change', async () => {
  const selected = [...files.files];
  files.value = '';
  if (!selected.length) return;
  files.disabled = true;
  draft.disabled = true;
  const issues = [];
  try {
    for (const file of selected) {
      if (samples.length >= EMAIL_LIMITS.samples) {
        issues.push('Only five samples can be added.');
        break;
      }
      try {
        if (!/\.(txt|md|markdown)$/i.test(file.name)) throw new Error('Choose a .txt or Markdown file.');
        if (file.size > EMAIL_LIMITS.sample * 4) throw new Error('Use a sample of up to 6,000 characters.');
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()).trim();
        if (!text || text.includes('\0')) throw new Error('Choose a readable text file with some content.');
        if (text.length > EMAIL_LIMITS.sample) throw new Error('Use a sample of up to 6,000 characters.');
        if (!samples.some(item => item.text === text)) {
          samples.push({ name: file.name, text, selected: true });
        }
      } catch (error) {
        issues.push(file.name + ' — ' + error.message);
      }
    }
    renderSamples();
    status(styleStatus, issues.join(' ') || 'Samples ready. Save writing style to keep them.', issues.length > 0);
  } finally {
    files.disabled = false;
    draft.disabled = false;
  }
});

saveStyle.addEventListener('click', async () => {
  if (!styleLoaded || saveStyle.disabled) return;
  saveStyle.disabled = true;
  try {
    const sent = styleSnapshot();
    profileName.disabled = true;
    await writeUserData('saveEmailStyle', { ...JSON.parse(sent), name:currentName });
    profiles.set(currentName, JSON.parse(sent));
    savedStyle = sent;
    if (styleSnapshot() !== sent) { status(styleStatus, 'Unsaved changes'); return; }
    status(styleStatus, 'Writing style saved on this browser. Gmail replies use it too.');
  } catch {
    status(styleStatus, 'Could not save your writing style. Free some browser storage and try again.', true);
  } finally {
    saveStyle.disabled = profileName.disabled = false;
  }
});

for (const item of ENGINES.filter(item => item.value !== 'offline')) {
  engine.add(new Option(item.fullLabel, item.value));
}
try {
  const settings = await getSettings();
  applyTheme(document.documentElement, settings.theme);
  if ([...engine.options].some(item => item.value === settings.preferredEngine)) engine.value = settings.preferredEngine;
} catch {
  status(replyStatus, 'Could not load engine preferences. You can still choose an engine here.', true);
}
watchTheme(theme => applyTheme(document.documentElement, theme));

// Browser-session only. Never auto-apply a recovered profile or send its text.
const recoveryPrefix = 'promptoptimizer.emailWorkspace.v1';
const workspaceTab = await chrome.tabs?.getCurrent?.();
let recoveryKey = recoveryPrefix + '.' + (workspaceTab?.id ?? 'standalone');
const drafts = byId('workspace-drafts');
let recoveries = {};
const recovery = byId('recovery');
const clearWork = byId('clear-work');
const hint = byId('recovery-status');
function styleSnapshot() { return JSON.stringify({ instructions:style.value.trim(), samples }); }
const undo = byId('undo-draft');
const compare = byId('compare-draft');
const comparison = byId('comparison');
const change = byId('change-request');
const summary = byId('summary-panel');
const summaryText = byId('thread-summary');
const summarize = byId('summarize-email');
const revise = byId('apply-change');
const editButtons = [...document.querySelectorAll('#edit-actions [data-edit]')];
const versions = [];
function hideComparison() {
  comparison.hidden = true;
  compare.setAttribute('aria-expanded','false');
  compare.textContent = 'Compare';
  byId('before-text').textContent = '';
}
function clearVersions() { versions.length = 0; hideComparison(); }
function clearSummary() { summary.hidden = true; summaryText.textContent = ''; }
function canEdit() { return !currentRun && styleLoaded && !stale && Boolean(result.value.trim()); }
let savedWork = null;
let operation = null;
let editVersion = 0;
let stale = false;
function saveRecovery() {
  if (!tracking || !styleLoaded) return;
  const dirty = styleSnapshot() !== savedStyle;
  const data = { name: currentName, time: Date.now(), email:email.value, notes:notes.value, draft:result.value, stale,
    profile:dirty ? JSON.parse(styleSnapshot()) : null };
  const hasWork = data.email || data.notes || data.draft || dirty;
  // Never replace an unreviewed backup when switching profiles or starting new work.
  if (savedWork && !hasWork) return;
  if (savedWork && recoveries[recoveryKey]) recoveryKey += '.' + crypto.randomUUID();
  const storage = chrome.storage.session;
  if (!storage) return;
  const update = hasWork ? storage.set({ [recoveryKey]:data }) : storage.remove(recoveryKey);
  update.catch(() => { hint.textContent = 'Session backup failed. Copy your work before closing.'; });
  recovery.hidden = true;
  savedWork = null;
}
if (styleLoaded) {
  try {
    recoveries = await chrome.storage.session.get(null);
    for (const key of Object.keys(recoveries).filter(k => k === recoveryPrefix || k.startsWith(recoveryPrefix + '.'))
      .sort((a,b) => Number(b === recoveryKey) - Number(a === recoveryKey) || recoveries[b].time - recoveries[a].time)) {
      const item = recoveries[key];
      const label = (key === recoveryKey ? 'This tab • ' : '') + (item.time ? new Date(item.time).toLocaleString() : 'Earlier work');
      drafts.add(new Option(label + ' • ' + (item.email || item.draft || item.notes || 'Style').slice(0, 36), key));
    }
    savedWork = recoveries[drafts.value];
    drafts.onchange = () => { savedWork = recoveries[drafts.value]; };
  } catch {}
  recovery.hidden = !savedWork;
  tracking = true;
}
byId('restore-work').onclick = () => {
  if (!savedWork || currentRun) return;
  if (drafts.value.startsWith(recoveryKey + '.')) recoveryKey = drafts.value;
  const restored = savedWork;
  savedWork = null;
  if (drafts.value !== recoveryKey && recoveries[recoveryKey]) recoveryKey += '.' + crypto.randomUUID();
  email.value = restored.email;
  notes.value = restored.notes;
  result.value = restored.draft;
  stale = Boolean(restored.stale);
  if (profiles.has(restored.name)) loadProfile(restored.name);
  if (restored.profile) {
    const data = normalizeEmailStyle(restored.profile);
    style.value = data.instructions;
    samples = data.samples;
    renderSamples();
    status(styleStatus, 'Restored unsaved changes. Save to apply them in Gmail.');
  }
  recovery.hidden = true;
  saveRecovery();
  updateDraft();
  status(replyStatus, stale ? 'Earlier draft. Review changes before copying.' : 'Session restored.');
};
byId('discard-work').onclick = () => {
  savedWork = null;
  recovery.hidden = true;
  chrome.storage.session.remove(drafts.value).catch(() => { hint.textContent = 'Could not remove the saved draft.'; });
};
window.addEventListener('beforeunload', event => {
  if (tracking && styleSnapshot() !== savedStyle) {
    event.preventDefault();
    event.returnValue = '';
  }
});
function secondary(label) {
  const control = document.createElement('button');
  control.type = 'button';
  control.className = 'pc-btn pc-btn--secondary pc-btn--sm';
  control.textContent = label;
  return control;
}
function loadProfile(name) {
  profileName.value = currentName = name;
  const data = normalizeEmailStyle(profiles.get(name));
  style.value = data.instructions;
  samples = data.samples;
  renderSamples();
  savedStyle = styleSnapshot();
  generated = '';
}
profileName.onchange = () => {
  if (styleSnapshot() !== savedStyle && !confirm('Discard unsaved style edits and switch profiles?')) {
    profileName.value = currentName;
    return;
  }
  invalidate();
  loadProfile(profileName.value);
  status(styleStatus, 'Profile loaded. Save to use it in Gmail.');
  updateDraft();
};
function traits() {
  return canEdit() ? styleFromEdit(generated,result.value).filter(t => !style.value.includes(t)) : [];
}
byId('learn-edit').onclick = event => {
  if (!event.isTrusted || !traits().length) return;
  const next = mergeStyleTraits(style.value,traits());
  if (next.length > style.maxLength) { status(styleStatus,'Shorten style instructions first.',true); return; }
  style.value = next;
  style.dispatchEvent(new Event('input'));
  style.focus();
  updateDraft();
};
function updateDraft() {
  clearTimeout(checkTimer);
  byId('draft-checks').hidden = byId('edit-traits').hidden = true;
  checkTimer = setTimeout(() => {
    if (!canEdit()) return;
    const checks = byId('draft-checks');
    const hints = checkEmail(email.value,result.value,notes.value);
    checks.textContent = 'Before sending';
    for (const hint of hints) {
      const row = document.createElement('div');
      row.textContent = '• ' + hint;
      checks.append(row);
    }
    checks.hidden = !hints.length;
    const changes = traits();
    byId('trait-list').textContent = 'From your edit · ' + changes.join(' ');
    byId('edit-traits').hidden = !changes.length;
  }, 240);
  copy.disabled = Boolean(currentRun) || stale || !result.value.trim();
  summarize.disabled = !styleLoaded || Boolean(currentRun) || !email.value.trim();
  for (const control of editButtons) control.disabled = !canEdit();
  revise.disabled = !canEdit() || !change.value.trim();
  change.disabled = Boolean(currentRun);
  undo.disabled = Boolean(currentRun) || !versions.length;
  compare.disabled = undo.disabled || !versions.at(-1);
  result.setAttribute('aria-invalid',String(stale));
}
function accept(response) {
  hideComparison();
  if (operation?.input.task === 'summary') {
    summaryText.textContent = response.draft;
    summary.hidden = false;
    summaryText.focus();
    status(replyStatus, response.truncated ? 'Summary incomplete.' : 'Summary ready. Draft unchanged.');
    return;
  }
  if (result.value.trim() && !stale) {
    versions.push(result.value);
    if (versions.length > 10) versions.shift();
  } else {
    clearVersions();
    if (!result.value.trim()) versions.push('');
  }
  if (operation?.input.change) change.value = '';
  generated = response.truncated ? '' : response.draft;
  result.value = response.draft;
  result.focus({ preventScroll:true });
  result.scrollIntoView({block:'nearest'});
  stale = false;
  updateDraft();
  saveRecovery();
  status(replyStatus, response.truncated ? 'Partial draft accepted. Review it carefully.' : 'Draft ready to review and edit.');
}
const review = createPartialReview({
  slot: byId('partial-review'), button:secondary,
  isCurrent: () => !currentRun && operation?.version === editVersion,
  use: accept, resume: value => run(operation.input, value), retry: () => run(operation.input),
  dismiss: () => status(replyStatus, 'Original draft kept.')
});
function invalidate() {
  editVersion++;
  currentRun?.cancel();
  review.clear();
  operation = null;
}
for (const field of [email, notes]) field.addEventListener('input', () => {
  invalidate();
  clearVersions();
  generated = '';
  if (field === email) clearSummary();
  stale = Boolean(result.value.trim());
  if (stale) status(replyStatus, 'Message changed. This is the earlier draft. Edit it or draft again.');
  updateDraft();
  saveRecovery();
});
result.addEventListener('input', () => {
  invalidate();
  stale = false;
  status(replyStatus, 'Edited draft');
  updateDraft();
  saveRecovery();
});
clearWork.onclick = () => {
  invalidate();
  generated = '';
  email.value = notes.value = result.value = change.value = '';
  clearVersions();
  clearSummary();
  stale = false;
  status(replyStatus, 'Email cleared.');
  updateDraft();
  saveRecovery();
  email.focus();
};
function setBusy(busy) {
  draft.disabled = busy;
  cancel.hidden = !busy;
  for (const field of [style, email, notes, result]) field.readOnly = busy;
  for (const control of [profileName, files, engine, clearWork, saveStyle, ...list.querySelectorAll('input, button')]) control.disabled = busy;
  updateDraft();
}
function emailInput() {
  return {
    action: 'draft-email', email:email.value, notes:notes.value, instructions:style.value,
    samples:samples.filter(item => item.selected).map(item => item.text), engine:engine.value
  };
}
byId('reply-form').addEventListener('submit', event => {
  event.preventDefault();
  run(emailInput());
});
async function run(input, partial = null) {
  if (currentRun || files.disabled || !styleLoaded) return;
  if (input.task !== 'summary') hideComparison();
  review.clear();
  const version = editVersion;
  operation = { input, version };
  status(replyStatus, 'Preparing…');
  try {
    currentRun = startRun({ ...input, partial:partial?.draft }, {
      onStart(name) { status(replyStatus, 'Drafting with ' + ENGINE_LABELS[name] + '…'); },
      async onApproval(details) {
        status(replyStatus, 'Waiting for your approval.');
        const approved = await notice.ask(details);
        if (approved) status(replyStatus, 'Drafting with ' + ENGINE_LABELS[details.engine] + '…');
        return approved && version === editVersion;
      }
    });
    setBusy(true);
    const response = await currentRun.promise;
    if (version !== editVersion) return;
    if (!response) { status(replyStatus, 'Cancelled. Original kept.'); return; }
    if (response.truncated && input.task !== 'summary') {
      review.show(response);
      status(replyStatus, 'Incomplete response. Original kept.');
    } else accept(response);
  } catch (error) {
    status(replyStatus, error.message + ' Try another engine or a shorter excerpt.', true);
  } finally {
    currentRun = null;
    notice.hide();
    setBusy(false);
  }
}
function rewrite(revision) {
  if (!canEdit()) return;
  const input = emailInput();
  delete input.notes;
  input.draft = result.value;
  input.task = revision === 'polish' ? 'polish' : 'revise';
  if (revision === 'custom') input.change = change.value.trim();
  else if (input.task === 'revise') input.revision = revision;
  run(input);
}
summarize.onclick = () => run({ action:'draft-email', task:'summary', email:email.value, engine:engine.value });
byId('close-summary').onclick = clearSummary;
for (const button of editButtons) button.onclick = () => rewrite(button.dataset.edit);
revise.onclick = () => rewrite('custom');
change.oninput = updateDraft;
change.onkeydown = event => {
  if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); revise.click(); }
};
compare.onclick = () => {
  if (!comparison.hidden) { hideComparison(); return; }
  byId('before-text').textContent = versions.at(-1);
  comparison.hidden = false;
  compare.textContent = 'Hide comparison';
  compare.setAttribute('aria-expanded','true');
  comparison.scrollIntoView({block:'nearest'});
};
undo.onclick = () => {
  if (currentRun || !versions.length) return;
  invalidate();
  hideComparison();
  generated = '';
  result.value = versions.pop();
  stale = false;
  updateDraft();
  saveRecovery();
  status(replyStatus, 'Earlier draft restored.');
};
for (const field of [engine, style, files, list, change]) {
  field.addEventListener('input', () => {
    if (!byId('partial-review').hidden) {
      invalidate();
      status(replyStatus, 'Inputs changed. Request a new version.');
    }
  });
}
updateDraft();
cancel.addEventListener('click', () => currentRun?.cancel());
copy.addEventListener('click', async () => {
  if (stale || currentRun || !result.value.trim()) return;
  try {
    await navigator.clipboard.writeText(result.value);
    status(replyStatus, 'Reply copied.');
  } catch {
    result.select();
    status(replyStatus, 'Use your keyboard’s copy shortcut to copy the selected draft.');
  }
});
