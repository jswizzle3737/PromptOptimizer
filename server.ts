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

function isSameOriginMutation(req: express.Request): boolean {
  const originHeader = req.get('origin');
  if (!originHeader) return true;
  const hostHeader = req.get('x-forwarded-host') || req.get('host');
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
  const requireApiAuth = String(env.REQUIRE_API_AUTH || '').toLowerCase() === 'true';

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline security headers (omit X-Frame-Options so AI Studio preview iframe works)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  app.use(express.json({ limit: '64kb' }));

  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  function checkRateLimit(ip: string): boolean {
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
      return true;
    }
    if (existing.count >= RATE_MAX_REQUESTS) return false;
    existing.count += 1;
    return true;
  }

  // Prevent browser/proxy caching of API responses
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  async function requireAuthIfEnabled(req: express.Request, res: express.Response): Promise<boolean> {
    if (!requireApiAuth) return true;
    const authHeader = req.get('authorization') || '';
    const credentials = authHeader.slice(6);
    const token = credentials.trim();
    if (authHeader.slice(0, 6).toLowerCase() !== 'bearer' || !/^\s/.test(credentials) || !token) {
      res.status(401).json({ error: 'Sign in required to use server AI optimization.' });
      return false;
    }
    try {
      const verifier = options.verifyToken ?? ((tok: string) => verifyFirebaseIdToken(tok));
      const user = await verifier(token);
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
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: 'Too many optimization requests. Please wait a minute and try again.' });
      return;
    }

    const body = (req.body || {}) as OptimizeRequestInput & { engine?: unknown };
    const engine = typeof body.engine === 'string' ? body.engine.trim().toLowerCase() : 'gemini';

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
    if (!checkRateLimit(ip)) {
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
    if (!checkRateLimit(ip)) {
      res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
      return;
    }
    const body = (req.body || {}) as { provider?: unknown; apiKey?: unknown; model?: unknown };
    const provider = typeof body.provider === 'string' ? body.provider.trim().toLowerCase() : 'custom';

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

    const result = options.customHandler
      ? await options.customHandler({ draft: 'Reply only with OK', frameworkId: 'concise', model: body.model })
      : await handleServerCustomLlmOptimize(
          { draft: 'Reply only with OK', frameworkId: 'concise', model: body.model },
          { config: getServerCustomLlmConfig(env) }
        );
    res.status(result.status).json(result.body);
  }

  app.post('/api/provider/test', handleProviderTestRoute);
  app.post('/api/custom-llm/test', handleProviderTestRoute);

  // Unknown API endpoints return JSON 404 rather than falling through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (mountFrontend) {
    const isProd = env.NODE_ENV === 'production';
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa'
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.join(__dirname, 'dist-web');
      app.use(express.static(distDir));
      app.use((_req, res) => {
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
