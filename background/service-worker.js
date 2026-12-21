/**
 * Background Service Worker for PromptOptimizer
 * Handles the context menu, the keyboard command, per-site opt-in, and message
 * passing from content scripts and extension pages. Nothing is kept in module
 * state: the worker is terminated after ~30s idle, so anything that must survive
 * lives in chrome.storage.
 */

import { estimateRequest } from '../shared/estimate.js';
import { learnPatch, normalizePreferences } from '../shared/preferences.js';
import { launch, consume, capturePage, workspace, checkReferences, autoSave } from './memory.js';
import { observeMemory, purgeExpired } from '../shared/memory.js';
import {
  optimizePrompt, refinePrompt, clarifyPrompt, repairPrompt, draftEmailReply,
  CancelledError
} from '../shared/optimizer-engine.js';
import { readSavedEmailStyle } from './email-style-bridge.js';
import { GMAIL_ORIGIN, EMAIL_TASKS, EMAIL_STYLE_KEY, normalizeEmailStyle } from '../shared/email-draft.js';
import { isEngine } from '../shared/engines.js';
import { detectSecrets, privateHistoryText } from '../shared/secrets.js';
import { validateReplyContext, allowedReplySender } from '../shared/suggested-replies.js';
import { createSuggestedRepliesWorker } from './suggested-replies.js';
import { authorizedDraftSender, senderDraftKey, saveDraftSnapshot, loadDraftSnapshot,
  clearDraftSnapshot, clearTabDraftSnapshots, clearExpiredDraftSnapshots } from '../shared/draft-recovery.js';
import {
  protectHistory, getHistory, addHistoryEntry, removeHistoryEntry, clearHistory, saveSettings, getSettings, getSites, optimizationPatch, setPendingPrompt, clearPendingPrompt, SITES_KEY, migrateTheme, isFreeOpenRouterModel, MAX_HISTORY_MAX, HISTORY_TEXT_LIMIT
} from '../shared/storage.js';
import {
  saveToLibrary, updateLibraryEntry, deleteLibraryEntry, getLibrary, collectLabels, LIBRARY_KEY,
  LIMITS as LIBRARY_LIMITS, VERSION_LIMIT, normalizeLabels, deriveTitle,
  restoreLibraryVersion, bulkUpdateLibraryLabels, bulkPinLibrary, restoreDeletedLibraryEntries,
  savePreset, deletePreset, replaceAllPresets, replaceTombstones, recordTombstone, recordTombstonesBatch, removeTombstone
} from '../shared/library.js';
import { getFrameworks, saveFrameworks, upsertFramework, deleteFramework, resetFrameworksToDefault } from '../shared/frameworks.js';
import { guardCapturePort } from '../shared/full-page-capture.js';
import { getChains, saveChains, upsertChain, deleteChain } from '../shared/chains.js';

const MENU_ID = 'promptcraft-optimize-selection';
const GMAIL_SCOPES = {
  reply: 'This sends the visible conversation, your reply notes, style instructions and selected samples.',
  compose: 'This sends your brief, style instructions and selected samples.',
  polish: 'This sends your draft, any visible conversation, style instructions and selected samples.',
  revise: 'This sends your draft, your requested change, any visible conversation, style instructions and selected samples.',
  summary: 'This sends the visible conversation only.'
};
// Chrome's storage boundary is enforced independently of the key-free message relay.
const storageIsolationReady = (async () => {
  if (typeof chrome.storage.local.setAccessLevel !== 'function') return false;
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return true;
  } catch {
    console.warn('PromptOptimizer could not restrict local storage to trusted contexts.');
    return false;
  }
})();
const ISOLATION_ERROR = 'PromptOptimizer is disabled because private storage could not be protected. Restart Chrome or update the browser before using it.';
async function requireStorageIsolation() {
  if (!(await storageIsolationReady)) throw new Error(ISOLATION_ERROR);
}
const suggestedReplies = createSuggestedRepliesWorker({ requireStorageIsolation, getSettings });
// Recovery drafts must never enter a host's Web Storage or persistent extension storage.
const draftStorageReady = (async () => {
  try {
    await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    return true;
  } catch { return false; }
})();
const DRAFT_MESSAGES = new Set(['DRAFT_SAVE', 'DRAFT_LOAD', 'DRAFT_CLEAR']);
let draftQueue = Promise.resolve();
function queueDraftOperation(operation) {
  const result = draftQueue.then(operation);
  draftQueue = result.catch(() => {});
  return result;
}
function handleDraftMessage(message, sender) {
  if (!authorizedDraftSender(sender, chrome.runtime.id, message.page) || chrome.extension?.inIncognitoContext) {
    return Promise.resolve({ success: false, reason: 'unavailable' });
  }
  if (message.type === 'DRAFT_SAVE' && typeof message.text !== 'string') return Promise.resolve({ success: false, reason: 'invalid-draft' });
  return queueDraftOperation(async () => {
    await requireStorageIsolation();
    if (!(await draftStorageReady)) return { success: false, reason: 'private-storage-unavailable' };
    const tab = await chrome.tabs.get(sender.tab.id);
    const key = senderDraftKey(sender, chrome.runtime.id, message.page, tab);
    if (!key) return { success: false, reason: 'route-changed' };
    const storage = chrome.storage.session;
    if (message.type === 'DRAFT_LOAD') {
      // Expiry still applies to the requested entry if a best-effort sweep fails.
      try { await clearExpiredDraftSnapshots(storage); } catch {}
      return { success: true, snapshot: await loadDraftSnapshot(storage, key) };
    }
    const result = message.type === 'DRAFT_SAVE'
      ? await saveDraftSnapshot(storage, key, message.text)
      : await clearDraftSnapshot(storage, key);
    return { success: result.ok, reason: result.reason };
  }).catch(() => ({ success: false, reason: 'storage-error' }));
}

const PUBLIC_SETTINGS = ['theme', 'preferredEngine', 'preferredFramework', 'variantCount',
  'replyLocale', 'autoFramework', 'includePageContext', 'repliesChatGPT', 'repliesGemini', 'repliesClaude', 'suggestedRepliesEnabled', 'enableFloatingWidget', 'quickRepairEnabled', 'modeId', 'preferredTarget', 'optimizationIntensity'];
function publicSettings(value) {
  const scalar = Object.fromEntries(PUBLIC_SETTINGS.filter(key => value && Object.hasOwn(value, key) &&
    ['boolean', 'number', 'string'].includes(typeof value[key])).map(key => [key, value[key]]));
  const {uiMode,favoriteActions,profiles,activeProfile,workflows,outputLanguage,learningEnabled}=normalizePreferences(value);
  return {...scalar,uiMode,favoriteActions,profiles:profiles.map(({id,name})=>({id,name})),activeProfile,workflows,outputLanguage,learningEnabled};
}
function isOwnPage(sender, pathname) {
  try {
    const url = new URL(sender?.url);
    const own = new URL(chrome.runtime.getURL(''));
    return url.protocol === 'chrome-extension:' && url.protocol === own.protocol &&
      url.host === own.host && (!pathname || url.pathname === pathname);
  } catch { return false; }
}
async function readState(keys) {
  await requireStorageIsolation();
  const want = new Set(Array.isArray(keys) ? keys : []);
  const state = {};
  if (want.has('settings')) state.settings = publicSettings(await getSettings());
  // Migrate here so the in-page widget sees upgraded icons and new defaults too.
  if (want.has('frameworks')) state.frameworks = await writeUserData(getFrameworks);
  if (want.has('sites')) state.sites = await getSites();
  if (want.has('library')) state.library = await getLibrary();
  if (want.has('chains')) state.chains = await getChains();
  return state;
}
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !(await storageIsolationReady)) return;
  if (changes.promptcraft_settings) {
    const {oldValue = {}, newValue = {}} = changes.promptcraft_settings;
    if (['openrouterApiKey', 'openrouterModel', 'freellmapiApiKey', 'freellmapiModel',
      'replyLocale', 'toneChatGPT', 'toneClaude', 'toneGemini', 'toneCode', 'toneEmail',
      'routeModels', 'fastModel', 'replyProvider', 'replyTimeout', 'replyTone', 'replyLength', 'replyExample', 'repliesChatGPT',
      'repliesClaude', 'repliesGemini', 'suggestedRepliesEnabled'].some(key => oldValue[key] !== newValue[key])) suggestedReplies.invalidate();
  }
  const relayed = {};
  for (const key of ['promptcraft_settings', 'promptcraft_frameworks', SITES_KEY]) {
    if (!changes[key]) continue;
    const { oldValue, newValue } = changes[key];
    relayed[key] = key === 'promptcraft_settings'
      ? { oldValue: publicSettings(oldValue), newValue: publicSettings(newValue) }
      : { oldValue, newValue };
  }
  if (!Object.keys(relayed).length) return;
  for (const tab of await chrome.tabs.query({}).catch(() => [])) {
    if (tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'STATE_CHANGED', changes: relayed }).catch(() => {});
  }
});

const SITE_SCRIPT_PREFIX = 'promptcraft-site-';
const activeSiteRuns = new Map();

/* ---------------------------------------------------------------------- */
/* Install / startup                                                       */
/* ---------------------------------------------------------------------- */

chrome.runtime.onInstalled.addListener(async () => {
  if (!(await storageIsolationReady)) return;
  try { await purgeExpired(); } catch { console.warn('Could not purge expired memories.'); }
  try { await writeUserData(protectHistory); } catch { console.warn('Could not protect older history entries.'); }
  // removeAll first: reloading an unpacked extension re-fires onInstalled and a
  // second create() with the same id fails with "duplicate id".
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({id:'po-memory',title:'Review in PromptOptimizer Memory',contexts:['selection','page']});
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Optimize with PromptOptimizer',
    contexts: ['selection', 'editable']
  });

  await saveSettings({});

  /* Deliberately NOT opening the Options page on install.
     A settings console is not a welcome — it greets a first-time user with API
     keys before they know what the tool does. First-run
     guidance lives inline in the popup, and Options is reached only when the
     user chooses an engine that needs a key. */

  // Dynamically registered scripts do not reliably survive an extension update.
  await writeUserData(syncSiteScripts);
});

chrome.runtime.onStartup.addListener(async () => {
  if (!(await storageIsolationReady)) return;
  try { await purgeExpired(); } catch { console.warn('Could not purge expired memories.'); }
  await writeUserData(syncSiteScripts);
});

chrome.permissions.onRemoved.addListener(async () => {
  if (await storageIsolationReady) await writeUserData(syncSiteScripts);
});

/* ---------------------------------------------------------------------- */
/* Opening the optimizer                                                   */
/* ---------------------------------------------------------------------- */

/**
 * Open the in-page modal in `tab`.
 *
 * 1. The content script is already there (listed AI site, or an opted-in site).
 * 2. It is not: inject it now. This works on any page because both entry points
 *    (context menu, keyboard command) are user gestures that grant `activeTab`.
 * 3. The page is one extensions cannot script (chrome://, the Web Store, the PDF
 *    viewer): hand the text to the side panel instead.
 */
async function openOptimizer(tab, payload) {
  if (!tab?.id || !(await storageIsolationReady)) return;

  // Delivery alone is not proof the content script opened a usable modal.
  const sendOpen = async () => {
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_OPTIMIZER_MODAL', payload });
    return response?.opened === true || response?.superseded === true;
  };
  try {
    if (await sendOpen()) return;
  } catch {
    // No receiving end yet — fall through to injection.
  }

  try {
    await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ['content/content.css'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content/content.js'] });
    // The content script acknowledges only after initialization and opening.
    if (await sendOpen()) return;
  } catch (err) {
    console.warn('PromptOptimizer cannot run on this page, using the side panel instead:', err);
  }

  await openPanelWithText(tab, payload);
}

/** Open the optimizer in Chrome's right-side panel, scoped to one tab so it
    never inserts into a tab the user has since left. Call it before any await:
    Chrome only opens the panel inside the click's user gesture. */
function openPanel(tabId) {
  chrome.sidePanel.setOptions({ tabId, path: 'popup/popup.html', enabled: true }).catch(() => {});
  return chrome.sidePanel.open({ tabId });
}

chrome.action.onClicked.addListener(tab => {
  if (tab?.id != null) openPanel(tab.id).catch(() => {});
});

chrome.tabs.onRemoved.addListener(async tabId => {
  const drafts = queueDraftOperation(async () => {
    if (await draftStorageReady) await clearTabDraftSnapshots(chrome.storage.session, tabId);
  });
  try {
    await Promise.all([clearPendingPrompt(tabId), drafts]);
  } catch (err) {
    // Chrome can tear down session storage before the last tab closes.
    if (!/browser is shutting down/i.test(err.message)) {
      console.warn('Could not clear the closed tab’s private session data.', err);
    }
  }
});

async function openPanelWithText(tab, { text = '', autoRun = false } = {}) {
  await setPendingPrompt(tab.id, { text, autoRun });
  try {
    // shortcut: after the awaits above Chrome may drop the gesture, so the badge path below is the usual result; the panel then picks the text up on the next icon click.
    await openPanel(tab.id);
  } catch {
    // The panel could not be opened programmatically. Say so instead of
    // silently dropping the request.
    await chrome.action.setBadgeText({ tabId: tab.id, text: '!' });
    await chrome.action.setTitle({ tabId: tab.id, title: 'PromptOptimizer: click to optimize the text you selected' });
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId==='po-memory' && await storageIsolationReady) return capturePage(tab,info.selectionText);
  if (info.menuItemId !== MENU_ID) return;
  const text = (info.selectionText || '').trim();
  // With no selection the menu was opened on an editable field; the content
  // script reads that field itself.
  await openOptimizer(tab, { text, autoRun: Boolean(text), fromContextMenu: true });
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command==='open-memory' && await storageIsolationReady) return launch();
  if (command !== 'open-optimizer') return;
  const target = tab || (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  // The content script applies the "selection runs immediately" rule.
  await openOptimizer(target, { text: '', fromShortcut: true });
});

/* ---------------------------------------------------------------------- */
/* Per-site opt-in                                                         */
/* ---------------------------------------------------------------------- */

/** Reduce any URL-ish value to a bare http(s) origin, or null. */
function toOrigin(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

async function registerSite(origin) {
  const id = SITE_SCRIPT_PREFIX + origin;
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  const gmail = origin === GMAIL_ORIGIN;
  const config = {
    id,
    matches: [`${origin}/*`],
    js: [gmail ? 'content/gmail-replies.js' : 'content/content.js'],
    css: gmail ? [] : ['content/content.css'],
    runAt: 'document_idle',
    persistAcrossSessions: true
  };
  if (!existing.length) await chrome.scripting.registerContentScripts([config]);
  else if (existing[0].js?.[0] !== config.js[0]) await chrome.scripting.updateContentScripts([config]);
}

/**
 * Make the registered scripts match the opted-in list, and drop any opt-in whose
 * host permission the user has since revoked in chrome://extensions.
 */
async function syncSiteScripts() {
  const sites = await getSites();
  const granted = [];
  for (const origin of sites) {
    if (await chrome.permissions.contains({ origins: [`${origin}/*`] })) granted.push(origin);
  }
  if (granted.length !== sites.length) {
    await chrome.storage.local.set({ [SITES_KEY]: granted });
    for (const origin of sites) {
      if (!granted.includes(origin)) cancelSiteRuns(origin);
    }
  }

  const wanted = new Set(granted.map(o => SITE_SCRIPT_PREFIX + o));
  const registered = await chrome.scripting.getRegisteredContentScripts();
  const stale = registered
    .filter(s => s.id.startsWith(SITE_SCRIPT_PREFIX) && !wanted.has(s.id))
    .map(s => s.id);
  if (stale.length) await chrome.scripting.unregisterContentScripts({ ids: stale });

  for (const origin of granted) await registerSite(origin);
}

async function enableSite(rawOrigin, tabId) {
  const origin = toOrigin(rawOrigin);
  if (!origin) throw new Error('Not a web page.');
  // The popup requests the permission inside its click handler (a user gesture
  // is required); the worker only acts on a permission that really exists.
  if (!(await chrome.permissions.contains({ origins: [`${origin}/*`] }))) {
    throw new Error('Permission for this site was not granted.');
  }
  const sites = await getSites();
  await registerSite(origin);
  if (!sites.includes(origin)) await chrome.storage.local.set({ [SITES_KEY]: [...sites, origin] });

  // Registration only affects pages loaded from now on; put the button on the
  // page the user is looking at as well.
  if (tabId != null) {
    try {
      const gmail = origin === GMAIL_ORIGIN;
      if (!gmail) await chrome.scripting.insertCSS({ target: { tabId }, files: ['content/content.css'] });
      await chrome.scripting.executeScript({ target: { tabId }, files: [gmail ? 'content/gmail-replies.js' : 'content/content.js'] });
    } catch (err) {
      console.warn('Could not inject into the current tab; it will apply on reload:', err);
    }
  }
  return origin;
}

async function disableSite(rawOrigin) {
  const origin = toOrigin(rawOrigin);
  if (!origin) throw new Error('Not a web page.');
  const sites = await getSites();
  await chrome.storage.local.set({ [SITES_KEY]: sites.filter(o => o !== origin) });
  cancelSiteRuns(origin);
  const tabs = await chrome.tabs.query({ url: `${origin}/*` }).catch(() => []);
  await Promise.allSettled(tabs.filter(tab => tab.id != null).map(tab =>
    chrome.tabs.sendMessage(tab.id, { type: 'OPTIMIZER_SITE_DISABLED', origin })));
  try {
    await chrome.permissions.remove({ origins: [`${origin}/*`] });
  } catch {
    // Required host permissions (the provider API origins) cannot be removed; the
    // opt-in is gone either way.
  }
  await syncSiteScripts();
  return origin;
}

/* ---------------------------------------------------------------------- */
/* Optimization requests                                                   */
/* ---------------------------------------------------------------------- */

function cancelSiteRuns(origin) {
  for (const controller of activeSiteRuns.get(origin) || []) controller.abort();
}

async function runFromSender(payload, sender, controller, io = {}) {
  await requireStorageIsolation();
  if (controller.signal.aborted) throw new CancelledError();
  const origin = sender?.tab ? toOrigin(sender.url || sender.tab.url) : null;
  let runs;
  if (origin) {
    runs = activeSiteRuns.get(origin) || new Set();
    activeSiteRuns.set(origin, runs);
    runs.add(controller);
  }
  try {
    if (payload.memory !== undefined) {
      if (!workspace(sender) || payload.action!=='optimize' || !io.requestApproval || !isEngine(payload.engine))
        throw Error('Open the private Memory workspace.');
      const verify=async destination=>{
        if (controller.signal.aborted) throw new CancelledError();
        try {
          return await checkReferences(payload.memory,payload.text,destination||payload.engine,await getSettings());
        } catch { throw new CancelledError(); }
      };
      const stop=observeMemory(id=>{ if (id===payload.memory.project?.id) controller.abort(); });
      try {
        const references=await verify();
        const result=await runRequest({action:'optimize',text:payload.text,engine:payload.engine,
          frameworkId:payload.frameworkId,profileId:payload.profileId,variantCount:1},sender,{
          ...io,onToken:undefined,signal:controller.signal,privateRun:true,references,verify
        });
        await verify();
        if (controller.signal.aborted) throw new CancelledError();
        return result;
      } finally { stop(); }
    }
    return await runRequest(payload, sender, { ...io, signal: controller.signal });
  } finally {
    runs?.delete(controller);
    if (runs?.size === 0) activeSiteRuns.delete(origin);
  }
}

/**
 * Run one request from the popup or a page.
 * payload.action: 'optimize' (default) | 'refine' | 'clarify' | 'repair'.
 * `io` carries { signal, onToken, onStart, onStatus } when the caller streams.
 */
async function runRequest(payload = {}, sender, io = {}) {
  const { action = 'optimize', text, frameworkId, engine, host, context, variantCount, kind, previous, instruction } = payload;
  const conversation = payload.conversation;
  if (conversation !== undefined && (action !== 'optimize' || !allowedReplySender(sender, chrome.runtime.id) ||
      !validateReplyContext([{role:'assistant', text:conversation}]))) throw new Error('Invalid chat excerpt.');
  const gmail = action === 'draft-gmail';
  const email = action === 'draft-email' || gmail;
  if (gmail && (sender?.frameId !== 0 || toOrigin(sender.tab?.url) !== GMAIL_ORIGIN ||
      toOrigin(sender.url) !== GMAIL_ORIGIN || !(await getSites()).includes(GMAIL_ORIGIN))) {
    throw new Error('Enable the reply star on Gmail from the PromptOptimizer toolbar.');
  }
  if (action === 'draft-email' && !isOwnPage(sender, '/options/email-reply.html')) {
    throw new Error('Open Email replies from the extension to draft a reply.');
  }
  const task = payload.task ?? 'reply';
  if (email && !EMAIL_TASKS.includes(task)) throw new Error('Unknown email task.');
  const scope = !gmail && task === 'reply'
    ? 'This sends the incoming email, your notes and style instructions, and the samples you selected.'
    : GMAIL_SCOPES[task];
  const emailScope = email && scope + (gmail && payload.email?.includes('[…]') ? ' Some conversation text was omitted for length.' : '') + (payload.partial ? ' This also sends the partial draft to finish.' : '');
  /* The host tunes the rewrite for the target model. Prefer the sender tab's
     own URL (content script) — a popup can only claim a host, the active tab
     is what it actually shows. */
  const senderHost = (() => {
    try { return new URL(sender?.tab?.url || '').hostname; } catch { return null; }
  })();
  const common = {
    frameworkId, engine, host: senderHost || host, ...io,
    quickAction:payload.quickAction, workflowId:payload.workflowId, language:payload.language, profileId:payload.profileId, instruction,
    async beforeSend({ engine: destination, model, origin, fallback, systemPrompt, userMessage, outboundSystem, outboundUser, workflowStep }) {
      const secrets = [...new Set([...detectSecrets(systemPrompt), ...detectSecrets(userMessage)])];
      const mayIncurCharges = destination === 'openrouter' && !isFreeOpenRouterModel(model);
      const review=payload.review===true || !!workflowStep;
      if (!review && !io.privateRun && !conversation && !email && !fallback && !secrets.length && !mayIncurCharges) return;
      const settings=await getSettings();
      const estimate=estimateRequest({engine:destination,systemPrompt:outboundSystem,userMessage:outboundUser,rates:settings.rates}).label;
      // Private system instructions stay out of the host page DOM.
      const preview=isOwnPage(sender) && typeof outboundUser==='string' ?
        'System instructions\n'+outboundSystem+'\n\nUser message\n'+outboundUser : '';
      const scope=[review && 'Draft and rewrite instructions',context && 'page context',conversation && 'chat excerpt',
        (payload.profileId??settings.activeProfile) && 'profile',workflowStep && ('step '+workflowStep.index+' of '+workflowStep.total+' · '+workflowStep.action)].filter(Boolean).join(' · ');
      const approved = await io.requestApproval?.({ review,scope,estimate,preview,...(io.privateRun && {privateRun:true}), engine: destination, model, origin, fallback, secrets, ...(conversation && { conversation:true }), ...(email && { email: emailScope }), ...(mayIncurCharges && { mayIncurCharges }) });
      if (!approved || io.signal?.aborted) throw new CancelledError();
    }
  };

  if (gmail) {
    const profile = task === 'summary' ? null : await readCanonicalEmailStyle(io.signal);
    const samples = (profile?.samples || []).filter(sample => sample?.selected).map(sample => sample.text);
    return draftEmailReply({ task, email: payload.email, notes: payload.notes, draft: payload.draft,
      revision: payload.revision, change: payload.change, partial: payload.partial, instructions: profile?.instructions, samples }, common);
  }
  if (email) return draftEmailReply(payload, common);

  if (action === 'clarify') {
    return clarifyPrompt(text, common);
  }
  if (action === 'repair') {
    return repairPrompt(text, common);
  }

  const result = action === 'refine'
    ? await refinePrompt(text, { ...common, kind, previous, instruction })
    : await optimizePrompt(text, { ...common, context, variantCount, conversation, deepen: payload.deepen });

  if (io.signal?.aborted) throw new CancelledError();
  if (conversation || io.privateRun) return result;
  if (action==='optimize' && payload.rememberApproved===true && !context) {
    try { await autoSave(sender,text,result.optimized,await getSettings()); }
    catch { result.memoryWarning='Could not auto-save. Check credentials or project storage.'; }
  }
  try {
    await writeUserData(() => addHistoryEntry({
      original: text,
      optimized: result.optimized,
      engine: result.engine,
      framework: result.framework,
      degraded: result.degraded
    }));
  } catch {
    return { ...result, historyWarning: 'The rewrite is ready. It could not be saved to history.' };
  }
  return result;
}

/**
 * Streaming requests. The caller connects a port named 'optimize' and posts
 * { type: 'start', payload }; the worker answers with
 *   { type: 'start', engine, model? }   an engine began (discard any streamed text)
 *   { type: 'token', delta }            streamed text
 *   { type: 'status', kind, ... }       transient status (e.g. 429 retry wait)
 *   { type: 'done', data } | { type: 'error', error } | { type: 'cancelled' }
 * Posting { type: 'cancel' } or disconnecting aborts the request.
 */
chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'memory-replies') {
    if (!workspace(port.sender)) return port.disconnect();
    suggestedReplies.connect(port,true);
    return;
  }
  if (port.name === 'suggested-replies-v1') { suggestedReplies.connect(port); return; }
  if (port.name === 'screenshot-capture') {
    // Only the extension's own pages (the side panel), never a content script.
    if (!port.sender?.url?.startsWith(chrome.runtime.getURL(''))) return port.disconnect();
    guardCapturePort(port);
    return;
  }
  if (port.name !== 'optimize') return;
  const ctl = new AbortController();
  port.onDisconnect.addListener(() => ctl.abort());
  const post = m => { try { port.postMessage(m); } catch { /* caller closed */ } };
  let started = false;
  let approvalId = 0;
  let pendingApproval = null;
  ctl.signal.addEventListener('abort', () => pendingApproval?.resolve(false), { once: true });

  function requestApproval(details) {
    if (ctl.signal.aborted) return false;
    return new Promise(resolve => {
      const id = ++approvalId;
      pendingApproval = { id, resolve };
      post({ type: 'approval', id, details });
    });
  }

  port.onMessage.addListener(async msg => {
    if (msg?.type === 'cancel') { ctl.abort(); return; }
    if (msg?.type === 'approval' && pendingApproval?.id === msg.id) {
      const { resolve } = pendingApproval;
      pendingApproval = null;
      resolve(msg.approved === true);
      return;
    }
    if (msg?.type !== 'start' || started) return;
    started = true;
    try {
      const data = await runFromSender(msg.payload, port.sender, ctl, {
        requestApproval,
        onToken: delta => post({ type: 'token', delta }),
        onStart: (engine, model) => post({ type: 'start', engine, ...(model && { model }) }),
        onStatus: info => post({ ...(info || {}), kind: info?.type || 'status', type: 'status' })
      });
      post({ type: 'done', data });
    } catch (err) {
      post(err instanceof CancelledError || ctl.signal.aborted
        ? { type: 'cancelled' }
        : { type: 'error', error: err?.message || String(err) });
    }
  });
});

/* ---------------------------------------------------------------------- */
/* Message dispatcher                                                      */
/* ---------------------------------------------------------------------- */

/** Messages only extension pages may send, including Options opened as a tab. */
const PAGE_ONLY = new Set(['ENABLE_SITE', 'DISABLE_SITE', 'WRITE_USER_DATA', 'READ_EMAIL_STYLE']);
const PORT_ACTIONS = new Set(['optimize', 'refine', 'clarify', 'repair']);

let writes = Promise.resolve();
function writeUserData(operation) {
  const result = writes.then(async () => {
    await requireStorageIsolation();
    return operation();
  });
  writes = result.catch(() => {});
  return result;
}

// Serialize migration with explicit saves: a delayed legacy read cannot
// overwrite a newer saved profile. The canonical key wins, even if empty.
async function readCanonicalEmailStyle(signal) {
  if (signal?.aborted) throw new CancelledError();
  const profile = await writeUserData(async () => {
    const stored = await chrome.storage.local.get(EMAIL_STYLE_KEY);
    if (Object.hasOwn(stored, EMAIL_STYLE_KEY)) return normalizeEmailStyle(stored[EMAIL_STYLE_KEY]);
    const legacy = await readSavedEmailStyle(signal);
    const normalized = normalizeEmailStyle(legacy);
    if (legacy != null) await chrome.storage.local.set({ [EMAIL_STYLE_KEY]: normalized });
    return normalized;
  });
  if (signal?.aborted) throw new CancelledError();
  return profile;
}
const USER_WRITES = new Map([
  ['saveEmailStyle', async value => {
    const profile = normalizeEmailStyle(value);
    const name = ['professional','personal','technical'].includes(value?.name) ? value.name : 'professional';
    const current = await chrome.storage.local.get([EMAIL_STYLE_KEY, EMAIL_STYLE_KEY + '.active']);
    const updates = { [EMAIL_STYLE_KEY]: profile, [EMAIL_STYLE_KEY+'.active']:name, [EMAIL_STYLE_KEY+'.'+name]:profile };
    if (name !== 'professional' && !current[EMAIL_STYLE_KEY+'.active'] && current[EMAIL_STYLE_KEY]) {
      updates[EMAIL_STYLE_KEY+'.professional'] = normalizeEmailStyle(current[EMAIL_STYLE_KEY]);
    }
    await chrome.storage.local.set(updates);
    return profile;
  }],
  ['saveSettings', patch => saveSettings(patch)],
  ['clearHistory', async () => {
    const existing = await getHistory();
    const res = await clearHistory();
    const ids = existing.map(item => item?.id).filter(Boolean);
    if (ids.length) await recordTombstonesBatch('history', ids);
    return res;
  }],
  ['removeHistoryEntry', async id => {
    const res = await removeHistoryEntry(id);
    if (id) await recordTombstone('history', id);
    return res;
  }],
  ['saveToLibrary', entry => saveToLibrary(entry)],
  ['updateLibraryEntry', ({ id, patch }) => updateLibraryEntry(id, patch)],
  ['deleteLibraryEntry', id => deleteLibraryEntry(id)],
  ['restoreLibraryVersion', ({ promptId, versionId }) => restoreLibraryVersion(promptId, versionId)],
  ['bulkUpdateLibraryLabels', ({ ids, add, remove }) => bulkUpdateLibraryLabels(ids, { add, remove })],
  ['bulkPinLibrary', ({ ids, pinned }) => bulkPinLibrary(ids, pinned)],
  ['restoreDeletedLibraryEntries', entries => restoreDeletedLibraryEntries(entries)],
  ['savePreset', ({ promptId, name, values }) => savePreset(promptId, name, values)],
  ['deletePreset', ({ promptId, presetId }) => deletePreset(promptId, presetId)],
  ['replaceAllPresets', map => replaceAllPresets(map)],
  ['replaceTombstones', items => replaceTombstones(items)],
  ['recordTombstone', ({ entityType, entityId }) => recordTombstone(entityType, entityId)],
  ['removeTombstone', ({ entityType, entityId }) => removeTombstone(entityType, entityId)],
  ['replaceLibrary', async entries => {
    if (!Array.isArray(entries)) throw new Error('Invalid library payload.');
    const clean = entries
      .filter(e => e && typeof e.id === 'string' && typeof e.text === 'string' && e.text.trim())
      .slice(0, LIBRARY_LIMITS.entries)
      .map(e => {
        const out = {
          id: e.id.slice(0, 128),
          title: (String(e.title ?? '').trim() || deriveTitle(e.text)).slice(0, LIBRARY_LIMITS.title),
          text: String(e.text).trim().slice(0, LIBRARY_LIMITS.text),
          original: String(e.original ?? '').trim().slice(0, LIBRARY_LIMITS.text),
          labels: normalizeLabels(e.labels),
          framework: String(e.framework ?? '').slice(0, 64),
          engine: String(e.engine ?? '').slice(0, 64),
          createdAt: Number(e.createdAt) || Date.now(),
          updatedAt: Number(e.updatedAt) || Date.now()
        };
        if (e.pinned === true) out.pinned = true;
        if (Array.isArray(e.versions) && e.versions.length) {
          out.versions = e.versions
            .filter(v => v && typeof v.text === 'string' && v.text.trim())
            .slice(0, VERSION_LIMIT);
        }
        return out;
      });
    await chrome.storage.local.set({ [LIBRARY_KEY]: clean });
    return clean;
  }],
  ['replaceHistory', async entries => {
    if (!Array.isArray(entries)) throw new Error('Invalid history payload.');
    const clean = entries
      .filter(e => e && typeof e.id === 'string' && typeof e.optimized === 'string' && e.optimized.trim())
      .slice(0, MAX_HISTORY_MAX)
      .map(e => ({
        id: e.id.slice(0, 128),
        timestamp: Number(e.timestamp) || Date.now(),
        original: privateHistoryText(String(e.original ?? '')).slice(0, HISTORY_TEXT_LIMIT),
        optimized: privateHistoryText(String(e.optimized)).slice(0, HISTORY_TEXT_LIMIT),
        engine: String(e.engine ?? 'offline').slice(0, 64),
        framework: String(e.framework ?? '').slice(0, 64),
        degraded: Boolean(e.degraded)
      }));
    await chrome.storage.local.set({ promptcraft_history: clean });
    return clean;
  }],
  ['saveFrameworks', frameworks => saveFrameworks(frameworks)],
  ['upsertFramework', framework => upsertFramework(framework)],
  ['deleteFramework', async id => {
    const res = await deleteFramework(id);
    if (id) await recordTombstone('framework', id);
    return res;
  }],
  ['resetFrameworksToDefault', () => resetFrameworksToDefault()],
  ['replaceChains', chains => saveChains(chains)],
  ['upsertChain', chain => upsertChain(chain)],
  ['deleteChain', id => deleteChain(id)]
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (DRAFT_MESSAGES.has(message?.type)) {
    handleDraftMessage(message, sender).then(sendResponse);
    return true;
  }
  // Handled synchronously: the side panel opens only while the star click's user gesture lasts.
  if (message?.type === 'OPEN_TOOLBAR') {
    const tab=sender.tab;
    if (!tab?.active || tab.id==null || sender.frameId!==0 || sender.id!==chrome.runtime.id ||
        !toOrigin(sender.url) || toOrigin(sender.url)!==toOrigin(tab.url)) {
      sendResponse({success:false,error:'Inactive tab'});
      return false;
    }
    openPanel(tab.id).then(()=>sendResponse({success:true}),err=>sendResponse({success:false,error:err.message}));
    return true;
  }
  (async () => {
    try {
      await requireStorageIsolation();
      if (!message || typeof message.type !== 'string') {
        throw new Error('Invalid message.');
      }
      if (sender?.id && sender.id !== chrome.runtime.id) {
        throw new Error('Invalid message sender.');
      }
      if (PAGE_ONLY.has(message.type) && !isOwnPage(sender)) {
        throw new Error('Not allowed from a web page.');
      }

      switch (message.type) {
        case 'REQUEST_ESTIMATE': {
          const s=await getSettings();
          if (!isEngine(message.engine)) throw Error('Invalid engine');
          const steps=s.workflows.find(w=>w.id===message.workflowId)?.steps.length||1;
          const profile=s.profiles.find(p=>p.id===(message.profileId??s.activeProfile));
          const inputTokens=350+Math.min(1000000,Math.max(0,Number(message.draftTokens)||0))+
            Math.ceil(((profile?.instructions.length||0)+s.customSystemPrompt.length)/3);
          const {label}=estimateRequest({engine:message.engine,rates:s.rates,inputTokens,steps,variants:steps>1?1:Math.min(3,Math.max(1,Number(message.variants)||1))});
          sendResponse({success:true,label:(steps>1?steps+' steps · ':'')+label});
          break;
        }
        case 'ACCEPT_REWRITE': {
          if (!chrome.extension?.inIncognitoContext && !sender.tab?.incognito && (isOwnPage(sender) || sender.frameId===0 && sender.id===chrome.runtime.id)) {
            await writeUserData(async()=>{
              const patch=learnPatch(await getSettings(),message);
              if (patch.learnedStyle) await saveSettings(patch);
            });
          }
          sendResponse({success:true});
          break;
        }
        case 'SET_UI_MODE': {
          if (!['simple','advanced'].includes(message.uiMode)) throw Error('Invalid layout');
          const saved=await writeUserData(()=>saveSettings({uiMode:message.uiMode}));
          sendResponse({success:true,uiMode:saved.uiMode});
          break;
        }
        case 'OPEN_MEMORY': {
          if (sender.id!==chrome.runtime.id || sender.frameId!==0 || sender.tab?.incognito ||
              !(isOwnPage(sender) || allowedReplySender(sender,chrome.runtime.id) || (sender.tab?.url===sender.url && toOrigin(sender.url)))) throw Error('Unavailable on this page.');
          await launch(message.input,sender);
          sendResponse({success:true});
          break;
        }
        case 'TAKE_MEMORY':
          sendResponse({success:true,data:consume(message.id,sender)});
          break;
        case 'STORAGE_STATUS':
          sendResponse({ success: true });
          break;
        case 'READ_EMAIL_STYLE': {
          if (!isOwnPage(sender, '/options/email-reply.html')) throw new Error('Writing style is private to the email workspace.');
          sendResponse({ success: true, data: await readCanonicalEmailStyle() });
          break;
        }

        case 'WRITE_USER_DATA': {
          if (message.operation === 'saveEmailStyle' && !isOwnPage(sender, '/options/email-reply.html')) throw new Error('Writing style is private to the email workspace.');
          const operation = USER_WRITES.get(message.operation);
          if (!operation) throw new Error('Unknown storage operation.');
          const data = await writeUserData(() => operation(message.payload));
          sendResponse({ success: true, data });
          break;
        }

        case 'OPTIMIZE_PROMPT': {
          // One-shot form of the 'optimize' port below, without streaming.
          const action = PORT_ACTIONS.has(message.payload?.action) ? message.payload.action : 'optimize';
          const data = await runFromSender({ ...message.payload, action }, sender, new AbortController());
          sendResponse({ success: true, data });
          break;
        }

        case 'SET_THEME': {
          // The in-page panel's design picker. Normalised here, so a page cannot
          // store an arbitrary value, and written as one field.
          const saved = await writeUserData(() => saveSettings({ theme: migrateTheme(message.payload?.theme) }));
          sendResponse({ success: true, theme: saved.theme });
          break;
        }

        case 'SET_VARIANTS': {
          // The in-page panel's variant-count picker. Clamped here for the same
          // reason SET_THEME normalises: a page never stores arbitrary values.
          const count = Math.max(1, Math.min(3, parseInt(message.payload?.count, 10) || 1));
          const saved = await writeUserData(() => saveSettings({ variantCount: count }));
          sendResponse({ success: true, variantCount: saved.variantCount });
          break;
        }

        case 'SET_PAGE_CONTEXT': {
          // The in-page panel's "Use page context" switch: one boolean field.
          const saved = await writeUserData(() => saveSettings({ includePageContext: message.payload?.enabled === true }));
          sendResponse({ success: true, includePageContext: saved.includePageContext });
          break;
        }

        case 'SET_OPTIMIZATION': {
          const saved = await writeUserData(() => saveSettings(optimizationPatch(message.payload || {})));
          sendResponse({ success: true, settings: publicSettings(saved) });
          break;
        }

        case 'SET_ENGINE': {
          // The in-page panel's engine picker, persisted so the choice holds
          // everywhere (popup, panel, other pages). Rejected unless it is a
          // known engine id — a page never stores arbitrary values.
          const engineId = message.payload?.engine;
          if (!isEngine(engineId)) {
            throw new Error(`Unknown engine "${engineId}".`);
          }
          const patch = { preferredEngine: engineId };
          const saved = await writeUserData(() => saveSettings(patch));
          sendResponse({ success: true, preferredEngine: saved.preferredEngine });
          break;
        }

        case 'OPEN_OPTIONS': {
          await chrome.runtime.openOptionsPage();
          sendResponse({ success: true });
          break;
        }

        case 'SAVE_PROMPT': {
          // From the in-page modal, which has no direct route to the library.
          const { title, text, original, labels, framework, engine } = message.payload || {};
          const entry = await writeUserData(() => saveToLibrary({ title, text, original, labels, framework, engine }));
          sendResponse({ success: true, id: entry.id });
          break;
        }

        case 'READ_STATE':
          sendResponse({ success: true, state: await readState(message.keys) });
          break;

        case 'LIBRARY_LABELS':
          sendResponse({ success: true, labels: collectLabels(await getLibrary()) });
          break;

        case 'ENABLE_SITE':
          sendResponse({ success: true, origin: await writeUserData(() => enableSite(message.origin, message.tabId)) });
          break;

        case 'DISABLE_SITE':
          sendResponse({ success: true, origin: await writeUserData(() => disableSite(message.origin)) });
          break;

        default:
          sendResponse({ success: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      console.error('Service worker error handling message:', message?.type, err);
      sendResponse({ success: false, error: err?.message || String(err) });
    }
  })();

  return true; // Keep message channel open for async response
});
