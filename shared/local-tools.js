import { LOCALES, SITE_TONES, PROVIDER_DEFAULTS } from './storage.js';
import { QUICK_ACTIONS } from './preferences.js';
import { THEMES } from './theme-picker.js';
import { MODES } from './modes.js';
import { TARGET_PROFILES } from './target-profiles.js';
import { gatewayKey, detectSecrets } from './secrets.js';

export const LOCAL_BASE = PROVIDER_DEFAULTS.freellmapi.baseUrl;
export const STATS = 'promptcraft_usage';
const inFlight = new Map();

export function safeModel(id, settings = {}) {
  return typeof id === 'string' && /^[a-zA-Z0-9_.:/@+-]{1,200}$/.test(id) &&
    !detectSecrets(id).length && !Object.entries(settings).some(([field, key]) =>
      field.endsWith('ApiKey') && typeof key === 'string' && key.trim() && id.includes(key.trim()));
}

// Bound the decoded response before parsing, not just the returned model IDs.
const MAX_MODEL_LIST_BYTES = 1024 * 1024;
async function readModelList(response) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('Invalid model list');
  let finished = false;
  try {
    const announced = Number(response.headers.get('Content-Length'));
    if (announced > MAX_MODEL_LIST_BYTES) throw Error('Model list exceeds size limit');
    const decoder = new TextDecoder();
    let bytes = 0, text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) { finished = true; break; }
      bytes += value.byteLength;
      if (bytes > MAX_MODEL_LIST_BYTES) throw Error('Model list exceeds size limit');
      text += decoder.decode(value, { stream: true });
    }
    try { return JSON.parse(text + decoder.decode()); }
    catch { throw Error('Invalid model list'); }
  } finally {
    if (!finished) { try { await reader.cancel(); } catch {} }
    reader.releaseLock();
  }
}

export function discoverModels(key) {
  key = gatewayKey(key);
  if (!key) return Promise.reject(Error('Add a FreeLLMAPI key in Settings.'));
  if (!inFlight.has(key)) {
    const pending = (async () => {
      const connect = () => fetch(LOCAL_BASE + '/models', {
        headers: { Authorization: 'Bearer ' + key }, credentials: 'omit',
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000)
      });
      // A local gateway restarting during discovery can refuse a connection.
      // Retry only network failures, never completion requests or auth errors.
      const response = await connect().catch(async error => {
        if (!(error instanceof TypeError)) throw error;
        await new Promise(resolve => setTimeout(resolve, 350));
        return connect();
      });
      if (!response.ok) throw Error([401,403].includes(response.status) ? 'Check your API key' : 'HTTP ' + response.status);
      const { data } = (await readModelList(response)) ?? {};
      if (!Array.isArray(data)) throw Error('Invalid model list');
      return [...new Set(data.map(m => m?.id).filter(id => safeModel(id, { freellmapiApiKey:key })))].slice(0,500);
    })().finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
  }
  return inFlight.get(key);
}

export function tokenCount(data) {
  const u = data?.usage || data?.usageMetadata || data?.message?.usage;
  const n = u?.total_tokens ?? u?.totalTokenCount ??
    ((u?.input_tokens ?? u?.prompt_tokens) + (u?.output_tokens ?? u?.completion_tokens));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

// Aggregate metadata only. Keep writes ordered in the worker and never delay a reply on a storage failure.
let writes = Promise.resolve();
export function recordUsage(engine, model, started, tokens) {
  const area = globalThis.chrome?.storage?.local;
  if (!area) return;
  const ms = Math.max(0, Date.now() - started);
  writes = writes.then(async () => {
    const saved = await area.get([STATS,'promptcraft_settings']);
    const old = saved[STATS] || {};
    const next = { ...old, count:(old.count || 0)+1, lastMs:ms, lastTokens:tokens,
      totalMs:(old.totalMs || 0)+ms, tokens:(old.tokens || 0)+(tokens ?? 0),
      reported:(old.reported || 0)+(tokens == null ? 0 : 1) };
    if (engine === 'freellmapi' && safeModel(model,saved.promptcraft_settings)) next.lastLocalModel = model;
    await area.set({ [STATS]:next });
  }).catch(() => {});
  return writes;
}

// Only portable preferences. Never import consent, keys, destinations, examples or prompts.
const fields = {
  uiMode:['simple','advanced'], outputLanguage:LOCALES,
  theme:THEMES.map(t=>t.id), modeId:MODES.map(m=>m.id),
  maxHistoryItems:Array.from({length:96},(_,i)=>i+5),
  replyLocale:LOCALES, emailLocale:LOCALES, toneChatGPT:SITE_TONES, toneClaude:SITE_TONES, toneGemini:SITE_TONES, toneCode:SITE_TONES, toneEmail:SITE_TONES,
  autoFramework:'boolean', recordHistory:'boolean', enableFloatingWidget:'boolean', quickRepairEnabled:'boolean', suggestedRepliesEnabled:'boolean',
  repliesChatGPT:'boolean', repliesGemini:'boolean', repliesClaude:'boolean', showDiffView:'boolean',
  freellmapiTimeout:[30,45,60,90,120], replyTimeout:[15,30,60,90], replyTone:['Professional','Casual','Direct','Friendly'], replyLength:['Short','Medium','Detailed'],
  variantCount:[1,2,3], optimizationIntensity:['light','balanced','aggressive'],
  preferredTarget:['', ...TARGET_PROFILES.map(p => p.id)]
};
export function portableSettings(settings) {
  const result = Object.fromEntries(Object.entries(fields).filter(([key, type]) =>
    Array.isArray(type) ? type.includes(settings[key]) : typeof settings[key] === type
  ).map(([key]) => [key,settings[key]]));
  const favorites = settings.favoriteActions;
  if (Array.isArray(favorites) && favorites.length <= QUICK_ACTIONS.length &&
      favorites.every(id => QUICK_ACTIONS.some(action => action.id === id))) {
    result.favoriteActions = [...new Set(favorites)];
  }
  return result;
}

// Only replace a primary gateway model. The approved provider, URL, keys and
// explicit fallback slots stay untouched.
export function routeModel(settings, engine, speed) {
  const id = speed === 'fast' ? settings.fastModel : settings.reasoningModel;
  if (engine !== 'freellmapi' || settings.routeModels !== true || !safeModel(id, settings)) return settings;
  return { ...settings, freellmapiModel: id };
}

export async function verifyRoute(settings,engine,model) {
  if (engine !== 'freellmapi' || !settings.routeModels || !model || /^(?:auto|fusion)(?::|$)/i.test(model) ||
      ![settings.fastModel,settings.reasoningModel].includes(model)) return;
  const models = await discoverModels(settings.freellmapiApiKey || '');
  if (!models.includes(model)) throw Error('Routed model unavailable. Check FreeLLMAPI and Settings → Guidelines.');
}

// Display a bounded, known message. Upstream diagnostics can contain prompt
// text, authentication headers or provider credentials.
export function gatewayIssue(error, status = 0) {
  const detail = String(error?.message || error || '');
  const code = status || Number(detail.match(/\b([45]\d\d)\b/)?.[1]);
  if (/add a freellmapi key/i.test(detail)) return 'Paste your unified key before fetching models.';
  if (code === 429 || /rate.limit|quota|cooldown|exhausted/i.test(detail))
    return 'Rate or quota limit reached. Wait for capacity or choose another available model.';
  if (code === 402 || /credit|insufficient funds/i.test(detail)) return 'Check the upstream account balance in FreeLLMAPI.';
  if (/no (?:active |available |enabled |healthy )?(?:provider|route|account|backend)|no usable route|upstream (?:auth|key)/i.test(detail))
    return 'No usable route. Enable a provider with a working account in the FreeLLMAPI dashboard.';
  if (code === 401 || code === 403 || /check your api key|unauthorized|invalid api key/i.test(detail))
    return 'Access denied. Paste the unified key from FreeLLMAPI and check the upstream account.';
  if (code === 404 || /unknown model|model.*(?:unavailable|not found|does not exist|unsupported)/i.test(detail))
    return 'Model unavailable. Refresh models or choose Auto, then test again.';
  if (/timeout|timed out/i.test(detail) || code===504) return 'Model timed out. Increase the timeout or choose a faster model.';
  if (/incomplete|no text|no usable completion|empty response|without a usable completion/i.test(detail))
    return 'No usable completion. Choose a chat model with available capacity and try again.';
  if (/failed to fetch|unreachable|networkerror/i.test(detail)) return 'Start FreeLLMAPI on this computer and check port 31415.';
  if (/model list/i.test(detail)) return 'Could not load the model list. Check the gateway version or try a model ID directly.';
  return 'Check the selected chat model, enabled providers and request log in FreeLLMAPI.';
}

// Use only visible text parts. Never display internal reasoning or tool calls.
export function gatewayText(content) {
  if (!Array.isArray(content)) return content;
  return content.filter(p=>['text','output_text'].includes(p?.type) && typeof p.text==='string').map(p=>p.text).join('');
}
