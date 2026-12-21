/**
 * Full-stack Express server for the PromptOptimizer Web Workspace.
 *
 * - Serves /api/health, /api/optimize (Gemini, Anthropic Claude, OpenAI, Custom LLM),
 *   /api/provider/test, /api/custom-llm/models, and /api/custom-llm/test.
 * - Mounts Vite dev middleware in development and serves dist-web/ in production.
 * - Keeps all server secrets strictly server-side; enforces security headers,
 *   same-origin checks, bounded rate limiting, and optional Firebase ID token auth.
 */

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_OPENAI_MODEL,
  getServerCustomLlmConfig,
  handleAnthropicOptimize,
  handleGeminiOptimize,
  handleOpenAiOptimize,
  handleServerCustomLlmOptimize,
  listServerCustomLlmModels,
  testAnthropicConnection,
  testOpenAiConnection,
  type OptimizeRequestInput,
  type OptimizeHandlerResult,
  type ProviderTestResult
} from './server/optimize-handler';
import { verifyFirebaseIdToken, type VerifiedFirebaseUser } from './server/firebase-token-auth';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;

export interface CreateAppOptions {
  mountFrontend?: boolean;
  env?: NodeJS.ProcessEnv;
  geminiHandler?: (input: OptimizeRequestInput) => Promise<OptimizeHandlerResult>;
  anthropicHandler?: (input: OptimizeRequestInput) => Promise<OptimizeHandlerResult>;
  openaiHandler?: (input: OptimizeRequestInput) => Promise<OptimizeHandlerResult>;
  customHandler?: (input: OptimizeRequestInput) => Promise<OptimizeHandlerResult>;
  anthropicTestHandler?: (input: { apiKey?: unknown; model?: unknown }) => Promise<ProviderTestResult>;
  openaiTestHandler?: (input: { apiKey?: unknown; model?: unknown }) => Promise<ProviderTestResult>;
  modelsHandler?: () => Promise<{ status: number; body: { models?: string[]; error?: string } }>;
  verifyToken?: (token: string) => Promise<VerifiedFirebaseUser>;
}

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 30;
const RATE_MAX_BUCKETS = 2000;

const ALLOWED_ENGINES = new Set(['gemini', 'anthropic', 'claude', 'openai', 'custom']);

const PROD_CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' https://apis.google.com https://accounts.google.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://securetoken.googleapis.com https://identitytoolkit.googleapis.com https://firestore.googleapis.com https://api.github.com http://127.0.0.1:* http://localhost:* wss://*.firebaseio.com",
  "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://*.web.app",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'"
].join('; ');

function firstHeaderValue(raw: string | undefined): string {
  return String(raw || '').split(',')[0].trim();
}

function isSameOriginMutation(req: express.Request): boolean {
  const fetchSite = firstHeaderValue(req.get('sec-fetch-site')).toLowerCase();
  if (fetchSite === 'cross-site') return false;
  const originHeader = req.get('origin');
  if (!originHeader) return true;
  const hostHeader = firstHeaderValue(req.get('x-forwarded-host')) || firstHeaderValue(req.get('host'));
  if (!hostHeader) return false;
  try {
    const parsedOrigin = new URL(originHeader);
    return parsedOrigin.host.toLowerCase() === hostHeader.toLowerCase();
  } catch {
    return false;
  }
}

export async function createApp(options: CreateAppOptions = {}) {
  const env = options.env ?? process.env;
  const mountFrontend = options.mountFrontend !== false;
  const isProd = env.NODE_ENV === 'production';
  const requireApiAuth = String(env.REQUIRE_API_AUTH || '').toLowerCase() === 'true';

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers (omit X-Frame-Options so AI Studio preview iframe works)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (isProd) {
      res.setHeader('Content-Security-Policy', PROD_CSP_HEADER);
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  // Return JSON errors for malformed or oversized request bodies instead of Express HTML
  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!err || typeof err !== 'object') {
      next(err);
      return;
    }
    const e = err as { type?: string; status?: number; statusCode?: number };
    if (e.type === 'entity.too.large' || e.status === 413 || e.statusCode === 413) {
      res.status(413).json({ error: 'Request body exceeds maximum allowed size (64 KB).' });
      return;
    }
    if (err instanceof SyntaxError && (e.status === 400 || e.statusCode === 400 || e.type === 'entity.parse.failed')) {
      res.status(400).json({ error: 'Malformed JSON request body.' });
      return;
    }
    next(err);
  });

  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    if (rateBuckets.size >= RATE_MAX_BUCKETS) {
      for (const [key, val] of rateBuckets) {
        if (now >= val.resetAt) rateBuckets.delete(key);
      }
      if (rateBuckets.size >= RATE_MAX_BUCKETS) {
        const oldestKey = rateBuckets.keys().next().value;
        if (oldestKey !== undefined) rateBuckets.delete(oldestKey);
      }
    }
    const existing = rateBuckets.get(ip);
    if (!existing || now >= existing.resetAt) {
      rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return { allowed: true, retryAfterSec: 0 };
    }
    if (existing.count >= RATE_MAX_REQUESTS) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return { allowed: false, retryAfterSec };
    }
    existing.count += 1;
    return { allowed: true, retryAfterSec: 0 };
  }

  // Prevent browser/proxy caching of API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  async function requireAuthIfEnabled(req: express.Request, res: express.Response): Promise<boolean> {
    if (!requireApiAuth) return true;
    const authHeader = req.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      res.status(401).json({ error: 'Sign in required to use server AI optimization.' });
      return false;
    }
    try {
      const verifier = options.verifyToken ?? ((tok: string) => verifyFirebaseIdToken(tok));
      const user = await verifier(match[1].trim());
      if (!user.emailVerified) {
        res.status(403).json({ error: 'Verified email required for server AI optimization.' });
        return false;
      }
      return true;
    } catch {
      res.status(401).json({ error: 'Invalid or expired sign-in token. Please refresh or sign in again.' });
      return false;
    }
  }

  app.get('/api/health', (_req, res) => {
    const customCfg = getServerCustomLlmConfig(env);
    res.json({
      ok: true,
      geminiConfigured: Boolean(env.GEMINI_API_KEY),
      anthropicConfigured: Boolean(env.ANTHROPIC_API_KEY),
      anthropicModel: String(env.ANTHROPIC_MODEL || DEFAULT_ANTHROPIC_MODEL).trim() || DEFAULT_ANTHROPIC_MODEL,
      openaiConfigured: Boolean(env.OPENAI_API_KEY),
      openaiModel: String(env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL,
      customLlmConfigured: Boolean(customCfg),
      customLlmName: customCfg?.name || '',
      customLlmModel: customCfg?.model || '',
      apiAuthRequired: requireApiAuth
    });
  });

  app.post('/api/optimize', async (req, res) => {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin optimization requests are not allowed.' });
      return;
    }
    if (!(await requireAuthIfEnabled(req, res))) return;
    const ip = req.ip || 'local';
    const limit = checkRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many optimization requests. Please wait a minute and try again.' });
      return;
    }

    const body = (req.body || {}) as OptimizeRequestInput & { engine?: unknown };
    const engine = typeof body.engine === 'string' && body.engine.trim()
      ? body.engine.trim().toLowerCase()
      : 'gemini';
    if (!ALLOWED_ENGINES.has(engine)) {
      res.status(400).json({ error: `Unsupported optimization engine "${engine.slice(0, 32)}".` });
      return;
    }

    let result: OptimizeHandlerResult;
    if (engine === 'anthropic' || engine === 'claude') {
      result = options.anthropicHandler
        ? await options.anthropicHandler(body)
        : await handleAnthropicOptimize(body, { envApiKey: env.ANTHROPIC_API_KEY, envModel: env.ANTHROPIC_MODEL });
    } else if (engine === 'openai') {
      result = options.openaiHandler
        ? await options.openaiHandler(body)
        : await handleOpenAiOptimize(body, { envApiKey: env.OPENAI_API_KEY, envModel: env.OPENAI_MODEL });
    } else if (engine === 'custom') {
      result = options.customHandler
        ? await options.customHandler(body)
        : await handleServerCustomLlmOptimize(body, { config: getServerCustomLlmConfig(env) });
    } else {
      result = options.geminiHandler
        ? await options.geminiHandler(body)
        : await handleGeminiOptimize(body, { apiKey: env.GEMINI_API_KEY });
    }
    res.status(result.status).json(result.body);
  });

  app.get('/api/custom-llm/models', async (req, res) => {
    if (!(await requireAuthIfEnabled(req, res))) return;
    const ip = req.ip || 'local';
    const limit = checkRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
      return;
    }
    const result = options.modelsHandler
      ? await options.modelsHandler()
      : await listServerCustomLlmModels({ config: getServerCustomLlmConfig(env) });
    res.status(result.status).json(result.body);
  });

  async function handleProviderTestRoute(req: express.Request, res: express.Response) {
    if (!isSameOriginMutation(req)) {
      res.status(403).json({ error: 'Cross-origin requests are not allowed.' });
      return;
    }
    if (!(await requireAuthIfEnabled(req, res))) return;
    const ip = req.ip || 'local';
    const limit = checkRateLimit(ip);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
      return;
    }
    const body = (req.body || {}) as { provider?: unknown; apiKey?: unknown; model?: unknown };
    const provider = typeof body.provider === 'string' && body.provider.trim()
      ? body.provider.trim().toLowerCase()
      : 'custom';

    if (provider === 'anthropic' || provider === 'claude') {
      const result = options.anthropicTestHandler
        ? await options.anthropicTestHandler(body)
        : await testAnthropicConnection(body, { envApiKey: env.ANTHROPIC_API_KEY, envModel: env.ANTHROPIC_MODEL });
      res.status(result.status).json(result.body);
      return;
    }

    if (provider === 'openai') {
      const result = options.openaiTestHandler
        ? await options.openaiTestHandler(body)
        : await testOpenAiConnection(body, { envApiKey: env.OPENAI_API_KEY, envModel: env.OPENAI_MODEL });
      res.status(result.status).json(result.body);
      return;
    }

    const started = Date.now();
    const result = options.customHandler
      ? await options.customHandler({ draft: 'Reply only with OK', frameworkId: 'concise', model: body.model })
      : await handleServerCustomLlmOptimize(
          { draft: 'Reply only with OK', frameworkId: 'concise', model: body.model },
          { config: getServerCustomLlmConfig(env) }
        );
    const latencyMs = Date.now() - started;
    if (result.status >= 200 && result.status < 300 && 'optimized' in result.body) {
      const model = result.body.model || 'auto';
      const label = result.body.providerName || 'Custom LLM';
      res.status(result.status).json({
        ok: true,
        provider: 'custom',
        model,
        latencyMs,
        message: `Connected to ${label} (${model}) in ${latencyMs} ms.`
      });
      return;
    }
    res.status(result.status).json({
      ok: false,
      provider: 'custom',
      model: typeof body.model === 'string' && body.model.trim() ? body.model.trim() : 'auto',
      latencyMs,
      error: 'error' in result.body ? result.body.error : 'Custom LLM connection test failed.'
    });
  }

  app.post('/api/provider/test', handleProviderTestRoute);
  app.post('/api/custom-llm/test', handleProviderTestRoute);

  // Unknown API endpoints return JSON 404 rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (mountFrontend) {
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa'
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.join(__dirname, 'dist-web');
      app.use('/assets', express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true
      }));
      app.use(express.static(distDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        }
      }));
      app.use((_req, res) => {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

const isEntryPoint = (() => {
  try {
    return path.resolve(process.argv[1] || '') === path.resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  createApp().then(app => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`PromptOptimizer server running at http://localhost:${PORT}`);
    });
  }).catch(err => {
    console.error('Failed to start PromptOptimizer server:', err);
    process.exit(1);
  });
}
