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
  const verifiedTokens: string[] = [];
  const app = await createApp({
    mountFrontend: false,
    env: { REQUIRE_API_AUTH: 'true' },
    verifyToken: async token => {
      verifiedTokens.push(token);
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

    const whitespaceToken = await fetch(`${base}/api/optimize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: base,
        Authorization: ['Bear', 'er ', ' '.repeat(8192)].join('')
      },
      body: JSON.stringify({ draft: 'hello' })
    });
    assert.equal(whitespaceToken.status, 401);
    assert.deepEqual(verifiedTokens, []);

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
    assert.deepEqual(verifiedTokens, ['valid-tok']);
    const authedBody = await authed.json() as { optimized: string };
    assert.equal(authedBody.optimized, 'Sharpened: Make this sharper');

    // 5. Unknown API route returns JSON 404
    const missing = await fetch(`${base}/api/does-not-exist`);
    assert.equal(missing.status, 404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
