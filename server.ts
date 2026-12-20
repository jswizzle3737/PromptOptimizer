/**
 * Express + Vite full-stack server for PromptOptimizer web workspace.
 * Serves /api/health, /api/custom-llm/models, and /api/optimize (server-side
 * Gemini AI and optional Custom OpenAI-compatible LLM proxy) alongside Vite dev
 * middleware in development or static dist-web/ in production.
 */

import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  validateOptimizeRequest,
  executeGeminiOptimize,
  executeCustomLlmOptimize,
  executeCustomLlmListModels,
  getCustomLlmServerConfig,
  createInMemoryRateLimiter,
  GEMINI_MODEL
} from './server/optimize-handler.ts';
import { verifyFirebaseIdToken } from './server/firebase-token-auth.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolvePort(): number {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--port' && args[i + 1]) {
      const parsed = Number(args[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    } else if (args[i]?.startsWith('--port=')) {
      const parsed = Number(args[i].slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  return Number.isInteger(envPort) && envPort > 0 ? envPort : 3000;
}

export function isAllowedSameOrigin(req: express.Request): boolean {
  const originHeader = req.get('origin');
  if (!originHeader) return true;
  let originHost = '';
  try {
    originHost = new URL(originHeader).host.toLowerCase();
  } catch {
    return false;
  }
  const forwardedHost = (req.get('x-forwarded-host') || '').split(',')[0].trim().toLowerCase();
  const reqHost = (req.get('host') || '').trim().toLowerCase();
  return Boolean(originHost && (originHost === reqHost || (forwardedHost && originHost === forwardedHost)));
}

export interface CreateAppOptions {
  env?: NodeJS.ProcessEnv;
  verifyToken?: typeof verifyFirebaseIdToken;
  checkRateLimit?: ReturnType<typeof createInMemoryRateLimiter>;
  geminiHandler?: typeof executeGeminiOptimize;
  customHandler?: typeof executeCustomLlmOptimize;
  listModelsHandler?: typeof executeCustomLlmListModels;
  mountFrontend?: boolean;
  isProd?: boolean;
}

export async function createApp(opts: CreateAppOptions = {}): Promise<express.Express> {
  const env = opts.env ?? process.env;
  const requireAuth = String(env.REQUIRE_API_AUTH || '').trim().toLowerCase() === 'true';
  const verifyToken = opts.verifyToken ?? verifyFirebaseIdToken;
  const checkRateLimit = opts.checkRateLimit ?? createInMemoryRateLimiter();
  const runGemini = opts.geminiHandler ?? executeGeminiOptimize;
  const runCustom = opts.customHandler ?? executeCustomLlmOptimize;
  const listModels = opts.listModelsHandler ?? executeCustomLlmListModels;
  const isProd = opts.isProd ?? (env.NODE_ENV === 'production');
  const mountFrontend = opts.mountFrontend ?? true;

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '128kb' }));

  async function resolveApiCallerKey(req: express.Request, res: express.Response): Promise<string | null> {
    if (!isAllowedSameOrigin(req)) {
      res.status(403).json({ error: 'Cross-origin requests are not allowed for this endpoint.' });
      return null;
    }

    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    if (bearer) {
      try {
        const verified = await verifyToken(bearer);
        return `uid:${verified.uid}`;
      } catch {
        if (requireAuth) {
          res.status(401).json({ error: 'Invalid or expired sign-in session. Please sign in again to use server AI.' });
          return null;
        }
      }
    } else if (requireAuth) {
      res.status(401).json({ error: 'Sign in with Google to use server AI on this deployment.' });
      return null;
    }

    return req.ip || req.socket.remoteAddress || 'unknown';
  }

  app.get('/api/health', (_req, res) => {
    const custom = getCustomLlmServerConfig(env);
    res.json({
      ok: true,
      geminiConfigured: Boolean((env.GEMINI_API_KEY || '').trim()),
      model: GEMINI_MODEL,
      customLlmConfigured: custom.configured,
      customLlmName: custom.name,
      customLlmModel: custom.model,
      apiAuthRequired: requireAuth
    });
  });

  app.get('/api/custom-llm/models', async (req, res) => {
    const callerKey = await resolveApiCallerKey(req, res);
    if (!callerKey) return;
    const limit = checkRateLimit(callerKey);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Try again in ${limit.retryAfterSec}s.`
      });
      return;
    }
    const result = await listModels({ env });
    res.status(result.status).json(result.body);
  });

  app.post('/api/optimize', async (req, res) => {
    const callerKey = await resolveApiCallerKey(req, res);
    if (!callerKey) return;
    const limit = checkRateLimit(callerKey);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many AI optimization requests. Try again in ${limit.retryAfterSec}s or switch to Instant mode.`
      });
      return;
    }

    const validated = validateOptimizeRequest(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    const result = validated.data.engine === 'custom'
      ? await runCustom(validated.data, { env })
      : await runGemini(validated.data, { apiKey: env.GEMINI_API_KEY });
    res.status(result.status).json(result.body);
  });

  app.use('/icons', express.static(path.resolve(__dirname, 'icons'), { maxAge: '7d' }));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (mountFrontend) {
    if (isProd) {
      const distDir = path.resolve(__dirname, 'dist-web');
      app.use('/assets', express.static(path.join(distDir, 'assets'), { maxAge: '1y', immutable: true }));
      app.use(express.static(distDir));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: {
          middlewareMode: true,
          hmr: false,
          allowedHosts: true
        },
        appType: 'spa'
      });
      app.use(vite.middlewares);
    }
  }

  return app;
}

const isDirectEntry = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
);

if (isDirectEntry) {
  const PORT = resolvePort();
  createApp()
    .then(app => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`PromptOptimizer server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch(err => {
      console.error('Failed to start PromptOptimizer server:', err);
      process.exit(1);
    });
}
