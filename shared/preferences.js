/** Local rewrite preferences. This module never reads storage or receives draft text. */
export const PROMPT_LANGUAGES = [
  'Auto', 'English', 'French', 'Spanish', 'German', 'Italian', 'Portuguese',
  'Japanese', 'Chinese', 'Korean', 'Arabic', 'Hindi', 'Russian'
];

export const QUICK_ACTIONS = [
  ['improve', 'Improve'], ['shorten', 'Shorten'], ['expand', 'Expand'],
  ['grammar', 'Fix grammar'], ['professional', 'Professional'], ['friendly', 'Friendly'],
  ['legal', 'Legal review'], ['technical', 'Technical'], ['translate', 'Translate'],
  ['custom', 'Custom instruction'], ['workflow', 'Workflow']
].map(([id, label]) => ({ id, label }));

export const WORKFLOW_ACTIONS = QUICK_ACTIONS.filter(({ id }) =>
  !['custom', 'translate', 'workflow'].includes(id));
export const PREFERENCE_LIMITS = { profiles: 12, workflows: 12, steps: 5, name: 48, instructions: 1200 };
const actionIds = new Set(QUICK_ACTIONS.map(a => a.id));
const stepIds = new Set(WORKFLOW_ACTIONS.map(a => a.id));
const providers = ['openai', 'anthropic', 'gemini', 'openrouter', 'freellmapi'];
const favorites = ['shorten', 'expand', 'professional', 'friendly'];
const profiles = [
  { id: 'legal', name: 'Legal review', instructions: 'Identify the reviewing party, jurisdiction and legal question when supplied. Flag missing facts. Ask for relevant clause references, practical risks and uncertainties. Never invent authority or citations.' },
  { id: 'business', name: 'Business', instructions: 'Use direct language. Prioritize decisions, impacts and next steps. Distinguish estimates from known facts and preserve stated budgets and deadlines.' },
  { id: 'personal', name: 'Personal', instructions: 'Keep my voice conversational, warm and clear. Preserve personal details I supplied and avoid adding commitments.' },
  { id: 'development', name: 'Development', instructions: 'Retain the stated stack, versions, interfaces and existing behavior. Include testable acceptance criteria and a focused verification step where useful.' }
];
const workflows = [
  { id: 'review', name: 'Legal review', steps: ['grammar', 'improve', 'legal'] },
  { id: 'brief', name: 'Professional brief', steps: ['shorten', 'professional'] }
];

function plainText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function namedEntries(entries, kind) {
  const result = [];
  const seen = new Set();
  for (const item of entries.slice(0, PREFERENCE_LIMITS[kind])) {
    const id = item?.id;
    const name = plainText(item?.name, PREFERENCE_LIMITS.name);
    if (!name || typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) ||
        seen.has(id) || Object.hasOwn(Object.prototype, id)) continue;
    if (kind === 'profiles') {
      const instructions = plainText(item.instructions, PREFERENCE_LIMITS.instructions);
      if (!instructions) continue;
      result.push({ id, name, instructions });
    } else {
      // Never silently omit or substitute an invalid step and execute a different workflow.
      if (!Array.isArray(item.steps) || !item.steps.length || item.steps.length > PREFERENCE_LIMITS.steps ||
          !Array.from(item.steps).every(step => stepIds.has(step))) continue;
      result.push({ id, name, steps: [...item.steps] });
    }
    seen.add(id);
  }
  return result;
}

export function validRate(n) {
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000;
}

function normalizeRates(value) {
  const rates = {};
  for (const id of providers) {
    const price = value?.[id];
    if (validRate(price?.input) && validRate(price?.output)) {
      rates[id] = { input: price.input, output: price.output };
    }
  }
  return rates;
}

const MAX_EXAMPLES = 1000;
function normalizeStyle(value) {
  const count = n => Number.isInteger(n) && n > 0 ? Math.min(n, MAX_EXAMPLES) : 0;
  const accepted = count(value?.accepted);
  const edited = Math.min(count(value?.edited), accepted);
  const shorter = Math.min(count(value?.shorter), edited);
  const longer = Math.min(count(value?.longer), edited - shorter);
  const actions = {};
  for (const id of actionIds) {
    const n = Math.min(count(value?.actions?.[id]), accepted);
    if (n) actions[id] = n;
  }
  return { accepted, edited, shorter, longer, actions };
}

export function normalizePreferences(settings = {}) {
  const profileList = namedEntries(Array.isArray(settings?.profiles) ? settings.profiles : profiles, 'profiles');
  const workflowList = namedEntries(Array.isArray(settings?.workflows) ? settings.workflows : workflows, 'workflows');
  const favoriteList = Array.isArray(settings?.favoriteActions) ? settings.favoriteActions : favorites;
  const learningEnabled = settings?.learningEnabled === true;
  return {
    uiMode: settings?.uiMode === 'advanced' || (settings?.uiMode == null && settings?.onboardingComplete === true)
      ? 'advanced' : 'simple',
    favoriteActions: [...new Set(favoriteList.slice(0, 32).filter(id => actionIds.has(id)))],
    profiles: profileList,
    activeProfile: profileList.some(p => p.id === settings?.activeProfile) ? settings.activeProfile : '',
    workflows: workflowList,
    outputLanguage: PROMPT_LANGUAGES.includes(settings?.outputLanguage) ? settings.outputLanguage : 'Auto',
    learningEnabled,
    learnedStyle: normalizeStyle(learningEnabled ? settings?.learnedStyle : null),
    rates: normalizeRates(settings?.rates)
  };
}

/** Only aggregate decisions. No prompts, edits, identifiers, destinations or timestamps. */
export function learnPatch(settings, signal = {}) {
  if (settings?.learningEnabled !== true) return {};
  const style = normalizeStyle(settings.learnedStyle);
  // Decay older observations to bound counts and let the user change preferences.
  if (style.accepted >= MAX_EXAMPLES) {
    for (const key of ['accepted', 'edited', 'shorter', 'longer']) style[key] = Math.floor(style[key] / 2);
    for (const key of Object.keys(style.actions)) style.actions[key] = Math.floor(style.actions[key] / 2);
  }
  style.accepted++;
  if (actionIds.has(signal?.quickAction)) {
    const key = signal.quickAction;
    style.actions[key] = (style.actions[key] || 0) + 1;
  }
  if (signal?.edited === true) {
    style.edited++;
    const delta = signal.delta;
    if (Number.isFinite(delta) && Math.abs(delta) <= 100) {
      if (delta <= -15) style.shorter++;
      if (delta >= 15) style.longer++;
    }
  }
  return { learnedStyle: normalizeStyle(style) };
}

/** Explicit requests and profile instructions always take precedence over these hints. */
export function preferenceGuidance(settings) {
  if (settings?.learningEnabled !== true) return '';
  const stats = normalizeStyle(settings.learnedStyle);
  const hints = [];
  const preferred = (a, b) => a >= 3 && a >= 2 * (b || 0);
  const length = stats.shorter - stats.longer;
  const { shorten, expand, professional, friendly } = stats.actions;
  if (length >= 3 || (Math.abs(length) < 3 && preferred(shorten, expand))) {
    hints.push('Prefer a compact rewrite without losing details.');
  } else if (length <= -3 || preferred(expand, shorten)) {
    hints.push('Prefer a little more detail without inventing facts.');
  }
  if (preferred(professional, friendly)) hints.push('Use a professional tone.');
  if (preferred(friendly, professional)) hints.push('Use a friendly tone.');
  return hints.length ? 'Optional style preferences, only where consistent with the request and profile. ' + hints.join(' ') : '';
}
