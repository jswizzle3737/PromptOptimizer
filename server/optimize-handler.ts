/**
 * Pure request validation, prompt assembly, rate limiting, and server-side
 * AI handlers for POST /api/optimize:
 *   - Gemini AI (`gemini-helium` via @google/genai Interactions API)
 *   - Custom OpenAI-compatible LLM (FreeLLMAPI, OpenRouter, Groq, etc. via server env)
 *
 * Keeps GEMINI_API_KEY and CUSTOM_LLM_API_KEY strictly on the server and never
 * masks upstream errors with fabricated heuristic output.
 */

import { MODES } from '../shared/modes.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import { detectSecrets, gatewayKey, redactCredentialLiterals } from '../shared/secrets.js';
import {
  buildOpenAiChatRequestBody,
  buildOptimizePromptMessages,
  extractCleanPromptOutput,
  extractOpenAiChatText,
  normalizeCustomLlmBaseUrl
} from '../shared/llm-prompt.js';

export const OPTIMIZE_LIMITS = Object.freeze({
  DRAFT_MAX: 16000,
  SYSTEM_PROMPT_MAX: 4000,
  CONTEXT_MAX: 12000,
  FRAMEWORK_ID_MAX: 64,
  MODE_ID_MAX: 32,
  TARGET_ID_MAX: 24,
  LANGUAGE_MAX: 32,
  RATE_WINDOW_MS: 60_000,
  RATE_MAX_REQUESTS: 30
});

export const GEMINI_MODEL = 'gemini-helium';

const ALLOWED_ENGINES = new Set(['gemini', 'custom']);
const ALLOWED_INTENSITIES = new Set(['light', 'balanced', 'aggressive']);
const ALLOWED_MODES = new Set(MODES.map((m: { id: string }) => m.id));
const ALLOWED_TARGETS = new Set(['', ...TARGET_PROFILES.map((p: { id: string }) => p.id)]);

export interface OptimizeRequestInput {
  engine: 'gemini' | 'custom';
  model: string;
  draft: string;
  frameworkId: string;
  frameworkName: string;
  systemPrompt: string;
  modeId: string;
  targetId: string;
  intensity: string;
  outputLanguage: string;
  deepen: boolean;
  codeContext: string;
}

export interface OptimizeValidationResult {
  ok: true;
  data: OptimizeRequestInput;
}

export interface OptimizeValidationError {
  ok: false;
  status: number;
  error: string;
}

export function validateOptimizeRequest(body: unknown): OptimizeValidationResult | OptimizeValidationError {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, error: 'Request body must be a JSON object.' };
  }
  const raw = body as Record<string, unknown>;
  if (typeof raw.draft !== 'string') {
    return { ok: false, status: 400, error: 'Draft prompt must be a string.' };
  }
  const draft = raw.draft.trim();
  if (!draft) {
    return { ok: false, status: 400, error: 'Draft prompt cannot be empty.' };
  }
  if (draft.length > OPTIMIZE_LIMITS.DRAFT_MAX) {
    return {
      ok: false,
      status: 400,
      error: `Draft prompt exceeds the ${OPTIMIZE_LIMITS.DRAFT_MAX.toLocaleString()}-character limit.`
    };
  }

  const rawEngine = typeof raw.engine === 'string' ? raw.engine.trim().toLowerCase() : 'gemini';
  const engine = (ALLOWED_ENGINES.has(rawEngine) ? rawEngine : 'gemini') as 'gemini' | 'custom';

  let model = '';
  if (typeof raw.model === 'string' && raw.model.trim()) {
    const candidate = raw.model.trim();
    if (/^[a-zA-Z0-9._:/@-]{1,120}$/.test(candidate) && detectSecrets(candidate).length === 0) {
      model = candidate;
    }
  }

  const frameworkId = typeof raw.frameworkId === 'string'
    ? raw.frameworkId.trim().slice(0, OPTIMIZE_LIMITS.FRAMEWORK_ID_MAX)
    : 'smart-expand';
  const frameworkName = typeof raw.frameworkName === 'string'
    ? raw.frameworkName.trim().slice(0, 80)
    : frameworkId;
  const systemPrompt = typeof raw.systemPrompt === 'string'
    ? raw.systemPrompt.trim().slice(0, OPTIMIZE_LIMITS.SYSTEM_PROMPT_MAX)
    : '';

  const rawMode = typeof raw.modeId === 'string' ? raw.modeId.trim().slice(0, OPTIMIZE_LIMITS.MODE_ID_MAX) : 'auto';
  const modeId = ALLOWED_MODES.has(rawMode) ? rawMode : 'auto';

  const rawTarget = typeof raw.targetId === 'string' ? raw.targetId.trim().slice(0, OPTIMIZE_LIMITS.TARGET_ID_MAX) : '';
  const targetId = ALLOWED_TARGETS.has(rawTarget) ? rawTarget : '';

  const rawIntensity = typeof raw.intensity === 'string' ? raw.intensity.trim() : 'balanced';
  const intensity = ALLOWED_INTENSITIES.has(rawIntensity) ? rawIntensity : 'balanced';

  const outputLanguage = typeof raw.outputLanguage === 'string'
    ? raw.outputLanguage.trim().slice(0, OPTIMIZE_LIMITS.LANGUAGE_MAX) || 'Auto'
    : 'Auto';

  const deepen = raw.deepen === true;

  let codeContext = '';
  if (typeof raw.codeContext === 'string' && raw.codeContext.trim()) {
    if (raw.codeContext.length > OPTIMIZE_LIMITS.CONTEXT_MAX) {
      return {
        ok: false,
        status: 400,
        error: `Attached context exceeds the ${OPTIMIZE_LIMITS.CONTEXT_MAX.toLocaleString()}-character limit.`
      };
    }
    codeContext = redactCredentialLiterals(raw.codeContext.trim());
  }

  return {
    ok: true,
    data: {
      engine,
      model,
      draft,
      frameworkId: frameworkId || 'smart-expand',
      frameworkName: frameworkName || 'Smart Expand',
      systemPrompt,
      modeId,
      targetId,
      intensity,
      outputLanguage,
      deepen,
      codeContext
    }
  };
}

export function buildGeminiOptimizeInstructions(input: Omit<OptimizeRequestInput, 'engine'> & { engine?: 'gemini' | 'custom' }): {
  systemInstruction: string;
  userInput: string;
} {
  return buildOptimizePromptMessages(input);
}

/**
 * Validate server-configured CUSTOM_LLM_BASE_URL to prevent cloud metadata / link-local SSRF.
 * Only reads from server env (never client-supplied URLs).
 */
export function validateServerCustomLlmUrl(raw: string): { ok: true; baseUrl: string } | { ok: false; reason: string } {
  const normalized = normalizeCustomLlmBaseUrl(raw);
  if (!normalized) {
    return { ok: false, reason: 'CUSTOM_LLM_BASE_URL must be a valid http(s) URL without embedded credentials.' };
  }
  const parsed = new URL(normalized);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'metadata.google.internal'
    || host === 'metadata'
    || host === '169.254.169.254'
    || host.startsWith('169.254.')
    || host === '0.0.0.0'
    || host === '::'
    || host.startsWith('fe80:')
    || host.startsWith('fc')
    || host.startsWith('fd')
  ) {
    return { ok: false, reason: 'CUSTOM_LLM_BASE_URL cannot point to link-local or cloud metadata addresses.' };
  }
  return { ok: true, baseUrl: normalized };
}

export function getCustomLlmServerConfig(env: NodeJS.ProcessEnv = process.env): {
  configured: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  name: string;
} {
  const rawUrl = (env.CUSTOM_LLM_BASE_URL || '').trim();
  const checked = rawUrl ? validateServerCustomLlmUrl(rawUrl) : { ok: false as const, reason: '' };
  const model = (env.CUSTOM_LLM_MODEL || '').trim() || 'auto';
  const apiKey = gatewayKey(env.CUSTOM_LLM_API_KEY || '');
  const name = (env.CUSTOM_LLM_NAME || '').trim().slice(0, 48) || 'Custom LLM';
  return {
    configured: checked.ok,
    baseUrl: checked.ok ? checked.baseUrl : '',
    model,
    apiKey,
    name
  };
}

export function createInMemoryRateLimiter(
  maxRequests = OPTIMIZE_LIMITS.RATE_MAX_REQUESTS,
  windowMs = OPTIMIZE_LIMITS.RATE_WINDOW_MS
) {
  const hits = new Map<string, number[]>();

  return function checkRateLimit(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const id = key || 'unknown';
    const cutoff = now - windowMs;
    const recent = (hits.get(id) || []).filter(ts => ts > cutoff);
    if (recent.length >= maxRequests) {
      const oldest = recent[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      hits.set(id, recent);
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    hits.set(id, recent);
    if (hits.size > 1000) {
      for (const [bucketKey, timestamps] of hits.entries()) {
        if (!timestamps.some(ts => ts > cutoff)) hits.delete(bucketKey);
      }
    }
    return { allowed: true, retryAfterSec: 0 };
  };
}

export interface GeminiClientLike {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{ output_text?: string }>;
  };
}

export async function createGeminiClient(apiKey: string): Promise<GeminiClientLike> {
  const { GoogleGenAI } = await import('@google/genai');
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' }
    }
  }) as unknown as GeminiClientLike;
}

export async function executeGeminiOptimize(
  input: OptimizeRequestInput,
  opts: { apiKey?: string; client?: GeminiClientLike } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const apiKey = (opts.apiKey ?? process.env.GEMINI_API_KEY ?? '').trim();
  if (!opts.client && !apiKey) {
    return {
      status: 503,
      body: {
        error: 'Gemini AI mode is not configured on this server. Set GEMINI_API_KEY in Settings > Secrets, connect a Custom LLM in Preferences, or use Offline (instant) mode.'
      }
    };
  }

  const client = opts.client ?? await createGeminiClient(apiKey);
  const { systemInstruction, userInput } = buildGeminiOptimizeInstructions(input);

  try {
    const interaction = await client.interactions.create({
      model: GEMINI_MODEL,
      input: userInput,
      system_instruction: systemInstruction,
      generation_config: {
        thinking_level: 'low'
      },
      store: false
    });

    const optimized = extractCleanPromptOutput(interaction?.output_text ?? '');
    if (!optimized) {
      return {
        status: 502,
        body: { error: 'Gemini returned an empty response. Retry or use Offline (instant) mode.' }
      };
    }

    return {
      status: 200,
      body: {
        optimized,
        engine: 'gemini',
        model: GEMINI_MODEL,
        frameworkId: input.frameworkId
      }
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const status = /429|rate|quota/i.test(rawMsg) ? 429 : 502;
    const userMessage = status === 429
      ? 'Gemini rate limit reached. Wait a moment or switch to Offline (instant) mode.'
      : /api key|401|403/i.test(rawMsg)
        ? 'Gemini API authentication failed on the server. Verify GEMINI_API_KEY or use Offline (instant) mode.'
        : 'Gemini AI optimization failed temporarily. Retry or switch to Offline (instant) mode.';
    return {
      status,
      body: { error: userMessage }
    };
  }
}

export async function executeCustomLlmOptimize(
  input: OptimizeRequestInput,
  opts: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const cfg = getCustomLlmServerConfig(opts.env ?? process.env);
  if (!cfg.configured) {
    return {
      status: 503,
      body: {
        error: 'Server Custom LLM is not configured. Set CUSTOM_LLM_BASE_URL (and optional CUSTOM_LLM_API_KEY / CUSTOM_LLM_MODEL) in Settings > Secrets, or connect a local FreeLLMAPI / Ollama endpoint in Preferences.'
      }
    };
  }

  const requestedModel = input.model || cfg.model;
  const { systemInstruction, userInput } = buildGeminiOptimizeInstructions(input);
  const fetchFn = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  try {
    let res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
      body: JSON.stringify(buildOpenAiChatRequestBody({
        model: requestedModel,
        systemInstruction,
        userInput
      }))
    });

    // Fall back to OpenAI /v1/responses if /v1/chat/completions is unavailable on the gateway
    if (res.status === 404 || res.status === 405) {
      res = await fetchFn(`${cfg.baseUrl}/responses`, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(45_000),
        body: JSON.stringify({
          model: requestedModel,
          instructions: systemInstruction,
          input: userInput
        })
      });
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = await res.json() as Record<string, unknown>;
    } catch {
      payload = {};
    }

    if (!res.ok) {
      if (res.status === 429) {
        return {
          status: 429,
          body: { error: `${cfg.name} rate limit reached. Wait a moment or switch to Offline (instant) mode.` }
        };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          status: 502,
          body: { error: `${cfg.name} authentication failed. Verify CUSTOM_LLM_API_KEY in Settings > Secrets.` }
        };
      }
      return {
        status: 502,
        body: { error: `${cfg.name} returned HTTP ${res.status}. Verify CUSTOM_LLM_BASE_URL and CUSTOM_LLM_MODEL.` }
      };
    }

    const optimized = extractOpenAiChatText(payload);
    if (!optimized) {
      return {
        status: 502,
        body: { error: `${cfg.name} returned an empty response. Retry or check the configured model.` }
      };
    }

    return {
      status: 200,
      body: {
        optimized,
        engine: 'custom',
        model: typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : requestedModel,
        providerName: cfg.name,
        frameworkId: input.frameworkId
      }
    };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      status: isTimeout ? 504 : 502,
      body: {
        error: isTimeout
          ? `${cfg.name} timed out after 45s. Retry or switch to Offline (instant) mode.`
          : `Could not reach ${cfg.name}. Verify CUSTOM_LLM_BASE_URL or switch to Offline (instant) mode.`
      }
    };
  }
}

export async function executeCustomLlmListModels(opts: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ status: number; body: Record<string, unknown> }> {
  const cfg = getCustomLlmServerConfig(opts.env ?? process.env);
  if (!cfg.configured) {
    return {
      status: 503,
      body: {
        error: 'Server Custom LLM is not configured. Set CUSTOM_LLM_BASE_URL (and CUSTOM_LLM_API_KEY if required) in Settings > Secrets.'
      }
    };
  }

  const fetchFn = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }

  try {
    const res = await fetchFn(`${cfg.baseUrl}/models`, {
      method: 'GET',
      headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000)
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          status: 502,
          body: { error: `${cfg.name} rejected authentication when listing models. Verify CUSTOM_LLM_API_KEY in Settings > Secrets.` }
        };
      }
      return {
        status: 502,
        body: { error: `${cfg.name} model discovery failed (HTTP ${res.status}).` }
      };
    }
    const data = await res.json() as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };
    const rawList = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const models = [...new Set(
      rawList
        .map(item => String(item?.id || (item as { name?: string })?.name || '').trim())
        .filter(Boolean)
    )];
    return {
      status: 200,
      body: {
        models,
        providerName: cfg.name,
        activeModel: cfg.model
      }
    };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      status: isTimeout ? 504 : 502,
      body: {
        error: isTimeout
          ? `${cfg.name} model list timed out after 10s.`
          : `Could not reach ${cfg.name} to list models. Verify CUSTOM_LLM_BASE_URL is reachable from the server.`
      }
    };
  }
}
