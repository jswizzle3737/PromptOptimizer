import { QUICK_ACTIONS,PROMPT_LANGUAGES } from '../shared/preferences.js';
import { mountRepoContext } from './repo-context.js';
import { mountEstimate } from '../shared/estimate.js';
import { projectHints } from '../shared/memory-search.js';
import { STATS, discoverModels, safeModel } from '../shared/local-tools.js';
import {
  getSettings, getHistory, getSites, takePendingPrompt, PROVIDER_DEFAULTS, isFreeOpenRouterModel
} from '../shared/storage.js';
import { getFrameworks, detectPromptIntent } from '../shared/frameworks.js';
import { createSelect, escapeHtml } from '../shared/select.js';
import { createThemeMenu, applyTheme, watchTheme, getTheme } from '../shared/theme-picker.js';
import { isEmoji, icon, hydrateIcons } from '../shared/icons.js';
import { engineOptions, ENGINE_LABELS, DEFAULT_ENGINE } from '../shared/engines.js';
import { getLibrary, getPresets, collectLabels, deriveTitle } from '../shared/library.js';
import { getChains, extractChainInputVariables, runOfflineChainStep, sanitizeOutputVar } from '../shared/chains.js';
import { createSaveSheet } from '../shared/save-sheet.js';
import { startRun, writeUserData } from '../shared/run-client.js';
import { withAnswers } from '../shared/clarify.js';
import {
  createResultActions, createClarifySheet, createSendNotice, createLibraryPicker,
  createUndoStack, bindEditableResult
} from '../shared/assist.js';
import { verifyProvider } from '../shared/optimizer-engine.js';
import { scorePrompt, contractTraitIds, reviewPromptIntent, intentReviewSummary } from '../shared/scorer.js';
import { getTargetProfile, TARGET_PROFILES } from '../shared/target-profiles.js';
import { createAdvancedControls, createResultTabs } from '../shared/pco-controls.js';
import { GMAIL_ORIGIN } from '../shared/email-draft.js';
import { captureFullPage, captureErrorMessage, screenshotFileName } from '../shared/full-page-capture.js';

import { requireProtectedStorageUI } from '../shared/storage-guard.js';

document.addEventListener('DOMContentLoaded', async () => {
  if (!(await requireProtectedStorageUI())) return;
  hydrateIcons(document);
  document.getElementById('open-memory').onclick=async ()=>{
    const draft=el.rawPrompt.value;
    const result=await chrome.runtime.sendMessage({type:'OPEN_MEMORY',input:{draft,text:state.latest || draft,type:'Prompt'}});
    if (result?.success) window.close();
  };

  const el = {
    frameworkBar: document.getElementById('framework-bar'),
    frameworkTabs: document.getElementById('framework-tabs'),
    themeSlot: document.getElementById('theme-toggle-slot'),
    engineSlot: document.getElementById('engine-slot'),
    rawPrompt: document.getElementById('raw-prompt'),
    targetBadge: document.getElementById('target-badge'),
    clearDraftBtn: document.getElementById('clear-draft-btn'),
    charCounter: document.getElementById('char-counter'),
    optimizeBtn: document.getElementById('optimize-btn'),
    loadingState: document.getElementById('loading-state'),
    loadingLabel: document.getElementById('loading-label'),
    resultText: document.getElementById('result-text'),
    resultPlaceholder: document.getElementById('result-placeholder'),
    techChips: document.getElementById('tech-chips'),
    qualityChip: document.getElementById('quality-chip'),
    variantChips: document.getElementById('variant-chips'),
    variantSlot: document.getElementById('variant-slot'),
    statusMessage: document.getElementById('status-message'),
    statusDot: document.getElementById('status-dot'),
    engineBadge: document.getElementById('engine-status-badge'),
    degradedNotice: document.getElementById('degraded-notice'),
    degradedTitle: document.getElementById('degraded-title'),
    degradedReason: document.getElementById('degraded-reason'),
    degradedSettingsBtn: document.getElementById('degraded-settings-btn'),
    copyBtn: document.getElementById('copy-btn'),
    saveBtn: document.getElementById('save-btn'),
    saveSlot: document.getElementById('save-slot'),
    optionsBtn: document.getElementById('options-btn'),
    historyToggle: document.getElementById('history-toggle-btn'),
    historyView: document.getElementById('history-view'),
    mainView: document.getElementById('main-view'),
    historyList: document.getElementById('history-list'),
    clearHistoryBtn: document.getElementById('clear-history-btn'),
    siteRow: document.getElementById('site-row'),
    siteText: document.getElementById('site-text'),
    siteToggle: document.getElementById('site-toggle-btn'),
    toast: document.getElementById('toast'),
    libraryToggle: document.getElementById('library-toggle-btn'),
    librarySlot: document.getElementById('library-slot'),
    contextToggle: document.getElementById('context-toggle'),
    deepenToggle: document.getElementById('deepen-toggle'),
    intentBar: document.getElementById('intent-bar'),
    askFirstBtn: document.getElementById('ask-first-btn'),
    secretSlot: document.getElementById('secret-slot'),
    clarifySlot: document.getElementById('clarify-slot'),
    resultActionsSlot: document.getElementById('result-actions-slot'),
    setupCard: document.getElementById('setup-card'),
    setupText: document.getElementById('setup-text'),
    setupProviderSlot: document.getElementById('setup-provider-slot'),
    setupKey: document.getElementById('setup-key'),
    setupKeyLink: document.getElementById('setup-key-link'),
    setupDismissBtn: document.getElementById('setup-dismiss-btn'),
    setupSaveBtn: document.getElementById('setup-save-btn')
  };

  const state = {
    framework: 'smart-expand',
    engine: DEFAULT_ENGINE,
    theme: 'dark',
    host: null,
    latest: '',
    /* What the result on screen came from, so a saved prompt records it. */
    original: '',
    resultEngine: '',
    resultFramework: '',
    busy: false,
    historyOpen: false,
    variantCount: 1,
    variants: [],
    /* The full result on screen (null for a library prompt or history). */
    lastData: null
  };

  const resultTabs = createResultTabs({ container: document.getElementById('result-tabs-slot'), output: el.resultText.closest('.pc-output__box'),
    onRestore(text){pushUndoSnapshot();el.resultText.textContent=text;el.resultText.dispatchEvent(new Event('input'));updateResultTabs()} });
  const repo = mountRepoContext({
    draft: el.rawPrompt, result: () => state.latest, optimize,
    onCopy: () => { recordAcceptance(); toast('Copied with files', 'success'); }
  });
  function updateResultTabs(editing=false) {
    repo.refresh();
    document.getElementById('repo-button').disabled = state.busy;
    document.getElementById('repo-result').disabled = state.busy;
    resultTabs.refresh(state.latest,state.original,state.busy,state.lastData,editing);
    insert.hidden=!destination || !state.latest;
    insert.disabled=el.saveBtn.disabled=el.copyBtn.disabled=state.busy || !state.latest.trim();
  }
  // Scope work to the conversation without storing a browsing URL in the key.
  const sessionTab = await activeTab();
  const namespace = JSON.stringify([sessionTab?.id ?? 'standalone', sessionTab?.url || '']);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(namespace));
  const SESSION_KEY = 'promptcraft_popup_session.' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const undoStack = createUndoStack(25);

  /* ---------------------------------------------------------------- Toast */
  let toastTimer;
  function toast(msg, tone = 'neutral') {
    const toneIcon = { success: 'check', danger: 'alert', neutral: 'info' }[tone] || 'info';
    el.toast.innerHTML = `${icon(toneIcon, { size: 13 })}<span>${escapeHtml(msg)}</span>`;
    el.toast.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.remove('is-visible'), 2600);
  }

  /**
   * The status dot only carries meaning when it has a tone. "Ready" is neutral:
   * a green dot before anything has happened claims a success that never occurred.
   */
  function setStatus(text, tone = 'neutral') {
    el.statusMessage.textContent = text;
    el.statusDot.className = 'pc-status-dot' +
      (tone === 'success' ? ' pc-status-dot--success'
        : tone === 'warning' ? ' pc-status-dot--warning'
          : tone === 'danger' ? ' pc-status-dot--danger' : '');
  }

  function updateClearDraftVisibility() {
    el.clearDraftBtn.hidden = !(el.rawPrompt.value || state.latest || undoStack.canUndo());
  }

  let sessionSaveTimer = null, fromChat = false;
  async function saveSession() {
    if (fromChat) return; // Keep the toolbar scratch draft separate from the live composer.
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = null;
    if (!chrome.storage?.session) return;
    try {
      if (!el.rawPrompt.value && !state.latest && !undoStack.canUndo()) {
        await chrome.storage.session.remove(SESSION_KEY);
        return;
      }
      await chrome.storage.session.set({
        [SESSION_KEY]: {
          rawPrompt: el.rawPrompt.value,
          framework: state.framework,
          latest: state.latest,
          original: state.original,
          resultEngine: state.resultEngine,
          resultFramework: state.resultFramework,
          lastData: state.lastData,
          variants: state.variants,
          scoreBefore: scoreBefore(),
          undoStack: undoStack.toJSON()
        }
      });
    } catch {}
  }

  function scheduleSessionSave() {
    updateClearDraftVisibility();
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = setTimeout(() => { saveSession(); }, 180);
  }

  // Flush before Chrome tears down the short-lived popup.
  function flushDraft() { if (sessionSaveTimer !== null) saveSession(); }
  window.addEventListener('pagehide', flushDraft);
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushDraft(); });

  /* -------------------------------------------------------------- Theming */
  const settings = await getSettings();
  const switches = {
    suggestedRepliesEnabled: document.getElementById('replies-toggle'),
    enableFloatingWidget: document.getElementById('widget-toggle'),
    quickRepairEnabled: document.getElementById('repair-toggle')
  };
  for (const [key,control] of Object.entries(switches)) {
    control.checked = settings[key] !== false;
    control.disabled = false;
    control.onchange = async () => {
      const enabled = control.checked;
      control.disabled = true;
      try {
        await writeUserData('saveSettings', { [key]: enabled });
        if (key === 'suggestedRepliesEnabled') {
          const saved = await getSettings();
          const anySite = saved.repliesChatGPT || saved.repliesClaude || saved.repliesGemini;
          toast(!enabled ? 'Replies off.' : !anySite ? 'Replies paused. Choose sites in Settings.' :
            'Replies on. Continue is local. Approve suggestions in each chat.');
        }
      } catch (error) {
        control.checked = !enabled;
        toast(error.message,'danger');
      } finally { control.disabled = false; }
    };
  }

  const localPanel = document.getElementById('local-panel');
  const health = document.getElementById('local-state');
  const check = document.getElementById('local-check');
  const models = document.getElementById('local-model');
  const grammar = document.getElementById('fix-grammar');
  let generation = 0, poll;
  async function refreshLocal() {
    clearTimeout(poll);
    const revision = ++generation;
    localPanel.hidden = state.engine !== 'freellmapi';
    if (localPanel.hidden || document.hidden) return;
    const s = await getSettings();
    const usage = (await chrome.storage.local.get(STATS))[STATS];
    if (revision !== generation) return;
    const key = s.freellmapiApiKey.trim();
    const current = safeModel(s.freellmapiModel,s) ? s.freellmapiModel : 'auto';
    function list(ids) {
      const last = usage?.lastLocalModel;
      const options = new Set([current, ...(safeModel(last,s)?[last]:[]), ...ids, 'auto']);
      models.replaceChildren(...Array.from(options,id=>new Option(id+(id===last?' · last used':''),id)));
      models.value = current;
    }
    list([]);
    models.disabled = !key;
    check.disabled = !!key;
    check.textContent = key ? 'Retry' : 'Set up';
    health.dataset.state = 'pending';
    health.textContent = key ? 'Connecting…' : 'Key needed';
    if (!key) return;
    try {
      const ids = await discoverModels(key);
      if (revision !== generation) return;
      list(ids);
      const missing = current !== 'auto' && !ids.includes(current);
      health.textContent = missing ? 'Unlisted' : 'Online';
      health.title = 'Gateway reachable · '+ids.length+' models listed. Test generation in Settings → API keys & models.';
      health.dataset.state = missing ? 'offline' : 'ok';
      check.textContent = 'Refresh';
    } catch(error) {
      if (revision !== generation) return;
      health.dataset.state = 'offline';
      health.textContent = /key/i.test(error.message) ? 'Check key' : 'Offline';
      health.title = error.message;
    } finally {
      if (revision === generation) {
        check.disabled = false;
        poll = setTimeout(refreshLocal,health.dataset.state==='ok'?30000:10000);
      }
    }
  }
  check.onclick = () => check.textContent==='Set up' ? chrome.tabs.create({url:chrome.runtime.getURL('options/options.html#sec-keys')}) : refreshLocal();
  models.onchange = async () => {
    models.disabled = true;
    try { await writeUserData('saveSettings',{freellmapiModel:models.value}); }
    catch(error){ toast(error.message,'danger'); }
    finally { refreshLocal(); }
  };
  document.addEventListener('visibilitychange', refreshLocal);

  state.theme = settings.theme || 'dark';
  applyTheme(document.documentElement, state.theme);

  const themeMenu = createThemeMenu({
    value: state.theme,
    onChange: async id => {
      state.theme = id;
      applyTheme(document.documentElement, id);
      await writeUserData('saveSettings', { theme: id });
      toast(`${getTheme(id).name} design`, 'success');
    }
  });
  el.themeSlot.appendChild(themeMenu.element);

  watchTheme(id => {
    if (id !== state.theme) {
      state.theme = id;
      applyTheme(document.documentElement, id);
      themeMenu.setValue(id, { silent: true });
    }
  });

  /* ------------------------------------------------------------- Controls */
  let engineRevision = 0;
  const engineSelect = createSelect({
    options: engineOptions(),
    value: settings.preferredEngine || DEFAULT_ENGINE,
    placement: 'up',
    label: 'Optimization engine',
    /* Persisted: the engine picked here is the one the in-page panel uses on
       every other site — a per-run choice silently reverted to the default there. */
    onChange: async v => {
      const revision = ++engineRevision;
      state.engine = v;refreshTools();
      refreshLocal();
      // Do not leave a pasted credential visible while the destination changes.
      el.setupKey.value = '';
      el.setupCard.hidden = true;
      try {
        const saved = await writeUserData('saveSettings', { preferredEngine: v });
        if (revision === engineRevision) await refreshSetupCard(saved);
      } catch (error) {
        const saved = await getSettings();
        if (revision !== engineRevision) return;
        state.engine = saved.preferredEngine;
        engineSelect.setValue(state.engine, { silent: true });
        refreshLocal();
        await refreshSetupCard(saved);
        toast(error.message, 'danger');
      }
    }
  });
  state.engine = engineSelect.getValue();
  refreshLocal();
  el.engineSlot.appendChild(engineSelect.element);

  /* Variant count: how many alternative rewrites each optimization produces.
     Persisted so the in-page panel picks the same number up. */
  state.variantCount = Math.max(1, Math.min(3, parseInt(settings.variantCount, 10) || 1));
  const variantSelect = createSelect({
    options: [
      { value: '1', label: 'Single' },
      { value: '2', label: 'Two' },
      { value: '3', label: 'Three' }
    ],
    value: String(state.variantCount),
    placement: 'up',
    label: 'Rewrite variants',
    onChange: async v => {
      state.variantCount = parseInt(v, 10) || 1;
      estimate.refresh();
      try {
        await writeUserData('saveSettings', { variantCount: state.variantCount });
      } catch (error) {
        state.variantCount = (await getSettings()).variantCount;
        variantSelect.setValue(String(state.variantCount), { silent: true });
        toast(error.message, 'danger');
      }
    }
  });
  el.variantSlot.appendChild(variantSelect.element);
  const advancedSlot = document.getElementById('advanced-slot');
  let preferredTarget = settings.preferredTarget;
  const advanced = createAdvancedControls({
    container: advancedSlot, value: settings, draft: el.rawPrompt,
    async onChange(patch) {
      try {
        const saved = await writeUserData('saveSettings', patch);
        advanced.update(saved);
        preferredTarget = saved.preferredTarget;
        refreshTargetBadge();
      } catch (error) { toast('Could not save optimization controls: ' + error.message, 'danger'); }
    }
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.promptcraft_settings?.newValue) return;
    const next = changes.promptcraft_settings.newValue;
    for (const [key,control] of Object.entries(switches)) control.checked=next[key]!==false;
    const old = changes.promptcraft_settings.oldValue || {};
    if (next.variantCount !== old.variantCount) {
      state.variantCount = next.variantCount || 1;
      variantSelect.setValue(String(state.variantCount), { silent: true });
    }
    if (next.includePageContext !== old.includePageContext) el.contextToggle.checked = next.includePageContext === true;
    if (next.freellmapiApiKey!==old.freellmapiApiKey || next.freellmapiModel!==old.freellmapiModel) refreshLocal();
    advanced.update(next);
    preferredTarget = next.preferredTarget;
    refreshTargetBadge();
  });

  const byId=id=>document.getElementById(id);
  const profile=byId('profile'), action=byId('task-action'), workflow=byId('workflow'), lang=byId('language');
  const actionLabel=id=>QUICK_ACTIONS.find(a=>a.id===id)?.label || 'Optimize';
  profile.replaceChildren(new Option('No profile',''),...settings.profiles.map(p=>new Option(p.name,p.id)));
  profile.value=settings.activeProfile;
  workflow.replaceChildren(...settings.workflows.map(w=>new Option(w.name,w.id)));
  lang.replaceChildren(...PROMPT_LANGUAGES.slice(1).map(s=>new Option(s,s)));
  if(settings.outputLanguage!=='Auto')lang.value=settings.outputLanguage;
  action.replaceChildren(new Option('Default',''),...QUICK_ACTIONS.filter(a=>a.id!=='workflow'||settings.workflows.length).map(a=>new Option(a.label,a.id)));
  const simple=()=>document.body.dataset.view==='simple';
  const plan=()=>({engine:state.engine,quickAction:action.value||(simple()?'improve':undefined),
    profileId:profile.value,workflowId:workflow.value,variantCount:simple()||action.value==='workflow'||(action.value&&state.engine==='offline')?1:state.variantCount,
    language:lang.value,instruction:action.value==='custom'?byId('instructions').value:'',
    context:el.contextToggle.checked});
  const estimate=mountEstimate({container:byId('estimate-slot'),draft:el.rawPrompt,read:plan});
  let generated='', accepted=false, destination=null;
  function recordAcceptance(){
    if (chrome.extension?.inIncognitoContext || sessionTab?.incognito || !generated || accepted || !state.latest) return;
    accepted=true;
    chrome.runtime.sendMessage({type:'ACCEPT_REWRITE',quickAction:state.lastData?.quickAction,
      edited:state.latest!==generated,delta:Math.min(100,100*(state.latest.length/generated.length-1))}).catch(()=>{});
  }
  const insert=byId('insert-btn');
  async function probe(){
    if (sessionTab?.id==null) return;
    try {
      const reply=await chrome.tabs.sendMessage(sessionTab.id,{type:'PO_PROBE_INSERT'},{frameId:0});
      destination=reply?.ok?reply:null;updateResultTabs();return reply?.draft;
    } catch {destination=null;insert.hidden=true}
  }
  insert.onclick=async()=>{
    if(!destination || !state.latest || state.busy)return;
    if(destination.hasDraft && !confirm(destination.selection?'Replace the selected text?':'Replace the existing chat draft?')) return;
    insert.disabled=true;
    try{
      const reply=await chrome.tabs.sendMessage(sessionTab.id,{type:'PO_INSERT',token:destination.token,text:state.latest},{frameId:0});
      if(!reply?.ok)throw Error(reply?.error||'Could not insert. Copy the rewrite instead.');
      recordAcceptance();await saveSession();window.close();
    }catch(error){destination=null;insert.hidden=true;toast(error.message,'danger')}
  };
  function refreshTools(){
    byId('view-engine').textContent=(ENGINE_LABELS[state.engine]||state.engine)+' ▾';
    byId('tools-summary').textContent=[profile.value && profile.selectedOptions[0]?.text,action.value && actionLabel(action.value)].filter(Boolean).join(' · ')||'Profile, language & workflows';
    byId('instructions').parentElement.hidden=action.value!=='custom';
    lang.parentElement.hidden=action.value!=='translate';
    workflow.parentElement.hidden=byId('workflow-steps').hidden=action.value!=='workflow';
    byId('workflow-steps').textContent=settings.workflows.find(w=>w.id===workflow.value)?.steps.map(actionLabel).join(' → ')||'';
    if(!state.busy)el.optimizeBtn.lastElementChild.textContent=action.value?actionLabel(action.value):simple()?'Improve my prompt':'Optimize';
    estimate.refresh();
  }
  function view(mode,save=false){
    document.body.dataset.view=mode;
    for(const id of ['simple','advanced'])byId('view-'+id).setAttribute('aria-pressed',String(mode===id));
    if(save){action.value='';writeUserData('saveSettings',{uiMode:mode}).catch(e=>toast(e.message,'danger'))}
    refreshTools();el.mainView.scrollTop=0;
  }
  byId('view-simple').onclick=()=>view('simple',true);
  byId('view-advanced').onclick=()=>view('advanced',true);
  byId('view-engine').onclick=()=>{view('advanced',true);el.engineSlot.querySelector('button')?.focus()};
  byId('more-options').onchange=refreshTools;
  el.contextToggle.addEventListener('change',refreshTools);
  for(const b of document.querySelectorAll('[data-run]'))b.onclick=()=>optimize(b.dataset.run);
  view(settings.uiMode);
  let hintTimer,hintController;
  const hint=byId('project-hint');
  hint.onclick=()=>byId('open-memory').click();
  function matchDraft(){
    hint.hidden=true;clearTimeout(hintTimer);hintController?.abort();
    const controller=hintController=new AbortController();
    hintTimer=setTimeout(async()=>{
      try{
        const [match]=await projectHints({draft:el.rawPrompt.value},controller.signal);
        if(match && !controller.signal.aborted){
          hint.textContent='Review project match · '+match.name;
          hint.hidden=false;
        }
      } catch { /* Optional local matching. */ }
    },400);
  }
  el.rawPrompt.addEventListener('input',matchDraft);
  async function useOffline(){
    const saved=await writeUserData('saveSettings',{onboardingComplete:true,preferredEngine:'offline',setupDismissed:false,uiMode:'simple'});
    state.engine='offline';engineSelect.setValue('offline',{silent:true});refreshLocal();
    view('simple');await refreshSetupCard(saved);el.rawPrompt.focus();
  }
  const launchDraft=probe();


  /* ----------------------------------------------------------- Frameworks */
  const frameworks = await getFrameworks();
  if (settings.autoFramework) frameworks.unshift({id:'auto', name:'Auto', icon:'🧭', tagline:'Choose a framework for this draft'});
  const valid = id => frameworks.some(f => f.id === id);
  state.framework = settings.autoFramework ? 'auto' : valid(settings.preferredFramework)
    ? settings.preferredFramework
    : (frameworks[0]?.id || 'smart-expand');

  function renderFrameworkTabs() {
    el.frameworkTabs.innerHTML = '';
    frameworks.forEach(fw => {
      const selected = fw.id === state.framework;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'pc-segmented__item';
      tab.setAttribute('role', 'tab');
      tab.dataset.framework = fw.id;
      tab.setAttribute('aria-selected', String(selected));
      tab.setAttribute('tabindex', selected ? '0' : '-1');
      tab.title = [isEmoji(fw.icon) ? fw.icon : '', fw.name, fw.tagline].filter(Boolean).join(' ');
      tab.innerHTML =
        `<span class="pc-segmented__icon">${icon(fw.icon, { size: 13 })}</span>` +
        `<span>${escapeHtml(fw.name)}</span>`;
      el.frameworkTabs.appendChild(tab);
    });
  }
  renderFrameworkTabs();

  function selectFrameworkTab(id, { focus = false } = {}) {
    const tabs = [...el.frameworkTabs.querySelectorAll('.pc-segmented__item')];
    const target = tabs.find(t => t.dataset.framework === id);
    if (!target) return;
    tabs.forEach(t => {
      const selected = t === target;
      t.setAttribute('aria-selected', String(selected));
      t.setAttribute('tabindex', selected ? '0' : '-1');
    });
    if (action.value) {action.value='';refreshTools()}
    state.framework = id;
    if (focus) target.focus();
    scheduleSessionSave();
    if (!state.busy && state.latest && state.resultFramework && state.framework !== state.resultFramework) {
      setStatus(`Switched to ${target.lastElementChild.textContent.trim()} — click Optimize to rewrite`, 'neutral');
    }
  }

  el.frameworkTabs.addEventListener('click', e => {
    const tab = e.target.closest('.pc-segmented__item');
    if (tab) selectFrameworkTab(tab.dataset.framework);
  });

  el.frameworkTabs.addEventListener('keydown', e => {
    const tabs = [...el.frameworkTabs.querySelectorAll('.pc-segmented__item')];
    if (!tabs.length) return;
    const idx = tabs.indexOf(document.activeElement);
    if (idx === -1) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx === -1) return;
    e.preventDefault();
    selectFrameworkTab(tabs[nextIdx].dataset.framework, { focus: true });
  });

  /* ------------------------------------------------------- Input feedback */
  function updateIntentBar() {
    if (!el.intentBar) return;
    const text = el.rawPrompt.value.trim();
    if (text.length < 8) {
      el.intentBar.hidden = true;
      el.intentBar.textContent = '';
      return;
    }
    const analysis = detectPromptIntent(text, frameworks.filter(f => f.id !== 'auto'));
    const recFw = frameworks.find(f => f.id === analysis.recommendedFramework);
    const parts = [
      `Intent: ${analysis.intent}`,
      `Complexity: ${analysis.complexity}`,
      analysis.signal ? `Domain: ${analysis.signal}` : '',
      recFw ? `Suggested: ${recFw.name}` : ''
    ].filter(Boolean);
    el.intentBar.innerHTML = parts.map(p => `<span class="pc-badge pc-badge--mono">${escapeHtml(p)}</span>`).join('');
    el.intentBar.hidden = false;
  }

  let draftRevision = 0;
  el.rawPrompt.addEventListener('input', () => {
    draftRevision++;
    if (state.busy || state.latest || state.lastData) {
      currentRun?.cancel();
      stopWaitTimer();
      resetOutput();
      setStatus('Draft changed. Optimize again.', 'neutral');
    }
    el.charCounter.textContent = String(el.rawPrompt.value.length);
    updateIntentBar();
    scheduleSessionSave();
  });

  function resetOutput() {
    generated='';resultTabs.clear();hint.hidden=true;el.resultPlaceholder.dataset.empty='';
    state.latest = '';
    state.original = '';
    state.resultEngine = '';
    state.resultFramework = '';
    state.lastData = null;
    state.variants = [];
    undoStack.clear();
    editableCtrl.setEditable(false);
    el.resultText.textContent = '';
    updateResultTabs();
    el.resultText.hidden = true;
    el.resultPlaceholder.hidden = false;
    el.loadingState.hidden = true;
    el.degradedNotice.hidden = true;
    el.engineBadge.hidden = true;
    el.engineBadge.title = '';
    el.qualityChip.hidden = true;
    el.variantChips.hidden = true;
    el.techChips.hidden = true;
    resultActions.clearCustomInput();
    resultActions.update(actionState());
    secretNotice.hide();
    saveSheet.close();
    clarifySheet.close();
  }

  async function clearWorkspace() {
    if (state.busy) return;
    repo.reset();
    draftRevision++;
    clearTimeout(sessionSaveTimer);
    sessionSaveTimer = null;
    el.rawPrompt.value = '';
    el.charCounter.textContent = '0';
    updateIntentBar();
    resetOutput();
    updateClearDraftVisibility();
    setStatus('Ready', 'neutral');
    try { if (!fromChat) await chrome.storage.session?.remove?.(SESSION_KEY); } catch {}
    el.rawPrompt.focus();
  }
  el.clearDraftBtn.addEventListener('click', clearWorkspace);

  /* --------------------------------------------------------------- Shell */
  el.optionsBtn.addEventListener('click', async () => {
    await saveSession();
    chrome.runtime.openOptionsPage();
  });
  el.degradedSettingsBtn.addEventListener('click', async () => {
    await saveSession();
    chrome.runtime.openOptionsPage();
  });

  /* ------------------------------------------------------------- History */
  async function renderHistory() {
    const items = await getHistory();
    el.historyList.innerHTML = '';

    if (items.length === 0) {
      el.historyList.innerHTML = `
        <div class="pc-empty">
          <span class="pc-empty__icon">${icon('clock', { size: 16 })}</span>
          <span class="pc-empty__title">Nothing yet</span>
          <span class="pc-empty__desc">Optimized prompts will be listed here.</span>
        </div>`;
      return;
    }

    items.forEach(item => {
      const row = document.createElement('div');
      row.className = 'pc-history__item';
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      const time = new Date(item.timestamp).toLocaleString([], {
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
      });
      const engineLabel = ENGINE_LABELS[item.engine] || item.engine || '';
      row.innerHTML = `
        <div class="pc-history__meta">
          <span>${escapeHtml(item.framework || '')}</span>
          <span class="pc-history__rule"></span>
          <span>${escapeHtml(item.degraded ? `${engineLabel} · offline` : engineLabel)}</span>
          <span class="pc-history__rule"></span>
          <span>${escapeHtml(time)}</span>
        </div>
        <div class="pc-history__preview">${escapeHtml(item.original || '')}</div>
      `;
      const restore = () => {
        repo.reset();
        pushUndoSnapshot();
        stopWaitTimer();
        el.rawPrompt.value = item.original || '';
        el.charCounter.textContent = String(el.rawPrompt.value.length);
        generated='';resultTabs.clear();
        state.latest = item.optimized || '';
        state.original = item.original || '';
        state.resultEngine = item.engine || '';
        state.resultFramework = item.framework || '';
        state.lastData = null;
        state.variants = [];
        el.degradedNotice.hidden = true;
        el.engineBadge.hidden = !state.resultEngine;
        if (state.resultEngine) {
          el.engineBadge.textContent = ENGINE_LABELS[state.resultEngine] || state.resultEngine;
          el.engineBadge.className = 'pc-badge pc-badge--mono ' + (item.degraded ? 'pc-badge--warning' : 'pc-badge--accent');
          el.engineBadge.title = '';
        } else {
          el.engineBadge.title = '';
        }
        el.variantChips.hidden = true;
        el.techChips.hidden = true;
        if (state.latest) {
          const rule = scorePrompt(state.latest, { traitIds: contractTraitIds(state.resultFramework || state.framework) });
          renderQualityChip({ before: null, after: rule.score, missed: rule.missed, method: 'rules' });
        } else {
          el.qualityChip.hidden = true;
        }
        showResult(state.latest);
        editableCtrl.setEditable(Boolean(state.latest && !state.busy));
        resultActions.update(actionState());
        // The producing provider is result metadata, not permission to route
        // future drafts to that provider. Keep the selected engine intact.
        updateClearDraftVisibility();
        scheduleSessionSave();
        setHistoryOpen(false);
        el.rawPrompt.focus();
      };
      row.addEventListener('click', restore);
      row.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); restore(); }
      });
      el.historyList.appendChild(row);
    });
  }

  function showResult(text) {
    if (!text) return;
    stopWaitTimer();
    el.resultPlaceholder.hidden = true;
    el.resultText.hidden = false;
    el.resultText.textContent = text;
    updateResultTabs();
  }

  function setHistoryOpen(open) {
    state.historyOpen = open;
    el.historyView.hidden = !open;
    el.mainView.hidden = open;
    byId('statusbar').hidden=byId('view-bar').hidden=open;
    el.historyToggle.setAttribute('aria-pressed', String(open));
    el.historyToggle.classList.toggle('is-active', open);
    if (open) {
      renderHistory();
      if (libraryPicker.isOpen()) setLibraryOpen(false);
    }
  }

  el.historyToggle.addEventListener('click', () => setHistoryOpen(!state.historyOpen));

  /* Clear-all is destructive and irreversible, so it asks once. */
  let clearArmed = false;
  let clearTimer;
  el.clearHistoryBtn.addEventListener('click', async () => {
    if (!clearArmed) {
      clearArmed = true;
      el.clearHistoryBtn.textContent = 'Confirm?';
      clearTimer = setTimeout(() => {
        clearArmed = false;
        el.clearHistoryBtn.textContent = 'Clear all';
      }, 3000);
      return;
    }
    clearTimeout(clearTimer);
    clearArmed = false;
    el.clearHistoryBtn.textContent = 'Clear all';
    await writeUserData('clearHistory');
    await renderHistory();
    toast('History cleared', 'success');
  });

  /* ------------------------------------------------------------ Optimize */
  /* While a request runs, the Optimize button becomes Cancel. */
  let currentRun = null;
  let waitTimer = null;

  function stopWaitTimer() {
    clearInterval(waitTimer);
    waitTimer = null;
    el.loadingState.hidden = true;
  }

  function startWaitTimer(label, tone = 'neutral') {
    stopWaitTimer();
    let sec = 0;
    el.loadingLabel.textContent = label;
    el.loadingState.hidden = false;
    waitTimer = setInterval(() => {
      sec += 1;
      const text = `${label} (${sec}s)`;
      el.loadingLabel.textContent = text;
      if (state.busy) setStatus(text, tone);
    }, 1000);
  }

  function setBusy(busy) {
    state.busy = busy;
    updateResultTabs();
    el.optimizeBtn.innerHTML = busy
      ? `${icon('close', { size: 14 })}<span>Cancel</span>`
      : `${icon('wand', { size: 14 })}<span>Optimize</span>`;
    el.optimizeBtn.title = busy ? 'Stop this request' : 'Optimize prompt (Ctrl+Enter)';
    refreshTools();
    el.askFirstBtn.disabled = grammar.disabled = busy;
    for (const b of document.querySelectorAll('[data-run]')) b.disabled=busy;
    editableCtrl.setEditable(Boolean(state.latest && !busy));
    resultActions.update({ ...actionState(), busy });
  }

  /** Tell the truth about a degraded result rather than painting it as success. */
  function showDegraded(data) {
    const requested = ENGINE_LABELS[data.requestedEngine] || data.requestedEngine || 'That engine';
    el.degradedTitle.textContent = `${requested} unavailable — offline template used`;
    el.degradedReason.textContent = data.degradedReason
      ? `${data.degradedReason} The output below is a local template, not a model response.`
      : 'The output below is a local template, not a model response.';
    el.degradedNotice.hidden = false;
  }

  /* Technique chips: what the optimizer added and why, shown under the result.
     textContent, not innerHTML — chip labels arrive over messaging. */
  function renderTechChips(chips) {
    el.techChips.innerHTML = '';
    if (!Array.isArray(chips) || chips.length === 0) {
      el.techChips.hidden = true;
      return;
    }
    for (const chip of chips) {
      const span = document.createElement('span');
      span.className = 'pc-badge pc-badge--mono';
      span.textContent = String(chip?.label ?? '');
      if (chip?.detail) span.title = String(chip.detail);
      el.techChips.appendChild(span);
    }
    el.techChips.hidden = false;
  }

  function renderQualityChip(score) {
    const after = score?.ruleScore ?? score?.after;
    if (typeof after !== 'number') {
      el.qualityChip.hidden = true;
      return;
    }
    const before = typeof score?.before === 'number' ? score.before : null;
    el.qualityChip.textContent = before != null ? `Framework coverage ${before}→${after}` : `Framework coverage ${after}/100`;
    const bits = ['Checks which framework elements are present', 'Use Ask me first to identify missing details'];
    if (Array.isArray(score.missed) && score.missed.length) {
      bits.push(`not shown: ${score.missed.map(t => t.label).join(', ')}`);
    }
    const intent = state.original && state.latest ? reviewPromptIntent(state.original, state.latest) : null;
    if (intent) {
      bits.push(intentReviewSummary(intent));
    }
    el.qualityChip.title = bits.join(' · ');
    el.qualityChip.className = 'pc-badge pc-badge--mono ' +
      (intent?.missingCount || intent?.conflictCount || intent?.limited ? 'pc-badge--warning' : after >= 80 ? 'pc-badge--success' : after >= 55 ? 'pc-badge--accent' : 'pc-badge--warning');
    el.qualityChip.hidden = false;
  }

  /* The "before" half of the quality chip; kept across variant switches and manual edits. */
  function scoreBefore() {
    const m = el.qualityChip.textContent.match(/Framework coverage (\d+)/);
    return m ? parseInt(m[1], 10) : null;
  }

  function currentSnapshot() {
    if (!state.latest) return null;
    return {
      text: state.latest,
      original: state.original,
      engine: state.resultEngine,
      framework: state.resultFramework,
      data: state.lastData,
      variants: state.variants.slice(),
      scoreBefore: scoreBefore()
    };
  }

  function pushUndoSnapshot(snap = currentSnapshot()) {
    if (snap && undoStack.push(snap)) {
      updateClearDraftVisibility();
      resultActions.update({ ...actionState(), busy: state.busy });
    }
  }

  function restoreSnapshot(snap, { statusText = 'Reverted change' } = {}) {
    if (!snap) return;
    stopWaitTimer();
    state.lastData = snap.data || null;
    state.latest = snap.text || '';
    state.original = snap.original || '';
    state.resultEngine = snap.engine || '';
    state.resultFramework = snap.framework || state.framework;
    state.variants = Array.isArray(snap.variants) ? snap.variants.slice() : [];
    el.resultText.textContent = state.latest;
    updateResultTabs();
    el.resultText.hidden = !state.latest;
    el.resultPlaceholder.hidden = Boolean(state.latest);
    el.degradedNotice.hidden = !(state.lastData?.degraded);
    if (state.resultEngine && state.lastData) {
      el.engineBadge.textContent = ENGINE_LABELS[state.resultEngine] || state.resultEngine;
      el.engineBadge.className = 'pc-badge pc-badge--mono ' +
        (state.lastData.degraded ? 'pc-badge--warning' : 'pc-badge--accent');
      if (state.lastData.fallbackReason) {
        const requested = ENGINE_LABELS[state.lastData.requestedEngine] || state.lastData.requestedEngine;
        const sameProvider = state.lastData.engine === state.lastData.requestedEngine;
        el.engineBadge.title = sameProvider && state.lastData.requestedModel
          ? `${requested} (${state.lastData.requestedModel}) failed: ${state.lastData.fallbackReason}`
          : `${requested} failed: ${state.lastData.fallbackReason}`;
      } else {
        el.engineBadge.title = state.lastData.model
          ? `${ENGINE_LABELS[state.resultEngine] || state.resultEngine} (${state.lastData.model})`
          : '';
      }
      el.engineBadge.hidden = false;
    } else {
      el.engineBadge.title = '';
      el.engineBadge.hidden = true;
    }
    renderVariantChips();
    renderTechChips(state.lastData?.techniques);
    if (state.lastData?.score) renderQualityChip(state.lastData.score);
    else if (state.latest) {
      const rule = scorePrompt(state.latest, { traitIds: contractTraitIds(state.resultFramework || state.framework) });
      renderQualityChip({ before: snap.scoreBefore ?? null, after: rule.score, missed: rule.missed, method: 'rules' });
    } else {
      el.qualityChip.hidden = true;
    }
    editableCtrl.setEditable(Boolean(state.latest && !state.busy));
    updateClearDraftVisibility();
    resultActions.update({ ...actionState(), busy: state.busy });
    if (statusText) setStatus(statusText, 'neutral');
    scheduleSessionSave();
  }

  const editableCtrl = bindEditableResult({
    element: el.resultText,
    onSnapshot: () => pushUndoSnapshot(),
    onEdit: editedText => {
      state.latest = editedText;
      updateResultTabs(true);
      if (state.lastData) state.lastData = { ...state.lastData, optimized: editedText };
      const rule = scorePrompt(editedText, {
        traitIds: contractTraitIds(state.resultFramework || state.framework)
      });
      renderQualityChip({ before: scoreBefore(), after: rule.score, missed: rule.missed, method: 'rules' });
      renderVariantChips();
      updateClearDraftVisibility();
      resultActions.update({ ...actionState(), busy: state.busy });
      setStatus('Edited', 'neutral');
      scheduleSessionSave();
    }
  });

  /* Variant chips: clickable alternatives ranked by score. Clicking one swaps
     the result on screen (and everything that follows from it: copy, save,
     insert), keeping the chosen text and its own score in sync. */
  function renderVariantChips() {
    el.variantChips.innerHTML = '';
    if (state.variants.length < 2) {
      el.variantChips.hidden = true;
      return;
    }
    const activeText = state.latest;
    state.variants.forEach((variant, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = variant.text === activeText;
      btn.className = 'pc-badge pc-badge--mono pc-variant-chip' + (active ? ' pc-badge--accent' : '');
      btn.textContent = `${String.fromCharCode(65 + index)} · ${variant.label || `Variant ${index + 1}`} ${variant.score ?? '·'}`;
      btn.title = `Use this variant (framework coverage ${variant.score ?? 'n/a'}/100)`;
      btn.setAttribute('aria-pressed', String(active));
      btn.addEventListener('click', () => {
        if (variant.text === state.latest) return;
        pushUndoSnapshot();
        state.latest = variant.text;
        generated=state.latest;accepted=false;
        if (state.lastData) state.lastData = { ...state.lastData, optimized: state.latest };
        el.resultText.textContent = variant.text;
        updateResultTabs();
        renderVariantChips();
        renderQualityChip({ before: scoreBefore(), after: variant.score, method: 'rules' });
        resultActions.update({ ...actionState(), busy: state.busy });
        scheduleSessionSave();
      });
      el.variantChips.appendChild(btn);
    });
    el.variantChips.hidden = false;
  }

  /* Refine / Continue / Undo under the result. Only model output supports
     refinement; undo restores the previous snapshot whenever available. */
  function actionState() {
    const data = state.lastData;
    const hasUndo = undoStack.canUndo();
    return {
      visible: Boolean(state.latest && (data || hasUndo)),
      truncated: Boolean(data?.truncated),
      canRefine: Boolean(state.latest && data && data.engine !== 'offline'),
      canUndo: hasUndo
    };
  }

  const resultActions = createResultActions({
    onRefine: async kind => runRequest({
      action: 'refine', kind, previous: state.latest, text: state.original, host: state.host || await activeTabHost()
    }),
    onCustomRefine: async instruction => runRequest({
      action: 'refine', kind: 'custom', instruction, previous: state.latest, text: state.original, host: state.host || await activeTabHost()
    }),
    onContinue: async () => runRequest(
      { action: 'refine', kind: 'continue', previous: state.latest, text: state.original, host: state.host || await activeTabHost() },
      { base: state.latest }
    ),
    onUndo: () => {
      const prev = undoStack.pop();
      if (prev) restoreSnapshot(prev);
    }
  });
  el.resultActionsSlot.appendChild(resultActions.element);

  /** The tab the popup was opened over: its host tunes the rewrite. */
  async function activeTab() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return tab || null;
    } catch {
      return null;
    }
  }

  async function activeTabHost() {
    const tab = await activeTab();
    if (!tab?.url) return null;
    try {
      const u = new URL(tab.url);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.hostname : null;
    } catch {
      return null;
    }
  }

  async function refreshTargetBadge() {
    const host = await activeTabHost();
    state.host = host;
    const profile = TARGET_PROFILES.find(p => p.id === preferredTarget) || getTargetProfile(host);
    if (profile) {
      el.targetBadge.textContent = `For ${profile.name}`;
      el.targetBadge.title = preferredTarget ? 'Explicit target: ' + profile.name : `Recognized ${profile.name} (${host}) — prompts are tailored for this AI`;
      el.targetBadge.hidden = false;
    } else {
      el.targetBadge.hidden = true;
      el.targetBadge.textContent = '';
      el.targetBadge.title = '';
    }
  }

  function applyResult(data, original) {
    stopWaitTimer();
    state.lastData = data;
    state.latest = data.optimized;
    generated=state.latest;accepted=false;
    requestAnimationFrame(()=>byId('output-section').scrollIntoView({block:'start'}));
    state.original = original;
    state.resultEngine = data.engine || '';
    state.resultFramework = data.framework || state.framework;
    state.variants = Array.isArray(data.variants) ? data.variants : [];
    showResult(state.latest);

    el.engineBadge.textContent = ENGINE_LABELS[data.engine] || data.engine || '';
    el.engineBadge.className = 'pc-badge pc-badge--mono ' +
      (data.degraded ? 'pc-badge--warning' : 'pc-badge--accent');
    el.engineBadge.hidden = !data.engine;
    renderQualityChip(data.score);
    renderVariantChips();
    renderTechChips(data.techniques);

    if (data.degraded) {
      el.engineBadge.title = '';
      showDegraded(data);
      setStatus('Offline fallback', 'warning');
      toast('Fell back to the offline template', 'danger');
      refreshSetupCard();
    } else {
      if (data.fallbackReason) {
        /* Another configured provider or fallback model answered for the chosen one. */
        const requested = ENGINE_LABELS[data.requestedEngine] || data.requestedEngine;
        const used = ENGINE_LABELS[data.engine] || data.engine;
        const sameProvider = data.engine === data.requestedEngine;
        if (sameProvider) {
          el.engineBadge.title = data.requestedModel && data.model
            ? `${requested} (${data.requestedModel}) failed: ${data.fallbackReason}`
            : `${requested} failed: ${data.fallbackReason}`;
          setStatus(data.model ? `Used ${data.model}` : `Used ${used}`, 'warning');
          toast(
            data.model
              ? `${data.requestedModel || requested} failed, used ${data.model}`
              : `${requested} fallback used`,
            'neutral'
          );
        } else {
          el.engineBadge.title = `${requested} failed: ${data.fallbackReason}`;
          setStatus(`Used ${used}`, 'warning');
          toast(
            `${requested} unavailable, used ${used}${data.model ? ` (${data.model})` : ''}`,
            'neutral'
          );
        }
      } else if (data.truncated) {
        el.engineBadge.title = data.model ? `${ENGINE_LABELS[data.engine] || data.engine} (${data.model})` : '';
        setStatus('Cut off', 'warning');
        toast('The output was cut off. Press Continue to finish it.', 'neutral');
      } else {
        el.engineBadge.title = data.model ? `${ENGINE_LABELS[data.engine] || data.engine} (${data.model})` : '';
        setStatus('Done', 'success');
        toast(data.refinement ? 'Prompt refined' : 'Prompt optimized', 'success');
      }
    }
    if (data.historyWarning) toast(data.historyWarning, 'neutral');
    editableCtrl.setEditable(Boolean(state.latest && !state.busy));
    updateClearDraftVisibility();
    resultActions.update(actionState());
    saveSession();
  }

  /**
   * One streamed request. `base` is the text a Continue appends to; it stays on
   * screen while the remainder streams in.
   */
  async function runRequest(payload, { base = '' } = {}) {
    if (state.busy) return;
    const isOptimize = !payload.action || payload.action === 'optimize';
    const revision = draftRevision;
    const preRunSnapshot = currentSnapshot();
    setBusy(true);
    saveSheet.close();
    clarifySheet.close();
    secretNotice.hide();
    const requestedVariants=payload.variantCount||1;
    const waitLabel = isOptimize && requestedVariants > 1
      ? `Generating ${requestedVariants} variants…`
      : (isOptimize ? 'Optimizing…' : 'Refining…');
    setStatus(waitLabel, 'neutral');
    el.degradedNotice.hidden = true;
    el.techChips.hidden = true;
    el.qualityChip.hidden = true;
    el.variantChips.hidden = true;
    resultActions.update({ visible: false });
    if (isOptimize) {
      state.variants = [];
      if (!base) {
        el.resultText.hidden = true;
        el.resultPlaceholder.hidden = true;
        startWaitTimer(waitLabel);
      }
    } else if (!base) {
      startWaitTimer(waitLabel);
    }

    let streamed = base;
    const paint = text => {
      stopWaitTimer();
      el.resultPlaceholder.hidden = true;
      el.resultText.hidden = false;
      el.resultText.textContent = text;
      el.resultText.classList.add('is-streaming');
    };
    if (base) paint(base);

    currentRun = startRun({review:estimate.review, ...payload, engine: state.engine, frameworkId: state.framework }, {
      onApproval: reviewSend,
      onStart: (engine, model) => {
        streamed = base;
        const label = ENGINE_LABELS[engine] || engine;
        const withModel = model ? `${label} (${model})` : label;
        const engineWait = isOptimize && requestedVariants > 1
          ? `${withModel} (${requestedVariants} variants)…`
          : `${withModel}…`;
        if (base) {
          setStatus(engineWait, 'neutral');
          paint(base);
        } else {
          setStatus(engineWait, 'neutral');
          startWaitTimer(engineWait);
        }
      },
      onToken: delta => {
        streamed += delta;
        paint(streamed);
      },
      onStatus: info => {
        if (!state.busy) return;
        if (info?.kind==='workflow') {setStatus('Step '+info.index+' of '+info.total+' · '+actionLabel(info.action),'neutral');return}
        const waitSec = info?.delayMs ? `${Math.max(1, Math.round(info.delayMs / 1000))}s` : '';
        const why = info?.status === 429 ? 'Rate limited (429)' : (info?.reason || 'Retrying');
        const msg = `${why}${waitSec ? `, retrying in ${waitSec}…` : ', retrying…'}`;
        setStatus(msg, 'warning');
        if (!streamed) startWaitTimer(msg, 'warning');
      }
    });

    try {
      const data = await currentRun.promise;
      if (revision !== draftRevision) return;
      if (!data) {
        stopWaitTimer();
        if (preRunSnapshot) {
          restoreSnapshot(preRunSnapshot, { statusText: 'Cancelled' });
        } else {
          el.resultText.hidden = true;
          el.resultPlaceholder.hidden = false;
          setStatus('Cancelled', 'neutral');
        }
        return;
      }
      if (preRunSnapshot) pushUndoSnapshot(preRunSnapshot);
      else if (isOptimize) pushUndoSnapshot({ text:payload.text, original:payload.text, framework:state.framework });
      if (payload.kind === 'custom') resultActions.clearCustomInput();
      applyResult(data, isOptimize ? payload.text : state.original);
    } catch (err) {
      if (revision !== draftRevision) return;
      stopWaitTimer();
      if (isOptimize && !preRunSnapshot) {
        el.resultText.hidden = true;
        el.resultPlaceholder.hidden = false;
        delete el.resultPlaceholder.dataset.empty;
        el.resultPlaceholder.innerHTML = `
          <span class="pc-empty__icon">${icon('alert', { size: 16 })}</span>
          <span class="pc-empty__title">Optimization failed</span>
          <span class="pc-empty__desc">${escapeHtml(err.message)}</span>`;
      } else if (preRunSnapshot) {
        // A failed refinement leaves the result it was refining untouched.
        restoreSnapshot(preRunSnapshot, { statusText: '' });
      }
      setStatus('Failed', 'danger');
      toast(err.message, 'danger');
    } finally {
      stopWaitTimer();
      secretNotice.hide();
      el.resultText.classList.remove('is-streaming');
      currentRun = null;
      setBusy(false);
      resultActions.update(actionState());
    }
  }

  /** Title and address of the active tab, when the user opted in. */
  async function pageContext() {
    if (!el.contextToggle.checked) return '';
    const tab = await activeTab();
    if (!tab?.url || !/^https?:/.test(tab.url)) return '';
    const url = new URL(tab.url);
    return [`Page title: ${tab.title || ''}`, `URL: ${url.origin}${url.pathname}`].join('\n');
  }

  async function optimize(task) {
    const text = el.rawPrompt.value.trim();
    if (!text) {
      toast('Enter a prompt first', 'danger');
      el.rawPrompt.focus();
      return;
    }
    const revision = draftRevision;
    const host = (await activeTabHost()) || state.host || null;
    state.host = host;
    await refreshTargetBadge();
    const context = await pageContext();
    if (revision !== draftRevision) return;
    await runRequest({
      ...plan(), ...(task?{quickAction:task,variantCount:1}:{}),
      action: 'optimize',text,host,
      context,
      deepen: el.deepenToggle ? el.deepenToggle.checked : true
    });
  }

  grammar.onclick = () => optimize('grammar');

  el.optimizeBtn.addEventListener('click', () => {
    if (state.busy) { currentRun?.cancel(); return; }
    optimize();
  });

  const secretNotice = createSendNotice({ labelForEngine: engine => ENGINE_LABELS[engine] });
  el.secretSlot.appendChild(secretNotice.element);
  el.rawPrompt.addEventListener('input', () => secretNotice.hide());

  async function reviewSend(details) {
    stopWaitTimer();
    setStatus('Waiting for your approval', 'warning');
    const approved = await secretNotice.ask(details);
    if (approved) setStatus('Sending request…', 'neutral');
    return approved;
  }

  /* Ask me first: questions, then the rewrite with the answers folded in. */
  const clarifySheet = createClarifySheet({
    idPrefix: 'popup-clarify',
    onSubmit: answers => {
      const next = withAnswers(el.rawPrompt.value, answers);
      el.rawPrompt.value = next;
      el.charCounter.textContent = String(next.length);
      optimize();
    },
    onCancel: () => el.rawPrompt.focus()
  });
  el.clarifySlot.appendChild(clarifySheet.element);

  el.askFirstBtn.addEventListener('click', async () => {
    const text = el.rawPrompt.value.trim();
    if (!text) {
      toast('Enter a prompt first', 'danger');
      el.rawPrompt.focus();
      return;
    }
    if (state.busy) return;
    setBusy(true);
    setStatus('Thinking of questions…', 'neutral');
    try {
      const revision = draftRevision;
      currentRun = startRun({review:estimate.review, action: 'clarify', text, engine: state.engine }, { onApproval: reviewSend });
      const res = await currentRun.promise;
      if (revision !== draftRevision) return;
      if (!res) { setStatus('Cancelled', 'neutral'); return; }
      clarifySheet.open(res.questions, res.engine === 'offline' ? 'Questions suggested on this device.' : '');
      setStatus('Ready', 'neutral');
    } catch (err) {
      setStatus('Failed', 'danger');
      toast(err.message, 'danger');
    } finally {
      secretNotice.hide();
      currentRun = null;
      setBusy(false);
    }
  });

  /* Page context: opt-in, remembered. */
  el.contextToggle.checked = Boolean(settings.includePageContext);
  estimate.refresh();
  el.contextToggle.addEventListener('change', () =>
    writeUserData('saveSettings', { includePageContext: el.contextToggle.checked }).catch(async error => {
      el.contextToggle.checked = (await getSettings()).includePageContext;
      toast(error.message, 'danger');
    }));

  el.rawPrompt.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      el.optimizeBtn.click();
    }
  });

  /* ------------------------------------------------------------- Library */
  /* Saved prompts, with a fill-in form for {{variables}}. The chosen text
     becomes the result on screen, ready to copy. */
  let favoritesOnly = false;
  const libraryPicker = createLibraryPicker({
    idPrefix: 'popup-lib',
    getEntries: async () => {
      const entries=await getLibrary();
      if (!favoritesOnly) return entries;
      const favorites=entries.filter(e=>e.pinned || e.labels?.some(l=>/^favou?rites?$/i.test(l)));
      if (!favorites.length) toast('Pin a prompt or label it Favorite to find it here.');
      return favorites;
    },
    getPresets: () => getPresets(),
    onSavePreset: async (promptId, name, values) => {
      await writeUserData('savePreset', { promptId, name, values });
      toast(`Saved preset "${name}"`, 'success');
    },
    onDeletePreset: async (promptId, presetId) => {
      await writeUserData('deletePreset', { promptId, presetId });
      toast('Preset removed', 'neutral');
    },
    onClose: () => {
      el.libraryToggle.setAttribute('aria-pressed', 'false');
      el.libraryToggle.classList.remove('is-active');
    },
    onUse: (text, entry) => {
      repo.reset();
      setLibraryOpen(false);
      pushUndoSnapshot();
      stopWaitTimer();
      generated='';resultTabs.clear();
      state.lastData = null;
      state.latest = text;
      state.original = entry.original || '';
      state.resultEngine = entry.engine || '';
      state.resultFramework = entry.framework || '';
      state.variants = [];
      el.degradedNotice.hidden = true;
      el.engineBadge.hidden = true;
      el.qualityChip.hidden = true;
      el.variantChips.hidden = true;
      el.techChips.hidden = true;
      showResult(text);
      editableCtrl.setEditable(Boolean(state.latest && !state.busy));
      updateClearDraftVisibility();
      resultActions.update(actionState());
      setStatus(`Loaded "${entry.title}"`, 'neutral');
      toast('Saved prompt ready to copy', 'success');
      scheduleSessionSave();
    }
  });
  el.librarySlot.appendChild(libraryPicker.element);

  document.getElementById('open-history').onclick=()=>setHistoryOpen(true);
  document.getElementById('open-favorites').onclick=()=>setLibraryOpen(true,true);
  document.getElementById('open-library').onclick=()=>setLibraryOpen(true);

  /* ------------------------------------------------------ Prompt Chains */
  const chainsDialog = document.getElementById('chains-dialog');
  const chainsSelect = document.getElementById('chains-dialog-select');
  const chainsEmpty = document.getElementById('chains-dialog-empty');
  const chainsBody = document.getElementById('chains-dialog-body');
  const chainsVars = document.getElementById('chains-dialog-vars');
  const chainsStepsEl = document.getElementById('chains-dialog-steps');
  const chainsRunAllBtn = document.getElementById('chains-dialog-run-all');
  const chainsUseLastBtn = document.getElementById('chains-dialog-use-last');
  let popupChains = [];
  let activePopupChain = null;
  let popupChainOutputs = [];

  function loadChainOutputIntoResult(text, title) {
    if (!text?.trim()) return;
    state.original = text;
    state.resultEngine = 'offline';
    state.resultFramework = activePopupChain?.steps?.[0]?.framework || state.framework;
    state.lastData = null;
    state.variants = [];
    el.techChips.hidden = true;
    showResult(text);
    editableCtrl.setEditable(Boolean(state.latest && !state.busy));
    updateClearDraftVisibility();
    resultActions.update(actionState());
    updateResultTabs();
    setStatus(`Loaded chain step "${title}"`, 'neutral');
    toast('Chain output ready to insert or copy', 'success');
    scheduleSessionSave();
    chainsDialog?.close();
  }

  function renderPopupChainSteps() {
    if (!activePopupChain || !chainsStepsEl) return;
    chainsStepsEl.innerHTML = '';
    activePopupChain.steps.forEach((step, idx) => {
      const out = popupChainOutputs[idx] || '';
      const box = document.createElement('div');
      box.className = 'pc-popup-chain-step';
      box.innerHTML = `
        <div class="repo-row">
          <strong>${idx + 1}. ${escapeHtml(step.title.replace(/^\s*\d+[.):-]\s+/, ''))}</strong>
          <div class="pc-btnrow">
            <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-prun="${idx}">Run</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-puse="${idx}" ${out ? '' : 'disabled'}>Use</button>
          </div>
        </div>
        <textarea class="pc-textarea" data-pout="${idx}" rows="3" placeholder="Click Run or Run all steps…">${escapeHtml(out)}</textarea>
      `;
      const ta = box.querySelector(`[data-pout="${idx}"]`);
      ta.addEventListener('input', () => {
        popupChainOutputs[idx] = ta.value;
        box.querySelector(`[data-puse="${idx}"]`).disabled = !ta.value.trim();
        chainsUseLastBtn.disabled = !popupChainOutputs.some(v => v && v.trim());
      });
      box.querySelector(`[data-prun="${idx}"]`).addEventListener('click', () => void runPopupChainStep(idx));
      box.querySelector(`[data-puse="${idx}"]`).addEventListener('click', () => loadChainOutputIntoResult(popupChainOutputs[idx], step.title));
      chainsStepsEl.appendChild(box);
    });
    chainsUseLastBtn.disabled = !popupChainOutputs.some(v => v && v.trim());
  }

  async function runPopupChainStep(idx) {
    if (!activePopupChain) return;
    const step = activePopupChain.steps[idx];
    if (!step) return;
    const initialValues = {};
    chainsVars.querySelectorAll('[data-pvar]').forEach(inp => { initialValues[inp.dataset.pvar] = inp.value; });
    const stepOutputs = {};
    let prevOutput = '';
    for (let i = 0; i < idx; i++) {
      const val = popupChainOutputs[i] || '';
      stepOutputs[sanitizeOutputVar(activePopupChain.steps[i].outputVar, i)] = val;
      prevOutput = val;
    }
    const frameworks = await getFrameworks();
    const res = runOfflineChainStep(step, { initialValues, stepOutputs, prevOutput, frameworks });
    popupChainOutputs[idx] = res.optimizedPrompt;
    renderPopupChainSteps();
  }

  function selectPopupChain(chainId) {
    activePopupChain = popupChains.find(c => c.id === chainId) || popupChains[0] || null;
    if (!activePopupChain) {
      chainsBody.hidden = true;
      return;
    }
    popupChainOutputs = activePopupChain.steps.map(() => '');
    chainsVars.innerHTML = '';
    for (const v of extractChainInputVariables(activePopupChain)) {
      const label = document.createElement('label');
      label.className = 'pc-field';
      label.innerHTML = `<span class="pc-label">${escapeHtml(v.name)}</span>`;
      const inp = document.createElement('input');
      inp.className = 'pc-input';
      inp.dataset.pvar = v.name;
      inp.value = v.defaultValue || '';
      inp.placeholder = `Value for {{${v.name}}}`;
      label.appendChild(inp);
      chainsVars.appendChild(label);
    }
    chainsBody.hidden = false;
    renderPopupChainSteps();
  }

  document.getElementById('open-chains')?.addEventListener('click', async () => {
    if (!chainsDialog) return;
    popupChains = await getChains();
    if (!popupChains.length) {
      chainsSelect.hidden = true;
      chainsEmpty.hidden = false;
      chainsBody.hidden = true;
    } else {
      chainsSelect.hidden = false;
      chainsEmpty.hidden = true;
      chainsSelect.innerHTML = popupChains.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title)} (${c.steps.length})</option>`).join('');
      selectPopupChain(popupChains[0].id);
    }
    chainsDialog.showModal();
  });
  document.getElementById('chains-dialog-close')?.addEventListener('click', () => chainsDialog?.close());

  const captureBtn = document.getElementById('capture-page-btn');
  captureBtn?.addEventListener('click', async () => {
    if (captureBtn.disabled) return;
    // Disable before any await so a double click can't start a second capture on the same tab.
    captureBtn.disabled = true;
    const tab = await activeTab();
    if (tab?.id == null) { captureBtn.disabled = false; toast('Open a website first.', 'danger'); return; }
    setStatus('Capturing the full page…');
    // Closing the panel ends this page before captureFullPage can detach; the service worker owns that cleanup.
    const guard = chrome.runtime.connect({ name: 'screenshot-capture' });
    await new Promise(resolve => {
      guard.onMessage.addListener(m => { if (m?.type === 'ready') resolve(); });
      guard.postMessage({ type: 'start', tabId: tab.id });
      setTimeout(resolve, 2000);
    });
    try {
      const images = await captureFullPage(tab.id);
      const when = new Date();
      images.forEach((blob, i) => {
        const url = URL.createObjectURL(blob);
        Object.assign(document.createElement('a'), { href: url, download: screenshotFileName(tab.url, when, i) }).click();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      });
      const done = images.length > 1 ? `Saved ${images.length} PNGs (page too tall for one image)` : 'Screenshot saved to Downloads';
      toast(done, 'success');
      setStatus(done, 'success');
    } catch (error) {
      const message = captureErrorMessage(error);
      toast(message, 'danger');
      setStatus(message, 'danger');
    } finally {
      guard.postMessage({ type: 'done' });
      guard.disconnect();
      captureBtn.disabled = false;
    }
  });
  chainsSelect?.addEventListener('change', () => selectPopupChain(chainsSelect.value));
  chainsRunAllBtn?.addEventListener('click', async () => {
    if (!activePopupChain) return;
    for (let i = 0; i < activePopupChain.steps.length; i++) {
      await runPopupChainStep(i);
    }
    toast(`Completed ${activePopupChain.steps.length} chain steps`, 'success');
  });
  chainsUseLastBtn?.addEventListener('click', () => {
    const lastIdx = popupChainOutputs.map(v => Boolean(v && v.trim())).lastIndexOf(true);
    if (lastIdx >= 0 && activePopupChain) {
      loadChainOutputIntoResult(popupChainOutputs[lastIdx], activePopupChain.steps[lastIdx].title);
    }
  });

  function setLibraryOpen(open, favorites=false) {
    favoritesOnly=favorites;
    if (!open) { libraryPicker.close(); return; }
    setHistoryOpen(false);
    libraryPicker.open();
    el.librarySlot.scrollIntoView({block:'nearest'});
    el.libraryToggle.setAttribute('aria-pressed', 'true');
    el.libraryToggle.classList.add('is-active');
  }
  el.libraryToggle.addEventListener('click', () => setLibraryOpen(!libraryPicker.isOpen()));

  /* ------------------------------------------------------------ Engine setup */
  const KEY_LINKS = {
    freellmapi: '../options/options.html#sec-keys',
    openrouter: 'https://openrouter.ai/keys',
    gemini: 'https://aistudio.google.com/apikey',
    openai: 'https://platform.openai.com/api-keys',
    anthropic: 'https://console.anthropic.com/settings/keys'
  };
  const setupProvider = createSelect({
    options: engineOptions().filter(o => KEY_LINKS[o.value]).map(o => ({ ...o, desc: o.value === 'openrouter' ? 'Free models' : '' })),
    value: 'freellmapi',
    label: 'Provider',
    onChange: v => {
      // A pasted credential must never travel with a provider change.
      el.setupKey.value = '';
      el.setupKeyLink.href = KEY_LINKS[v];
      el.setupKeyLink.textContent = v === 'freellmapi' ? 'Provider settings' : 'Get a key';
    }
  });
  el.setupKeyLink.href = KEY_LINKS.freellmapi;
  el.setupKeyLink.textContent = 'Provider settings';
  el.setupProviderSlot.appendChild(setupProvider.element);

  async function refreshSetupCard(saved) {
    if (!engineRevision) return;
    const revision = engineRevision;
    const s = saved || await getSettings();
    if (revision !== engineRevision) return;
    const provider = state.engine;
    if (!Object.hasOwn(KEY_LINKS, provider) || s[provider + 'ApiKey']?.trim() || s.setupDismissed) {
      el.setupKey.value = '';
      el.setupCard.hidden = true;
      return;
    }
    if (setupProvider.getValue() !== provider) setupProvider.setValue(provider);
    el.setupCard.hidden = false;
    el.setupText.textContent = 'Add your ' + ENGINE_LABELS[provider] + ' key or choose another provider.';
  }

  // A key for another engine cannot satisfy this engine's setup requirement.
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes.promptcraft_settings;
    if (area !== 'local' || !change?.newValue) return;
    const { oldValue: old = {}, newValue: next } = change;
    const key = state.engine + 'ApiKey';
    if (next[key] !== old[key] || next.setupDismissed !== old.setupDismissed) refreshSetupCard();
  });

  el.setupSaveBtn.addEventListener('click', async () => {
    const provider = setupProvider.getValue();
    const key = el.setupKey.value.trim();
    if (!key) {
      toast('Paste a key first', 'danger');
      el.setupKey.focus();
      return;
    }
    el.setupSaveBtn.disabled = true;
    el.setupSaveBtn.textContent = 'Testing…';
    try {
      const config = await getSettings();
      const model = config[provider + 'Model'] || PROVIDER_DEFAULTS[provider]?.model;
      if (provider === 'openrouter' && !isFreeOpenRouterModel(model) &&
          !confirm('This OpenRouter model may incur charges. Send the test request?')) return;
      if (provider !== setupProvider.getValue() || key !== el.setupKey.value.trim()) return;
      await verifyProvider(provider, { apiKey: key, model });
      if (provider !== setupProvider.getValue() || key !== el.setupKey.value.trim()) return;
      await writeUserData('saveSettings', { [`${provider}ApiKey`]: key, preferredEngine: provider });
      state.engine = provider;refreshTools();
      refreshLocal();
      engineSelect.setValue(provider, { silent: true });
      el.setupKey.value = '';
      el.setupCard.hidden = true;
      toast(`${ENGINE_LABELS[provider]} connected`, 'success');
    } catch (err) {
      toast(err.message, 'danger');
    } finally {
      el.setupSaveBtn.disabled = false;
      el.setupSaveBtn.textContent = 'Test and save';
    }
  });

  el.setupDismissBtn.onclick=()=>useOffline().catch(e=>toast(e.message,'danger'));

  /* ---------------------------------------------------------------- Copy */
  el.copyBtn.addEventListener('click', async () => {
    if (!state.latest) {
      toast('Nothing to copy yet', 'danger');
      return;
    }
    try { await navigator.clipboard.writeText(state.latest);recordAcceptance() } catch {toast('Clipboard blocked. Select and copy the result manually.','danger');return}
    el.copyBtn.innerHTML = `${icon('check', { size: 13 })}<span>Copied</span>`;
    toast('Copied to clipboard', 'success');
    setTimeout(() => {
      el.copyBtn.innerHTML = `${icon('copy', { size: 13 })}<span>Copy</span>`;
    }, 1800);
  });

  /* ---------------------------------------------------------------- Save */
  /* Saves the result on screen to the library, with a name and labels. The
     library itself is managed in Options. */
  const saveSheet = createSaveSheet({
    idPrefix: 'popup-save',
    getSuggestions: async () => collectLabels(await getLibrary()),
    onSave: async ({ title, labels }) => {
      await writeUserData('saveToLibrary', {
        title,
        labels,
        text: state.latest,
        original: state.original,
        framework: state.resultFramework,
        engine: state.resultEngine
      });
      recordAcceptance();toast('Saved to library', 'success');
    }
  });
  el.saveSlot.appendChild(saveSheet.element);

  el.saveBtn.addEventListener('click', () => {
    if (!state.latest) {
      toast('Nothing to save yet', 'danger');
      return;
    }
    if (saveSheet.isOpen()) {
      saveSheet.close();
      return;
    }
    saveSheet.open({ title: deriveTitle(state.latest) });
  });

  /* -------------------------------------------------------- Per-site opt-in */
  /* The floating button is automatic on the AI sites listed in the manifest.
     Anywhere else it is opt-in, one origin at a time, and the browser asks for
     that origin's permission — nothing is requested up front. */
  const builtInMatches = chrome.runtime.getManifest().content_scripts.flatMap(c => c.matches);

  function toOrigin(url) {
    try {
      const u = new URL(url);
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
    } catch {
      return null;
    }
  }

  async function initSiteRow() {
    let tab;
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch {
      return;
    }
    // `tab.url` is only present when the extension may see this page.
    const origin = toOrigin(tab?.url);
    if (!origin) return;

    const host = new URL(origin).host;
    el.siteRow.hidden = false;

    if (builtInMatches.includes(`${origin}/*`)) {
      el.siteText.textContent = `Optimize button is on for ${host}`;
      return;
    }

    let enabled = (await getSites()).includes(origin);
    const control = origin === GMAIL_ORIGIN ? 'Gmail reply star' : 'Optimize button';
    const render = () => {
      el.siteText.textContent = enabled
        ? `${control} is on for ${host}`
        : `${control} is off for ${host}`;
      el.siteToggle.textContent = enabled ? 'Turn off' : 'Turn on';
      el.siteToggle.hidden = false;
    };
    render();

    el.siteToggle.addEventListener('click', async () => {
      el.siteToggle.disabled = true;
      try {
        if (!enabled) {
          // permissions.request needs the user gesture of this click, so it must
          // be the first thing awaited here.
          const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
          if (!granted) {
            toast('Permission was not granted', 'danger');
            return;
          }
          const res = await chrome.runtime.sendMessage({ type: 'ENABLE_SITE', origin, tabId: tab.id });
          if (!res?.success) throw new Error(res?.error || 'Could not enable this site.');
          enabled = true;
          toast(`Enabled on ${host}`, 'success');
        } else {
          const res = await chrome.runtime.sendMessage({ type: 'DISABLE_SITE', origin });
          if (!res?.success) throw new Error(res?.error || 'Could not disable this site.');
          enabled = false;
          toast(`Turned off on ${host}`, 'success');
        }
        render();
      } catch (err) {
        toast(err.message, 'danger');
      } finally {
        el.siteToggle.disabled = false;
      }
    });
  }
  initSiteRow();
  refreshTargetBadge();

  setStatus('Ready', 'neutral');

  async function restoreSession() {
    if (!chrome.storage?.session) return;
    try {
      const stored = await chrome.storage.session.get(SESSION_KEY);
      const snap = stored?.[SESSION_KEY];
      if (!snap) return;
      if (!snap.rawPrompt && !snap.latest && !(Array.isArray(snap.undoStack) && snap.undoStack.length)) return;
      if (snap.framework && valid(snap.framework)) {
        state.framework = snap.framework;
        renderFrameworkTabs();
      }
      el.rawPrompt.value = snap.rawPrompt || '';
      el.charCounter.textContent = String(el.rawPrompt.value.length);
      undoStack.load(snap.undoStack);
      if (snap.latest) {
        restoreSnapshot({
          text: snap.latest,
          original: snap.original || '',
          engine: snap.resultEngine || '',
          framework: snap.resultFramework || state.framework,
          data: snap.lastData || null,
          variants: snap.variants || [],
          scoreBefore: snap.scoreBefore ?? null
        }, { statusText: 'Session restored' });
      } else {
        updateClearDraftVisibility();
        resultActions.update(actionState());
      }
    } catch {}
  }

  /* Text handed over by the service worker when the page it came from cannot
     host the in-page modal (chrome://, the Web Store, the PDF viewer). */
  const pending = await takePendingPrompt(sessionTab?.id);
  if (sessionTab?.id != null) {
    // Also clear a badge left by an expired selection.
    chrome.action.setBadgeText({ tabId: sessionTab.id, text: '' });
    chrome.action.setTitle({ tabId: sessionTab.id, title: 'PromptOptimizer' });
  }

  const incoming = await launchDraft;
  fromChat=incoming!==undefined;
  byId('statusbar').hidden=byId('view-bar').hidden=el.mainView.hidden=false;
  if (incoming!==undefined || pending?.text) {
    el.rawPrompt.value = incoming ?? pending.text;
    el.charCounter.textContent = String(el.rawPrompt.value.length);
    updateIntentBar();
    updateClearDraftVisibility();
    scheduleSessionSave();
    el.rawPrompt.focus();
    if (!fromChat && pending?.autoRun) el.optimizeBtn.click();
  } else {
    await restoreSession();matchDraft();
    updateIntentBar();
    el.rawPrompt.focus();
  }
  updateResultTabs();
  estimate.refresh();
});
