import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_LIMITS,
  sanitizeDocId,
  buildUserProfilePayload,
  buildPreferencesPayload,
  extractPortablePatch,
  buildSavedPromptPayload,
  buildFrameworkPayload,
  buildHistoryPayload,
  mergeSavedPrompts,
  mergeFrameworks,
  mergeHistory
} from '../shared/firebase-schema.js';
import { OperationType, handleFirestoreError, formatFirebaseUserError, getFirebaseAuthHelp } from '../shared/firebase-errors.js';
import { createFirebaseSync } from '../shared/firebase-sync.js';

const SERVER_TS = { __serverTimestamp: true };

test('sanitizeDocId enforces Firebase ID pattern and max length', () => {
  assert.equal(sanitizeDocId('valid_id-123'), 'valid_id-123');
  assert.equal(sanitizeDocId('bad id with $pecial! chars'), 'bad_id_with_pecial_chars');
  assert.ok(SCHEMA_LIMITS.ID_PATTERN.test(sanitizeDocId('   !!!   ', 'fallback')));
  assert.equal(sanitizeDocId('a'.repeat(200)).length, 128);
});

test('buildPreferencesPayload strictly excludes API keys and clamps values', () => {
  const payload = buildPreferencesPayload('user_123', {
    uiMode: 'advanced',
    theme: 'light',
    modeId: 'general',
    optimizationIntensity: 'aggressive',
    outputLanguage: 'French',
    preferredFramework: 'gc-review',
    variantCount: 3,
    maxHistoryItems: 999,
    openaiApiKey: 'sk-proj-secret-never-sync',
    geminiApiKey: 'AIzaSySecretKey',
    anthropicApiKey: 'sk-ant-secret',
    openrouterApiKey: 'sk-or-secret',
    freellmapiApiKey: 'gw-secret',
    favoriteActions: ['shorten', 'invalid-action', 'expand']
  }, { isNew: true, serverTime: SERVER_TS });

  assert.equal(payload.uid, 'user_123');
  assert.equal(payload.maxHistoryItems, 100);
  assert.deepEqual(payload.favoriteActions, ['shorten', 'expand']);
  for (const secretKey of ['openaiApiKey', 'geminiApiKey', 'anthropicApiKey', 'openrouterApiKey', 'freellmapiApiKey']) {
    assert.equal(Object.hasOwn(payload, secretKey), false, `Must not include ${secretKey}`);
  }
  const patch = extractPortablePatch(payload);
  assert.equal(patch.uiMode, 'advanced');
  assert.equal(Object.hasOwn(patch, 'updatedAt'), false);
});

test('buildSavedPromptPayload clamps title, text, and labels to blueprint limits', () => {
  const payload = buildSavedPromptPayload('user_1', {
    title: 'T'.repeat(200),
    text: 'P'.repeat(25000),
    original: 'O'.repeat(25000),
    labels: Array.from({ length: 15 }, (_, i) => `label_${i}_${'x'.repeat(40)}`),
    framework: 'smart-expand',
    engine: 'offline',
    createdAt: 1000,
    updatedAt: 2000
  }, { isNew: true, serverTime: SERVER_TS });

  assert.equal(payload.title.length, SCHEMA_LIMITS.PROMPT_TITLE_MAX);
  assert.equal(payload.text.length, SCHEMA_LIMITS.PROMPT_TEXT_MAX);
  assert.equal(payload.original.length, SCHEMA_LIMITS.PROMPT_TEXT_MAX);
  assert.equal(payload.labels.length, SCHEMA_LIMITS.PROMPT_LABELS_MAX);
  assert.ok(payload.labels.every(l => l.length <= SCHEMA_LIMITS.PROMPT_LABEL_MAX));
  assert.throws(() => buildSavedPromptPayload('user_1', { text: '   ' }), /cannot be empty/i);
});

test('buildFrameworkPayload validates required fields and caps lengths', () => {
  assert.throws(() => buildFrameworkPayload('user_1', { name: '', systemPrompt: 'x' }), /name/i);
  assert.throws(() => buildFrameworkPayload('user_1', { name: 'Custom', systemPrompt: '', template: '' }), /requires/i);
  const fw = buildFrameworkPayload('user_1', {
    name: 'N'.repeat(120),
    tagline: 'G'.repeat(300),
    icon: 'wand',
    systemPrompt: 'S'.repeat(9000),
    template: ''
  }, { isNew: true, serverTime: SERVER_TS });
  assert.equal(fw.name.length, SCHEMA_LIMITS.FRAMEWORK_NAME_MAX);
  assert.equal(fw.tagline.length, SCHEMA_LIMITS.FRAMEWORK_TAGLINE_MAX);
  assert.equal(fw.systemPrompt.length, SCHEMA_LIMITS.FRAMEWORK_BODY_MAX);
});

test('buildHistoryPayload scrubs secrets and PII before cloud sync', () => {
  const payload = buildHistoryPayload('user_1', {
    original: 'Email me at alice@example.com with key sk-proj-1234567890abcdefghijklmnop',
    optimized: 'Please contact [redacted] about the task.',
    engine: 'offline',
    framework: 'rtf',
    degraded: false,
    timestamp: 1700000000000
  }, { serverTime: SERVER_TS });

  assert.doesNotMatch(payload.original, /alice@example\.com/);
  assert.doesNotMatch(payload.original, /sk-proj-1234567890/);
});

test('merge helpers resolve conflicts by newest timestamp without dropping local items', () => {
  const mergedPrompts = mergeSavedPrompts(
    [{ id: 'p1', title: 'Local Old', text: 'v1', updatedAt: 100 }, { id: 'p2', title: 'Local Only', text: 'local', updatedAt: 300 }],
    [{ id: 'p1', title: 'Cloud New', text: 'v2', clientUpdatedAt: 200 }, { id: 'p3', title: 'Cloud Only', text: 'cloud', clientUpdatedAt: 150 }]
  );
  assert.deepEqual(mergedPrompts.map(p => [p.id, p.title]), [
    ['p2', 'Local Only'],
    ['p1', 'Cloud New'],
    ['p3', 'Cloud Only']
  ]);

  const mergedFw = mergeFrameworks(
    [{ id: 'smart-expand', name: 'Smart Expand', icon: 'wand', systemPrompt: 'a', template: 'b', isDefault: true }],
    [{ id: 'custom-1', name: 'Legal Audit', icon: 'shield', systemPrompt: 'audit', template: '', isDefault: false }]
  );
  assert.equal(mergedFw.length, 2);
  assert.equal(mergedFw[1].id, 'custom-1');

  const mergedHist = mergeHistory(
    [{ id: 'h1', original: 'a', optimized: 'A', timestamp: 100 }],
    [{ id: 'h2', original: 'b', optimized: 'B', clientTimestamp: 200 }],
    10
  );
  assert.deepEqual(mergedHist.map(h => h.id), ['h2', 'h1']);
});

test('handleFirestoreError emits canonical FirestoreErrorInfo JSON and formatFirebaseUserError formats quota links', () => {
  const fakeAuth = {
    currentUser: {
      uid: 'uid_42',
      email: 'dev@example.com',
      emailVerified: true,
      isAnonymous: false,
      tenantId: null,
      providerData: [{ providerId: 'google.com', email: 'dev@example.com' }]
    }
  };
  assert.throws(
    () => handleFirestoreError(new Error('Missing or insufficient permissions.'), OperationType.LIST, 'users/uid_42/prompts', fakeAuth),
    err => {
      const parsed = JSON.parse(err.message);
      assert.equal(parsed.operationType, 'list');
      assert.equal(parsed.path, 'users/uid_42/prompts');
      assert.equal(parsed.authInfo.userId, 'uid_42');
      assert.equal(parsed.authInfo.emailVerified, true);
      assert.equal(parsed.authInfo.providerInfo[0].providerId, 'google.com');
      return true;
    }
  );

  const quotaMsg = formatFirebaseUserError(
    new Error("Quota exceeded for quota metric 'Free daily read units per project (free tier database)'"),
    { projectId: 'hjhkh-00b2cd', firestoreDatabaseId: 'db-123' }
  );
  assert.match(quotaMsg, /https:\/\/console\.firebase\.google\.com\/project\/hjhkh-00b2cd\/firestore\/databases\/db-123\/data\?openUpgradeDialog=true/);
});

test('createFirebaseSync performs full bidirectional sync against mock Firestore store', async () => {
  const store = new Map();
  const keyOf = parts => parts.join('/');
  const mockUser = { uid: 'user_sync', email: 'sync@example.com', displayName: 'Sync Tester', photoURL: '', emailVerified: true };

  const mockSdk = {
    db: {},
    auth: { currentUser: mockUser },
    firebaseConfig: { projectId: 'hjhkh-00b2cd', firestoreDatabaseId: 'test-db' },
    signInWithGoogle: async () => ({ user: mockUser }),
    logOut: async () => {},
    subscribeAuth: () => () => {},
    onConnectionStateChange: () => () => {},
    getConnectionState: () => 'connected',
    testConnection: async () => true,
    doc: (_db, ...parts) => ({ path: keyOf(parts), id: parts.at(-1) }),
    collection: (_db, ...parts) => ({ path: keyOf(parts) }),
    where: (field, op, val) => ({ type: 'where', field, op, val }),
    limit: n => ({ type: 'limit', n }),
    query: (col, ...constraints) => ({ col, constraints }),
    serverTimestamp: () => SERVER_TS,
    getDoc: async ref => ({
      exists: () => store.has(ref.path),
      data: () => store.get(ref.path)
    }),
    setDoc: async (ref, data) => { store.set(ref.path, { ...data }); },
    updateDoc: async (ref, patch) => { store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch }); },
    deleteDoc: async ref => { store.delete(ref.path); },
    getDocs: async q => {
      const prefix = q.col.path + '/';
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes('/')) continue;
        docs.push({ id: rest, data: () => v });
      }
      return { docs };
    }
  };

  // Seed one cloud-only prompt after profile exists
  store.set('users/user_sync', buildUserProfilePayload(mockUser, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/user_sync/prompts/cloud_p1', buildSavedPromptPayload('user_sync', {
    title: 'From Cloud', text: 'Cloud prompt body', labels: ['cloud'], createdAt: 500, updatedAt: 600
  }, { isNew: true, serverTime: SERVER_TS }));

  const sync = createFirebaseSync(mockSdk);
  let savedLibrary = [];
  const report = await sync.syncAll({
    user: mockUser,
    direction: 'both',
    localState: {
      settings: { theme: 'dark', uiMode: 'simple', openaiApiKey: 'sk-never-upload' },
      library: [{ id: 'local_p1', title: 'From Local', text: 'Local prompt body', labels: ['local'], createdAt: 700, updatedAt: 700 }],
      frameworks: [{ id: 'custom-fw', name: 'My Persona', tagline: 'Test', icon: 'wand', systemPrompt: 'Do X', template: '' }],
      history: [{ id: 'hist_1', original: 'raw', optimized: 'clean', engine: 'offline', framework: 'rtf', degraded: false, timestamp: 800 }]
    },
    writeLocal: {
      saveSettings: async () => {},
      saveLibrary: async items => { savedLibrary = items; },
      saveFrameworks: async () => {},
      saveHistory: async () => {}
    }
  });

  assert.equal(report.counts.prompts, 2);
  assert.equal(report.counts.pushedPrompts, 1);
  assert.equal(report.counts.pushedFrameworks, 1);
  assert.equal(report.counts.pushedHistory, 1);
  assert.equal(savedLibrary.length, 2);
  assert.ok(store.has('users/user_sync/prompts/local_p1'));
  assert.ok(store.has('users/user_sync/preferences/portable'));
  assert.equal(Object.hasOwn(store.get('users/user_sync/preferences/portable'), 'openaiApiKey'), false);
});

test('sync rejects stale, unverified or missing accounts before reading a profile', async () => {
  const auth = { currentUser: { uid: 'active', emailVerified: false } };
  const sync = createFirebaseSync({ db: {}, auth });
  await assert.rejects(sync.ensureUserProfile(), /email-not-verified/);
  assert.match(formatFirebaseUserError(new Error('auth/email-not-verified')), /Verify your email/);
  auth.currentUser.emailVerified = true;
  await assert.rejects(sync.ensureUserProfile({ uid: 'stale', emailVerified: true }), /Account changed/);
  auth.currentUser = null;
  await assert.rejects(sync.ensureUserProfile({ uid: 'active', emailVerified: true }), /Sign in/);
});

test('cloud reads cannot overwrite local data after an account change or capacity overflow', async () => {
  const user = { uid: 'active', emailVerified: true };
  const auth = { currentUser: user };
  let writes = 0;
  const sync = createFirebaseSync({
    db: {}, auth, doc: (_, ...parts) => parts.join('/'),
    getDoc: async path => ({ exists: () => path === 'users/active', data: () => ({email: '', displayName: '', photoURL: ''}) }),
    collection: (_, uidPath, uid, name) => name,
    query: col => col, limit() {}, where() {},
    getDocs: async col => ({ docs: col === 'prompts'
      ? [{ id: 'remote', data: () => ({ pinned: true, text: 'new' }) }] : [] })
  });
  const library = Array.from({ length: 500 }, (_, n) => ({ id: 'local' + n, text: 'saved' }));
  const args = { direction: 'pull', localState: { library }, writeLocal: {
    saveTombstones() { writes++; }, saveLibrary() { writes++; }
  } };
  await assert.rejects(sync.syncAll(args), /500-prompt limit/);
  assert.equal(writes, 0);
  args.localState.tombstones = [{ entityType: 'prompt', entityId: 'local0', deletedAt: 10 }];
  const report = await sync.syncAll(args);
  assert.equal(report.counts.prompts, 500);
  assert.equal(report.merged.library[0].id, 'remote');
  writes = 0;
  args.writeLocal.saveTombstones = () => { auth.currentUser = null; };
  await assert.rejects(sync.syncAll(args), /Sign in/);
  assert.equal(writes, 0);
});

test('preferredTarget syncs through buildPreferencesPayload and extractPortablePatch and rejects unknown IDs', () => {
  const valid = buildPreferencesPayload('user_t', { preferredTarget: 'claude' }, { isNew: true, serverTime: SERVER_TS });
  assert.equal(valid.preferredTarget, 'claude');
  assert.equal(extractPortablePatch(valid).preferredTarget, 'claude');

  const invalid = buildPreferencesPayload('user_t', { preferredTarget: 'nonexistent-model' }, { isNew: false, serverTime: SERVER_TS });
  assert.equal(invalid.preferredTarget, '');
});

test('createFirebaseSync batches syncAll mutations atomically via writeBatch and chunks over 450 ops', async () => {
  const store = new Map();
  const keyOf = parts => parts.join('/');
  const mockUser = { uid: 'user_batch', email: 'batch@example.com', displayName: 'Batch Tester', photoURL: '', emailVerified: true };
  let commitCalls = 0;
  let singleWriteCalls = 0;
  const batchSizes = [];

  const mockSdk = {
    db: {},
    auth: { currentUser: mockUser },
    firebaseConfig: { projectId: 'prompt-e0dc6', firestoreDatabaseId: 'test-db' },
    doc: (_db, ...parts) => ({ path: keyOf(parts), id: parts.at(-1) }),
    collection: (_db, ...parts) => ({ path: keyOf(parts) }),
    where: (field, op, val) => ({ type: 'where', field, op, val }),
    limit: n => ({ type: 'limit', n }),
    query: (col, ...constraints) => ({ col, constraints }),
    serverTimestamp: () => SERVER_TS,
    getDoc: async ref => ({ exists: () => store.has(ref.path), data: () => store.get(ref.path) }),
    setDoc: async (ref, data) => { singleWriteCalls++; store.set(ref.path, { ...data }); },
    updateDoc: async (ref, patch) => { singleWriteCalls++; store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch }); },
    deleteDoc: async ref => { singleWriteCalls++; store.delete(ref.path); },
    writeBatch: () => {
      const queued = [];
      return {
        set(ref, data) { queued.push(['set', ref, data]); },
        update(ref, patch) { queued.push(['update', ref, patch]); },
        delete(ref) { queued.push(['delete', ref]); },
        async commit() {
          commitCalls++;
          batchSizes.push(queued.length);
          for (const [kind, ref, payload] of queued) {
            if (kind === 'set') store.set(ref.path, { ...payload });
            else if (kind === 'update') store.set(ref.path, { ...(store.get(ref.path) || {}), ...payload });
            else if (kind === 'delete') store.delete(ref.path);
          }
        }
      };
    },
    getDocs: async q => {
      const prefix = q.col.path + '/';
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes('/')) continue;
        docs.push({ id: rest, data: () => v });
      }
      return { docs };
    }
  };

  store.set('users/user_batch', buildUserProfilePayload(mockUser, { isNew: true, serverTime: SERVER_TS }));

  const sync = createFirebaseSync(mockSdk);
  const report = await sync.syncAll({
    user: mockUser,
    direction: 'both',
    localState: {
      settings: { theme: 'dark', preferredTarget: 'claude' },
      library: [
        { id: 'bp1', title: 'P1', text: 'Body 1', labels: ['a'], createdAt: 100, updatedAt: 100 },
        { id: 'bp2', title: 'P2', text: 'Body 2', labels: ['b'], createdAt: 200, updatedAt: 200 }
      ],
      frameworks: [{ id: 'bfw1', name: 'Batch FW', tagline: 'T', icon: 'wand', systemPrompt: 'Sys', template: '' }],
      history: [{ id: 'bh1', original: 'a', optimized: 'A', engine: 'offline', framework: 'rtf', degraded: false, timestamp: 300 }]
    },
    writeLocal: {}
  });

  assert.equal(commitCalls, 1, 'Small multi-entity sync should commit in 1 atomic batch');
  assert.equal(singleWriteCalls, 0, 'Batched sync should not issue individual doc writes after profile check');
  assert.equal(batchSizes[0], 5, '1 prefs + 2 prompts + 1 framework + 1 history = 5 ops');
  assert.equal(store.get('users/user_batch/preferences/portable').preferredTarget, 'claude');
  assert.equal(report.counts.pushedPrompts, 2);

  // Verify automatic chunking when queued operations exceed 450
  commitCalls = 0;
  batchSizes.length = 0;
  const bigLibrary = Array.from({ length: 200 }, (_, i) => ({
    id: `big_p_${i}`,
    title: `Prompt ${i}`,
    text: `Body ${i}`,
    labels: [],
    createdAt: 1000 + i,
    updatedAt: 1000 + i,
    versions: [{ id: `big_v_${i}`, title: `V${i}`, text: `Body ${i}`, labels: [], savedAt: 900 + i }]
  }));
  const bigHistory = Array.from({ length: 100 }, (_, i) => ({
    id: `big_h_${i}`, original: `o${i}`, optimized: `opt${i}`, engine: 'offline', framework: 'rtf', degraded: false, timestamp: 2000 + i
  }));
  const bigTombstones = Array.from({ length: 50 }, (_, i) => ({
    id: `prompt__dead_${i}`, entityType: 'prompt', entityId: `dead_${i}`, deletedAt: 500 + i
  }));

  await sync.syncAll({
    user: mockUser,
    direction: 'push',
    localState: {
      settings: { theme: 'dark', preferredTarget: 'perplexity', maxHistoryItems: 100 },
      library: bigLibrary,
      frameworks: [{ id: 'bfw1', name: 'Batch FW', tagline: 'T', icon: 'wand', systemPrompt: 'Sys', template: '' }],
      history: bigHistory,
      tombstones: bigTombstones
    },
    writeLocal: {}
  });

  // 50 tombstones + 1 prefs + 200 prompts + 150 versions (capped at SYNC_VERSIONS_LIMIT) + 1 fw + 100 history = 502 ops -> 2 chunks (450 + 52)
  assert.equal(commitCalls, 2);
  assert.deepEqual(batchSizes, [450, 52]);
});

test('formatFirebaseUserError and getFirebaseAuthHelp surface exact domain, provider, iframe, and extension guidance', () => {
  const unauthErr = Object.assign(new Error('Firebase: Error (auth/unauthorized-domain).'), { code: 'auth/unauthorized-domain' });
  const unauthMsg = formatFirebaseUserError(unauthErr, { projectId: 'prompt-e0dc6', hostname: 'my-app.run.app' });
  assert.match(unauthMsg, /my-app\.run\.app/);
  assert.match(unauthMsg, /Authorized domains/);

  const unauthHelp = getFirebaseAuthHelp(unauthErr, { projectId: 'prompt-e0dc6' });
  assert.deepEqual(unauthHelp, {
    kind: 'firebase-console',
    label: 'Authorize domain',
    href: 'https://console.firebase.google.com/project/prompt-e0dc6/authentication/settings'
  });

  const disabledErr = { code: 'auth/operation-not-allowed', message: 'disabled' };
  assert.match(formatFirebaseUserError(disabledErr), /Sign-in method/);
  assert.equal(
    getFirebaseAuthHelp(disabledErr, { projectId: 'prompt-e0dc6' })?.href,
    'https://console.firebase.google.com/project/prompt-e0dc6/authentication/providers'
  );

  const popupErr = { code: 'auth/popup-blocked', message: 'blocked' };
  assert.match(formatFirebaseUserError(popupErr, { inIframe: true }), /new tab/);
  assert.deepEqual(
    getFirebaseAuthHelp(popupErr, { inIframe: true, currentUrl: 'https://ais-dev.example.run.app/' }),
    { kind: 'open-tab', label: 'Open in new tab', href: 'https://ais-dev.example.run.app/' }
  );
  // Reject non-HTTP URLs and non-iframe popup errors for open-tab links
  assert.equal(getFirebaseAuthHelp(popupErr, { inIframe: false, currentUrl: 'https://ais-dev.example.run.app/' }), null);
  assert.equal(getFirebaseAuthHelp(popupErr, { inIframe: true, currentUrl: 'javascript:alert(1)' }), null);

  const extErr = Object.assign(new Error('auth/extension-popup-unsupported'), { code: 'auth/extension-popup-unsupported' });
  assert.match(formatFirebaseUserError(extErr), /Chrome extension pages/);
});
