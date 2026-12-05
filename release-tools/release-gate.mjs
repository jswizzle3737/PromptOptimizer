// Offline evidence verifier only. No network, signing, workflow dispatch or publishing.
// Caller must supply an independently configured owner public key, trusted time,
// and fresh authenticated GitHub evidence (not candidate-controlled JSON).
import { createHash, createPublicKey, verify } from 'node:crypto';

const REPO = 'jswizzle3737/PromptOptimizer';
const REPO_ID = 1420089287;
const WORKFLOW_ID = 414492560;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ID = n => Number.isSafeInteger(n) && n > 0;
const fields = ['schema', 'repository', 'repositoryId', 'branch', 'commit', 'runId', 'attempt', 'artifactId', 'version', 'zipSha256', 'issuedAt', 'expiresAt'];

// Fixed-order, domain-separated signed message. No secret key handling here.
export function approvalMessage(approval) {
  if (!approval || Object.keys(approval).length !== fields.length ||
      !fields.every(k => Object.hasOwn(approval, k))) throw new Error('Invalid approval shape');
  return Buffer.from(JSON.stringify(['PromptOptimizer-release-approval-v1', ...fields.map(k => approval[k])]), 'utf8');
}

export function verifyReleaseEvidence({ approval: a, signature, trustedOwnerPublicKey, evidence: e, zipBytes, now } = {}) {
  try {
    if (!Number.isSafeInteger(now) || !a || a.schema !== 1 || a.repository !== REPO || a.repositoryId !== REPO_ID || a.branch !== 'main' ||
        typeof a.commit !== 'string' || !SHA.test(a.commit) || !ID(a.runId) || !ID(a.attempt) || !ID(a.artifactId) ||
        typeof a.version !== 'string' || !VERSION.test(a.version) || typeof a.zipSha256 !== 'string' || !DIGEST.test(a.zipSha256) ||
        !Number.isSafeInteger(a.issuedAt) || !Number.isSafeInteger(a.expiresAt) || a.issuedAt > now || now >= a.expiresAt ||
        a.expiresAt <= a.issuedAt || a.expiresAt - a.issuedAt > MAX_AGE_MS) return false;
    const key = trustedOwnerPublicKey?.type === 'public' ? trustedOwnerPublicKey : createPublicKey(trustedOwnerPublicKey);
    if (key.asymmetricKeyType !== 'ed25519' || typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
        !verify(null, approvalMessage(a), key, Buffer.from(signature, 'base64'))) return false;
    if (!e || e.repository !== REPO || e.repositoryId !== REPO_ID || e.mainSha !== a.commit || !e.run || !e.artifact || !e.package || !e.tag) return false;
    const r = e.run;
    if (r.repositoryId !== REPO_ID || r.headRepositoryId !== REPO_ID || r.workflowId !== WORKFLOW_ID || r.path !== '.github/workflows/ci.yml' ||
        r.id !== a.runId || r.attempt !== a.attempt || r.latestAttempt !== a.attempt || r.event !== 'push' || r.headBranch !== 'main' ||
        r.headSha !== a.commit || r.status !== 'completed' || r.conclusion !== 'success' || !Array.isArray(r.jobs)) return false;
    const required = {
      'Unit tests, browser tests, and package': ['Unit tests', 'DOM and contrast checks', 'Browser tests', 'Package the extension', 'Validate manifest and zip', 'Verify installed unpacked-extension upgrade', 'Record validated package identity', 'Upload validated ZIP'],
      'Chrome 140 compatibility (synthetic fixtures)': ['Browser tests at the declared minimum version']
    };
    for (const [name, steps] of Object.entries(required)) {
      const jobs = r.jobs.filter(j => j?.name === name);
      if (jobs.length !== 1 || jobs[0].status !== 'completed' || jobs[0].conclusion !== 'success' || !Array.isArray(jobs[0].steps)) return false;
      for (const step of steps) {
        const matches = jobs[0].steps.filter(s => s?.name === step);
        if (matches.length !== 1 || matches[0].status !== 'completed' || matches[0].conclusion !== 'success') return false;
      }
    }
    const z = e.artifact, p = e.package, tag = 'v' + a.version;
    if (z.id !== a.artifactId || z.runId !== a.runId || z.repositoryId !== REPO_ID || z.headSha !== a.commit || z.expired !== false ||
        z.name !== 'validated-promptoptimizer-' + a.runId + '-' + a.attempt ||
        p.zipName !== 'promptoptimizer-' + a.version + '.zip' || p.version !== a.version || p.crcVerified !== true || p.recordedZipSha256 !== a.zipSha256 ||
        e.tag.name !== tag || e.tag.refAbsent !== true || e.tag.releaseAbsent !== true ||
        !Buffer.isBuffer(zipBytes) || zipBytes.length === 0 || createHash('sha256').update(zipBytes).digest('hex') !== a.zipSha256) return false;
    return true;
  } catch { return false; }
}
