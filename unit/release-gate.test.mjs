import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { approvalMessage, verifyReleaseEvidence } from '../release-tools/release-gate.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const now = 1800000000000;
const sha = 'a'.repeat(40);
const zipBytes = Buffer.from('synthetic ZIP bytes, not a release');
const digest = createHash('sha256').update(zipBytes).digest('hex');
const steps = names => names.map(name => ({ name, status: 'completed', conclusion: 'success' }));
function fixture() {
  const approval = { schema: 1, repository: 'jswizzle3737/PromptOptimizer', repositoryId: 1420089287, branch: 'main', commit: sha, runId: 123, attempt: 2, artifactId: 456, version: '9.8.7', zipSha256: digest, issuedAt: now - 1000, expiresAt: now + 1000 };
  const evidence = { repository: approval.repository, repositoryId: approval.repositoryId, mainSha: sha,
    run: { repositoryId: approval.repositoryId, headRepositoryId: approval.repositoryId, workflowId: 414492560, path: '.github/workflows/ci.yml', id: 123, attempt: 2, latestAttempt: 2, event: 'push', headBranch: 'main', headSha: sha, status: 'completed', conclusion: 'success', jobs: [
      { name: 'Unit tests, browser tests, and package', status: 'completed', conclusion: 'success', steps: steps(['Unit tests', 'DOM and contrast checks', 'Browser tests', 'Package the extension', 'Validate manifest and zip', 'Verify installed unpacked-extension upgrade', 'Record validated package identity', 'Upload validated ZIP']) },
      { name: 'Chrome 140 compatibility (synthetic fixtures)', status: 'completed', conclusion: 'success', steps: steps(['Browser tests at the declared minimum version']) }
    ] }, artifact: { id: 456, runId: 123, repositoryId: approval.repositoryId, headSha: sha, expired: false, name: 'validated-promptoptimizer-123-2' },
    package: { zipName: 'promptoptimizer-9.8.7.zip', version: '9.8.7', crcVerified: true, recordedZipSha256: digest }, tag: { name: 'v9.8.7', refAbsent: true, releaseAbsent: true } };
  return { approval, signature: sign(null, approvalMessage(approval), privateKey).toString('base64'), trustedOwnerPublicKey: publicKey, evidence, zipBytes, now };
}
const negatives = [
  ['missing approval', f => delete f.approval],
  ['missing signature', f => delete f.signature],
  ['missing trusted key', f => delete f.trustedOwnerPublicKey],
  ['wrong signer', f => { f.trustedOwnerPublicKey = generateKeyPairSync('ed25519').publicKey; }],
  ['tampered approval', f => { f.approval.commit = 'b'.repeat(40); }],
  ['extra approval field', f => { f.approval.publish = true; }],
  ['expired approval', f => { f.now += 1001; }],
  ['future approval', f => { f.now -= 1001; }],
  ['missing evidence', f => delete f.evidence],
  ['main advanced', f => { f.evidence.mainSha = 'b'.repeat(40); }],
  ['wrong run', f => { f.evidence.run.id++; }],
  ['wrong workflow', f => { f.evidence.run.workflowId++; }],
  ['wrong attempt', f => { f.evidence.run.attempt++; }],
  ['stale attempt', f => { f.evidence.run.latestAttempt++; }],
  ['PR run', f => { f.evidence.run.event = 'pull_request'; }],
  ['wrong branch', f => { f.evidence.run.headBranch = 'draft'; }],
  ['wrong commit', f => { f.evidence.run.headSha = 'b'.repeat(40); }],
  ['fork run', f => { f.evidence.run.headRepositoryId++; }],
  ['failed CI', f => { f.evidence.run.conclusion = 'failure'; }],
  ['missing Chrome job', f => { f.evidence.run.jobs.pop(); }],
  ['duplicate job', f => { f.evidence.run.jobs.push(f.evidence.run.jobs[0]); }],
  ['skipped upgrade', f => { f.evidence.run.jobs[0].steps[5].conclusion = 'skipped'; }],
  ['wrong artifact ID', f => { f.evidence.artifact.id++; }],
  ['wrong artifact run', f => { f.evidence.artifact.runId++; }],
  ['expired artifact', f => { f.evidence.artifact.expired = true; }],
  ['wrong artifact attempt name', f => { f.evidence.artifact.name = 'validated-promptoptimizer-123-1'; }],
  ['wrong package name', f => { f.evidence.package.zipName = 'other.zip'; }],
  ['wrong manifest version', f => { f.evidence.package.version = '1.0.0'; }],
  ['unknown CRC', f => delete f.evidence.package.crcVerified],
  ['wrong recorded digest', f => { f.evidence.package.recordedZipSha256 = '0'.repeat(64); }],
  ['tampered bytes', f => { f.zipBytes = Buffer.from('different bytes'); }],
  ['existing tag', f => { f.evidence.tag.refAbsent = false; }],
  ['existing release', f => { f.evidence.tag.releaseAbsent = false; }],
  ['unverified tag lookup', f => delete f.evidence.tag.refAbsent],
  ['wrong tag', f => { f.evidence.tag.name = 'v1.8.0'; }]
];
for (const [name, change] of negatives) test('K1 rejects ' + name, () => { const f = fixture(); change(f); assert.equal(verifyReleaseEvidence(f), false); });
test('K1 accepts matching synthetic signed evidence (verification only)', () => assert.equal(verifyReleaseEvidence(fixture()), true));
test('K1 CI has only the two validation jobs and no publishing path', () => {
  const workflow = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.deepEqual([...workflow.matchAll(/^  ([\w-]+):\s*$/gm)].map(m => m[1]).filter(name => !['push', 'pull_request'].includes(name)), ['test', 'chrome-minimum']);
  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(workflow, /:\s*write\b|workflow_dispatch|workflow_run|pull_request_target|gh\s+release|releases\/upload|GH_TOKEN/);
  for (const name of ['Unit tests', 'DOM and contrast checks', 'Browser tests', 'Package the extension', 'Validate manifest and zip', 'Verify installed unpacked-extension upgrade', 'Record validated package identity', 'Upload validated ZIP', 'Browser tests at the declared minimum version']) assert.ok(workflow.includes('- name: ' + name + '\n'), name);
});
