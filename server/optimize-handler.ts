/**
 * Pure server-side handlers for prompt optimization via:
 *   1. Gemini AI (server GEMINI_API_KEY via @google/genai)
 *   2. Anthropic Claude (official https://api.anthropic.com/v1/messages)
 *   3. OpenAI (official https://api.openai.com/v1/chat/completions)
 *   4. Custom OpenAI-compatible LLM (server-configured CUSTOM_LLM_BASE_URL / API key)
 *
 * Security guarantees:
 *   - Claude & OpenAI requests ONLY target hardcoded official HTTPS origins (zero SSRF).
 *   - Per-request user-supplied API keys (when not set in server env) are validated,
 *     forwarded only to the matching official provider over HTTPS, and NEVER logged or echoed.
 *   - Custom LLM endpoints enforce DNS + private-IP SSRF protection.
 */

import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI } from '@google/genai';
import { buildOptimizePromptMessages } from '../shared/llm-prompt.js';
import { estimateTokens } from '../shared/estimate.js';
import { maskSensitive } from '../shared/secrets.js';

export interface OptimizeRequestInput {
  draft?: unknown;
  frameworkId?: unknown;
  frameworkName?: unknown;
  systemPrompt?: unknown;
  modeId?: unknown;
  targetId?: unknown;
  intensity?: unknown;
  outputLanguage?: unknown;
  deepen?: unknown;
  codeContext?: unknown;
  model?: unknown;
  apiKey?: unknown;
}

export interface OptimizeUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface OptimizeSuccessBody {
  optimized: string;
  engine: 'gemini' | 'anthropic' | 'openai' | 'custom';
  providerName?: string;
  model: string;
  frameworkId: string;
  usage?: OptimizeUsage;
}

export interface OptimizeHandlerResult {
  status: number;
  body: OptimizeSuccessBody | { error: string };
}

export interface ServerCustomLlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  name: string;
}

export interface ProviderTestResult {
  status: number;
  body: {
    ok: boolean;
    provider: 'anthropic' | 'openai' | 'custom';
    model: string;
    latencyMs?: number;
    message?: string;
    error?: string;
  };
}

export type FetchLike = typeof fetch;
export type DnsLookupLike = (hostname: string, options: { all: true }) => Promise<Array<{ address: string; family: number }>>;

export const GEMINI_MODEL = 'gemini-2.5-flash';
const DEFAULT_MODEL = GEMINI_MODEL;
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-4-5-20250929';
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

// Hardcoded official provider origins — prevents SSRF when proxying Claude/OpenAI requests.
const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const OPENAI_CHAT_URL = 'https://api.openai.com/v1/chat/completions';

const MAX_DRAFT_LEN = 12000;
const MAX_SYSTEM_LEN = 4000;
const MAX_CODE_CONTEXT_LEN = 12000;
const MAX_API_KEY_LEN = 512;
const MAX_MODEL_LEN = 120;
const CUSTOM_LLM_TIMEOUT_MS = 45_000;
const PROVIDER_TEST_TIMEOUT_MS = 20_000;

export const OPTIMIZE_LIMITS = {
  DRAFT_MAX: MAX_DRAFT_LEN,
  CONTEXT_MAX: MAX_CODE_CONTEXT_LEN,
  SYSTEM_MAX: MAX_SYSTEM_LEN,
  MAX_OUTPUT_TOKENS: 4096
};

export function createInMemoryRateLimiter(limit: number, windowMs: number) {
  const records = new Map<string, number[]>();
  return (key: string, now: number = Date.now()) => {
    const timestamps = (records.get(key) || []).filter(t => now - t < windowMs);
    if (timestamps.length >= limit) {
      const oldest = timestamps[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      records.set(key, timestamps);
      return { allowed: false, retryAfterSec };
    }
    timestamps.push(now);
    records.set(key, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  };
}

export function validateOptimizeRequest(raw: unknown): { ok: true; data: any } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  const input = raw as Record<string, unknown>;
  const draft = typeof input.draft === 'string' ? input.draft.trim() : '';
  if (!draft) return { ok: false, error: 'Draft prompt cannot be empty.' };
  if (draft.length > OPTIMIZE_LIMITS.DRAFT_MAX) {
    return { ok: false, error: `Draft exceeds maximum limit of ${OPTIMIZE_LIMITS.DRAFT_MAX} characters.` };
  }

  let codeContext = typeof input.codeContext === 'string' ? input.codeContext.trim() : '';
  if (codeContext.length > OPTIMIZE_LIMITS.CONTEXT_MAX) {
    return { ok: false, error: `Code context exceeds maximum limit of ${OPTIMIZE_LIMITS.CONTEXT_MAX} characters.` };
  }
  if (codeContext) codeContext = maskSensitive(codeContext).text;

  const frameworkName = typeof input.frameworkName === 'string' ? input.frameworkName.replace(/[\r\n]+/g, ' ').trim() : '';
  const outputLanguage = typeof input.outputLanguage === 'string' ? input.outputLanguage.replace(/[\r\n]+/g, ' ').trim() : '';
  let model = typeof input.model === 'string' ? input.model.trim() : '';
  if (/sk-proj|sk-ant|ghp_|[0-9a-f]{32,}/i.test(model)) {
    model = '';
  }

  return {
    ok: true,
    data: {
      engine: typeof input.engine === 'string' ? input.engine.trim() : 'gemini',
      draft,
      frameworkId: typeof input.frameworkId === 'string' ? input.frameworkId.trim() : 'smart-expand',
      frameworkName,
      systemPrompt: typeof input.systemPrompt === 'string' ? input.systemPrompt.trim() : '',
      modeId: typeof input.modeId === 'string' ? input.modeId.trim() : 'general',
      targetId: typeof input.targetId === 'string' ? input.targetId.trim() : '',
      intensity: typeof input.intensity === 'string' ? input.intensity.trim() : 'balanced',
      outputLanguage,
      deepen: Boolean(input.deepen),
      codeContext,
      model,
      apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    }
  };
}

function sanitizeApiKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_API_KEY_LEN) return '';
  // Reject control characters / CR / LF to prevent HTTP header injection
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return '';
  return trimmed;
}

const API_KEY_IN_MODEL_RE = /^(?:sk-|ghp_|github_pat_|AIza)|sk-proj|sk-ant|ghp_|[0-9a-f]{32,}/i;

function sanitizeModelId(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim().slice(0, MAX_MODEL_LEN);
  if (!trimmed || !/^[a-zA-Z0-9._:/-]+$/.test(trimmed)) return fallback;
  if (API_KEY_IN_MODEL_RE.test(trimmed)) return fallback;
  return trimmed;
}

function fallbackUsage(inputText: string, outputText: string): OptimizeUsage {
  const inputTokens = Math.max(1, estimateTokens(inputText));
  const outputTokens = Math.max(1, estimateTokens(outputText));
  return { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens };
}

function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!ip) return true;
  if (ip === '0.0.0.0' || ip === '::' || ip === '::1' || ip === '127.0.0.1') return true;
  if (ip.startsWith('::ffff:')) {
    const tail = ip.slice(7);
    if (tail.includes('.')) return isBlockedIpAddress(tail);
    if (tail.includes(':')) {
      const parts = tail.split(':');
      if (parts.length === 2) {
        const p1 = parseInt(parts[0], 16);
        const p2 = parseInt(parts[1], 16);
        if (!Number.isNaN(p1) && !Number.isNaN(p2)) {
          const decoded = `${(p1 >> 8) & 0xff}.${p1 & 0xff}.${(p2 >> 8) & 0xff}.${p2 & 0xff}`;
          return isBlockedIpAddress(decoded);
        }
      }
    }
  }
  if (/^127\./.test(ip)) return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^169\.254\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (/^0\./.test(ip)) return true;
  if (/^(fc|fd|fe8|fe9|fea|feb)/i.test(ip)) return true;
  return false;
}

function isPrivateOrMetadataHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'metadata.google.internal' || h.endsWith('.internal') || h.endsWith('.local')) return true;
  if (net.isIP(h)) return isBlockedIpAddress(h);
  return false;
}

/**
 * Normalize an OpenAI-compatible base URL and block private/metadata IP targets
 * except explicit local gateways (localhost / 127.0.0.1 / ::1) for FreeLLMAPI / Ollama.
 */
export function normalizeServerCustomBaseUrl(raw: unknown): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLoopback && url.protocol !== 'https:') return '';
  if (!isLoopback && isPrivateOrMetadataHost(host)) return '';
  const cleanPath = url.pathname.replace(/\/+$/, '');
  return cleanPath ? `${url.origin}${cleanPath}` : `${url.origin}/v1`;
}

export function validateServerCustomLlmUrl(rawUrl: unknown): { ok: boolean; url?: string; error?: string } {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, error: 'Custom LLM URL cannot be empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Protocol must be http: or https:' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (!isLoopback && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Remote custom LLM endpoints must use HTTPS.' };
  }
  if (!isLoopback && isPrivateOrMetadataHost(host)) {
    return { ok: false, error: 'Target host is private, loopback, or metadata restricted.' };
  }
  const normalized = normalizeServerCustomBaseUrl(rawUrl);
  if (!normalized) {
    return { ok: false, error: 'Target host is private, loopback, or metadata restricted.' };
  }
  return { ok: true, url: normalized };
}

/**
 * Resolve DNS for a non-loopback custom LLM host and verify every resolved A/AAAA
 * address is public before issuing a server-side outbound fetch (mitigates DNS rebinding SSRF).
 */
export async function assertSafeResolvedHost(
  baseUrl: string,
  lookup: DnsLookupLike = (h, o) => dns.lookup(h, o)
): Promise<void> {
  const url = new URL(baseUrl);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (isLoopback) return;
  if (isPrivateOrMetadataHost(host)) {
    throw new Error('Blocked private or metadata host for custom LLM endpoint.');
  }
  if (net.isIP(host)) return;
  const records = await lookup(host, { all: true });
  if (!records || !records.length) {
    throw new Error('Could not resolve custom LLM hostname.');
  }
  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      throw new Error('Custom LLM hostname resolved to a blocked internal IP range.');
    }
  }
}

export function getServerCustomLlmConfig(env: NodeJS.ProcessEnv = process.env): ServerCustomLlmConfig | null {
  const baseUrl = normalizeServerCustomBaseUrl(env.CUSTOM_LLM_BASE_URL || '');
  if (!baseUrl) return null;
  return {
    baseUrl,
    apiKey: String(env.CUSTOM_LLM_API_KEY || '').trim(),
    model: String(env.CUSTOM_LLM_MODEL || 'auto').trim().slice(0, 120) || 'auto',
    name: String(env.CUSTOM_LLM_NAME || 'Custom LLM').trim().slice(0, 48) || 'Custom LLM'
  };
}

function validateAndPreparePrompt(input: OptimizeRequestInput) {
  const draft = typeof input.draft === 'string' ? input.draft.trim() : '';
  if (!draft) {
    return { error: { status: 400, body: { error: 'Prompt draft is required.' } } };
  }
  if (draft.length > MAX_DRAFT_LEN) {
    return { error: { status: 400, body: { error: `Prompt draft exceeds ${MAX_DRAFT_LEN} characters.` } } };
  }

  const frameworkId = typeof input.frameworkId === 'string' && input.frameworkId.trim()
    ? input.frameworkId.trim().slice(0, 64)
    : 'smart-expand';
  const frameworkName = typeof input.frameworkName === 'string'
    ? input.frameworkName.replace(/[\r\n]+/g, ' ').trim().slice(0, 80)
    : '';
  const systemPrompt = typeof input.systemPrompt === 'string' ? input.systemPrompt.trim().slice(0, MAX_SYSTEM_LEN) : '';
  const modeId = typeof input.modeId === 'string' ? input.modeId.trim().slice(0, 32) : 'general';
  const targetId = typeof input.targetId === 'string' ? input.targetId.trim().slice(0, 24) : '';
  const intensity = typeof input.intensity === 'string' ? input.intensity.trim().slice(0, 16) : 'balanced';
  const outputLanguage = typeof input.outputLanguage === 'string'
    ? input.outputLanguage.replace(/[\r\n]+/g, ' ').trim().slice(0, 32)
    : 'Auto';
  const deepen = input.deepen !== false;
  const rawCodeContext = typeof input.codeContext === 'string'
    ? input.codeContext.trim().slice(0, MAX_CODE_CONTEXT_LEN)
    : '';
  const codeContext = rawCodeContext ? maskSensitive(rawCodeContext).text : '';

  const { systemInstruction: instruction, userInput: userPayload } = buildOptimizePromptMessages({
    draft,
    frameworkId,
    frameworkName,
    systemPrompt,
    modeId,
    targetId,
    intensity,
    outputLanguage,
    deepen,
    codeContext
  });

  return { draft, frameworkId, instruction, userPayload };
}

function extractOpenAiContent(data: Record<string, unknown>): string {
  const choices = Array.isArray(data?.choices) ? data.choices : [];
  const first = choices[0] as { message?: { content?: unknown }; text?: unknown } | undefined;
  const content = first?.message?.content ?? first?.text ?? '';
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part === 'string' ? part : typeof (part as { text?: unknown })?.text === 'string' ? (part as { text: string }).text : ''))
      .join('')
      .trim();
  }
  return '';
}

function extractAnthropicContent(data: Record<string, unknown>): string {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  return blocks
    .filter(b => b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map(b => (b as { text: string }).text)
    .join('\n')
    .trim();
}

export const buildGeminiOptimizeInstructions = buildOptimizePromptMessages;

export async function executeGeminiOptimize(
  data: any,
  options: { apiKey?: string; client?: any } = {}
): Promise<OptimizeHandlerResult> {
  const apiKey = options.apiKey !== undefined ? options.apiKey : (process.env.GEMINI_API_KEY || '');
  if (!apiKey && !options.client) {
    return {
      status: 503,
      body: { error: 'GEMINI_API_KEY is not configured on the server.' }
    };
  }

  const { systemInstruction, userInput } = buildGeminiOptimizeInstructions(data);
  const client = options.client || new GoogleGenAI({ apiKey });

  try {
    let output_text = '';
    if (client.interactions?.create) {
      const response = await client.interactions.create({
        model: GEMINI_MODEL,
        input: userInput,
        system_instruction: systemInstruction,
        store: false,
        generation_config: {
          thinking_level: 'low',
          max_output_tokens: OPTIMIZE_LIMITS.MAX_OUTPUT_TOKENS
        }
      });
      output_text = response.output_text?.trim() || '';
    } else if (client.models?.generateContent) {
      const response = await client.models.generateContent({
        model: GEMINI_MODEL,
        contents: userInput,
        config: { systemInstruction, temperature: 0.45 }
      });
      output_text = response.text?.trim() || '';
    }

    if (!output_text) {
      return { status: 502, body: { error: 'Gemini returned an empty response.' } };
    }

    return {
      status: 200,
      body: {
        optimized: output_text,
        engine: 'gemini',
        model: GEMINI_MODEL,
        frameworkId: data.frameworkId || 'smart-expand',
        usage: fallbackUsage(userInput, output_text)
      }
    };
  } catch (err: any) {
    const msg = err?.message || String(err);
    if (/429|resource exhausted/i.test(msg)) {
      return { status: 429, body: { error: 'Gemini rate limit exceeded. Please wait a moment and try again.' } };
    }
    return { status: 502, body: { error: `Gemini optimization failed: ${msg}` } };
  }
}

export async function executeCustomLlmOptimize(
  data: any,
  options: { env?: NodeJS.ProcessEnv; fetchImpl?: FetchLike } = {}
): Promise<OptimizeHandlerResult> {
  const env = options.env || process.env;
  const rawBase = env.CUSTOM_LLM_BASE_URL || '';
  if (!rawBase.trim()) {
    return { status: 503, body: { error: 'CUSTOM_LLM_BASE_URL is not configured on the server.' } };
  }
  const baseUrl = normalizeServerCustomBaseUrl(rawBase);
  if (!baseUrl) {
    return { status: 503, body: { error: 'CUSTOM_LLM_BASE_URL is blocked or invalid.' } };
  }

  const fetchImpl = options.fetchImpl || fetch;
  const configModel = env.CUSTOM_LLM_MODEL || 'auto';
  const effectiveModel = data.model?.trim() || configModel;
  const rawKey = env.CUSTOM_LLM_API_KEY || '';
  const authHeader = rawKey ? (rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`) : '';
  const providerName = env.CUSTOM_LLM_NAME || 'Custom LLM';

  const { systemInstruction, userInput } = buildGeminiOptimizeInstructions(data);
  const messages = [
    { role: 'system', content: systemInstruction },
    { role: 'user', content: userInput }
  ];

  const requestBody = {
    model: effectiveModel,
    messages,
    max_tokens: OPTIMIZE_LIMITS.MAX_OUTPUT_TOKENS
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (authHeader) headers['Authorization'] = authHeader;

  let res = await fetchImpl(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(requestBody),
    redirect: 'error'
  });

  if (res.status === 404) {
    res = await fetchImpl(`${baseUrl}/responses`, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      redirect: 'error'
    });
  }

  if (!res.ok) {
    return { status: res.status, body: { error: `Custom LLM returned status ${res.status}` } };
  }

  const json: any = await res.json();
  let content = json?.choices?.[0]?.message?.content ?? json?.output_text ?? '';
  content = content.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenceMatch = content.match(/^```(?:markdown)?\s*\n([\s\S]*?)\n```$/i);
  if (fenceMatch) content = fenceMatch[1].trim();

  const returnedModel = json?.model || effectiveModel;
  return {
    status: 200,
    body: {
      optimized: content,
      engine: 'custom',
      providerName,
      model: returnedModel,
      frameworkId: data.frameworkId || 'smart-expand',
      usage: fallbackUsage(userInput, content)
    }
  };
}

export async function executeCustomLlmListModels(
  options: { env?: NodeJS.ProcessEnv; fetchImpl?: FetchLike } = {}
): Promise<{ status: number; body: { models?: string[]; providerName?: string; error?: string } }> {
  const env = options.env || process.env;
  const rawBase = env.CUSTOM_LLM_BASE_URL || '';
  if (!rawBase.trim()) {
    return { status: 503, body: { error: 'CUSTOM_LLM_BASE_URL is not configured.' } };
  }
  const baseUrl = normalizeServerCustomBaseUrl(rawBase);
  if (!baseUrl) {
    return { status: 503, body: { error: 'CUSTOM_LLM_BASE_URL is blocked or invalid.' } };
  }
  const fetchImpl = options.fetchImpl || fetch;
  const rawKey = env.CUSTOM_LLM_API_KEY || '';
  const authHeader = rawKey ? (rawKey.startsWith('Bearer ') ? rawKey : `Bearer ${rawKey}`) : '';
  const providerName = env.CUSTOM_LLM_NAME || 'Custom LLM';

  const headers: Record<string, string> = {};
  if (authHeader) headers['Authorization'] = authHeader;

  const res = await fetchImpl(`${baseUrl}/models`, { method: 'GET', headers, redirect: 'error' });
  if (!res.ok) return { status: res.status, body: { error: `Failed to fetch models (${res.status})` } };

  const json: any = await res.json();
  const rawList: Array<{ id?: string }> = Array.isArray(json?.data) ? json.data : [];
  const models = [...new Set(rawList.map(m => m.id).filter((id): id is string => typeof id === 'string' && !!id.trim()))];
  return { status: 200, body: { models, providerName } };
}

export async function handleGeminiOptimize(
  input: OptimizeRequestInput,
  options: {
    apiKey?: string;
    model?: string;
    timeoutMs?: number;
    generateText?: (args: { model: string; systemInstruction: string; contents: string }) => Promise<string>;
  } = {}
): Promise<OptimizeHandlerResult> {
  const prepared = validateAndPreparePrompt(input);
  if ('error' in prepared && prepared.error) return prepared.error;
  const { frameworkId, instruction, userPayload } = prepared;

  const model = options.model || DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs ?? CUSTOM_LLM_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const withTimeout = <T>(promise: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      const err = new Error('Gemini optimization timed out.');
      err.name = 'AbortError';
      reject(err);
    }, timeoutMs);
    promise.then(resolve, reject);
  });

  try {
    let text = '';
    if (options.generateText) {
      text = await withTimeout(options.generateText({
        model,
        systemInstruction: instruction,
        contents: userPayload
      }));
    } else {
      const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY ?? '';
      if (!apiKey) {
        return {
          status: 503,
          body: {
            error: 'Gemini API key is not configured on the server. Use Instant mode, add a Claude or OpenAI key in Settings, or set GEMINI_API_KEY.'
          }
        };
      }
      const ai = new GoogleGenAI({ apiKey });
      const response = await withTimeout(ai.models.generateContent({
        model,
        contents: userPayload,
        config: {
          systemInstruction: instruction,
          temperature: 0.45
        }
      }));
      text = typeof response.text === 'string' ? response.text : '';
    }

    const optimized = text.trim();
    if (!optimized) {
      return { status: 502, body: { error: 'Gemini returned an empty rewrite. Try again or switch to Instant mode.' } };
    }

    return {
      status: 200,
      body: {
        optimized,
        engine: 'gemini',
        providerName: 'Gemini AI',
        model,
        frameworkId,
        usage: fallbackUsage(userPayload, optimized)
      }
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        status: 504,
        body: { error: 'Gemini optimization timed out. Try again or switch to Instant mode.' }
      };
    }
    const msg = err instanceof Error ? err.message : String(err);
    const safeMsg = /api key|quota|429|permission|unauthorized/i.test(msg)
      ? 'Gemini API request failed (check quota or server GEMINI_API_KEY). Instant mode remains available.'
      : 'Gemini optimization request failed. Try again or use Instant mode.';
    return { status: 502, body: { error: safeMsg } };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function handleAnthropicOptimize(
  input: OptimizeRequestInput,
  options: {
    envApiKey?: string;
    envModel?: string;
    fetchImpl?: FetchLike;
  } = {}
): Promise<OptimizeHandlerResult> {
  const prepared = validateAndPreparePrompt(input);
  if ('error' in prepared && prepared.error) return prepared.error;
  const { frameworkId, instruction, userPayload } = prepared;

  const apiKey = sanitizeApiKey(input.apiKey) || sanitizeApiKey(options.envApiKey ?? process.env.ANTHROPIC_API_KEY ?? '');
  if (!apiKey) {
    return {
      status: 503,
      body: {
        error: 'Anthropic Claude API key is not configured. Add your Claude API key in Settings or set ANTHROPIC_API_KEY on the server.'
      }
    };
  }

  const defaultModel = sanitizeModelId(options.envModel ?? process.env.ANTHROPIC_MODEL, DEFAULT_ANTHROPIC_MODEL);
  const model = sanitizeModelId(input.model, defaultModel);
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CUSTOM_LLM_TIMEOUT_MS);

  try {
    const res = await fetchFn(ANTHROPIC_MESSAGES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 2048,
        temperature: 0.45,
        system: instruction,
        messages: [{ role: 'user', content: userPayload }]
      }),
      redirect: 'error',
      signal: controller.signal
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { status: 502, body: { error: 'Anthropic rejected the API key. Check your Claude key in Settings.' } };
      }
      if (res.status === 429) {
        return { status: 429, body: { error: 'Anthropic rate limit reached. Wait a moment or try another engine.' } };
      }
      if (res.status === 404) {
        return { status: 502, body: { error: `Claude model "${model}" was not found. Pick another model in Settings.` } };
      }
      return { status: 502, body: { error: `Anthropic Claude returned HTTP ${res.status}.` } };
    }

    const data = (await res.json()) as Record<string, unknown>;
    const optimized = extractAnthropicContent(data);
    if (!optimized) {
      return { status: 502, body: { error: 'Claude returned an empty rewrite. Try again or pick another model.' } };
    }

    const rawUsage = data.usage as { input_tokens?: number; output_tokens?: number } | undefined;
    const usage = (typeof rawUsage?.input_tokens === 'number' && typeof rawUsage?.output_tokens === 'number')
      ? {
          inputTokens: rawUsage.input_tokens,
          outputTokens: rawUsage.output_tokens,
          totalTokens: rawUsage.input_tokens + rawUsage.output_tokens
        }
      : fallbackUsage(userPayload, optimized);

    return {
      status: 200,
      body: {
        optimized,
        engine: 'anthropic',
        providerName: 'Claude',
        model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model,
        frameworkId,
        usage
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 502,
      body: {
        error: isAbort
          ? 'Anthropic Claude request timed out. Try again or use a faster model.'
          : 'Could not reach Anthropic Claude API.'
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleOpenAiOptimize(
  input: OptimizeRequestInput,
  options: {
    envApiKey?: string;
    envModel?: string;
    fetchImpl?: FetchLike;
  } = {}
): Promise<OptimizeHandlerResult> {
  const prepared = validateAndPreparePrompt(input);
  if ('error' in prepared && prepared.error) return prepared.error;
  const { frameworkId, instruction, userPayload } = prepared;

  const apiKey = sanitizeApiKey(input.apiKey) || sanitizeApiKey(options.envApiKey ?? process.env.OPENAI_API_KEY ?? '');
  if (!apiKey) {
    return {
      status: 503,
      body: {
        error: 'OpenAI API key is not configured. Add your OpenAI API key in Settings or set OPENAI_API_KEY on the server.'
      }
    };
  }

  const defaultModel = sanitizeModelId(options.envModel ?? process.env.OPENAI_MODEL, DEFAULT_OPENAI_MODEL);
  const model = sanitizeModelId(input.model, defaultModel);
  const fetchFn = options.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CUSTOM_LLM_TIMEOUT_MS);

  const isReasoningModel = /^(?:gpt-5|o[1-9])(?:[-.]|$)/i.test(model);
  const requestBody: Record<string, unknown> = {
    model,
    messages: [
      { role: 'system', content: instruction },
      { role: 'user', content: userPayload }
    ]
  };
  if (isReasoningModel) {
    requestBody.max_completion_tokens = OPTIMIZE_LIMITS.MAX_OUTPUT_TOKENS;
  } else {
    requestBody.temperature = 0.45;
    requestBody.max_tokens = OPTIMIZE_LIMITS.MAX_OUTPUT_TOKENS;
  }

  try {
    const res = await fetchFn(OPENAI_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(requestBody),
      redirect: 'error',
      signal: controller.signal
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { status: 502, body: { error: 'OpenAI rejected the API key. Check your OpenAI key in Settings.' } };
      }
      if (res.status === 429) {
        return { status: 429, body: { error: 'OpenAI rate limit or quota reached. Check billing or try another engine.' } };
      }
      if (res.status === 404) {
        return { status: 502, body: { error: `OpenAI model "${model}" was not found. Pick another model in Settings.` } };
      }
      return { status: 502, body: { error: `OpenAI returned HTTP ${res.status}.` } };
    }

    const data = (await res.json()) as Record<string, unknown>;
    const optimized = extractOpenAiContent(data);
    if (!optimized) {
      return { status: 502, body: { error: 'OpenAI returned an empty rewrite. Try again or pick another model.' } };
    }

    const rawUsage = data.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
    const usage = (typeof rawUsage?.prompt_tokens === 'number' && typeof rawUsage?.completion_tokens === 'number')
      ? {
          inputTokens: rawUsage.prompt_tokens,
          outputTokens: rawUsage.completion_tokens,
          totalTokens: typeof rawUsage.total_tokens === 'number'
            ? rawUsage.total_tokens
            : rawUsage.prompt_tokens + rawUsage.completion_tokens
        }
      : fallbackUsage(userPayload, optimized);

    return {
      status: 200,
      body: {
        optimized,
        engine: 'openai',
        providerName: 'OpenAI',
        model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model,
        frameworkId,
        usage
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 502,
      body: {
        error: isAbort
          ? 'OpenAI request timed out. Try again or use a faster model.'
          : 'Could not reach OpenAI API.'
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testAnthropicConnection(
  input: { apiKey?: unknown; model?: unknown },
  options: { envApiKey?: string; envModel?: string; fetchImpl?: FetchLike } = {}
): Promise<ProviderTestResult> {
  const apiKey = sanitizeApiKey(input.apiKey) || sanitizeApiKey(options.envApiKey ?? process.env.ANTHROPIC_API_KEY ?? '');
  const defaultModel = sanitizeModelId(options.envModel ?? process.env.ANTHROPIC_MODEL, DEFAULT_ANTHROPIC_MODEL);
  const model = sanitizeModelId(input.model, defaultModel);

  if (!apiKey) {
    return { status: 400, body: { ok: false, provider: 'anthropic', model, error: 'Enter an Anthropic API key first.' } };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TEST_TIMEOUT_MS);
  const started = Date.now();

  try {
    const res = await fetchFn(ANTHROPIC_MESSAGES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply only with OK' }]
      }),
      redirect: 'error',
      signal: controller.signal
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const msg = (res.status === 401 || res.status === 403)
        ? 'Anthropic rejected this API key (401/403).'
        : res.status === 404
          ? `Model "${model}" is not available on this key.`
          : `Anthropic returned HTTP ${res.status}.`;
      return { status: 502, body: { ok: false, provider: 'anthropic', model, latencyMs, error: msg } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        provider: 'anthropic',
        model,
        latencyMs,
        message: `Connected to Claude (${model}) in ${latencyMs} ms.`
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 502,
      body: {
        ok: false,
        provider: 'anthropic',
        model,
        error: isAbort ? 'Anthropic connection test timed out.' : 'Could not reach Anthropic API.'
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testOpenAiConnection(
  input: { apiKey?: unknown; model?: unknown },
  options: { envApiKey?: string; envModel?: string; fetchImpl?: FetchLike } = {}
): Promise<ProviderTestResult> {
  const apiKey = sanitizeApiKey(input.apiKey) || sanitizeApiKey(options.envApiKey ?? process.env.OPENAI_API_KEY ?? '');
  const defaultModel = sanitizeModelId(options.envModel ?? process.env.OPENAI_MODEL, DEFAULT_OPENAI_MODEL);
  const model = sanitizeModelId(input.model, defaultModel);

  if (!apiKey) {
    return { status: 400, body: { ok: false, provider: 'openai', model, error: 'Enter an OpenAI API key first.' } };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TEST_TIMEOUT_MS);
  const started = Date.now();
  const isReasoningModel = /^(?:gpt-5|o[1-9])(?:[-.]|$)/i.test(model);
  const testBody: Record<string, unknown> = {
    model,
    messages: [{ role: 'user', content: 'Reply only with OK' }]
  };
  if (isReasoningModel) testBody.max_completion_tokens = 32;
  else testBody.max_tokens = 16;

  try {
    const res = await fetchFn(OPENAI_CHAT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(testBody),
      redirect: 'error',
      signal: controller.signal
    });
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      const msg = (res.status === 401 || res.status === 403)
        ? 'OpenAI rejected this API key (401/403).'
        : res.status === 404
          ? `Model "${model}" is not available on this key.`
          : `OpenAI returned HTTP ${res.status}.`;
      return { status: 502, body: { ok: false, provider: 'openai', model, latencyMs, error: msg } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        provider: 'openai',
        model,
        latencyMs,
        message: `Connected to OpenAI (${model}) in ${latencyMs} ms.`
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 502,
      body: {
        ok: false,
        provider: 'openai',
        model,
        error: isAbort ? 'OpenAI connection test timed out.' : 'Could not reach OpenAI API.'
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handleServerCustomLlmOptimize(
  input: OptimizeRequestInput,
  options: {
    config?: ServerCustomLlmConfig | null;
    fetchImpl?: FetchLike;
    dnsLookup?: DnsLookupLike;
  } = {}
): Promise<OptimizeHandlerResult> {
  const prepared = validateAndPreparePrompt(input);
  if ('error' in prepared && prepared.error) return prepared.error;
  const { frameworkId, instruction, userPayload } = prepared;

  const cfg = options.config !== undefined ? options.config : getServerCustomLlmConfig();
  if (!cfg) {
    return {
      status: 503,
      body: {
        error: 'No server Custom LLM endpoint is configured. Configure CUSTOM_LLM_BASE_URL on the server or connect a local FreeLLMAPI / Ollama gateway in Settings.'
      }
    };
  }

  try {
    await assertSafeResolvedHost(cfg.baseUrl, options.dnsLookup);
  } catch (err) {
    return { status: 400, body: { error: err instanceof Error ? err.message : 'Blocked custom LLM host.' } };
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const model = sanitizeModelId(input.model, cfg.model || 'auto');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CUSTOM_LLM_TIMEOUT_MS);

  try {
    const res = await fetchFn(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.45,
        messages: [
          { role: 'system', content: instruction },
          { role: 'user', content: userPayload }
        ]
      }),
      redirect: 'error',
      signal: controller.signal
    });

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return { status: 502, body: { error: `${cfg.name} rejected the server API key (401/403).` } };
      }
      if (res.status === 429) {
        return { status: 429, body: { error: `${cfg.name} rate limit reached. Try again shortly.` } };
      }
      return { status: 502, body: { error: `${cfg.name} returned HTTP ${res.status}.` } };
    }

    const data = (await res.json()) as Record<string, unknown>;
    const optimized = extractOpenAiContent(data);
    if (!optimized) {
      return { status: 502, body: { error: `${cfg.name} returned an empty rewrite.` } };
    }

    return {
      status: 200,
      body: {
        optimized,
        engine: 'custom',
        providerName: cfg.name,
        model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : model,
        frameworkId,
        usage: fallbackUsage(userPayload, optimized)
      }
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      status: isAbort ? 504 : 502,
      body: {
        error: isAbort
          ? `${cfg.name} timed out after ${Math.round(CUSTOM_LLM_TIMEOUT_MS / 1000)}s.`
          : `Could not reach ${cfg.name}. Verify CUSTOM_LLM_BASE_URL is online.`
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function listServerCustomLlmModels(
  options: { config?: ServerCustomLlmConfig | null; fetchImpl?: FetchLike; dnsLookup?: DnsLookupLike } = {}
): Promise<{ status: number; body: { models?: string[]; providerName?: string; activeModel?: string; error?: string } }> {
  const cfg = options.config !== undefined ? options.config : getServerCustomLlmConfig();
  if (!cfg) {
    return { status: 503, body: { error: 'No server Custom LLM endpoint configured.' } };
  }
  try {
    await assertSafeResolvedHost(cfg.baseUrl, options.dnsLookup);
  } catch (err) {
    return { status: 400, body: { error: err instanceof Error ? err.message : 'Blocked custom LLM host.' } };
  }
  const fetchFn = options.fetchImpl ?? fetch;
  const headers: Record<string, string> = {};
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetchFn(`${cfg.baseUrl}/models`, { headers, redirect: 'error', signal: controller.signal });
    if (!res.ok) return { status: 502, body: { error: `${cfg.name} /models returned HTTP ${res.status}.` } };
    const data = (await res.json()) as { data?: Array<{ id?: unknown }> };
    const models = Array.isArray(data?.data)
      ? data.data.map(m => (typeof m?.id === 'string' ? m.id.trim() : '')).filter(Boolean).slice(0, 100)
      : [];
    return { status: 200, body: { models, providerName: cfg.name, activeModel: cfg.model } };
  } catch {
    return { status: 502, body: { error: `Could not fetch models from ${cfg.name}.` } };
  } finally {
    clearTimeout(timer);
  }
}
