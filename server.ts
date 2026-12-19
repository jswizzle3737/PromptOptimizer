/**
 * Express + Vite full-stack server for PromptOptimizer web workspace.
 * Serves /api/health and /api/optimize (server-side Gemini AI and optional
 * Custom OpenAI-compatible LLM proxy) alongside Vite dev middleware in
 * development or static dist-web/ in production.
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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '128kb' }));

  const checkRateLimit = createInMemoryRateLimiter();

  app.get('/api/health', (_req, res) => {
    const custom = getCustomLlmServerConfig();
    res.json({
      ok: true,
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      model: GEMINI_MODEL,
      customLlmConfigured: custom.configured,
      customLlmName: custom.name,
      customLlmModel: custom.model
    });
  });

  app.get('/api/custom-llm/models', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Try again in ${limit.retryAfterSec}s.`
      });
      return;
    }
    const result = await executeCustomLlmListModels();
    res.status(result.status).json(result.body);
  });

  app.post('/api/optimize', async (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkRateLimit(clientIp);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({
        error: `Too many AI optimization requests. Try again in ${limit.retryAfterSec}s or switch to Offline (instant) mode.`
      });
      return;
    }

    const validated = validateOptimizeRequest(req.body);
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error });
      return;
    }

    const result = validated.data.engine === 'custom'
      ? await executeCustomLlmOptimize(validated.data)
      : await executeGeminiOptimize(validated.data);
    res.status(result.status).json(result.body);
  });

  app.use('/icons', express.static(path.resolve(__dirname, 'icons')));

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist-web');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false
      },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PromptOptimizer server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(err => {
  console.error('Failed to start PromptOptimizer server:', err);
  process.exit(1);
});
