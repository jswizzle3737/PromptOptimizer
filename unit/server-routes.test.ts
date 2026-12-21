import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server';
import { verifyFirebaseIdToken } from '../server/firebase-token-auth';
import { assertSafeResolvedHost } from '../server/optimize-handler';

function base64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function makeSignedToken(
  privateKey: crypto.KeyObject,
  kid: string,
  payload: Record<string, unknown>
): string {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const body = base64Url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const sig = base64Url(signer.sign(privateKey));
  return `${header}.${body}.${sig}`;
}

test('verifyFirebaseIdToken validates RS256 signature, issuer, audience, and expiry', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const nowSec = 1_800_000_000;
  const projectId = 'prompt-test-proj';

  const validToken = makeSignedToken(privateKey, 'kid-1', {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'user-123',
    email: 'dev@example.com',
    email_verified: true,
    iat: nowSec - 60,
    exp: nowSec + 3600
  });

  const verified = await verifyFirebaseIdToken(validToken, {
    projectId,
    certs: { 'kid-1': pubPem },
    nowSec
  });
  assert.equal(verified.uid, 'user-123');
  assert.equal(verified.email, 'dev@example.com');
  assert.equal(verified.emailVerified, true);

  const expiredToken = makeSignedToken(privateKey, 'kid-1', {
    aud: projectId,
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'user-123',
    iat: nowSec - 7200,
    exp: nowSec - 10
  });
  await assert.rejects(
    verifyFirebaseIdToken(expiredToken, { projectId, certs: { 'kid-1': pubPem }, nowSec }),
    /expired/i
  );

  const wrongAud = makeSignedToken(privateKey, 'kid-1', {
    aud: 'other-project',
    iss: `https://securetoken.google.com/${projectId}`,
    sub: 'user-123',
    iat: nowSec - 10,
    exp: nowSec + 100
  });
  await assert.rejects(
    verifyFirebaseIdToken(wrongAud, { projectId, certs: { 'kid-1': pubPem }, nowSec }),
    /audience/i
  );
});

test('assertSafeResolvedHost blocks DNS responses pointing to private or link-local ranges', async () => {
  const fakeLookup = (async () => [{ address: '169.254.169.254', family: 4 }]) as any;
  await assert.rejects(
    assertSafeResolvedHost('https://rebind.example.com/v1', fakeLookup),
    /blocked internal IP/i
  );

  const fakePrivate = (async () => [{ address: '10.1.2.3', family: 4 }]) as any;
  await assert.rejects(
    assertSafeResolvedHost('https://rebind.example.com/v1', fakePrivate),
    /blocked internal IP/i
  );

  const fakePublic = (async () => [{ address: '93.184.216.34', family: 4 }]) as any;
  await assert.doesNotReject(assertSafeResolvedHost('https://api.example.com/v1', fakePublic));
  // Loopback skips external DNS checks so local FreeLLMAPI/Ollama always work
  await assert.doesNotReject(assertSafeResolvedHost('http://127.0.0.1:31415/v1', fakeLookup));
});

test('Express routes enforce security headers, same-origin checks, optional API auth, and 404 JSON', async () => {
  const app = await createApp({
    mountFrontend: false,
    env: { REQUIRE_API_AUTH: 'true' },
    verifyToken: async token => {
      if (token === 'valid-tok') return { uid: 'uid_42', email: 'a@b.com', emailVerified: true };
      throw new Error('bad token');
    },
    geminiHandler: async input => ({
      status: 200,
      body: { optimized: `Sharpened: ${input.draft}`, engine: 'gemini', model: 'gemini-helium', frameworkId: input.frameworkId }
    })
  });

  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // 1. Health endpoint + security headers
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.equal(health.headers.get('cache-control'), 'no-store');
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('x-frame-options'), null);
    const healthJson = await health.json() as { ok: boolean; apiAuthRequired: boolean };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.apiAuthRequired, true);

    // 2. Cross-origin POST rejected with 403
    const crossOrigin = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ draft: 'hello' })
    });
    assert.equal(crossOrigin.status, 403);

    // 3. Missing bearer token rejected with 401 when REQUIRE_API_AUTH=true
    const unauth = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: base },
      body: JSON.stringify({ draft: 'hello' })
    });
    assert.equal(unauth.status, 401);

    // 4. Valid bearer token succeeds
    const authed = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Authorization: 'Bearer valid-tok'
      },
      body: JSON.stringify({ draft: 'Make this sharper' })
    });
    assert.equal(authed.status, 200);
    const authedBody = await authed.json() as { optimized: string };
    assert.equal(authedBody.optimized, 'Sharpened: Make this sharper');

    // 5. Unknown API route returns JSON 404
    const missing = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missing.status, 404);

    // 6. Unknown engine returns JSON 400
    const badEngine = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Authorization: 'Bearer valid-tok'
      },
      body: JSON.stringify({ engine: 'unknown-llm', draft: 'hello' })
    });
    assert.equal(badEngine.status, 400);
    const badEngineBody = await badEngine.json() as { error: string };
    assert.match(badEngineBody.error, /unsupported/i);

    // 7. Sec-Fetch-Site: cross-site rejected with 403
    const crossSite = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        'Sec-Fetch-Site': 'cross-site',
        Authorization: 'Bearer valid-tok'
      },
      body: JSON.stringify({ draft: 'hello' })
    });
    assert.equal(crossSite.status, 403);

    // 8. Malformed JSON returns JSON 400
    const badJson = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Authorization: 'Bearer valid-tok'
      },
      body: '{"draft":'
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json() as { error: string };
    assert.match(badJsonBody.error, /malformed json/i);

    // 9. Oversized payload returns JSON 413
    const huge = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Authorization: 'Bearer valid-tok'
      },
      body: JSON.stringify({ draft: 'x'.repeat(70_000) })
    });
    assert.equal(huge.status, 413);
    const hugeBody = await huge.json() as { error: string };
    assert.match(hugeBody.error, /64 kb/i);

    // 10. Custom provider test returns normalized ProviderTestResult shape
    const appWithCustom = await createApp({
      mountFrontend: false,
      env: { NODE_ENV: 'production' },
      customHandler: async () => ({
        status: 200,
        body: { optimized: 'OK', engine: 'custom', providerName: 'FreeLLMAPI', model: 'llama-3', frameworkId: 'concise' }
      })
    });
    const prodServer = appWithCustom.listen(0, '127.0.0.1');
    try {
      await once(prodServer, 'listening');
      const prodPort = (prodServer.address() as AddressInfo).port;
      const prodBase = `http://127.0.0.1:${prodPort}`;

      const prodHealth = await fetch(`${prodBase}/api/health`);
      assert.ok(prodHealth.headers.get('content-security-policy'));
      assert.ok(prodHealth.headers.get('strict-transport-security'));

      const customTest = await fetch(`${prodBase}/api/provider/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: prodBase },
        body: JSON.stringify({ provider: 'custom' })
      });
      assert.equal(customTest.status, 200);
      const customBody = await customTest.json() as { ok: boolean; provider: string; model: string; latencyMs: number; message: string };
      assert.equal(customBody.ok, true);
      assert.equal(customBody.provider, 'custom');
      assert.equal(customBody.model, 'llama-3');
      assert.equal(typeof customBody.latencyMs, 'number');
      assert.match(customBody.message, /FreeLLMAPI/);
    } finally {
      await new Promise<void>(resolve => prodServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('Rate limiter returns HTTP 429 with Retry-After header', async () => {
  const app = await createApp({
    mountFrontend: false,
    geminiHandler: async () => ({
      status: 200,
      body: { optimized: 'ok', engine: 'gemini', model: 'gemini-2.5-flash', frameworkId: 'concise' }
    })
  });
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    let hit429: Response | null = null;
    for (let i = 0; i < 31; i++) {
      const r = await fetch(`${base}/api/optimize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ draft: 'hello' })
      });
      if (r.status === 429) {
        hit429 = r;
        break;
      }
    }
    assert.ok(hit429, 'expected 429 after 30 requests');
    const retryAfter = Number(hit429.headers.get('retry-after'));
    assert.ok(Number.isFinite(retryAfter) && retryAfter >= 1);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
