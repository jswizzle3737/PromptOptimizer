import { preferencesEditor } from './preferences-ui.js';
import { gatewayIssue, verifyRoute, safeModel, STATS, discoverModels, portableSettings } from '../shared/local-tools.js';
import { gatewayKey, detectSecrets } from '../shared/secrets.js';
import {
  getSettings, OPENROUTER_FREE_MODELS, OPENROUTER_MODEL_PRESETS, PROVIDER_DEFAULTS,
  PROVIDER_MODEL_PRESETS, clampMaxHistory,
  getHistory, getSites, SITES_KEY, isFreeOpenRouterModel
} from '../shared/storage.js';
import { verifyProvider } from '../shared/optimizer-engine.js';
import { engineOptions, DEFAULT_ENGINE, ENGINE_LABELS } from '../shared/engines.js';
import { writeUserData } from '../shared/run-client.js';
import { createAdvancedControls, diffLines } from '../shared/pco-controls.js';
import {
  LIBRARY_KEY, PRESETS_KEY, getLibrary, getPresets, getTombstones,
  collectLabels, filterLibrary, normalizeLabels, deriveTitle,
  validateBackupPayload, mergeImportedLibrary, mergeImportedPresets
} from '../shared/library.js';
import { parseTemplateVariables, fillTemplate } from '../shared/templates.js';
import { getFrameworks } from '../shared/frameworks.js';
import { getChains } from '../shared/chains.js';
import { createSelect, escapeHtml } from '../shared/select.js';
import { THEMES, createThemePicker, applyTheme, watchTheme, getTheme } from '../shared/theme-picker.js';
import { icon, hydrateIcons, ICON_NAMES, isEmoji, iconValue } from '../shared/icons.js';
import { initCloudSyncUI } from './cloud-sync-ui.js';
import { initChainsUI } from './chains-ui.js';

const CUSTOM_MODEL = '__custom__';
const DEFAULT_FALLBACK_MODEL = '__default__';
const HISTORY_KEY = 'promptcraft_history';
const FRAMEWORKS_KEY = 'promptcraft_frameworks';

import { requireProtectedStorageUI } from '../shared/storage-guard.js';

document.addEventListener('DOMContentLoaded', async () => {
  if (!(await requireProtectedStorageUI())) return;
  hydrateIcons(document);

  const $ = id => document.getElementById(id);

  const el = {
    themeSlot: $('theme-picker-slot'),
    engineSlot: $('preferred-engine-slot'),
    frameworkSlot: $('preferred-framework-slot'),
    fallback1EngineSlot: $('fallback-1-engine-slot'),
    fallback1PresetSlot: $('fallback-1-preset-slot'),
    fallback1Model: $('fallback-1-model'),
    fallback1Hint: $('fallback-1-hint'),
    fallback2EngineSlot: $('fallback-2-engine-slot'),
    fallback2PresetSlot: $('fallback-2-preset-slot'),
    fallback2Model: $('fallback-2-model'),
    fallback2Hint: $('fallback-2-hint'),
    allowCloudFallback: $('allow-cloud-fallback'),
    saveStatus: $('save-status'),
    saveStatusDot: $('save-status-dot'),
    saveStatusText: $('save-status-text'),
    orAllToggle: $('openrouter-all-models-toggle'),
    orModelFilter: $('openrouter-model-filter'),
    orModelSelectLabel: $('openrouter-model-select-label'),
    orModelSlot: $('openrouter-model-slot'),
    orModelInput: $('openrouter-model'),
    orApiKey: $('openrouter-api-key'),
    fetchModelsBtn: $('fetch-openrouter-free-models-btn'),
    localGatewayBaseUrl: $('freellmapi-base-url'),
    localGatewayApiKey: $('freellmapi-api-key'),
    localGatewayModelSlot: $('freellmapi-model-slot'),
    localGatewayModelInput: $('freellmapi-model'),
    fetchLocalModelsBtn: $('fetch-freellmapi-models-btn'),
    geminiApiKey: $('gemini-api-key'),
    geminiModelSlot: $('gemini-model-slot'),
    geminiModel: $('gemini-model'),
    openaiApiKey: $('openai-api-key'),
    openaiModelSlot: $('openai-model-slot'),
    openaiModel: $('openai-model'),
    anthropicApiKey: $('anthropic-api-key'),
    anthropicModelSlot: $('anthropic-model-slot'),
    anthropicModel: $('anthropic-model'),
    saveBtn: $('save-btn'),
    toast: $('toast'),
    frameworksList: $('frameworks-list'),
    exportFrameworksBtn: $('export-frameworks-btn'),
    importFrameworksBtn: $('import-frameworks-btn'),
    importFrameworksFile: $('import-frameworks-file'),
    addFrameworkBtn: $('add-framework-btn'),
    resetFrameworksBtn: $('reset-frameworks-btn'),
    modalBackdrop: $('framework-modal-backdrop'),
    modalTitle: $('modal-title'),
    modalCloseBtn: $('modal-close-btn'),
    cancelFrameworkBtn: $('cancel-framework-btn'),
    saveFrameworkBtn: $('save-framework-btn'),
    fwId: $('fw-id'),
    fwName: $('fw-name'),
    fwTagline: $('fw-tagline'),
    fwSystemPrompt: $('fw-system-prompt'),
    fwTemplate: $('fw-template'),
    maxHistory: $('max-history'),
    widgetToggle: $('enable-floating-widget'),
    quickRepairToggle: $('quick-repair-enabled'),
    customPrompt: $('custom-system-prompt'),
    exportLibraryBtn: $('export-library-btn'),
    importLibraryBtn: $('import-library-btn'),
    importLibraryFile: $('import-library-file'),
    historySummary: $('history-summary'),
    clearHistoryBtn: $('clear-history-options-btn'),
    historySearch: $('history-search'),
    historyList: $('history-options-list')
  };

  const settings = await getSettings();
  const preferences=preferencesEditor(settings,syncDirtyState);
  let preferenceSnapshot=preferences.snapshot();
  const extraControls = Object.fromEntries(Array.from(document.querySelectorAll(
    '#workflow-controls input, #reply-preferences input, #reply-preferences select, #reply-preferences textarea, #freellmapiTimeout, #variantCount, #includePageContext, #suggestedRepliesEnabled, #recordHistory'
  ), c => [c.id, c]));
  for (const [name,c] of Object.entries(extraControls)) {
    if (c.type==='checkbox') c.checked=settings[name];
    else c.value=settings[name];
    c.addEventListener('input',syncDirtyState);
  }
  const showUsage = stats => {
    $('usage-summary').textContent = stats?.count ?
      `${stats.count} responses · ${Math.round(stats.totalMs/stats.count)} ms average · ${stats.tokens} tokens reported by ${stats.reported} responses. Last response took ${stats.lastMs} ms. Includes connection tests.`
      : 'No responses recorded yet. Only timing and provider-reported token counts are counted.';
  };
  showUsage((await chrome.storage.local.get(STATS))[STATS]);
  let report;
  $('check-gateway').onclick = async () => {
    const run = $('check-gateway'), download = $('export-diagnostics'), status = $('gateway-status');
    run.disabled = download.disabled = true;
    status.textContent = 'Checking the local gateway…';
    const started = performance.now();
    report = { version:chrome.runtime.getManifest().version, checked:new Date().toISOString(), status:'unavailable' };
    try {
      const s = await getSettings();
      if (!s.freellmapiApiKey) { report.status = 'key missing'; return; }
      const ids = await discoverModels(s.freellmapiApiKey);
      report.status = 'connected';
      report.models = ids.length;
      const availability = id => !id || id==='auto' ? 'automatic' : ids.includes(id) ? 'available' : 'missing';
      report.primary = availability(s.freellmapiModel);
      if (s.routeModels) {
        report.fast = availability(s.fastModel);
        report.reasoning = availability(s.reasoningModel);
      }
    } catch (error) {
      report.status = /API key/.test(error.message) ? 'check key' :
        /model list/i.test(error.message) ? 'invalid model list' :
        error.name === 'TimeoutError' ? 'timed out' : 'connection failed';
    } finally {
      report.latencyMs = Math.round(performance.now()-started);
      status.textContent = [report.status, report.latencyMs+' ms',
        ...['models','primary','fast','reasoning'].filter(k=>k in report).map(k=>k+' '+report[k])].join(' · ');
      run.disabled = download.disabled = false;
    }
  };
  $('export-diagnostics').onclick = () => report && downloadJson('promptoptimizer-diagnostics.json',report);
  $('backup-settings').onclick = async () => downloadJson('promptoptimizer-preferences.json',
    {format:'promptoptimizer-preferences-1',settings:portableSettings(await getSettings())});
  $('restore-settings').onclick = () => $('preferences-file').click();
  $('preferences-file').onchange = async e => {
    const file=e.target.files[0]; e.target.value='';
    if(!file)return;
    try {
      if(isDirty) throw Error('Save your edits before restoring.');
      if(file.size>32768) throw Error('File is too large.');
      const backup=JSON.parse(await file.text());
      if(backup?.format!=='promptoptimizer-preferences-1'||!backup.settings) throw Error('Invalid preferences file.');
      const patch=portableSettings(backup.settings);
      if(!Object.keys(patch).length || Object.keys(patch).length!==Object.keys(backup.settings).length)
        throw Error('Unsupported settings in this file.');
      if(!confirm('Restore these preferences and reload Settings? '+Object.keys(patch).join(', ')))return;
      await writeUserData('saveSettings',patch);
      location.reload();
    }catch(error){toast(error.message,'danger');}
  };
  let theme = settings.theme || 'dark';
  let frameworkOptions = [];
  let savedSnapshot = null;
  let isDirty = false;

  /* ---------------------------------------------------------------- Toast */
  let toastTimer;
  let cloudSyncApi = null;
  let chainsApi = null;
  function toast(msg, tone = 'success', opts = null) {
    const toneIcon = { success: 'check', danger: 'alert', neutral: 'info' }[tone] || 'info';
    el.toast.innerHTML = `${icon(toneIcon, { size: 13 })}<span>${escapeHtml(msg)}</span>`;
    if (opts?.actionLabel && typeof opts.onAction === 'function') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-toast__action';
      btn.textContent = opts.actionLabel;
      btn.addEventListener('click', async () => {
        clearTimeout(toastTimer);
        el.toast.classList.remove('is-visible');
        try { await opts.onAction(); }
        catch (error) { toast(error.message, 'danger'); }
      });
      el.toast.appendChild(btn);
    }
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    const ms = opts?.actionLabel ? 6500 : 2600;
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), ms);
  }

  /* ----------------------------------------------------------- Dirty state */
  function getSettingControls() {
    return {
      preferredEngine: engineSelect,
      preferredFramework: frameworkSelect,
      ...advanced.selects,
      ...extraControls,
      fallback1Engine: fallback1.engineSelect,
      fallback1Model: el.fallback1Model,
      fallback2Engine: fallback2.engineSelect,
      fallback2Model: el.fallback2Model,
      allowCloudFallback: el.allowCloudFallback,
      geminiApiKey: el.geminiApiKey,
      geminiModel: el.geminiModel,
      openaiApiKey: el.openaiApiKey,
      openaiModel: el.openaiModel,
      anthropicApiKey: el.anthropicApiKey,
      anthropicModel: el.anthropicModel,
      openrouterApiKey: el.orApiKey,
      openrouterModel: el.orModelInput,
      freellmapiBaseUrl: el.localGatewayBaseUrl,
      freellmapiApiKey: el.localGatewayApiKey,
      freellmapiModel: el.localGatewayModelInput,
      customSystemPrompt: el.customPrompt,
      enableFloatingWidget: el.widgetToggle,
      quickRepairEnabled: el.quickRepairToggle,
      maxHistoryItems: el.maxHistory
    };
  }

  function getFormState() {
    return Object.fromEntries(Object.entries(getSettingControls()).map(([key, control]) => {
      if (['variantCount','replyTimeout','freellmapiTimeout'].includes(key)) return [key, Number(control.value)];
      if (key==='freellmapiApiKey') return [key,gatewayKey(control.value)];
      if (control.getValue) return [key, control.getValue()];
      if (control.type === 'checkbox') return [key, control.checked];
      return [key, control.value.trim()];
    }));
  }

  function syncDirtyState() {
    if (savedSnapshot === null) return;
    isDirty = preferenceSnapshot!==preferences.snapshot() || Object.entries(getFormState()).some(([key, value]) => savedSnapshot[key] !== value);
    $('discard-edits').hidden = !isDirty;
    $('widget-note').hidden = el.widgetToggle.checked ||
      !el.quickRepairToggle.checked;
    const engine = engineSelect.getValue();
    const hasKey = $(engine + '-api-key')?.value.trim();
    $('provider-summary').textContent = engine === 'offline' ? 'Offline · No key required' :
      (ENGINE_LABELS[engine] || engine) + (hasKey ? ' · Key entered' : ' · Key needed');
    const count = ['repliesChatGPT','repliesGemini','repliesClaude'].filter(key => extraControls[key].checked).length;
    $('replies-summary').textContent = !extraControls.suggestedRepliesEnabled.checked ? 'Off' :
      !count ? 'No sites selected' :
      extraControls.replyTone.value + ' · ' + count + (count === 1 ? ' site' : ' sites');
    el.saveStatus.classList.toggle('is-dirty', isDirty);
    el.saveStatusDot.classList.toggle('pc-status-dot--warning', isDirty);
    el.saveStatusDot.classList.toggle('pc-status-dot--success', !isDirty);
    el.saveStatusText.textContent = isDirty ? 'Unsaved changes' : 'Saved locally';
  }

  function markClean() {
    savedSnapshot = getFormState();
    syncDirtyState();
  }

  window.addEventListener('beforeunload', e => {
    if (!isDirty) return;
    e.preventDefault();
    e.returnValue = '';
  });

  /* -------------------------------------------------------------- Theming */
  applyTheme(document.documentElement, theme);

  const themePicker = createThemePicker({
    value: theme,
    placement: 'down',
    onChange: async id => {
      const previous = theme;
      renderTheme(id);
      try {
        await writeUserData('saveSettings', { theme: id });
        if (theme === id) toast(`${getTheme(id).name} applied`);
      } catch (err) {
        if (theme === id) renderTheme(previous);
        toast('Could not save design. ' + err.message, 'danger');
      }
    }
  });
  el.themeSlot.appendChild(themePicker.element);

  const gallery = $('theme-gallery');
  for (const design of THEMES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.theme = design.id;
    button.title = design.desc;
    button.setAttribute('aria-label', design.name + ', ' + design.mode);
    button.innerHTML = `<span class="design-art" aria-hidden="true"></span><span>${escapeHtml(design.name)}</span>${icon('check', { size: 14 })}`;
    button.onclick = () => themePicker.setValue(design.id);
    gallery.append(button);
  }
  function renderTheme(id) {
    theme = id;
    applyTheme(document.documentElement, id);
    themePicker.setValue(id, { silent: true });
    for (const button of gallery.children) button.setAttribute('aria-pressed', String(button.dataset.theme === id));
  }
  renderTheme(theme);
  watchTheme(renderTheme);

  /* ------------------------------------------------------------- Controls */
  const MODEL_FIELDS = {
    gemini: el.geminiModel,
    openai: el.openaiModel,
    anthropic: el.anthropicModel,
    openrouter: el.orModelInput,
    freellmapi: el.localGatewayModelInput
  };
  const API_KEY_FIELDS = {
    gemini: el.geminiApiKey,
    openai: el.openaiApiKey,
    anthropic: el.anthropicApiKey,
    openrouter: el.orApiKey,
    freellmapi: el.localGatewayApiKey
  };

  let orRawCatalog = null;
  let orShowAll = false;
  let orFilterQuery = '';
  let orModels = OPENROUTER_MODEL_PRESETS.filter(m => m.id === settings.openrouterModel || m.id === 'openrouter/free');
  let localGatewayModels = PROVIDER_MODEL_PRESETS.freellmapi.slice();

  function refreshFallbackSlots() {
    fallback1.syncControls();
    fallback2.syncControls();
    updateFallbackHints();
  }

  const engineSelect = createSelect({
    options: engineOptions({ full: true }),
    value: settings.preferredEngine || DEFAULT_ENGINE,
    label: 'Default engine',
    onChange: () => {
      updateFallbackHints();
      syncDirtyState();
    }
  });
  el.engineSlot.appendChild(engineSelect.element);

  const frameworkSelect = createSelect({
    options: [],
    value: settings.preferredFramework || 'smart-expand',
    label: 'Default framework',
    onChange: () => syncDirtyState()
  });
  el.frameworkSlot.appendChild(frameworkSelect.element);
  const advancedSlot = $('advanced-controls');
  const advanced = createAdvancedControls({ container: advancedSlot, value: settings, onChange: () => syncDirtyState() });

  /* An optimizer type's icon: one picker in which an emoji and a stroke icon
     are the same kind of choice. Picking either one sets the icon. */
  const EMOJI_SUGGESTIONS = ['🚀', '🧠', '✍️', '💡', '🎯', '🔍', '📊', '🧪', '⚖️', '💬', '🛠️', '📚', '🎨', '⚡',
    '📝', '🤖', '📈', '🧭', '🔧', '💼', '🗂️', '🧩', '🌐', '❤️'];
  const fwIconTrigger = $('fw-icon-trigger');
  const fwIconGlyph = $('fw-icon-glyph');
  const fwIconPanel = $('fw-icon-panel');
  const fwEmoji = $('fw-emoji');
  let iconChoice = 'wand';

  function choiceButton(value, label) {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'pc-icon-choice';
    choice.dataset.value = value;
    choice.title = label;
    choice.setAttribute('aria-label', label);
    choice.setAttribute('aria-pressed', 'false');
    choice.innerHTML = icon(value, { size: 18 });
    choice.addEventListener('click', () => { setIcon(value); showIconPanel(false); });
    return choice;
  }
  $('fw-emoji-grid').append(...EMOJI_SUGGESTIONS.map(value => choiceButton(value, value)));
  $('fw-icon-grid').append(...ICON_NAMES.map(name => choiceButton(name, name)));
  const iconChoices = [...fwIconPanel.querySelectorAll('.pc-icon-choice')];

  function setIcon(value) {
    iconChoice = iconValue(value);
    fwIconGlyph.innerHTML = icon(iconChoice, { size: 18 });
    fwIconTrigger.setAttribute('aria-label', `Icon: ${iconChoice}`);
    for (const choice of iconChoices) choice.setAttribute('aria-pressed', String(choice.dataset.value === iconChoice));
    // The custom box shows an emoji that is not among the suggestions.
    const custom = isEmoji(iconChoice) && !EMOJI_SUGGESTIONS.includes(iconChoice);
    fwEmoji.value = custom ? iconChoice : '';
    fwEmoji.removeAttribute('aria-invalid');
  }

  function showIconPanel(open) {
    fwIconPanel.hidden = !open;
    fwIconTrigger.setAttribute('aria-expanded', String(open));
    if (open) (iconChoices.find(c => c.dataset.value === iconChoice) || fwEmoji).focus();
    else fwIconTrigger.focus();
  }

  fwIconTrigger.addEventListener('click', () => showIconPanel(fwIconPanel.hidden));
  // Escape closes the picker, not the whole dialog.
  fwIconPanel.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    showIconPanel(false);
  });

  fwEmoji.addEventListener('input', () => {
    const value = fwEmoji.value.trim();
    if (!value) { fwEmoji.removeAttribute('aria-invalid'); return; }
    if (!isEmoji(value)) { fwEmoji.setAttribute('aria-invalid', 'true'); return; }
    iconChoice = value;
    fwIconGlyph.innerHTML = icon(value, { size: 18 });
    fwIconTrigger.setAttribute('aria-label', `Icon: ${value}`);
    for (const choice of iconChoices) choice.setAttribute('aria-pressed', String(choice.dataset.value === value));
    fwEmoji.removeAttribute('aria-invalid');
  });
  fwEmoji.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); if (!fwEmoji.hasAttribute('aria-invalid')) showIconPanel(false); }
  });

  /* ---------------------------------------------- Ordered fallback models */
  function fallbackEngineOptions() {
    return [
      { value: '', label: 'None (automatic fallback)', desc: 'Use remaining keyed providers automatically', icon: 'wand' },
      ...engineOptions({ full: true }).map(opt =>
        opt.value === 'offline'
          ? { ...opt, label: 'Offline (stop here)', desc: 'Degrade to offline template without trying later providers' }
          : opt
      )
    ];
  }

  function providerDefaultModel(eng) {
    return MODEL_FIELDS[eng]?.value.trim() || PROVIDER_DEFAULTS[eng]?.model || '';
  }

  function fallbackPresetModelsFor(eng) {
    if (eng === 'openrouter') {
      if (orRawCatalog) {
        const pool = orShowAll ? orRawCatalog : orRawCatalog.filter(isOpenRouterFree);
        return pool.slice(0, 120);
      }
      return orShowAll ? OPENROUTER_MODEL_PRESETS : OPENROUTER_FREE_MODELS;
    }
    if (eng === 'freellmapi') return localGatewayModels;
    return PROVIDER_MODEL_PRESETS[eng] || [];
  }

  function buildFallbackPresetOptions(eng, models) {
    const iconName = eng === 'freellmapi' || eng === 'openrouter' ? 'branch' : 'cloud';
    const configuredDefault = providerDefaultModel(eng);
    return [
      {
        value: DEFAULT_FALLBACK_MODEL,
        label: 'Default (provider setting)',
        desc: configuredDefault ? `Currently ${configuredDefault}` : 'Uses provider default',
        icon: iconName
      },
      ...models.map(m => ({ value: m.id, label: m.name || m.id, desc: m.id, icon: iconName })),
      { value: CUSTOM_MODEL, label: 'Custom model ID…', desc: 'Type your own on the right', icon: 'edit' }
    ];
  }

  function createFallbackBinding({ index, engineSlot, presetSlot, modelInput }) {
    const engineSelectSlot = createSelect({
      options: fallbackEngineOptions(),
      value: '',
      label: `Fallback ${index} engine`,
      placement: 'down',
      onChange: () => {
        modelInput.value = '';
        syncControls();
        updateFallbackHints();
        syncDirtyState();
      }
    });
    engineSlot.appendChild(engineSelectSlot.element);

    const presetSelect = createSelect({
      options: [
        { value: DEFAULT_FALLBACK_MODEL, label: 'No model selection', desc: 'Pick an engine to choose a model', icon: 'wand' }
      ],
      value: DEFAULT_FALLBACK_MODEL,
      label: `Fallback ${index} model preset`,
      placement: 'down',
      onChange: v => {
        if (v === DEFAULT_FALLBACK_MODEL) {
          modelInput.value = '';
        } else if (v === CUSTOM_MODEL) {
          modelInput.focus();
          modelInput.select();
        } else {
          modelInput.value = v;
        }
        updateFallbackHints();
        syncDirtyState();
      }
    });
    presetSlot.appendChild(presetSelect.element);

    function syncPresetFromInput() {
      const eng = engineSelectSlot.getValue();
      if (!eng || eng === 'offline') return;
      const typed = modelInput.value.trim();
      if (!typed) {
        if (presetSelect.getValue() !== DEFAULT_FALLBACK_MODEL) {
          presetSelect.setValue(DEFAULT_FALLBACK_MODEL, { silent: true });
        }
        return;
      }
      const models = fallbackPresetModelsFor(eng);
      const want = models.some(m => m.id === typed) ? typed : CUSTOM_MODEL;
      if (presetSelect.getValue() !== want) presetSelect.setValue(want, { silent: true });
    }

    function syncControls() {
      const eng = engineSelectSlot.getValue();
      const hasModel = Boolean(eng && eng !== 'offline');
      const trigger = presetSelect.element.querySelector('.pc-select__trigger');

      if (!hasModel) {
        if (modelInput.value !== '') modelInput.value = '';
        modelInput.placeholder = 'No model needed';
        modelInput.disabled = true;
        presetSelect.setOptions([
          {
            value: DEFAULT_FALLBACK_MODEL,
            label: 'No model selection',
            desc: 'Not used for this option',
            icon: eng === 'offline' ? 'shield' : 'wand'
          }
        ]);
        presetSelect.setValue(DEFAULT_FALLBACK_MODEL, { silent: true });
        if (trigger) trigger.disabled = true;
        return;
      }

      const defaultModel = providerDefaultModel(eng);
      modelInput.disabled = false;
      modelInput.placeholder = defaultModel ? `Default (${defaultModel})` : 'Provider default';
      if (trigger) trigger.disabled = false;

      presetSelect.setOptions(buildFallbackPresetOptions(eng, fallbackPresetModelsFor(eng)));
      syncPresetFromInput();
    }

    modelInput.addEventListener('input', () => {
      syncPresetFromInput();
      updateFallbackHints();
      syncDirtyState();
    });

    return { engineSelect: engineSelectSlot, presetSelect, syncControls };
  }

  function updateFallbackHints() {
    const primary = engineSelect.getValue();
    const allowCloud = el.allowCloudFallback.checked;
    const fb1Eng = fallback1.engineSelect.getValue();
    const fb1Raw = el.fallback1Model.value.trim();

    for (const idx of [1, 2]) {
      const slot = idx === 1 ? fallback1 : fallback2;
      const input = idx === 1 ? el.fallback1Model : el.fallback2Model;
      const hintEl = idx === 1 ? el.fallback1Hint : el.fallback2Hint;
      const eng = slot.engineSelect.getValue();
      const rawModel = input.value.trim();

      if (idx === 2 && fb1Eng === 'offline') {
        hintEl.textContent = 'Skipped because Fallback 1 stops at the offline template.';
        continue;
      }
      if (!eng) {
        hintEl.textContent = 'Empty slot. Choose a provider or use the offline template.';
        continue;
      }
      if (eng === 'offline') {
        hintEl.textContent = 'Stops the fallback chain here and returns the offline template immediately.';
        continue;
      }
      if (!allowCloud) {
        hintEl.textContent = 'Skipped while cloud fallback is off.';
        continue;
      }
      const effModel = rawModel || providerDefaultModel(eng);
      if (eng === 'freellmapi' && !gatewayKey(el.localGatewayApiKey.value)) {
        const model = safeModel(effModel) ? ' (' + effModel + ')' : '';
        hintEl.textContent = 'FreeLLMAPI' + model + ' will be skipped until you save a unified key.';
        continue;
      }
      if (API_KEY_FIELDS[eng] && !API_KEY_FIELDS[eng].value.trim()) {
        hintEl.textContent = `No ${ENGINE_LABELS[eng] || eng} API key entered below yet — skipped until a key is saved.`;
        continue;
      }

      const effPrimaryModel = providerDefaultModel(primary);
      if (eng === primary && effModel === effPrimaryModel) {
        hintEl.textContent = `Matches Default engine (${ENGINE_LABELS[eng] || eng} · ${effModel}) — enter a different Model ID override to retry another model on this provider.`;
        continue;
      }
      if (idx === 2 && fb1Eng && fb1Eng !== 'offline') {
        const effFb1Model = fb1Raw || providerDefaultModel(fb1Eng);
        if (eng === fb1Eng && effModel === effFb1Model) {
          hintEl.textContent = `Matches Fallback 1 (${ENGINE_LABELS[fb1Eng] || fb1Eng} · ${effFb1Model}) and will be skipped as a duplicate.`;
          continue;
        }
      }
      if (eng === 'freellmapi') {
        hintEl.textContent = `Routes via FreeLLMAPI (${effModel}) after you approve the destination.`;
        continue;
      }
      hintEl.textContent = `Runs ${ENGINE_LABELS[eng] || eng} (${effModel}) after you approve the destination.`;
    }
  }

  const fallback1 = createFallbackBinding({
    index: 1,
    engineSlot: el.fallback1EngineSlot,
    presetSlot: el.fallback1PresetSlot,
    modelInput: el.fallback1Model
  });

  const fallback2 = createFallbackBinding({
    index: 2,
    engineSlot: el.fallback2EngineSlot,
    presetSlot: el.fallback2PresetSlot,
    modelInput: el.fallback2Model
  });

  /* ------------------------------------------------ Provider model presets */
  function createPresetBinding({ presets, input, slot, label, iconName = 'cloud', placement = 'up' }) {
    let list = presets.slice();

    function buildOptions(models) {
      return models
        .map(m => ({ value: m.id, label: m.name || m.id, desc: m.id, icon: iconName }))
        .concat([{ value: CUSTOM_MODEL, label: 'Custom model ID…', desc: 'Type your own below', icon: 'edit' }]);
    }

    const select = createSelect({
      options: buildOptions(list),
      value: CUSTOM_MODEL,
      label,
      placement,
      onChange: v => {
        if (v === CUSTOM_MODEL) {
          input.focus();
          input.select();
        } else {
          input.value = v;
          input.dispatchEvent(new Event('input',{bubbles:true}));
          refreshFallbackSlots();
          syncDirtyState();
        }
      }
    });
    slot.appendChild(select.element);

    function syncFromInput() {
      const val = input.value.trim();
      const want = list.some(m => m.id === val) ? val : CUSTOM_MODEL;
      if (select.getValue() !== want) select.setValue(want, { silent: true });
    }

    input.addEventListener('input', syncFromInput);

    return {
      select,
      syncFromInput,
      setModels(nextModels) {
        list = nextModels.slice();
        select.setOptions(buildOptions(list));
        syncFromInput();
      }
    };
  }

  const localGatewayPreset = createPresetBinding({
    presets: PROVIDER_MODEL_PRESETS.freellmapi,
    input: el.localGatewayModelInput,
    slot: el.localGatewayModelSlot,
    label: 'FreeLLMAPI preset',
    iconName: 'branch'
  });

  const geminiPreset = createPresetBinding({
    presets: PROVIDER_MODEL_PRESETS.gemini,
    input: el.geminiModel,
    slot: el.geminiModelSlot,
    label: 'Gemini preset'
  });

  const openaiPreset = createPresetBinding({
    presets: PROVIDER_MODEL_PRESETS.openai,
    input: el.openaiModel,
    slot: el.openaiModelSlot,
    label: 'OpenAI preset'
  });

  const anthropicPreset = createPresetBinding({
    presets: PROVIDER_MODEL_PRESETS.anthropic,
    input: el.anthropicModel,
    slot: el.anthropicModelSlot,
    label: 'Anthropic preset'
  });

  /* --------------------------------------------------- OpenRouter catalog */
  function isOpenRouterFree(m) {
    return m.id === 'openrouter/free'
      || m.id.endsWith(':free')
      || (m.pricing && m.pricing.prompt === '0' && m.pricing.completion === '0');
  }

  function filteredOpenRouterModels() {
    const base = orRawCatalog || OPENROUTER_MODEL_PRESETS;
    const pool = orShowAll ? base : base.filter(m => isOpenRouterFree(m) || m.id === el.orModelInput.value.trim());
    const q = orFilterQuery.trim().toLowerCase();
    const matched = q
      ? pool.filter(m => m.id.toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q))
      : pool;
    return matched.slice(0, 120);
  }

  function buildOrOptions(models) {
    return models
      .map(m => ({ value: m.id, label: m.name || m.id, desc: m.id, icon: 'cloud' }))
      .concat([{ value: CUSTOM_MODEL, label: 'Custom model ID…', desc: 'Type your own below', icon: 'edit' }]);
  }

  const orModelSelect = createSelect({
    options: buildOrOptions(orModels),
    value: settings.openrouterModel || PROVIDER_DEFAULTS.openrouter.model,
    label: 'OpenRouter model',
    placement: 'up',
    onChange: v => {
      if (v === CUSTOM_MODEL) {
        el.orModelInput.focus();
        el.orModelInput.select();
      } else {
        el.orModelInput.value = v;
        refreshFallbackSlots();
        syncDirtyState();
      }
    }
  });
  el.orModelSlot.appendChild(orModelSelect.element);

  function refreshOpenRouterOptions() {
    orModels = filteredOpenRouterModels();
    orModelSelect.setOptions(buildOrOptions(orModels));
    const current = el.orModelInput.value.trim();
    const want = orModels.some(m => m.id === current) ? current : CUSTOM_MODEL;
    if (orModelSelect.getValue() !== want) orModelSelect.setValue(want, { silent: true });
  }

  async function fetchOpenRouterCatalog() {
    const btn = el.fetchModelsBtn;
    btn.disabled = true;
    btn.innerHTML = `<span class="pc-spinner"></span> Fetching…`;
    try {
      const key = el.orApiKey.value.trim();
      const headers = key ? { Authorization: `Bearer ${key}` } : {};
      const res = await fetch('https://openrouter.ai/api/v1/models', { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const all = (data.data || []).map(m => ({ id: m.id, name: m.name || m.id, pricing: m.pricing }));
      if (!all.length) throw new Error('No models returned');

      orRawCatalog = all;
      refreshOpenRouterOptions();
      refreshFallbackSlots();
      const freeCount = all.filter(isOpenRouterFree).length;
      toast(orShowAll ? `Loaded ${all.length} models` : `Loaded ${freeCount} free models`);
    } catch (err) {
      toast(`Fetch failed: ${err.message}`, 'danger');
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('refresh', { size: 12 })} Fetch live models`;
    }
  }

  el.orModelSelectLabel.textContent = orShowAll ? 'Catalog model' : 'Free / selected model';
  el.orModelInput.addEventListener('input', () => {
    const match = orModels.some(m => m.id === el.orModelInput.value.trim());
    const want = match ? el.orModelInput.value.trim() : CUSTOM_MODEL;
    if (orModelSelect.getValue() !== want) orModelSelect.setValue(want, { silent: true });
  });

  el.orAllToggle.addEventListener('change', async () => {
    orShowAll = el.orAllToggle.checked;
    el.orModelSelectLabel.textContent = orShowAll ? 'Catalog model' : 'Free / selected model';
    if (orShowAll && orRawCatalog === null) {
      await fetchOpenRouterCatalog();
    } else {
      refreshOpenRouterOptions();
      refreshFallbackSlots();
    }
  });

  el.orModelFilter.addEventListener('input', () => {
    orFilterQuery = el.orModelFilter.value;
    refreshOpenRouterOptions();
  });

  el.fetchModelsBtn.addEventListener('click', fetchOpenRouterCatalog);

  /* --------------------------------------------------- FreeLLMAPI helpers */

  el.fetchLocalModelsBtn.addEventListener('click', async () => {
    const btn = el.fetchLocalModelsBtn;
    const key = gatewayKey(el.localGatewayApiKey.value);
    try {
      const baseUrl = PROVIDER_DEFAULTS.freellmapi.baseUrl;
      el.localGatewayBaseUrl.value = baseUrl;
      btn.disabled = gatewayTest.disabled = true;
      btn.innerHTML = `<span class="pc-spinner"></span> Fetching…`;

      if (!key) throw new Error('Enter your FreeLLMAPI key first.');
      const ids = await discoverModels(key);
      if (key !== gatewayKey(el.localGatewayApiKey.value)) return;
      gatewayMessage(ids.length + (ids.length===1 ? ' model' : ' models') + ' listed. Test the selected model to verify generation.');
      const discovered = ids.filter(id=>id!=='auto').map(id=>({id,name:id}));
      if (!discovered.length) {
        localGatewayModels = PROVIDER_MODEL_PRESETS.freellmapi.slice();
        localGatewayPreset.setModels(localGatewayModels);
        toast('No additional models found. Enter a model ID manually.', 'neutral');
      } else {
        localGatewayModels = [...PROVIDER_MODEL_PRESETS.freellmapi, ...discovered];
        localGatewayPreset.setModels(localGatewayModels);
        toast(`Loaded ${discovered.length} FreeLLMAPI model${discovered.length === 1 ? '' : 's'}`);
      }
      refreshFallbackSlots();
      syncDirtyState();
    } catch (err) {
      if (key === gatewayKey(el.localGatewayApiKey.value)) gatewayMessage(gatewayIssue(err), 'error');
    } finally {
      btn.disabled = gatewayTest.disabled = false;
      btn.innerHTML = `${icon('refresh', { size: 12 })} Fetch models`;
    }
  });

  /* ------------------------------------------------------------ Populate */
  const preferredEngine = settings.preferredEngine || DEFAULT_ENGINE;
  engineSelect.setValue(preferredEngine, { silent: true });
  el.allowCloudFallback.checked = settings.allowCloudFallback !== false;

  for (const [provider, input] of Object.entries(MODEL_FIELDS)) {
    input.placeholder = PROVIDER_DEFAULTS[provider].model;
    input.value = settings[`${provider}Model`] || PROVIDER_DEFAULTS[provider].model;
  }

  el.geminiApiKey.value = settings.geminiApiKey || '';
  el.openaiApiKey.value = settings.openaiApiKey || '';
  el.anthropicApiKey.value = settings.anthropicApiKey || '';
  el.orApiKey.value = settings.openrouterApiKey || '';

  el.localGatewayBaseUrl.placeholder = PROVIDER_DEFAULTS.freellmapi.baseUrl;
  el.localGatewayBaseUrl.value = settings.freellmapiBaseUrl || PROVIDER_DEFAULTS.freellmapi.baseUrl;
  el.localGatewayApiKey.value = settings.freellmapiApiKey || '';

  el.customPrompt.value = settings.customSystemPrompt || '';
  el.widgetToggle.checked = settings.enableFloatingWidget !== false;
  el.quickRepairToggle.checked = settings.quickRepairEnabled !== false;
  el.maxHistory.value = String(clampMaxHistory(settings.maxHistoryItems, 20));

  geminiPreset.syncFromInput();
  openaiPreset.syncFromInput();
  anthropicPreset.syncFromInput();
  localGatewayPreset.syncFromInput();
  refreshOpenRouterOptions();

  el.fallback1Model.value = settings.fallback1Model || '';
  el.fallback2Model.value = settings.fallback2Model || '';
  fallback1.engineSelect.setValue(settings.fallback1Engine || '', { silent: true });
  fallback2.engineSelect.setValue(settings.fallback2Engine || '', { silent: true });
  refreshFallbackSlots();

  el.maxHistory.addEventListener('change', () => {
    el.maxHistory.value = String(clampMaxHistory(el.maxHistory.value, 20));
    syncDirtyState();
  });
  el.maxHistory.addEventListener('blur', () => {
    el.maxHistory.value = String(clampMaxHistory(el.maxHistory.value, 20));
    syncDirtyState();
  });

  const fallbackSensitiveInputs = [
    el.orApiKey, el.orModelInput,
    el.localGatewayBaseUrl, el.localGatewayApiKey, el.localGatewayModelInput,
    el.geminiApiKey, el.geminiModel,
    el.openaiApiKey, el.openaiModel,
    el.anthropicApiKey, el.anthropicModel
  ];
  fallbackSensitiveInputs.forEach(input => input.addEventListener('input', refreshFallbackSlots));

  const watchedTextInputs = [
    ...fallbackSensitiveInputs,
    el.customPrompt, el.maxHistory
  ];
  watchedTextInputs.forEach(input => input.addEventListener('input', syncDirtyState));
  [el.allowCloudFallback, el.widgetToggle, el.quickRepairToggle].forEach(cb => {
    cb.addEventListener('change', () => {
      updateFallbackHints();
      syncDirtyState();
    });
  });

  /* ---------------------------------------------------------- Frameworks */
  let frameworkNames = new Map();

  function downloadJson(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshFrameworks() {
    const frameworks = await getFrameworks();
    frameworkNames = new Map(frameworks.map(f => [f.id, f.name]));
    frameworkOptions = frameworks.map(fw => ({
      value: fw.id,
      label: fw.name,
      icon: iconValue(fw.icon)
    }));

    const keep = frameworks.some(f => f.id === frameworkSelect.getValue())
      ? frameworkSelect.getValue()
      : (settings.preferredFramework && frameworks.some(f => f.id === settings.preferredFramework)
          ? settings.preferredFramework
          : frameworks[0]?.id);

    frameworkSelect.setOptions(frameworkOptions);
    if (keep) frameworkSelect.setValue(keep, { silent: true });

    el.frameworksList.innerHTML = '';
    frameworks.forEach(fw => {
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
          <button type="button" class="pc-icon-btn" data-action="edit" data-id="${escapeHtml(fw.id)}"
                  title="Edit" aria-label="Edit ${escapeHtml(fw.name)}">${icon('edit', { size: 14 })}</button>
          <button type="button" class="pc-icon-btn" data-action="delete" data-id="${escapeHtml(fw.id)}"
                  title="${only ? 'At least one type is required' : 'Delete'}"
                  aria-label="Delete ${escapeHtml(fw.name)}" ${only ? 'disabled style="opacity:.35;"' : ''}>
            ${icon('trash', { size: 14 })}
          </button>
        </div>
      `;

      card.querySelector('[data-action="edit"]').addEventListener('click', () => openModal(fw));
      const del = card.querySelector('[data-action="delete"]');
      if (!only) {
        del.addEventListener('click', async () => {
          if (!confirm(`Delete the "${fw.name}" optimizer type?`)) return;
          await writeUserData('deleteFramework', fw.id);
          toast(`Deleted "${fw.name}"`);
          await refreshFrameworks();
          syncDirtyState();
          cloudSyncApi?.scheduleAutoSync();
        });
      }

      el.frameworksList.appendChild(card);
    });
  }

  el.exportFrameworksBtn.addEventListener('click', async () => {
    const frameworks = await getFrameworks();
    downloadJson('promptoptimizer-frameworks.json', { version: 1, frameworks });
    toast(`Exported ${frameworks.length} optimizer type${frameworks.length === 1 ? '' : 's'}`);
  });

  el.importFrameworksBtn.addEventListener('click', () => {
    el.importFrameworksFile.value = '';
    el.importFrameworksFile.click();
  });

  el.importFrameworksFile.addEventListener('change', async () => {
    const file = el.importFrameworksFile.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const rawList = Array.isArray(parsed) ? parsed : parsed?.frameworks;
      if (!Array.isArray(rawList)) throw new Error('Expected a JSON array or { frameworks: [...] }.');

      const validItems = [];
      for (const item of rawList) {
        if (!item || typeof item !== 'object') continue;
        const name = String(item.name || '').trim();
        const systemPrompt = String(item.systemPrompt || '').trim();
        const template = String(item.template || '').trim();
        if (!name || (!systemPrompt && !template)) continue;
        const slug = String(item.id || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, '-')
          .replace(/(^-|-$)/g, '') ||
          name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') ||
          `custom-${Date.now()}-${validItems.length}`;
        validItems.push({
          id: slug,
          name,
          tagline: String(item.tagline || '').trim(),
          icon: iconValue(item.icon),
          systemPrompt: systemPrompt || 'Rewrite the user prompt for optimal clarity, structure, and depth.',
          template
        });
      }

      if (!validItems.length) throw new Error('No valid optimizer types found in file.');

      const existing = await getFrameworks();
      const merged = existing.slice();
      let imported = 0;
      for (const fw of validItems) {
        const idx = merged.findIndex(f => f.id === fw.id);
        if (idx >= 0) merged[idx] = { ...merged[idx], ...fw };
        else merged.push(fw);
        imported++;
      }
      await writeUserData('saveFrameworks', merged);
      await refreshFrameworks();
      syncDirtyState();
      toast(`Imported ${imported} optimizer type${imported === 1 ? '' : 's'}`);
    } catch (err) {
      toast(`Import failed: ${err.message}`, 'danger');
    }
  });

  /* --------------------------------------------------------------- Modal */
  function openModal(fw = null) {
    if (fw) {
      el.modalTitle.textContent = `Edit · ${fw.name}`;
      el.fwId.value = fw.id;
      setIcon(fw.icon);
      el.fwName.value = fw.name || '';
      el.fwTagline.value = fw.tagline || '';
      el.fwSystemPrompt.value = fw.systemPrompt || '';
      el.fwTemplate.value = fw.template || '';
    } else {
      el.modalTitle.textContent = 'New optimizer type';
      el.fwId.value = '';
      setIcon('wand');
      el.fwName.value = '';
      el.fwTagline.value = '';
      el.fwSystemPrompt.value = '';
      el.fwTemplate.value = '';
    }
    el.modalBackdrop.hidden = false;
    el.fwName.focus();
  }

  function closeModal() {
    fwIconPanel.hidden = true;
    fwIconTrigger.setAttribute('aria-expanded', 'false');
    el.modalBackdrop.hidden = true;
  }

  el.modalCloseBtn.addEventListener('click', closeModal);
  el.cancelFrameworkBtn.addEventListener('click', closeModal);
  el.modalBackdrop.addEventListener('click', e => {
    if (e.target === el.modalBackdrop) closeModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el.modalBackdrop.hidden) closeModal();
  });

  el.addFrameworkBtn.addEventListener('click', () => openModal(null));

  el.resetFrameworksBtn.addEventListener('click', async () => {
    if (!confirm('Reset all optimizer types to the factory defaults? Custom edits will be lost.')) return;
    await writeUserData('resetFrameworksToDefault');
    await refreshFrameworks();
    syncDirtyState();
    toast('Restored defaults');
  });

  el.saveFrameworkBtn.addEventListener('click', async () => {
    if (fwEmoji.hasAttribute('aria-invalid')) {
      showIconPanel(true);
      fwEmoji.focus();
      toast('Use a single emoji, or pick an icon', 'danger');
      return;
    }
    const name = el.fwName.value.trim();
    if (!name) {
      el.fwName.focus();
      toast('A display name is required', 'danger');
      return;
    }
    const id = el.fwId.value.trim() ||
      name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') ||
      `custom-${Date.now()}`;

    await writeUserData('upsertFramework', {
      id,
      name,
      icon: iconChoice,
      tagline: el.fwTagline.value.trim(),
      systemPrompt: el.fwSystemPrompt.value.trim() ||
        'Rewrite the user prompt for optimal clarity, structure, and depth.',
      template: el.fwTemplate.value.trim()
    });

    closeModal();
    toast(`Saved "${name}"`);
    await refreshFrameworks();
    syncDirtyState();
    cloudSyncApi?.scheduleAutoSync();
  });

  await refreshFrameworks();
  markClean();

  /* -------------------------------------------------------------- Library */
  /* Saved prompts: named, labelled, pinned, versioned, searchable, with bulk actions
     and typed variable presets. Changes apply immediately and trigger cloud auto-sync. */
  const lib = {
    entries: [],
    presets: {},
    query: '',
    label: '',
    pinnedOnly: false,
    selectedIds: new Set(),
    frameworkNames: new Map()
  };

  const libEl = {
    summary: $('library-summary'),
    search: $('library-search'),
    labels: $('library-labels'),
    list: $('library-list'),
    selectAllBtn: $('library-select-all'),
    bulkBar: $('library-bulk-bar'),
    bulkCount: $('library-bulk-count'),
    bulkTagInput: $('library-bulk-tag-input'),
    bulkAddTag: $('library-bulk-add-tag'),
    bulkRmTag: $('library-bulk-rm-tag'),
    bulkPin: $('library-bulk-pin'),
    bulkDelete: $('library-bulk-delete'),
    bulkClear: $('library-bulk-clear'),
    addBtn: $('add-prompt-btn'),
    backdrop: $('prompt-modal-backdrop'),
    modalTitle: $('prompt-modal-title'),
    closeBtn: $('prompt-modal-close-btn'),
    cancelBtn: $('cancel-prompt-btn'),
    saveBtn: $('save-prompt-btn'),
    id: $('pm-id'),
    title: $('pm-title'),
    labelsInput: $('pm-labels'),
    chips: $('pm-label-chips'),
    text: $('pm-text'),
    originalHint: $('pm-original-hint'),
    varBackdrop: $('opt-var-modal-backdrop'),
    varTitle: $('opt-var-modal-title'),
    varClose: $('opt-var-modal-close'),
    varPresetsRow: $('opt-var-presets-row'),
    varFields: $('opt-var-fields'),
    varPresetName: $('opt-var-preset-name'),
    varSavePreset: $('opt-var-save-preset'),
    varPreview: $('opt-var-preview'),
    varCancel: $('opt-var-cancel'),
    varCopy: $('opt-var-copy'),
    verBackdrop: $('opt-ver-modal-backdrop'),
    verTitle: $('opt-ver-modal-title'),
    verCloseTop: $('opt-ver-modal-close'),
    verList: $('opt-ver-list'),
    verDiff: $('opt-ver-diff'),
    verClose: $('opt-ver-close')
  };

  const formatDate = ts =>
    ts ? new Date(ts).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '';

  function labelChip({ label, count, pressed, filter }) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'pc-labelchip';
    chip.dataset.label = filter;
    chip.setAttribute('aria-pressed', String(pressed));
    chip.innerHTML = `<span>${escapeHtml(label)}</span>` +
      (count != null ? `<span class="pc-labelchip__count">${count}</span>` : '');
    return chip;
  }

  function updateBulkBar(shownEntries) {
    const existingIds = new Set(lib.entries.map(e => e.id));
    for (const id of [...lib.selectedIds]) {
      if (!existingIds.has(id)) lib.selectedIds.delete(id);
    }
    const n = lib.selectedIds.size;
    libEl.bulkBar.hidden = n === 0;
    libEl.bulkCount.textContent = `${n} selected`;
    const allShownSelected = shownEntries.length > 0 && shownEntries.every(e => lib.selectedIds.has(e.id));
    libEl.selectAllBtn.textContent = allShownSelected ? 'Deselect all' : 'Select all';
    libEl.selectAllBtn.disabled = shownEntries.length === 0;
  }

  function renderLibrary() {
    const total = lib.entries.length;
    const pinnedCount = lib.entries.filter(e => e.pinned).length;
    const labels = collectLabels(lib.entries);
    if (lib.label && !labels.some(l => l.label.toLowerCase() === lib.label.toLowerCase())) lib.label = '';
    if (lib.pinnedOnly && pinnedCount === 0) lib.pinnedOnly = false;
    const baseShown = filterLibrary(lib.entries, { query: lib.query, label: lib.label });
    const shown = lib.pinnedOnly ? baseShown.filter(e => e.pinned) : baseShown;

    const count = shown.length === total ? String(total) : `${shown.length} of ${total}`;
    libEl.summary.textContent = total === 0
      ? 'Nothing saved yet.'
      : `${count} saved prompt${total === 1 ? '' : 's'}${pinnedCount ? ` · ${pinnedCount} pinned` : ''}`;

    libEl.labels.innerHTML = '';
    if (labels.length || pinnedCount > 0) {
      libEl.labels.appendChild(labelChip({ label: 'All', count: total, pressed: !lib.label && !lib.pinnedOnly, filter: '' }));
      if (pinnedCount > 0) {
        libEl.labels.appendChild(labelChip({ label: 'Pinned', count: pinnedCount, pressed: lib.pinnedOnly, filter: '__pinned__' }));
      }
      for (const { label, count: n } of labels) {
        libEl.labels.appendChild(labelChip({
          label, count: n, filter: label, pressed: !lib.pinnedOnly && lib.label.toLowerCase() === label.toLowerCase()
        }));
      }
    }

    updateBulkBar(shown);

    libEl.list.innerHTML = '';
    if (shown.length === 0) {
      libEl.list.innerHTML = total === 0
        ? '<div class="pc-library__empty"><strong>No saved prompts</strong>Press Save under an optimized prompt in the popup or the in-page optimizer, or use New prompt.</div>'
        : '<div class="pc-library__empty"><strong>No prompts match</strong>Try a different search or label.</div>';
      return;
    }

    for (const entry of shown) {
      const vars = parseTemplateVariables(entry.text);
      const versions = Array.isArray(entry.versions) ? entry.versions : [];
      const meta = [
        formatDate(entry.updatedAt),
        lib.frameworkNames.get(entry.framework) || entry.framework,
        ENGINE_LABELS[entry.engine] || entry.engine,
        vars.length ? `${vars.length} variable${vars.length === 1 ? '' : 's'}` : '',
        versions.length ? `${versions.length} version${versions.length === 1 ? '' : 's'}` : ''
      ].filter(Boolean).join(' · ');

      const card = document.createElement('article');
      card.className = 'pc-saved' + (entry.pinned ? ' pc-saved--pinned' : '');
      card.innerHTML = `
        <div class="pc-saved__head">
          <div class="pc-saved__head-left">
            <input type="checkbox" class="pc-saved__select" ${lib.selectedIds.has(entry.id) ? 'checked' : ''}
                   aria-label="Select ${escapeHtml(entry.title)}">
            <div>
              <h3 class="pc-saved__title">${escapeHtml(entry.title)}</h3>
              <span class="pc-saved__meta">${escapeHtml(meta)}</span>
            </div>
          </div>
          <div class="pc-saved__actions">
            <button type="button" class="pc-icon-btn${entry.pinned ? ' is-pinned' : ''}" data-action="pin"
                    title="${entry.pinned ? 'Unpin' : 'Pin favorite'}"
                    aria-label="${entry.pinned ? 'Unpin' : 'Pin'} ${escapeHtml(entry.title)}">${icon('pin', { size: 14 })}</button>
            ${vars.length ? `<button type="button" class="pc-icon-btn" data-action="fill" title="Fill variables & presets"
                    aria-label="Fill variables for ${escapeHtml(entry.title)}">${icon('sliders', { size: 14 })}</button>` : ''}
            ${versions.length ? `<button type="button" class="pc-icon-btn" data-action="versions" title="Version history (${versions.length})"
                    aria-label="Version history for ${escapeHtml(entry.title)}">${icon('clock', { size: 14 })}</button>` : ''}
            <button type="button" class="pc-icon-btn" data-action="copy" title="Copy"
                    aria-label="Copy ${escapeHtml(entry.title)}">${icon('copy', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-action="edit" title="Edit"
                    aria-label="Edit ${escapeHtml(entry.title)}">${icon('edit', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-action="delete" title="Delete"
                    aria-label="Delete ${escapeHtml(entry.title)}">${icon('trash', { size: 14 })}</button>
          </div>
        </div>
        <div class="pc-saved__labels">
          ${entry.pinned ? '<span class="pc-badge pc-badge--accent">Pinned</span>' : ''}
          ${entry.labels.map(l => `<span class="pc-labelchip">${escapeHtml(l)}</span>`).join('')}
        </div>
        <p class="pc-saved__text">${escapeHtml(entry.text)}</p>
      `;

      card.querySelector('.pc-saved__select').addEventListener('change', e => {
        if (e.target.checked) lib.selectedIds.add(entry.id);
        else lib.selectedIds.delete(entry.id);
        updateBulkBar(shown);
      });
      card.querySelector('[data-action="pin"]').addEventListener('click', async () => {
        await writeUserData('updateLibraryEntry', { id: entry.id, patch: { pinned: !entry.pinned } });
        await refreshLibrary();
        cloudSyncApi?.scheduleAutoSync();
        toast(entry.pinned ? 'Unpinned prompt' : 'Pinned prompt');
      });
      card.querySelector('[data-action="fill"]')?.addEventListener('click', () => openVarModal(entry));
      card.querySelector('[data-action="versions"]')?.addEventListener('click', () => openVersionModal(entry));
      card.querySelector('[data-action="copy"]').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(entry.text);
          toast('Copied to clipboard');
        } catch {
          toast('Could not copy', 'danger');
        }
      });
      card.querySelector('[data-action="edit"]').addEventListener('click', () => openPromptModal(entry));
      card.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        const snapshot = { ...entry };
        await writeUserData('deleteLibraryEntry', entry.id);
        lib.selectedIds.delete(entry.id);
        await refreshLibrary();
        cloudSyncApi?.scheduleAutoSync();
        toast(`Deleted "${entry.title}"`, 'neutral', {
          actionLabel: 'Undo',
          onAction: async () => {
            await writeUserData('restoreDeletedLibraryEntries', [snapshot]);
            await refreshLibrary();
            cloudSyncApi?.scheduleAutoSync();
            toast(`Restored "${snapshot.title}"`);
          }
        });
      });

      libEl.list.appendChild(card);
    }
  }

  async function refreshLibrary() {
    const [entries, frameworks, presets] = await Promise.all([getLibrary(), getFrameworks(), getPresets()]);
    lib.entries = entries;
    lib.presets = presets || {};
    lib.frameworkNames = new Map(frameworks.map(f => [f.id, f.name]));
    frameworkNames = lib.frameworkNames;
    renderLibrary();
  }

  /* Bulk actions ----------------------------------------------------------- */
  libEl.selectAllBtn.addEventListener('click', () => {
    const baseShown = filterLibrary(lib.entries, { query: lib.query, label: lib.label });
    const shown = lib.pinnedOnly ? baseShown.filter(e => e.pinned) : baseShown;
    const allSelected = shown.length > 0 && shown.every(e => lib.selectedIds.has(e.id));
    if (allSelected) {
      shown.forEach(e => lib.selectedIds.delete(e.id));
    } else {
      shown.forEach(e => lib.selectedIds.add(e.id));
    }
    renderLibrary();
  });

  libEl.bulkClear.addEventListener('click', () => {
    lib.selectedIds.clear();
    renderLibrary();
  });

  libEl.bulkAddTag.addEventListener('click', async () => {
    const tags = normalizeLabels(libEl.bulkTagInput.value);
    if (!tags.length) { libEl.bulkTagInput.focus(); return; }
    const changed = await writeUserData('bulkUpdateLibraryLabels', { ids: [...lib.selectedIds], add: tags });
    libEl.bulkTagInput.value = '';
    await refreshLibrary();
    cloudSyncApi?.scheduleAutoSync();
    toast(`Updated tags on ${changed} prompt${changed === 1 ? '' : 's'}`);
  });

  libEl.bulkRmTag.addEventListener('click', async () => {
    const tags = normalizeLabels(libEl.bulkTagInput.value);
    if (!tags.length) { libEl.bulkTagInput.focus(); return; }
    const changed = await writeUserData('bulkUpdateLibraryLabels', { ids: [...lib.selectedIds], remove: tags });
    libEl.bulkTagInput.value = '';
    await refreshLibrary();
    cloudSyncApi?.scheduleAutoSync();
    toast(`Removed tags from ${changed} prompt${changed === 1 ? '' : 's'}`);
  });

  libEl.bulkPin.addEventListener('click', async () => {
    const ids = [...lib.selectedIds];
    const selectedEntries = lib.entries.filter(e => lib.selectedIds.has(e.id));
    const shouldPin = selectedEntries.some(e => !e.pinned);
    const changed = await writeUserData('bulkPinLibrary', { ids, pinned: shouldPin });
    await refreshLibrary();
    cloudSyncApi?.scheduleAutoSync();
    toast(`${shouldPin ? 'Pinned' : 'Unpinned'} ${changed} prompt${changed === 1 ? '' : 's'}`);
  });

  libEl.bulkDelete.addEventListener('click', async () => {
    const ids = [...lib.selectedIds];
    const deletedSnapshots = lib.entries.filter(e => lib.selectedIds.has(e.id)).map(e => ({ ...e }));
    if (!deletedSnapshots.length) return;
    for (const id of ids) {
      await writeUserData('deleteLibraryEntry', id);
    }
    lib.selectedIds.clear();
    await refreshLibrary();
    cloudSyncApi?.scheduleAutoSync();
    toast(`Deleted ${deletedSnapshots.length} prompt${deletedSnapshots.length === 1 ? '' : 's'}`, 'neutral', {
      actionLabel: 'Undo',
      onAction: async () => {
        await writeUserData('restoreDeletedLibraryEntries', deletedSnapshots);
        await refreshLibrary();
        cloudSyncApi?.scheduleAutoSync();
        toast(`Restored ${deletedSnapshots.length} prompt${deletedSnapshots.length === 1 ? '' : 's'}`);
      }
    });
  });

  /* Typed variables & presets modal ---------------------------------------- */
  let activeVarEntry = null;
  let activeVarDefs = [];

  function readVarModalValues() {
    return Object.fromEntries(activeVarDefs.map((v, i) => [v.name, $(`opt-var-in-${i}`)?.value || '']));
  }

  function updateVarModalPreview() {
    if (!activeVarEntry) return;
    libEl.varPreview.textContent = fillTemplate(activeVarEntry.text, readVarModalValues());
  }

  function renderVarPresets() {
    if (!activeVarEntry) return;
    const list = Array.isArray(lib.presets?.[activeVarEntry.id]) ? lib.presets[activeVarEntry.id] : [];
    libEl.varPresetsRow.innerHTML = '';
    libEl.varPresetsRow.hidden = list.length === 0;
    for (const preset of list) {
      const chip = document.createElement('span');
      chip.className = 'pc-opt-preset-chip';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-btn pc-btn--ghost pc-btn--sm';
      btn.textContent = preset.name;
      btn.addEventListener('click', () => {
        activeVarDefs.forEach((v, i) => {
          const input = $(`opt-var-in-${i}`);
          if (input && preset.values && Object.hasOwn(preset.values, v.name)) {
            input.value = String(preset.values[v.name] ?? '');
          }
        });
        updateVarModalPreview();
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'pc-icon-btn';
      del.title = `Delete preset "${preset.name}"`;
      del.setAttribute('aria-label', `Delete preset ${preset.name}`);
      del.innerHTML = icon('close', { size: 12 });
      del.addEventListener('click', async () => {
        await writeUserData('deletePreset', { promptId: activeVarEntry.id, presetId: preset.id });
        lib.presets = await getPresets();
        renderVarPresets();
        cloudSyncApi?.scheduleAutoSync();
        toast('Preset removed', 'neutral');
      });
      chip.append(btn, del);
      libEl.varPresetsRow.appendChild(chip);
    }
  }

  function openVarModal(entry) {
    activeVarEntry = entry;
    activeVarDefs = parseTemplateVariables(entry.text);
    libEl.varTitle.textContent = `Fill variables · ${entry.title}`;
    libEl.varPresetName.value = '';
    libEl.varFields.innerHTML = activeVarDefs.map((v, i) => {
      const id = `opt-var-in-${i}`;
      const def = escapeHtml(v.defaultValue || '');
      let control = `<input type="${v.type === 'number' ? 'number' : v.type === 'date' ? 'date' : 'text'}" class="pc-input" id="${id}" value="${def}" autocomplete="off">`;
      if (v.type === 'select' && v.options.length) {
        control = `<select class="pc-input" id="${id}">${v.options.map(o => `<option value="${escapeHtml(o)}"${o === v.defaultValue ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`;
      } else if (v.type === 'textarea') {
        control = `<textarea class="pc-textarea" id="${id}" rows="3">${def}</textarea>`;
      }
      return `
        <div class="pc-field">
          <label class="pc-field__label" for="${id}">${escapeHtml(v.name)}${v.type !== 'text' ? ` <span class="pc-badge pc-badge--mono">${escapeHtml(v.type)}</span>` : ''}</label>
          ${control}
        </div>`;
    }).join('');
    libEl.varFields.querySelectorAll('input, select, textarea').forEach(node => {
      node.addEventListener('input', updateVarModalPreview);
      node.addEventListener('change', updateVarModalPreview);
    });
    renderVarPresets();
    updateVarModalPreview();
    libEl.varBackdrop.hidden = false;
    libEl.varFields.querySelector('input, select, textarea')?.focus();
  }

  function closeVarModal() {
    libEl.varBackdrop.hidden = true;
    activeVarEntry = null;
    activeVarDefs = [];
  }

  libEl.varClose.addEventListener('click', closeVarModal);
  libEl.varCancel.addEventListener('click', closeVarModal);
  libEl.varBackdrop.addEventListener('click', e => { if (e.target === libEl.varBackdrop) closeVarModal(); });
  libEl.varSavePreset.addEventListener('click', async () => {
    if (!activeVarEntry) return;
    const name = libEl.varPresetName.value.trim();
    if (!name) { libEl.varPresetName.focus(); return; }
    try {
      await writeUserData('savePreset', { promptId: activeVarEntry.id, name, values: readVarModalValues() });
      lib.presets = await getPresets();
      libEl.varPresetName.value = '';
      renderVarPresets();
      cloudSyncApi?.scheduleAutoSync();
      toast(`Saved preset "${name}"`);
    } catch (err) {
      toast(err.message, 'danger');
    }
  });
  libEl.varCopy.addEventListener('click', async () => {
    if (!activeVarEntry) return;
    const text = fillTemplate(activeVarEntry.text, readVarModalValues());
    try {
      await navigator.clipboard.writeText(text);
      closeVarModal();
      toast('Copied filled prompt to clipboard');
    } catch {
      toast('Could not copy', 'danger');
    }
  });

  /* Version history & diff modal ------------------------------------------- */
  let activeVerEntry = null;

  function renderVersionDiff(version) {
    if (!activeVerEntry || !version) {
      libEl.verDiff.innerHTML = '';
      return;
    }
    const hunks = diffLines(version.text || '', activeVerEntry.text || '');
    libEl.verDiff.innerHTML = hunks.map(h => {
      const cls = h.type === 'add' ? 'pc-opt-diff__line--add' : h.type === 'del' ? 'pc-opt-diff__line--del' : '';
      const prefix = h.type === 'add' ? '+ ' : h.type === 'del' ? '- ' : '  ';
      return String(h.text || '').split('\n').map(line =>
        `<div class="pc-opt-diff__line ${cls}">${escapeHtml(prefix + line)}</div>`
      ).join('');
    }).join('');
  }

  function openVersionModal(entry) {
    activeVerEntry = entry;
    const versions = Array.isArray(entry.versions) ? entry.versions : [];
    libEl.verTitle.textContent = `Versions · ${entry.title}`;
    libEl.verList.innerHTML = '';
    if (!versions.length) {
      libEl.verList.innerHTML = '<p class="pc-field__hint">No previous versions recorded yet.</p>';
      libEl.verDiff.innerHTML = '';
      libEl.verBackdrop.hidden = false;
      return;
    }
    versions.forEach((ver, idx) => {
      const row = document.createElement('div');
      row.className = 'pc-opt-ver-item' + (idx === 0 ? ' is-selected' : '');
      const when = ver.savedAt ? new Date(ver.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      row.innerHTML = `
        <div class="pc-opt-ver-meta">
          <strong>${escapeHtml(ver.title || entry.title)}</strong>
          <span>${escapeHtml([when, ver.note || 'Snapshot'].filter(Boolean).join(' · '))}</span>
        </div>
        <div class="pc-btnrow">
          <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-act="compare">Compare</button>
          <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="restore">Restore</button>
        </div>
      `;
      row.querySelector('[data-act="compare"]').addEventListener('click', () => {
        libEl.verList.querySelectorAll('.pc-opt-ver-item').forEach(n => n.classList.remove('is-selected'));
        row.classList.add('is-selected');
        renderVersionDiff(ver);
      });
      row.querySelector('[data-act="restore"]').addEventListener('click', async () => {
        try {
          await writeUserData('restoreLibraryVersion', { promptId: entry.id, versionId: ver.id });
          closeVersionModal();
          await refreshLibrary();
          cloudSyncApi?.scheduleAutoSync();
          toast('Restored previous version');
        } catch (err) {
          toast(err.message, 'danger');
        }
      });
      libEl.verList.appendChild(row);
    });
    renderVersionDiff(versions[0]);
    libEl.verBackdrop.hidden = false;
  }

  function closeVersionModal() {
    libEl.verBackdrop.hidden = true;
    activeVerEntry = null;
  }

  libEl.verCloseTop.addEventListener('click', closeVersionModal);
  libEl.verClose.addEventListener('click', closeVersionModal);
  libEl.verBackdrop.addEventListener('click', e => { if (e.target === libEl.verBackdrop) closeVersionModal(); });

  /* Export / Import (supports full v2 backup JSON & legacy { entries } JSON) */
  el.exportLibraryBtn.addEventListener('click', async () => {
    const [library, frameworks, presets, currentSettings] = await Promise.all([
      getLibrary(), getFrameworks(), getPresets(), getSettings()
    ]);
    downloadJson('promptoptimizer-backup.json', {
      version: 2,
      exportedAt: new Date().toISOString(),
      library,
      entries: library,
      frameworks,
      presets,
      preferences: portableSettings(currentSettings)
    });
    toast(`Exported ${library.length} saved prompt${library.length === 1 ? '' : 's'} (full backup)`);
  });

  el.importLibraryBtn.addEventListener('click', () => {
    el.importLibraryFile.value = '';
    el.importLibraryFile.click();
  });

  el.importLibraryFile.addEventListener('change', async () => {
    const file = el.importLibraryFile.files?.[0];
    if (!file) return;
    try {
      const validated = validateBackupPayload(await file.text());
      const existing = await getLibrary();
      const merged = mergeImportedLibrary(existing, validated.library, 'merge');
      const revived = new Set();
      if (validated.library.length) {
        await writeUserData('replaceLibrary', merged.entries);
        for (const item of validated.library) {
          if (!merged.skipped.has(item.id)) revived.add(`prompt__${item.id}`);
        }
        for (const id of merged.skipped) {
          if (validated.presets) delete validated.presets[id];
        }
      }
      if (validated.frameworks.length) {
        const currentFrameworks = await getFrameworks();
        const fwMap = new Map(currentFrameworks.map(f => [f.id, f]));
        for (const fw of validated.frameworks) {
          fwMap.set(fw.id, fw);
          revived.add(`framework__${fw.id}`);
        }
        await writeUserData('saveFrameworks', [...fwMap.values()]);
        await refreshFrameworks();
      }
      if (validated.presets) {
        const curPresets = await getPresets();
        const mergedPresets = mergeImportedPresets(curPresets, validated.presets, 'merge');
        await writeUserData('replaceAllPresets', mergedPresets);
        for (const list of Object.values(validated.presets)) {
          if (!Array.isArray(list)) continue;
          for (const pre of list) {
            if (pre?.id) revived.add(`preset__${pre.id}`);
          }
        }
      }
      if (revived.size) {
        const currentTombs = await getTombstones();
        const kept = currentTombs.filter(t => !revived.has(`${t.entityType}__${t.entityId}`));
        if (kept.length !== currentTombs.length) {
          await writeUserData('replaceTombstones', kept);
        }
      }
      await refreshLibrary();
      cloudSyncApi?.scheduleAutoSync();
      if (merged.skipped.size) {
        const count = merged.added + merged.updated;
        toast(`Imported ${count} prompt${count === 1 ? '' : 's'}. Stopped: library full at ${merged.entries.length}. Skipped ${merged.skipped.size}.`, 'neutral');
        return;
      }
      const parts = [];
      if (merged.added) parts.push(`${merged.added} added`);
      if (merged.updated) parts.push(`${merged.updated} updated`);
      if (validated.frameworks.length) parts.push(`${validated.frameworks.length} frameworks`);
      if (validated.presets) parts.push('presets merged');
      toast(parts.length ? `Imported backup (${parts.join(', ')})` : 'Backup already up to date', parts.length ? 'success' : 'neutral');
    } catch (err) {
      toast(`Import failed: ${err.message}`, 'danger');
    }
  });

  libEl.search.addEventListener('input', () => {
    lib.query = libEl.search.value;
    renderLibrary();
  });

  libEl.labels.addEventListener('click', e => {
    const chip = e.target.closest('.pc-labelchip');
    if (!chip) return;
    if (chip.dataset.label === '__pinned__') {
      lib.pinnedOnly = !lib.pinnedOnly;
      if (lib.pinnedOnly) lib.label = '';
    } else {
      lib.pinnedOnly = false;
      lib.label = chip.dataset.label;
    }
    renderLibrary();
  });

  /* Editor ----------------------------------------------------------------- */
  function syncModalChips() {
    const active = new Set(normalizeLabels(libEl.labelsInput.value).map(l => l.toLowerCase()));
    libEl.chips.querySelectorAll('.pc-labelchip').forEach(chip => {
      chip.setAttribute('aria-pressed', String(active.has(chip.dataset.label.toLowerCase())));
    });
  }

  function renderModalChips() {
    const labels = collectLabels(lib.entries).slice(0, 16);
    libEl.chips.innerHTML = '';
    libEl.chips.hidden = labels.length === 0;
    for (const { label } of labels) {
      libEl.chips.appendChild(labelChip({ label, pressed: false, filter: label }));
    }
    syncModalChips();
  }

  libEl.chips.addEventListener('click', e => {
    const chip = e.target.closest('.pc-labelchip');
    if (!chip) return;
    const label = chip.dataset.label;
    const current = normalizeLabels(libEl.labelsInput.value);
    const has = current.some(l => l.toLowerCase() === label.toLowerCase());
    libEl.labelsInput.value = (has
      ? current.filter(l => l.toLowerCase() !== label.toLowerCase())
      : [...current, label]).join(', ');
    syncModalChips();
  });
  libEl.labelsInput.addEventListener('input', syncModalChips);

  function openPromptModal(entry = null) {
    libEl.modalTitle.textContent = entry ? 'Edit saved prompt' : 'New saved prompt';
    libEl.id.value = entry?.id || '';
    libEl.title.value = entry?.title || '';
    libEl.labelsInput.value = (entry?.labels || []).join(', ');
    libEl.text.value = entry?.text || '';

    const original = (entry?.original || '').replace(/\s+/g, ' ').trim();
    libEl.originalHint.hidden = !original;
    libEl.originalHint.textContent = original
      ? `Saved from the draft: "${original.length > 90 ? `${original.slice(0, 90)}…` : original}"`
      : '';

    renderModalChips();
    libEl.backdrop.hidden = false;
    libEl.title.focus();
  }

  function closePromptModal() {
    libEl.backdrop.hidden = true;
  }

  libEl.addBtn.addEventListener('click', () => openPromptModal(null));
  libEl.closeBtn.addEventListener('click', closePromptModal);
  libEl.cancelBtn.addEventListener('click', closePromptModal);
  libEl.backdrop.addEventListener('click', e => {
    if (e.target === libEl.backdrop) closePromptModal();
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (!libEl.backdrop.hidden) closePromptModal();
      else if (!libEl.varBackdrop.hidden) closeVarModal();
      else if (!libEl.verBackdrop.hidden) closeVersionModal();
    }
  });

  libEl.saveBtn.addEventListener('click', async () => {
    const id = libEl.id.value;
    const fields = {
      title: libEl.title.value.trim(),
      text: libEl.text.value,
      labels: libEl.labelsInput.value
    };

    libEl.saveBtn.disabled = true;
    try {
      if (id) await writeUserData('updateLibraryEntry', { id, patch: fields });
      else await writeUserData('saveToLibrary', fields);
      closePromptModal();
      toast(id ? 'Prompt updated' : 'Prompt saved');
      await refreshLibrary();
      cloudSyncApi?.scheduleAutoSync();
    } catch (err) {
      toast(err.message, 'danger');
      if (/empty|too long/i.test(err.message)) libEl.text.focus();
    } finally {
      libEl.saveBtn.disabled = false;
    }
  });

  /* -------------------------------------------------------------- History */
  let historyEntries = [];
  let historyQuery = '';

  const formatTimestamp = ts => {
    if (!ts) return '';
    return new Date(ts).toLocaleString([], {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit'
    });
  };

  function renderHistorySection() {
    const total = historyEntries.length;
    const q = historyQuery.trim().toLowerCase();
    const shown = q
      ? historyEntries.filter(entry => {
          const fwLabel = frameworkNames.get(entry.framework) || entry.framework || '';
          const engLabel = ENGINE_LABELS[entry.engine] || entry.engine || '';
          return (entry.original || '').toLowerCase().includes(q)
            || (entry.optimized || '').toLowerCase().includes(q)
            || fwLabel.toLowerCase().includes(q)
            || (entry.framework || '').toLowerCase().includes(q)
            || engLabel.toLowerCase().includes(q)
            || (entry.engine || '').toLowerCase().includes(q);
        })
      : historyEntries;

    const countText = shown.length === total ? String(total) : `${shown.length} of ${total}`;
    el.historySummary.textContent = total === 0
      ? 'No optimizations recorded yet.'
      : `${countText} recent optimization${total === 1 ? '' : 's'}`;
    el.clearHistoryBtn.disabled = total === 0;

    el.historyList.innerHTML = '';
    if (shown.length === 0) {
      el.historyList.innerHTML = total === 0
        ? '<div class="pc-library__empty"><strong>No optimization history</strong>Optimize a prompt from the popup or any supported chat page and entries will appear here.</div>'
        : '<div class="pc-library__empty"><strong>No matching history entries</strong>Try a different search term.</div>';
      return;
    }

    for (const entry of shown) {
      const fwLabel = frameworkNames.get(entry.framework) || entry.framework || 'Optimizer';
      const engLabel = ENGINE_LABELS[entry.engine] || entry.engine || 'Unknown';
      const meta = [formatTimestamp(entry.timestamp), fwLabel, engLabel].filter(Boolean).join(' · ');

      const card = document.createElement('article');
      card.className = 'pc-saved pc-history-entry';
      card.innerHTML = `
        <div class="pc-saved__head">
          <div>
            <h3 class="pc-saved__title">${escapeHtml(deriveTitle(entry.original || entry.optimized))}</h3>
            <div class="pc-history-entry__meta">
              <span class="pc-saved__meta">${escapeHtml(meta)}</span>
              ${entry.degraded ? '<span class="pc-badge pc-badge--warning">Fallback</span>' : ''}
            </div>
          </div>
          <div class="pc-saved__actions">
            <button type="button" class="pc-icon-btn" data-action="copy" title="Copy optimized prompt"
                    aria-label="Copy optimized prompt">${icon('copy', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-action="save-library" title="Save to library"
                    aria-label="Save to library">${icon('bookmark', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-action="delete" title="Delete entry"
                    aria-label="Delete history entry">${icon('trash', { size: 14 })}</button>
          </div>
        </div>
        <div class="pc-history-entry__grid">
          <div class="pc-history-entry__pane">
            <span class="pc-history-entry__label">Original draft</span>
            <p class="pc-saved__text">${escapeHtml(entry.original || '')}</p>
          </div>
          <div class="pc-history-entry__pane">
            <span class="pc-history-entry__label">Optimized prompt</span>
            <p class="pc-saved__text">${escapeHtml(entry.optimized || '')}</p>
          </div>
        </div>
      `;

      card.querySelector('[data-action="copy"]').addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(entry.optimized || '');
          toast('Copied to clipboard');
        } catch {
          toast('Could not copy', 'danger');
        }
      });

      card.querySelector('[data-action="save-library"]').addEventListener('click', async () => {
        try {
          await writeUserData('saveToLibrary', {
            title: deriveTitle(entry.optimized || entry.original),
            text: entry.optimized || '',
            original: entry.original || '',
            framework: entry.framework || '',
            engine: entry.engine || ''
          });
          await refreshLibrary();
          toast('Saved to library');
        } catch (err) {
          toast(err.message, 'danger');
        }
      });

      card.querySelector('[data-action="delete"]').addEventListener('click', async () => {
        if (!confirm('Delete this history entry?')) return;
        await writeUserData('removeHistoryEntry', entry.id);
        toast('History entry deleted');
        await refreshHistory();
        cloudSyncApi?.scheduleAutoSync();
      });

      el.historyList.appendChild(card);
    }
  }

  async function refreshHistory() {
    historyEntries = await getHistory();
    renderHistorySection();
  }

  el.historySearch.addEventListener('input', () => {
    historyQuery = el.historySearch.value;
    renderHistorySection();
  });

  el.clearHistoryBtn.addEventListener('click', async () => {
    if (!historyEntries.length) return;
    if (!confirm('Clear all recorded optimization history from this device?')) return;
    await writeUserData('clearHistory');
    await refreshHistory();
    cloudSyncApi?.scheduleAutoSync();
    toast('History cleared');
  });

  // Live sync across tabs/popup/content
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[SITES_KEY]) renderSites();
    // Reflect popup changes without overwriting an edit in progress.
    const next = changes.promptcraft_settings?.newValue;
    if (next && savedSnapshot) {
      const controls = getSettingControls();
      const form = getFormState();
      for (const name of ['suggestedRepliesEnabled','enableFloatingWidget','quickRepairEnabled','includePageContext','variantCount']) {
        if (next[name] == null || form[name] !== savedSnapshot[name]) continue;
        savedSnapshot[name] = next[name];
        if (name === 'variantCount') controls[name].value = next[name];
        else controls[name].checked = next[name];
      }
      syncDirtyState();
    }
    if (changes[STATS]) showUsage(changes[STATS].newValue);
    if (changes[LIBRARY_KEY] || changes[PRESETS_KEY]) refreshLibrary();
    if (changes[HISTORY_KEY]) refreshHistory();
    if (changes[FRAMEWORKS_KEY]) {
      refreshFrameworks().then(() => {
        renderHistorySection();
      });
    }
  });

  await Promise.all([refreshLibrary(), refreshHistory()]);

  /* --------------------------------------------------------- Navigation */
  const navItems = [...document.querySelectorAll('.pc-nav__item[href^="#"]')];
  const sections = navItems.map(a => $(a.hash.slice(1)));
  function syncSection() {
    const edge = document.querySelector('.pc-appbar').getBoundingClientRect().bottom + 36;
    const active = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 1
      ? sections.at(-1) : sections.findLast(section => section.getBoundingClientRect().top <= edge) || sections[0];
    navItems.forEach(a => {
      const current = a.hash === '#' + active.id;
      a.classList.toggle('is-active', current);
      if (current) a.setAttribute('aria-current', 'location');
      else a.removeAttribute('aria-current');
    });
  }
  window.addEventListener('scroll', syncSection, { passive: true });
  window.addEventListener('resize', syncSection);
  syncSection();

  // Index static labels only. Never read form values, history, examples or credentials.
  const index = [
    ['Optimizer layout', 'uiMode', 'simple advanced view'],
    ['Favorite actions', 'sec-favorites', 'star menu shortcuts order favorites'],
    ['Instruction profiles', 'sec-profiles', 'active default custom instructions'],
    ['Rewrite language', 'outputLanguage', 'translate translation'],
    ['Workflows', 'sec-workflows', 'actions steps sequence'],
    ['Learn from accepted rewrites', 'sec-personalization', 'learning personalization preferences reset clear'],
    ['Provider rates', 'sec-rates', 'tokens pricing cost estimates input output'],
    ['Floating button', 'enable-floating-widget', 'star widget chat trigger'],
    ['Suggested replies switch', 'suggestedRepliesEnabled', 'show hide on off'],
    ['Quick repair', 'quick-repair-enabled', 'typos spelling grammar dictation'],
    ['Appearance', 'sec-appearance', 'theme dark light contrast colors ' + THEMES.map(t => t.name).join(' ')],
    ['Default engine', 'preferred-engine-slot', 'provider offline'],
    ['Default framework', 'preferred-framework-slot', 'preset optimizer'],
    ['Connection diagnostics', 'check-gateway', 'freeLLMAPI latency report troubleshooting'],
    ['Language and tone', 'replyLocale', 'language site preferences email coding'],
    ['Automatic choices', 'autoFramework', 'framework routing fast reasoning commands'],
    ['Optimization controls', 'advanced-controls', 'mode intensity target'],
    ['Rewrites per optimization', 'variantCount', 'variants alternatives'],
    ['Include page context', 'includePageContext', 'privacy selection url'],
    ['Fallback models', 'fallback-1-row', 'backup providers'],
    ['Allow cloud fallback', 'allow-cloud-fallback', 'privacy permission'],
    ...['freellmapi','openrouter','openai','gemini','anthropic'].map(id =>
      [ENGINE_LABELS[id] + ' API key & model', id + '-api-key', 'test connection ' +
        ({freellmapi:'local gateway fetch',openrouter:'free paid fetch',openai:'gpt',anthropic:'anthropic claude',gemini:'google'}[id])]),
    ['Custom instructions', 'custom-system-prompt', 'global system prompt guidelines rules'],
    ['Suggested replies', 'sec-replies', 'tone length examples sites provider chatgpt claude gemini'],
    ['Email replies', 'email-reply.html', 'gmail style writing'],
    ['Frameworks', 'sec-frameworks', 'create edit import export template'],
    ['Library', 'sec-library', 'saved prompts favorites import export'],
    ['Site access', 'sec-sites', 'remove revoke permissions websites'],
    ['Usage & backup', 'sec-backup', 'preferences stats restore export import tokens'],
    ['Save new history', 'recordHistory', 'pause recording privacy off'],
    ['History limit', 'max-history', 'entries kept'],
    ['History', 'sec-history', 'clear search delete']
  ];
  const search = $('find-setting');
  const results = $('setting-results');
  const searchBox = search.closest('.settings-search');
  function closeSearch() {
    results.hidden = true;
    search.value = '';
  }
  function jump(id) {
    const node = $(id);
    const target = node.closest('.pc-keyrow') || node.closest('.control-row') || node;
    if (id === 'advanced-controls') node.querySelector('details').open = true;
    if (!target.matches('input,select,textarea,button,[tabindex]')) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: target.classList.contains('pc-section') ? 'start' : 'center' });
    syncSection();
  }
  search.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    results.replaceChildren();
    results.hidden = !query;
    if (!query) return;
    for (const [name, id, terms] of index) {
      if (!query.split(/\s+/).every(word => (name + ' ' + terms).toLowerCase().includes(word))) continue;
      const link = document.createElement('a');
      link.textContent = name;
      if (id === 'email-reply.html') {
        link.href = id;
        link.target = '_blank';
        link.rel = 'noopener';
      } else link.href = '#' + id;
      link.addEventListener('click', closeSearch);
      results.append(link);
    }
    if (!results.childElementCount) results.textContent = 'No matching settings. Try “model” or “history”.';
  });
  searchBox.addEventListener('keydown', e => {
    if (e.key === 'Escape') { closeSearch(); search.focus(); return; }
    if (results.hidden) return;
    if (e.key === 'Enter' && e.target === search) results.firstElementChild?.click();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      (e.key === 'ArrowUp' ? e.target === search ? results.lastElementChild : e.target.previousElementSibling || search :
        e.target === search ? results.firstElementChild : e.target.nextElementSibling || search)?.focus();
    }
  });
  searchBox.addEventListener('focusout', e => {
    if (!searchBox.contains(e.relatedTarget)) closeSearch();
  });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && el.modalBackdrop.hidden &&
        libEl.backdrop.hidden && libEl.varBackdrop.hidden && libEl.verBackdrop.hidden &&
        !e.target.closest('input,textarea,select,[contenteditable]')) {
      e.preventDefault();
      search.focus();
    }
  });
  document.addEventListener('click', e => {
    const link = e.target.closest('.pc-shell a[href^="#"], #setting-results a[href^="#"]');
    if (!link || e.ctrlKey || e.metaKey || e.shiftKey || !$(link.hash.slice(1))) return;
    e.preventDefault();
    if (location.hash !== link.hash) window.history.pushState(null, '', link.hash);
    jump(link.hash.slice(1));
  });
  if (location.hash && $(location.hash.slice(1))) jump(location.hash.slice(1));

  async function renderSites() {
    const sites = await getSites();
    const list = $('extra-sites');
    list.textContent = sites.length ? '' : 'No extra sites enabled.';
    for (const origin of sites) {
      const row = document.createElement('div');
      const remove = document.createElement('button');
      row.textContent = origin;
      remove.className = 'pc-btn pc-btn--secondary pc-btn--sm';
      remove.textContent = 'Remove access';
      remove.setAttribute('aria-label', 'Remove access to ' + origin);
      remove.onclick = async () => {
        if (!confirm('Disable the optimizer on ' + origin + '?')) return;
        remove.disabled = true;
        try {
          const reply = await chrome.runtime.sendMessage({ type: 'DISABLE_SITE', origin });
          if (!reply?.success) throw Error(reply?.error || 'Could not disable site');
          await renderSites();
          toast('Site disabled');
        } catch (err) {
          remove.disabled = false;
          toast(err.message, 'danger');
        }
      };
      row.append(remove);
      list.append(row);
    }
  }
  renderSites();
  $('discard-edits').onclick = () => {
    if (!confirm('Discard all unsaved changes? Saved themes and library edits will stay.')) return;
    isDirty = false;
    location.reload();
  };

  /* --------------------------------------------------------------- Save */
  el.saveBtn.addEventListener('click', async () => {
    if (el.saveBtn.disabled) return;
    const submitted = getFormState();
    const patch = Object.fromEntries(Object.entries(submitted).filter(([key, value]) => savedSnapshot[key] !== value));
    if(preferenceSnapshot!==preferences.snapshot()){
      try {Object.assign(patch,preferences.patch())}catch(e){toast(e.message,'danger');return}
    }
    if (!Object.keys(patch).length){preferenceSnapshot=preferences.snapshot();syncDirtyState();return}

    // A later edit belongs to the next save, even if the current write is still pending.
    const submittedPreferences = preferences.snapshot({afterSave:true});
    el.saveBtn.disabled = true;
    $('discard-edits').disabled = true;
    el.saveBtn.innerHTML = '<span class="pc-spinner"></span><span>Saving…</span>';
    try {
      for (const id of [submitted.fastModel, submitted.reasoningModel]) {
        if (id && !safeModel(id, submitted)) throw Error('Use valid model IDs without spaces or credentials.');
      }
      if ('freellmapiApiKey' in patch && /\s/.test(patch.freellmapiApiKey)) throw Error('Paste only the unified FreeLLMAPI key.');
      if ('freellmapiModel' in patch && patch.freellmapiModel && !safeModel(patch.freellmapiModel,submitted)) throw Error('Enter a model ID, without spaces or credentials.');
      if (patch.replyExample && (detectSecrets(patch.replyExample).length || Object.entries(submitted).some(
        ([name,value])=>name.endsWith('ApiKey') && value && patch.replyExample.includes(value))))
        throw Error('Remove credentials from the reply examples.');
      if ('maxHistoryItems' in patch) patch.maxHistoryItems = clampMaxHistory(patch.maxHistoryItems, 20);
      for (const engine of ['gemini', 'openai', 'anthropic', 'openrouter', 'freellmapi']) {
        const field = engine + 'Model';
        if (patch[field] === '') patch[field] = PROVIDER_DEFAULTS[engine].model;
      }
      const saved = await writeUserData('saveSettings', patch);
      preferences.saved(saved, patch);
      preferenceSnapshot = submittedPreferences;
      const current = getFormState();
      for (const [key, control] of Object.entries(getSettingControls())) {
        const value = saved[key];
        savedSnapshot[key] = key === 'maxHistoryItems' ? String(value) : value;
        if (current[key] !== submitted[key]) continue;
        if (control.setValue) control.setValue(value, { silent: true });
        else if (control.type === 'checkbox') control.checked = Boolean(value);
        else control.value = value;
      }
      geminiPreset.syncFromInput();
      openaiPreset.syncFromInput();
      anthropicPreset.syncFromInput();
      localGatewayPreset.syncFromInput();
      refreshOpenRouterOptions();
      refreshFallbackSlots();
      syncDirtyState();
      if (Object.keys(patch).some(k=>k.startsWith('freellmapi'))) resetGateway();
      cloudSyncApi?.scheduleAutoSync('settings');
      toast(isDirty ? 'Newer changes still need saving' : 'Settings saved');
    } catch (err) {
      toast(`Save failed: ${err.message}`, 'danger');
    } finally {
      el.saveBtn.disabled = false;
      $('discard-edits').disabled = false;
      el.saveBtn.innerHTML = `${icon('save', { size: 14 })}<span>Save changes</span>`;
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' &&
        el.modalBackdrop.hidden && libEl.backdrop.hidden && libEl.varBackdrop.hidden && libEl.verBackdrop.hidden &&
        !chainsApi?.isModalOpen()) {
      e.preventDefault();
      if (!el.saveBtn.disabled) el.saveBtn.click();
    }
  });

  const localKey = el.localGatewayApiKey;
  const localModel = el.localGatewayModelInput;
  const gatewayTest = $('gateway-test');
  let checkRevision = 0;
  function gatewayMessage(message, state = 'idle') {
    $('gateway-message').textContent = message;
    $('gateway-card').dataset.state = state;
    $('gateway-badge').textContent = {pending:'Testing…', ok:'Model verified', error:'Check model', idle:'Local gateway'}[state];
  }
  function resetGateway() {
    checkRevision++;
    const key = gatewayKey(localKey.value);
    const dirty = key !== savedSnapshot.freellmapiApiKey || localModel.value.trim() !== savedSnapshot.freellmapiModel ||
      Number(extraControls.freellmapiTimeout.value) !== savedSnapshot.freellmapiTimeout;
    gatewayMessage(!key ? 'Start FreeLLMAPI and paste your unified key.' :
      dirty ? 'Unsaved setup. Test the model or save changes without testing.' : 'Saved locally. Test to verify text generation.');
    const routing = extraControls.routeModels.checked;
    $('gateway-route').textContent = routing ? 'Routing is on. Fast and reasoning models can override this selection.' : '';
    $('gateway-route-link').hidden = !routing;
  }
  for (const input of [localKey,localModel,extraControls.freellmapiTimeout,extraControls.routeModels])
    input.addEventListener('input',resetGateway);
  function reveal(show) {
    localKey.type = show ? 'text' : 'password';
    $('gateway-reveal').textContent = show ? 'Hide' : 'Show';
    $('gateway-reveal').setAttribute('aria-pressed',String(show));
  }
  $('gateway-reveal').onclick = () => reveal(localKey.type === 'password');
  document.addEventListener('visibilitychange',()=>{if(document.hidden) reveal(false);});
  $('gateway-auto').onclick = () => {
    localModel.value='auto';
    localModel.dispatchEvent(new Event('input',{bubbles:true}));
    gatewayTest.focus();
  };
  async function testGateway() {
    if (gatewayTest.disabled || el.saveBtn.disabled || el.fetchLocalModelsBtn.disabled) return;
    const submitted = getFormState();
    const {freellmapiApiKey:apiKey, freellmapiTimeout:seconds}=submitted;
    const model = submitted.freellmapiModel || 'auto';
    if (!apiKey || /\s/.test(apiKey)) {
      gatewayMessage('Paste only the unified key from the FreeLLMAPI dashboard.', 'error'); localKey.focus(); return;
    }
    if (!safeModel(model,submitted)) {
      gatewayMessage('Use a chat model ID without spaces or credentials.', 'error');localModel.focus();return;
    }
    reveal(false);
    const revision=++checkRevision;
    gatewayTest.disabled = el.saveBtn.disabled = el.fetchLocalModelsBtn.disabled = true;
    const start=performance.now();
    gatewayMessage('Waiting for a reply from '+model+'…','pending');
    let writing=false;
    try {
      await verifyProvider('freellmapi',{ apiKey, model, timeoutMs:seconds*1000 });
      if (revision!==checkRevision) return;
      writing=true;
      const patch={freellmapiApiKey:apiKey,freellmapiModel:model,freellmapiTimeout:seconds};
      const saved=await writeUserData('saveSettings',patch);
      for(const field of Object.keys(patch)) savedSnapshot[field]=saved[field];
      if (revision!==checkRevision) { syncDirtyState(); return; }
      localKey.value=apiKey;
      localModel.value=model;
      localGatewayPreset.syncFromInput();
      syncDirtyState();
      const active=engineSelect.getValue()==='freellmapi';
      gatewayMessage(model+' replied in '+((performance.now()-start)/1000).toFixed(1)+' s. Setup saved.'+
        (active?'':' Select FreeLLMAPI under Engine & defaults to use it.'),'ok');
    } catch(error) {
      if (revision===checkRevision) gatewayMessage(writing ? 'Model replied, but settings could not be saved. Check browser storage.' :
        gatewayIssue(error)+' Setup was not saved.','error');
    } finally {
      gatewayTest.disabled = el.saveBtn.disabled = el.fetchLocalModelsBtn.disabled = false;
    }
  }
  resetGateway();

  const routeChecks = [...document.querySelectorAll('[data-check-route]')];
  const routeResult = $('route-result');
  let routeVersion = 0;
  for (const input of [localKey, localModel, extraControls.fastModel, extraControls.reasoningModel,
    extraControls.routeModels, extraControls.freellmapiTimeout]) {
    input.addEventListener('input', () => {
      routeVersion++;
      routeResult.textContent = '';
    });
  }
  for (const button of routeChecks) {
    button.onclick = async () => {
      const config = getFormState();
      const apiKey = config.freellmapiApiKey;
      const override = config[button.dataset.checkRoute];
      const model = override || config.freellmapiModel || 'auto';
      if (!apiKey || /\s/.test(apiKey)) {
        routeResult.textContent = 'Enter your unified key under API keys & models first.';
        return;
      }
      if (!safeModel(model, config)) {
        routeResult.textContent = 'Enter a valid model ID without spaces or credentials.';
        return;
      }
      const version = ++routeVersion;
      routeChecks.forEach(b => b.disabled = true);
      routeResult.textContent = 'Testing ' + model + '…';
      try {
        if (override) await verifyRoute({...config, routeModels:true}, 'freellmapi', model);
        if (version !== routeVersion) return;
        await verifyProvider('freellmapi', {apiKey, model, timeoutMs:config.freellmapiTimeout * 1000});
        if (version === routeVersion) routeResult.textContent = model + ' replied.' +
          (config.routeModels ? '' : ' Routing is off.');
      } catch (error) {
        if (version === routeVersion) routeResult.textContent = gatewayIssue(error);
      } finally {
        routeChecks.forEach(b => b.disabled = false);
      }
    };
  }

  /* ------------------------------------------------- Connection testing */
  /* One request builder for the real optimizer and the Test buttons, so a green
     Test means the same call will work, and a failure carries the provider's
     own message rather than a bare status code. */
  const KEY_FIELDS = {
    gemini: 'gemini-api-key',
    openai: 'openai-api-key',
    anthropic: 'anthropic-api-key',
    openrouter: 'openrouter-api-key',
    freellmapi: 'freellmapi-api-key'
  };
  const PROVIDER_NAMES = {
    gemini: 'Gemini',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    openrouter: 'OpenRouter',
    freellmapi: 'FreeLLMAPI'
  };

  document.querySelectorAll('[data-api]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const provider = btn.dataset.api;
      if (provider==='freellmapi') return testGateway();
      try {
        const apiKey = $(KEY_FIELDS[provider]).value.trim();
        if (!apiKey) throw new Error(`Enter a ${PROVIDER_NAMES[provider]} key first`);
        btn.disabled = true;
        btn.innerHTML = `<span class="pc-spinner"></span>`;
        const model = MODEL_FIELDS[provider].value.trim() || PROVIDER_DEFAULTS[provider].model;
        if (provider === 'openrouter' && !isFreeOpenRouterModel(model) &&
            !confirm('This OpenRouter connection test may incur charges. Send the test request?')) return;
        await verifyProvider(provider, { apiKey, model });
        toast(`${PROVIDER_NAMES[provider]} connection verified`);
      } catch (err) {
        toast(err.message, 'danger');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Test';
      }
    });
  });

  chainsApi = initChainsUI({
    getFrameworks,
    getLibrary,
    writeUserData,
    onLibraryChanged: refreshLibrary,
    onChanged: () => cloudSyncApi?.scheduleAutoSync('chains'),
    toast
  });
  await chainsApi.refresh();

  cloudSyncApi = initCloudSyncUI({
    getSettings,
    getLibrary,
    getFrameworks,
    getHistory,
    getTombstones,
    getPresets,
    getChains,
    writeUserData,
    onSynced: async () => {
      await Promise.all([refreshFrameworks(), refreshLibrary(), refreshHistory(), chainsApi.refresh()]);
    },
    toast
  });
});
