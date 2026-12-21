/**
 * Shared DOM helpers, toast notifications, Gemini AI proxy client, and
 * OpenAI-compatible Custom LLM (FreeLLMAPI / Ollama / LM Studio / server env) client
 * for the PromptOptimizer web workspace.
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import {
  buildOpenAiChatRequestBody,
  buildOptimizePromptMessages,
  extractOpenAiChatText,
  normalizeCustomLlmBaseUrl
} from '../shared/llm-prompt.js';
import type { CustomLlmConfig } from './local-store';

export type ToastTone = 'success' | 'danger' | 'neutral';

export interface ToastOptions {
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

export type ToastFn = (message: string, tone?: ToastTone, opts?: ToastOptions) => void;

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
  document.getElementById(id) as T;

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary:not([aria-disabled="true"]), [tabindex]:not([tabindex="-1"])';

function getVisibleFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    el => !el.hidden && el.offsetParent !== null && !el.closest('[hidden]')
  );
}

const openBackdropStack: Array<{ backdrop: HTMLElement; opener: HTMLElement | null }> = [];
const skipRestoreSet = new WeakSet<HTMLElement>();

export function getTopOpenModalBackdropId(): string | null {
  for (let i = openBackdropStack.length - 1; i >= 0; i--) {
    const top = openBackdropStack[i];
    if (top && !top.backdrop.hidden) return top.backdrop.id || null;
  }
  return null;
}

export function suppressNextModalFocusRestore(backdropId: string): void {
  const el = document.getElementById(backdropId);
  if (el) skipRestoreSet.add(el);
}

/**
 * Observe modal backdrops to automatically trap keyboard Tab focus inside the active
 * dialog and restore focus to the triggering control on close, plus allow Escape to
 * dismiss open <details> dropdown menus and Arrow keys inside role="menu" lists.
 */
export function initAccessibleModalsAndMenus(backdropIds: string[]): void {
  const backdropSet = new Set(
    backdropIds.map(id => document.getElementById(id)).filter((el): el is HTMLElement => Boolean(el))
  );
  let lastOutsideFocus: HTMLElement | null = null;
  const recordPotentialOpener = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return;
    const interactive = target.closest<HTMLElement>(FOCUSABLE_SELECTOR) || target;
    // Ignore targets that belong to an already-opening/hidden modal unless it's not hidden
    const topOpen = openBackdropStack[openBackdropStack.length - 1];
    if (topOpen && !topOpen.backdrop.hidden && !topOpen.backdrop.contains(interactive)) return;
    lastOutsideFocus = interactive;
  };
  document.addEventListener('pointerdown', e => recordPotentialOpener(e.target), true);
  document.addEventListener('focusin', e => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    for (const bd of backdropSet) {
      if (!bd.hidden && bd.contains(t)) return;
    }
    lastOutsideFocus = t;
  }, true);

  const handleVisibility = (backdrop: HTMLElement) => {
    const existingIdx = openBackdropStack.findIndex(item => item.backdrop === backdrop);
    if (!backdrop.hidden) {
      if (existingIdx < 0) {
        const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        let opener: HTMLElement | null = null;
        if (active && active !== document.body && active !== document.documentElement && !backdrop.contains(active)) {
          opener = active;
        } else if (lastOutsideFocus && lastOutsideFocus.isConnected && !backdrop.contains(lastOutsideFocus)) {
          opener = lastOutsideFocus;
        }
        openBackdropStack.push({ backdrop, opener });
        queueMicrotask(() => {
          if (backdrop.hidden) return;
          if (!backdrop.contains(document.activeElement)) {
            const dialog = backdrop.querySelector<HTMLElement>('[role="dialog"]') || backdrop;
            const focusable = getVisibleFocusable(dialog);
            focusable[0]?.focus();
          }
        });
      }
    } else if (existingIdx >= 0) {
      const [removed] = openBackdropStack.splice(existingIdx, 1);
      const suppress = skipRestoreSet.has(backdrop);
      skipRestoreSet.delete(backdrop);
      if (!suppress && removed.opener && removed.opener.isConnected) {
        const openerToRestore = removed.opener;
        queueMicrotask(() => {
          const curr = document.activeElement;
          const focusMovedExternally =
            curr instanceof HTMLElement
            && curr !== document.body
            && curr !== document.documentElement
            && !backdrop.contains(curr);
          if (focusMovedExternally) return;
          const topNow = openBackdropStack[openBackdropStack.length - 1];
          if (!topNow || topNow.backdrop.contains(openerToRestore)) {
            openerToRestore.focus();
          }
        });
      }
    }
  };

  for (const id of backdropIds) {
    const backdrop = document.getElementById(id);
    if (!backdrop) continue;
    const observer = new MutationObserver(() => handleVisibility(backdrop));
    observer.observe(backdrop, { attributes: true, attributeFilter: ['hidden'] });
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Tab' && openBackdropStack.length > 0) {
      const top = openBackdropStack[openBackdropStack.length - 1];
      if (!top || top.backdrop.hidden) return;
      const dialog = top.backdrop.querySelector<HTMLElement>('[role="dialog"]') || top.backdrop;
      const focusable = getVisibleFocusable(dialog);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || !dialog.contains(active) || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || !dialog.contains(active) || active === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }

    // Arrow/Home/End navigation inside open role="menu" popovers (launch menu, card menus)
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      const active = document.activeElement as HTMLElement | null;
      const summary = active?.closest<HTMLElement>('details.pc-launch-menu > summary, details.pc-card-menu > summary');
      if (summary && e.key === 'ArrowDown') {
        const details = summary.parentElement as HTMLDetailsElement;
        if (summary.getAttribute('aria-disabled') !== 'true') {
          e.preventDefault();
          details.open = true;
          const items = Array.from(details.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])'));
          items[0]?.focus();
          return;
        }
      }
      const menu = active?.closest<HTMLElement>('[role="menu"]');
      if (menu) {
        const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')).filter(
          el => !el.hidden && el.offsetParent !== null
        );
        if (!items.length) return;
        const idx = items.indexOf(active!);
        let nextIdx = 0;
        if (e.key === 'ArrowDown') nextIdx = idx >= 0 ? (idx + 1) % items.length : 0;
        else if (e.key === 'ArrowUp') nextIdx = idx >= 0 ? (idx - 1 + items.length) % items.length : items.length - 1;
        else if (e.key === 'Home') nextIdx = 0;
        else if (e.key === 'End') nextIdx = items.length - 1;
        e.preventDefault();
        items[nextIdx]?.focus();
        return;
      }
    }

    if (e.key === 'Escape' && !e.defaultPrevented) {
      const syncPop = document.getElementById('sync-popover') as HTMLDetailsElement | null;
      if (syncPop?.open) {
        e.preventDefault();
        syncPop.open = false;
        document.getElementById('sync-popover-trigger')?.focus();
        return;
      }
      const openMenus = document.querySelectorAll<HTMLDetailsElement>(
        'details.pc-launch-menu[open], details.pc-card-menu[open]'
      );
      if (openMenus.length > 0) {
        e.preventDefault();
        openMenus.forEach(menu => {
          menu.open = false;
          const summary = menu.querySelector<HTMLElement>('summary');
          if (summary && summary.getAttribute('aria-disabled') !== 'true') {
            summary.focus();
          }
        });
      }
    }
  });
}

/**
 * Enable standard ARIA tablist keyboard navigation (Arrow keys, Home, End) and roving tabindex.
 */
export function bindTablistKeyboard(
  tablist: HTMLElement | null,
  orientation: 'horizontal' | 'vertical' = 'horizontal'
): void {
  if (!tablist) return;
  tablist.addEventListener('keydown', e => {
    const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
      .filter(el => !el.disabled && !el.hidden);
    if (tabs.length < 2) return;
    const idx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0) return;

    const prevKey = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
    const nextKey = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
    let nextIdx = -1;
    if (e.key === nextKey || (orientation === 'vertical' && e.key === 'ArrowRight')) {
      nextIdx = (idx + 1) % tabs.length;
    } else if (e.key === prevKey || (orientation === 'vertical' && e.key === 'ArrowLeft')) {
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = tabs.length - 1;
    }
    if (nextIdx < 0) return;
    e.preventDefault();
    tabs[nextIdx].focus();
    tabs[nextIdx].click();
  });
}

/**
 * Enable ArrowUp/ArrowDown/Home/End keyboard navigation on a role="listbox" container.
 */
export function bindListboxKeyboard(listbox: HTMLElement | null): void {
  if (!listbox) return;
  listbox.addEventListener('keydown', e => {
    const options = Array.from(listbox.querySelectorAll<HTMLButtonElement>('[role="option"]'))
      .filter(el => !el.disabled && !el.hidden);
    if (!options.length) return;
    const idx = options.indexOf(document.activeElement as HTMLButtonElement);
    let nextIdx = -1;
    if (e.key === 'ArrowDown') nextIdx = idx >= 0 ? (idx + 1) % options.length : 0;
    else if (e.key === 'ArrowUp') nextIdx = idx >= 0 ? (idx - 1 + options.length) % options.length : options.length - 1;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = options.length - 1;
    if (nextIdx < 0) return;
    e.preventDefault();
    options[nextIdx].focus();
    options[nextIdx].click();
  });
}

let apiAuthTokenProvider: (() => Promise<string | null>) | null = null;

export function setApiAuthTokenProvider(provider: (() => Promise<string | null>) | null): void {
  apiAuthTokenProvider = provider;
}

async function buildApiHeaders(includeJson = true): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (apiAuthTokenProvider) {
    try {
      const token = await apiAuthTokenProvider();
      if (token) headers.Authorization = `Bearer ${token}`;
    } catch {
      // Proceed without token if auth token retrieval fails
    }
  }
  return headers;
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(
  message: string,
  tone: ToastTone = 'success',
  opts: ToastOptions = {}
): void {
  const el = $('toast');
  if (!el) return;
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
      try {
        opts.onAction?.();
      } catch (error) {
        toast((error as Error).message, 'danger');
      }
    });
    el.appendChild(btn);
  }
  el.classList.add('is-visible');
  clearTimeout(toastTimer);
  const timeout = opts.durationMs ?? (opts.actionLabel ? 6000 : 2800);
  toastTimer = setTimeout(() => el.classList.remove('is-visible'), timeout);
}

export interface ApiHealthStatus {
  ok: boolean;
  geminiConfigured: boolean;
  model?: string;
  anthropicConfigured: boolean;
  anthropicModel?: string;
  openaiConfigured: boolean;
  openaiModel?: string;
  customLlmConfigured: boolean;
  customLlmName?: string;
  customLlmModel?: string;
  apiAuthRequired?: boolean;
}

let healthPromise: Promise<ApiHealthStatus> | null = null;
let healthFetchedAt = 0;
const HEALTH_CACHE_TTL_MS = 15_000;

export async function fetchApiHealth(force = false): Promise<ApiHealthStatus> {
  if (!force && healthPromise && Date.now() - healthFetchedAt < HEALTH_CACHE_TTL_MS) {
    return healthPromise;
  }
  const fallback: ApiHealthStatus = {
    ok: false,
    geminiConfigured: false,
    anthropicConfigured: false,
    openaiConfigured: false,
    customLlmConfigured: false,
    apiAuthRequired: false
  };
  healthFetchedAt = Date.now();
  healthPromise = (async () => {
    try {
      const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
      if (!res.ok) return fallback;
      const data = await res.json() as Partial<ApiHealthStatus>;
      return {
        ok: Boolean(data.ok),
        geminiConfigured: Boolean(data.geminiConfigured),
        model: data.model,
        anthropicConfigured: Boolean(data.anthropicConfigured),
        anthropicModel: data.anthropicModel,
        openaiConfigured: Boolean(data.openaiConfigured),
        openaiModel: data.openaiModel,
        customLlmConfigured: Boolean(data.customLlmConfigured),
        customLlmName: data.customLlmName,
        customLlmModel: data.customLlmModel,
        apiAuthRequired: Boolean(data.apiAuthRequired)
      };
    } catch {
      return fallback;
    }
  })();
  return healthPromise;
}

export interface OptimizeAiParams {
  draft: string;
  frameworkId: string;
  frameworkName: string;
  systemPrompt?: string;
  modeId?: string;
  targetId?: string;
  intensity?: string;
  outputLanguage?: string;
  deepen?: boolean;
  codeContext?: string;
}

export type GeminiOptimizeParams = OptimizeAiParams;

export interface OptimizeAiUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface OptimizeAiResponse {
  optimized: string;
  engine: 'gemini' | 'anthropic' | 'openai' | 'custom';
  model: string;
  providerName?: string;
  frameworkId: string;
  usage?: OptimizeAiUsage;
}

export type GeminiOptimizeResponse = OptimizeAiResponse;

function parseUsage(raw: unknown): OptimizeAiUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const u = raw as { inputTokens?: unknown; outputTokens?: unknown; totalTokens?: unknown };
  if (typeof u.inputTokens === 'number' && typeof u.outputTokens === 'number') {
    return {
      inputTokens: Math.max(0, Math.floor(u.inputTokens)),
      outputTokens: Math.max(0, Math.floor(u.outputTokens)),
      totalTokens: typeof u.totalTokens === 'number'
        ? Math.max(0, Math.floor(u.totalTokens))
        : Math.max(0, Math.floor(u.inputTokens + u.outputTokens))
    };
  }
  return undefined;
}

/**
 * Call server-side POST /api/optimize for Gemini AI. Never masks upstream or config errors.
 */
export async function requestGeminiOptimization(
  params: OptimizeAiParams,
  signal?: AbortSignal
): Promise<OptimizeAiResponse> {
  const res = await fetch('/api/optimize', {
    method: 'POST',
    headers: await buildApiHeaders(true),
    body: JSON.stringify({ ...params, engine: 'gemini' }),
    signal
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const message = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `Gemini AI request failed (${res.status}).`;
    throw new Error(message);
  }
  const optimized = typeof payload.optimized === 'string' ? payload.optimized.trim() : '';
  if (!optimized) {
    throw new Error('Gemini returned an empty optimization result.');
  }
  return {
    optimized,
    engine: 'gemini',
    model: typeof payload.model === 'string' ? payload.model : 'gemini-2.5-flash',
    providerName: 'Gemini AI',
    frameworkId: typeof payload.frameworkId === 'string' ? payload.frameworkId : params.frameworkId,
    usage: parseUsage(payload.usage)
  };
}

/**
 * Call same-origin server proxy POST /api/optimize for Anthropic Claude.
 * Accepts an optional browser-stored key (forwarded only to api.anthropic.com) or uses server ANTHROPIC_API_KEY.
 */
export async function requestAnthropicOptimization(
  params: OptimizeAiParams,
  opts: { apiKey?: string; model?: string } = {},
  signal?: AbortSignal
): Promise<OptimizeAiResponse> {
  const res = await fetch('/api/optimize', {
    method: 'POST',
    headers: await buildApiHeaders(true),
    body: JSON.stringify({
      ...params,
      engine: 'anthropic',
      ...(opts.apiKey?.trim() ? { apiKey: opts.apiKey.trim() } : {}),
      ...(opts.model?.trim() ? { model: opts.model.trim() } : {})
    }),
    signal
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const message = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `Claude request failed (${res.status}).`;
    throw new Error(message);
  }
  const optimized = typeof payload.optimized === 'string' ? payload.optimized.trim() : '';
  if (!optimized) {
    throw new Error('Claude returned an empty optimization result.');
  }
  return {
    optimized,
    engine: 'anthropic',
    model: typeof payload.model === 'string' ? payload.model : (opts.model || 'claude-sonnet-4-5-20250929'),
    providerName: 'Claude',
    frameworkId: typeof payload.frameworkId === 'string' ? payload.frameworkId : params.frameworkId,
    usage: parseUsage(payload.usage)
  };
}

/**
 * Call same-origin server proxy POST /api/optimize for OpenAI.
 * Accepts an optional browser-stored key (forwarded only to api.openai.com) or uses server OPENAI_API_KEY.
 */
export async function requestOpenAiOptimization(
  params: OptimizeAiParams,
  opts: { apiKey?: string; model?: string } = {},
  signal?: AbortSignal
): Promise<OptimizeAiResponse> {
  const res = await fetch('/api/optimize', {
    method: 'POST',
    headers: await buildApiHeaders(true),
    body: JSON.stringify({
      ...params,
      engine: 'openai',
      ...(opts.apiKey?.trim() ? { apiKey: opts.apiKey.trim() } : {}),
      ...(opts.model?.trim() ? { model: opts.model.trim() } : {})
    }),
    signal
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const message = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `OpenAI request failed (${res.status}).`;
    throw new Error(message);
  }
  const optimized = typeof payload.optimized === 'string' ? payload.optimized.trim() : '';
  if (!optimized) {
    throw new Error('OpenAI returned an empty optimization result.');
  }
  return {
    optimized,
    engine: 'openai',
    model: typeof payload.model === 'string' ? payload.model : (opts.model || 'gpt-4o-mini'),
    providerName: 'OpenAI',
    frameworkId: typeof payload.frameworkId === 'string' ? payload.frameworkId : params.frameworkId,
    usage: parseUsage(payload.usage)
  };
}

/**
 * Test a Claude or OpenAI API key + model via the same-origin proxy.
 */
export async function testProviderConnection(
  provider: 'anthropic' | 'openai',
  opts: { apiKey?: string; model?: string }
): Promise<{ ok: true; detail: string; model: string }> {
  const res = await fetch('/api/provider/test', {
    method: 'POST',
    headers: await buildApiHeaders(true),
    body: JSON.stringify({
      provider,
      ...(opts.apiKey?.trim() ? { apiKey: opts.apiKey.trim() } : {}),
      ...(opts.model?.trim() ? { model: opts.model.trim() } : {})
    }),
    signal: AbortSignal.timeout(22_000)
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok || payload.ok !== true) {
    const msg = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `${provider === 'anthropic' ? 'Claude' : 'OpenAI'} connection test failed (${res.status}).`;
    throw new Error(msg);
  }
  return {
    ok: true,
    model: typeof payload.model === 'string' ? payload.model : (opts.model || ''),
    detail: typeof payload.message === 'string' ? payload.message : 'Connected successfully.'
  };
}

/**
 * Call server-side POST /api/optimize with engine='custom' (uses CUSTOM_LLM_* env secrets).
 */
export async function requestServerCustomLlmOptimization(
  params: OptimizeAiParams,
  signal?: AbortSignal,
  modelOverride?: string
): Promise<OptimizeAiResponse> {
  const res = await fetch('/api/optimize', {
    method: 'POST',
    headers: await buildApiHeaders(true),
    body: JSON.stringify({
      ...params,
      engine: 'custom',
      ...(modelOverride && modelOverride.trim() ? { model: modelOverride.trim() } : {})
    }),
    signal
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const message = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `Server Custom LLM request failed (${res.status}).`;
    throw new Error(message);
  }
  const optimized = typeof payload.optimized === 'string' ? payload.optimized.trim() : '';
  if (!optimized) {
    throw new Error('Custom LLM returned an empty optimization result.');
  }
  return {
    optimized,
    engine: 'custom',
    model: typeof payload.model === 'string' ? payload.model : 'auto',
    providerName: typeof payload.providerName === 'string' ? payload.providerName : 'Custom LLM',
    frameworkId: typeof payload.frameworkId === 'string' ? payload.frameworkId : params.frameworkId,
    usage: parseUsage(payload.usage)
  };
}

/**
 * Call a user's local/keyless OpenAI-compatible gateway directly from the browser
 * (e.g. FreeLLMAPI at http://127.0.0.1:31415/v1, Ollama, or LM Studio).
 * Uses the exact same instruction builder and output cleaner as Gemini AI.
 */
export async function requestDirectCustomLlmOptimization(
  params: OptimizeAiParams,
  cfg: CustomLlmConfig,
  signal?: AbortSignal
): Promise<OptimizeAiResponse> {
  const baseUrl = normalizeCustomLlmBaseUrl(cfg.baseUrl);
  if (!baseUrl) {
    throw new Error('Configure a valid http(s) Base URL for your Custom LLM in Settings.');
  }
  const providerName = (cfg.name || '').trim() || 'FreeLLMAPI';
  const model = (cfg.model || '').trim() || 'auto';
  const { systemInstruction, userInput } = buildOptimizePromptMessages(params);

  let res: Response;
  try {
    const timeoutSignal = AbortSignal.timeout(45_000);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      credentials: 'omit',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(buildOpenAiChatRequestBody({
        model,
        systemInstruction,
        userInput
      })),
      signal: combinedSignal
    });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err;
    }
    if (err instanceof Error && err.name === 'TimeoutError') {
      throw new Error(`${providerName} took too long to respond (45s). Retry or switch to Instant mode.`);
    }
    throw new Error(`Could not connect to ${providerName}. Check that it is running locally (${baseUrl}) or switch to Instant mode.`);
  }

  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `${providerName} requires an API key (HTTP ${res.status}). To keep keys off the browser, set CUSTOM_LLM_BASE_URL and CUSTOM_LLM_API_KEY in your server environment (or .env locally) and choose Server-configured endpoint—or connect directly via the PromptOptimizer Chrome extension.`
      );
    }
    const errObj = payload.error as Record<string, unknown> | undefined;
    const detail = typeof errObj?.message === 'string'
      ? errObj.message
      : typeof payload.message === 'string'
        ? payload.message
        : `HTTP ${res.status}`;
    throw new Error(`${providerName} error (${res.status}): ${detail}`);
  }

  const optimized = extractOpenAiChatText(payload);
  if (!optimized) {
    throw new Error(`${providerName} returned an empty response. Check the selected model in Settings.`);
  }

  return {
    optimized,
    engine: 'custom',
    model: typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : model,
    providerName,
    frameworkId: params.frameworkId
  };
}

/**
 * Route Custom LLM optimization either through the server proxy (when mode === 'server')
 * or directly to the user's local/keyless OpenAI-compatible gateway (mode === 'local').
 */
export async function requestCustomLlmOptimization(
  params: OptimizeAiParams,
  cfg: CustomLlmConfig,
  serverConfigured: boolean,
  signal?: AbortSignal
): Promise<OptimizeAiResponse> {
  if (cfg.mode === 'server') {
    if (!serverConfigured) {
      throw new Error('Server Custom LLM is not configured. Set CUSTOM_LLM_BASE_URL in your server environment or switch connection mode to Local gateway in Settings.');
    }
    return requestServerCustomLlmOptimization(params, signal, cfg.model);
  }
  return requestDirectCustomLlmOptimization(params, cfg, signal);
}

/**
 * Discover models from the server-configured Custom LLM endpoint (uses server-side CUSTOM_LLM_API_KEY).
 */
export async function fetchServerCustomLlmModels(): Promise<{ models: string[]; providerName: string; activeModel: string }> {
  const res = await fetch('/api/custom-llm/models', {
    method: 'GET',
    headers: await buildApiHeaders(false),
    signal: AbortSignal.timeout(12_000)
  });
  let payload: Record<string, unknown> = {};
  try {
    payload = await res.json() as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const msg = typeof payload.error === 'string' && payload.error.trim()
      ? payload.error
      : `Server model discovery failed (HTTP ${res.status}).`;
    throw new Error(msg);
  }
  const models = Array.isArray(payload.models)
    ? payload.models.map(id => String(id || '').trim()).filter(Boolean)
    : [];
  return {
    models,
    providerName: typeof payload.providerName === 'string' ? payload.providerName : 'Custom LLM',
    activeModel: typeof payload.activeModel === 'string' ? payload.activeModel : 'auto'
  };
}

/**
 * Discover models from an OpenAI-compatible `/models` endpoint (FreeLLMAPI, Ollama, LM Studio).
 */
export async function fetchCustomLlmModels(rawBaseUrl: string): Promise<string[]> {
  const baseUrl = normalizeCustomLlmBaseUrl(rawBaseUrl);
  if (!baseUrl) {
    throw new Error('Enter a valid http(s) Base URL first (e.g. http://127.0.0.1:31415/v1).');
  }
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(10_000)
    });
  } catch {
    throw new Error(`Could not reach ${baseUrl}/models. Verify the gateway is running and permits CORS.`);
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(`This endpoint requires an API key (HTTP ${res.status}). Configure CUSTOM_LLM_BASE_URL and CUSTOM_LLM_API_KEY in your server environment and switch to Server-configured endpoint.`);
    }
    throw new Error(`Model list request failed (HTTP ${res.status}).`);
  }
  const data = await res.json() as { data?: Array<{ id?: string }>; models?: Array<{ id?: string; name?: string }> };
  const rawList = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
  const ids = rawList
    .map(item => String(item?.id || (item as { name?: string })?.name || '').trim())
    .filter(Boolean);
  return [...new Set(ids)];
}

/**
 * Run a lightweight connection probe against the configured Custom LLM (local or server).
 */
export async function testCustomLlmConnection(
  cfg: CustomLlmConfig,
  serverConfigured: boolean
): Promise<{ ok: true; detail: string; model: string }> {
  const started = Date.now();
  const res = await requestCustomLlmOptimization(
    {
      draft: 'Summarize a 1-paragraph meeting recap into 3 action items.',
      frameworkId: 'concise',
      frameworkName: 'Concise',
      intensity: 'light'
    },
    cfg,
    serverConfigured
  );
  const ms = Date.now() - started;
  return {
    ok: true,
    model: res.model,
    detail: `Connected to ${res.providerName || cfg.name || 'Custom LLM'} (${res.model}) in ${ms}ms`
  };
}
