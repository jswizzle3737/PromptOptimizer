import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_BYTES, eligible, localSnapshot, repositoryName, githubSnapshot, readSource,
  relatedPaths, rankedPaths, composeBundle } from '../shared/repo-context.js';
import { estimateTokens } from '../shared/estimate.js';

const file = (path, text) => new File([text], path);
const read = text => readSource(localSnapshot([file('file.ts', text)]), 'file.ts');

test('filter excludes private, generated, unsafe and oversized entries before reading', () => {
  for (const path of ['.env', 'config/.env.local', 'credentials.json', 'keys/client.pem', 'src/.git/HEAD',
    'src/secrets/a.ts', 'node_modules/lib/a.js', 'dist/app.js', 'app.min.js', 'pnpm-lock.yaml',
    'package-lock.json', 'a.zip', '../b.ts', '/etc/a.js', 'b\\c.ts', 'a\u202e.ts', 'a\n.ts']) {
    assert.equal(eligible(path, 1), false, path);
  }
  for (const size of [-1, undefined, 0, MAX_BYTES + 1]) assert.equal(eligible('a.ts', size), false);
  for (const path of ['src/test.tsx', 'README.md', 'lib/file.py', 'Makefile']) assert.ok(eligible(path, MAX_BYTES));
});

test('folder preserves relative names and rejects binary or changed files', async () => {
  const item = file('a.ts', 'export default 1');
  Object.defineProperty(item, 'webkitRelativePath', { value: 'my-private-project/src/a.ts' });
  const snap = localSnapshot([item, file('credentials.json', 'blocked')]);
  assert.deepEqual([...snap.entries.keys()], ['src/a.ts']);
  assert.equal((await readSource(snap, 'src/a.ts')).content, 'export default 1');
  await assert.rejects(readSource(snap, 'credentials.json'), /eligible/);
  await assert.rejects(read('a\0b'), /UTF-8/);
  await assert.rejects(read(new Uint8Array([255])), /UTF-8/);
  await assert.rejects(readSource({ ...snap, read: () => new ArrayBuffer(3) }, 'src/a.ts'), /changed/);
});

test('redact common configuration values and credentials before retaining content', async () => {
  const secret = 'ghp_' + 'S'.repeat(38);
  const input = [
    'const value = "' + secret + '"', '{"api_key": "abc def", "password": "ab\\"cd"}',
    'let clientSecret = `line1\nline2`', 'AWS_SECRET_ACCESS_KEY=plaintext', 'Bearer opaque.value',
    'https://login:pass@example.org/path', 'private_key=-----BEGIN PRIVATE KEY-----\nmultiline\n-----END PRIVATE KEY-----'
  ].join('\n');
  const result = await read(input);
  assert.ok(result.redacted);
  assert.match(result.content, /REDACTED/);
  assert.doesNotMatch(result.content, /ghp_|abc|cd|line1|line2|plaintext|opaque|login|multiline/);
});

test('suggest relative imports once, rank draft matches and never read a suggestion', () => {
  const code = `import './auth'; import { a } from '../util'; require('./auth')
    export {b} from './b.js'; import('../../outside'); import('./sub'); import('react')`;
  const entries = new Map(['src/main.ts', 'src/auth.ts', 'util/index.js', 'src/b.js', 'src/sub.tsx',
    'outside.js', 'app.ts', 'src/handlePayment.ts', 'react.js'].map(path => [path, {}]));
  const selected = new Map([['src/main.ts', { path: 'src/main.ts', content: code }], ['src/b.js', { path: 'src/b.js', content: '' }]]);
  const related = relatedPaths(selected, entries);
  assert.deepEqual([...related], ['src/auth.ts', 'util/index.js', 'src/sub.tsx']);
  const matches = rankedPaths(entries, 'fix payment', related);
  assert.ok(matches.slice(0, 3).every(m => m.related));
  assert.equal(matches[3].path, 'src/handlePayment.ts');
  assert.equal(rankedPaths(entries, '', related, 'AUTH').length, 1);
});

test('preview and copy share sorted, fenced text and a whole-prompt budget', async () => {
  const selected = new Map();
  for (const [path, content] of [['z.md', '```\n# ignored\n```'], ['a.js', 'const x = 10;']]) {
    selected.set(path, { ...await read(content), path });
  }
  const args = { prompt: 'Fix this. password=hunter22', label: 'Local folder', selected, patch: true, budget: 1 };
  const result = composeBundle(args);
  assert.ok(result.over && result.redacted);
  assert.doesNotMatch(result.text, /hunter22/);
  assert.match(result.text, /unified diff/);
  assert.match(result.text, /````\n```\n# ignored/);
  assert.ok(result.text.indexOf('a.js') < result.text.indexOf('z.md'));
  assert.equal(result.tokens, estimateTokens(result.text));
  const fit = composeBundle({ ...args, budget: result.tokens, patch: false });
  assert.ok(!fit.over);
  assert.doesNotMatch(fit.text, /unified diff/);
  assert.match(fit.text, /const x = 10;/);
});

test('GitHub requests stay anonymous, pin one tree and fetch only selected regular blobs', async t => {
  assert.equal(repositoryName('https://github.com/me/Repo.git/'), 'me/Repo');
  for (const bad of ['me/..', 'me/repo?bad', 'https://evil.test/me/repo', 'me/repo/tree/main']) {
    assert.throws(() => repositoryName(bad));
  }
  const hash = 'a'.repeat(40), tree = 'b'.repeat(40), blob = 'c'.repeat(40);
  const item = { path: 'src/app.js', mode: '100644', size: 4, sha: blob, type: 'blob' };
  const responses = [[{ sha: hash, commit: { tree: { sha: tree } } }],
    { tree: [item, { ...item, path: 'link.js', mode: '120000' }, { ...item, path: '.env' }] }, 'test'];
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    urls.push(url);
    const body = responses.shift();
    return typeof body === 'string' ? new Response(body) : Response.json(body);
  });
  const snapshot = await githubSnapshot('me/repo', 'fix/new', new AbortController().signal);
  assert.deepEqual([...snapshot.entries.keys()], ['src/app.js']);
  assert.equal(snapshot.label, 'me/repo @ ' + hash);
  assert.equal(urls.length, 2);
  assert.equal((await readSource(snapshot, 'src/app.js')).content, 'test');
  assert.deepEqual(urls, ['/commits?per_page=1&sha=fix%2Fnew', '/git/trees/' + tree + '?recursive=1',
    '/git/blobs/' + blob].map(path => 'https://api.github.com/repos/me/repo' + path));
});

test('GitHub rate limits and truncated trees fail closed', async t => {
  const signal = new AbortController().signal;
  const sha = 'f'.repeat(40);
  const responses = [new Response(null, { status: 403 }), Response.json([{ sha, commit: { tree: { sha } } }]),
    Response.json({ truncated: true, tree: [] })];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  await assert.rejects(githubSnapshot('me/repo', '', signal), /limited/);
  await assert.rejects(githubSnapshot('me/repo', '', signal), /incomplete/);
});

test('redaction preserves source structure while removing literal assignments and Basic credentials', async () => {
  const code = [
    'const API_KEY = "fake value";', 'const token = await fetchToken();',
    'const secret = process.env.SECRET;', 'type Auth = { token: string; };',
    'headers = { "Authorization": "Basic ZHVtbXk6ZmFrZQ==" };'
  ].join('\n');
  const { content } = await read(code);
  assert.equal(content, code.replace('fake value', '[REDACTED]').replace('ZHVtbXk6ZmFrZQ==', '[REDACTED]'));
});

test('a pasted key in the branch field never leaves the panel', async t => {
  const request = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request'); });
  await assert.rejects(githubSnapshot('me/repo', 'ghp_' + 'S'.repeat(40), new AbortController().signal), /credentials/);
  assert.equal(request.mock.callCount(), 0);
});
