import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_FRAMEWORKS,
  detectPromptIntent,
  recommendFramework,
  generateOfflineOptimization
} from '../shared/frameworks.js';
import { parseTemplateVariables, fillTemplate } from '../shared/templates.js';
import {
  sortLibraryEntries,
  snapshotVersion,
  appendVersion,
  applyBulkLabels,
  validateBackupPayload,
  mergeImportedLibrary,
  mergeImportedPresets,
  saveToLibrary,
  updateLibraryEntry,
  restoreLibraryVersion,
  bulkUpdateLibraryLabels,
  bulkPinLibrary,
  deleteLibraryEntry,
  restoreDeletedLibraryEntries,
  getLibrary,
  savePreset,
  deletePreset,
  getPresets,
  getTombstones,
  recordTombstonesBatch
} from '../shared/library.js';
import {
  buildTombstoneId,
  buildTombstonePayload,
  mergeTombstones,
  applyTombstones,
  buildUserProfilePayload,
  buildSavedPromptPayload,
  buildFrameworkPayload,
  buildPreferencesPayload,
  buildPromptVersionPayload,
  buildVariablePresetPayload,
  mergeFrameworks,
  mergePromptVersions,
  mergeVariablePresets
} from '../shared/firebase-schema.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import { createFirebaseSync } from '../shared/firebase-sync-core.js';

const SERVER_TS = { __serverTimestamp: true };

test('detectPromptIntent and recommendFramework identify intent, domain, and complexity', () => {
  const nda = detectPromptIntent('Review our mutual NDA for liability caps and confidentiality exclusions before signing.', DEFAULT_FRAMEWORKS);
  assert.equal(nda.intent, 'review');
  assert.equal(nda.signal, 'legal');
  assert.equal(nda.recommendedFramework, 'gc-review');
  assert.equal(nda.recommendedMode, 'reasoning');

  const dbg = recommendFramework('Debug why the checkout service throws a null pointer exception after failover', DEFAULT_FRAMEWORKS);
  assert.equal(dbg.intent, 'debug');
  assert.equal(dbg.frameworkId, 'chain-of-thought');
  assert.equal(dbg.modeId, 'coding');

  // Auto mode resolves to concrete mode instructions in offline optimization
  const autoDebug = generateOfflineOptimization(
    'Debug why the TypeScript API returns a 500 stack trace after failover.',
    'smart-expand',
    DEFAULT_FRAMEWORKS,
    { modeId: 'auto' }
  );
  assert.match(autoDebug, /Preserve identifiers, file paths, interfaces|check for regressions/i);

  const plain = generateOfflineOptimization('Review our mutual NDA for liability caps.', 'gc-review', DEFAULT_FRAMEWORKS);
  const deep = generateOfflineOptimization('Review our mutual NDA for liability caps.', 'gc-review', DEFAULT_FRAMEWORKS, { deepen: true });
  assert.ok(deep.length > plain.length);
  assert.match(deep, /defined terms|governing law/i);

  // Target AI model profile note integrates cleanly with offline optimization
  const claudeProfile = TARGET_PROFILES.find(p => p.id === 'claude');
  assert.ok(claudeProfile && claudeProfile.offlineNote);
  const forClaude = generateOfflineOptimization('Review our mutual NDA for liability caps.', 'smart-expand', DEFAULT_FRAMEWORKS, {
    deepen: true,
    targetNote: claudeProfile.offlineNote
  });
  assert.match(forClaude, /Target model note/i);
  assert.ok(forClaude.includes(claudeProfile.offlineNote));

  // Passing targetId / targetProfile applies deeper model-specific offline formatting
  const claudeStructured = generateOfflineOptimization('Review our mutual NDA for liability caps.', 'smart-expand', DEFAULT_FRAMEWORKS, {
    deepen: true,
    targetId: 'claude'
  });
  assert.match(claudeStructured, /<goal>[\s\S]+<\/goal>/);
  assert.match(claudeStructured, /<scope>[\s\S]+<\/scope>/);
  assert.match(claudeStructured, /<response>[\s\S]+<\/response>/);
  assert.match(claudeStructured, /XML-delimited sections/i);
  assert.ok(claudeStructured.includes(claudeProfile.offlineNote));

  const perplexityOut = generateOfflineOptimization('Research current cloud GPU pricing benchmarks.', 'smart-expand', DEFAULT_FRAMEWORKS, {
    targetId: 'perplexity'
  });
  assert.match(perplexityOut, /publication dates/i);

  const deepseekOut = generateOfflineOptimization('Compare PostgreSQL vs DynamoDB for multi-tenant SaaS.', 'chain-of-thought', DEFAULT_FRAMEWORKS, {
    targetId: 'deepseek'
  });
  assert.match(deepseekOut, /Verify the final answer against every stated constraint/i);

  // expert-brief remains a single plain-language paragraph even for Claude
  const expertClaude = generateOfflineOptimization('Review our mutual NDA for liability caps.', 'expert-brief', DEFAULT_FRAMEWORKS, {
    targetId: 'claude'
  });
  assert.doesNotMatch(expertClaude, /<goal>|<task>/);

  // concise never gets domain bloat or target XML even with deepen + targetId
  const concisePlain = generateOfflineOptimization('Summarize this release note.', 'concise', DEFAULT_FRAMEWORKS);
  const conciseDeep = generateOfflineOptimization('Summarize this release note.', 'concise', DEFAULT_FRAMEWORKS, { deepen: true, targetId: 'claude' });
  assert.equal(conciseDeep, concisePlain);
});

test('parseTemplateVariables and fillTemplate handle typed variables, defaults, and select options', () => {
  const tpl = 'Write for {{audience=leadership}} in a {{tone:select=Direct|Friendly|Formal}} tone ({{max:number=120}} words) due {{due:date}}.\n{{notes:textarea}}';
  const vars = parseTemplateVariables(tpl);
  assert.equal(vars.length, 5);
  assert.deepEqual(vars.map(v => [v.name, v.type, v.defaultValue]), [
    ['audience', 'text', 'leadership'],
    ['tone', 'select', 'Direct'],
    ['max', 'number', '120'],
    ['due', 'date', ''],
    ['notes', 'textarea', '']
  ]);
  assert.deepEqual(vars[1].options, ['Direct', 'Friendly', 'Formal']);

  const defaultsOnly = fillTemplate(tpl, {});
  assert.match(defaultsOnly, /Write for leadership in a Direct tone \(120 words\) due \{\{due:date\}\}/);
  assert.match(defaultsOnly, /\{\{notes:textarea\}\}/);

  const filled = fillTemplate(tpl, { tone: 'Formal', max: '80', due: '2026-12-31', notes: 'Focus on Q4.' });
  assert.match(filled, /Write for leadership in a Formal tone \(80 words\) due 2026-12-31/);
  assert.match(filled, /Focus on Q4\./);
});

test('library helpers sort pinned first, manage versions, bulk tags, and validate backup imports', () => {
  const list = [
    { id: 'a', title: 'Older', text: 'aaa', labels: ['work'], pinned: false, updatedAt: 100 },
    { id: 'b', title: 'Pinned Old', text: 'bbb', labels: ['legal'], pinned: true, updatedAt: 50 },
    { id: 'c', title: 'Newest', text: 'ccc', labels: ['work', 'core'], pinned: false, updatedAt: 300 }
  ];
  assert.deepEqual(sortLibraryEntries(list).map(e => e.id), ['b', 'c', 'a']);

  const snap1 = snapshotVersion(list[0], 'Initial');
  const v1 = appendVersion([], snap1, 2);
  const vDup = appendVersion(v1, { ...snap1 }, 2);
  assert.equal(vDup.length, 1);
  const v2 = appendVersion(v1, snapshotVersion({ ...list[0], text: 'aaa v2' }, 'Second'), 2);
  const v3 = appendVersion(v2, snapshotVersion({ ...list[0], text: 'aaa v3' }, 'Third'), 2);
  assert.equal(v3.length, 2);

  const bulk = applyBulkLabels(list, ['a', 'c'], { add: ['review'], remove: ['core'] });
  assert.equal(bulk.changed, 2);
  assert.deepEqual(bulk.entries.find(e => e.id === 'c').labels, ['work', 'review']);
  assert.deepEqual(bulk.entries.find(e => e.id === 'b').labels, ['legal']);

  const parsed = validateBackupPayload(JSON.stringify({
    library: [{ id: 'x', title: 'Imported', text: 'hello world', labels: ['imp'], pinned: true, updatedAt: 500 }],
    frameworks: [{ id: 'custom-1', name: 'Custom', systemPrompt: 'Do it' }],
    presets: { x: [{ id: 'p1', name: 'Default', values: {} }] }
  }));
  assert.equal(parsed.library.length, 1);
  assert.equal(parsed.frameworks.length, 1);
  assert.ok(parsed.presets.x);

  const merged = mergeImportedLibrary(list, parsed.library, 'merge');
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 0);
  assert.equal(merged.entries[0].id, 'x');

  const replaced = mergeImportedLibrary(list, parsed.library, 'replace');
  assert.equal(replaced.added, 1);
  assert.equal(replaced.entries.length, 1);

  assert.throws(() => validateBackupPayload('{}'), /No valid/i);
});

test('tombstones merge monotonically, protect final framework, and propagate deletions, versions, and presets in syncAll', async () => {
  const id = buildTombstoneId('prompt', 'lib_123');
  assert.match(id, /^prompt__lib_123$/);
  const payload = buildTombstonePayload('user_1', { entityType: 'prompt', entityId: 'lib_123', deletedAt: 500 }, { isNew: true, serverTime: SERVER_TS });
  assert.equal(payload.uid, 'user_1');
  assert.equal(payload.deletedAt, 500);

  const mergedTombs = mergeTombstones(
    [{ entityType: 'prompt', entityId: 'p1', deletedAt: 200 }],
    [{ entityType: 'prompt', entityId: 'p1', deletedAt: 350 }, { entityType: 'history', entityId: 'h1', deletedAt: 100 }]
  );
  assert.equal(mergedTombs.length, 2);
  assert.equal(mergedTombs[0].deletedAt, 350);

  const applied = applyTombstones({
    prompts: [{ id: 'p1', updatedAt: 300 }, { id: 'p2', updatedAt: 400 }],
    frameworks: [{ id: 'only', updatedAt: 10 }],
    history: [{ id: 'h1', timestamp: 90 }, { id: 'h2', timestamp: 150 }],
    presets: { p2: [{ id: 'pre_gone', name: 'Old', values: {}, updatedAt: 50 }, { id: 'pre_keep', name: 'Keep', values: {}, updatedAt: 500 }] },
    tombstones: [
      ...mergedTombs,
      { entityType: 'framework', entityId: 'only', deletedAt: 999 },
      { entityType: 'preset', entityId: 'pre_gone', deletedAt: 200 }
    ]
  });
  assert.deepEqual(applied.prompts.map(p => p.id), ['p2']);
  assert.deepEqual(applied.history.map(h => h.id), ['h2']);
  assert.deepEqual(applied.presets.p2.map(p => p.id), ['pre_keep']);
  assert.equal(applied.frameworks.length, 1, 'Never drops final framework');

  // Version & preset payload builders and merge helpers
  const verPayload = buildPromptVersionPayload('u1', 'keep_p', { id: 'ver_1', title: 'Old', text: 'v1 text', labels: ['a'], savedAt: 120, note: 'Edited' }, { serverTime: SERVER_TS });
  assert.equal(verPayload.promptId, 'keep_p');
  const prePayload = buildVariablePresetPayload('u1', 'keep_p', { id: 'pre_1', name: 'Exec', values: { audience: 'CTO' }, updatedAt: 300 }, { isNew: true, serverTime: SERVER_TS });
  assert.equal(prePayload.promptId, 'keep_p');
  assert.equal(JSON.parse(prePayload.valuesJson).audience, 'CTO');

  const mergedVers = mergePromptVersions(
    [{ id: 'keep_p', title: 'P', text: 'now', versions: [{ id: 'ver_local', title: 'L', text: 'local', labels: [], savedAt: 150, note: 'L' }] }],
    [{ id: 'ver_cloud', promptId: 'keep_p', title: 'C', text: 'cloud', labels: [], savedAt: 250, note: 'C' }]
  );
  assert.deepEqual(mergedVers[0].versions.map(v => v.id), ['ver_cloud', 'ver_local']);

  const mergedPresets = mergeVariablePresets(
    { keep_p: [{ id: 'pre_local', name: 'Local', values: { a: '1' }, updatedAt: 200 }] },
    [{ id: 'pre_cloud', promptId: 'keep_p', name: 'Cloud', valuesJson: JSON.stringify({ a: '2' }), clientUpdatedAt: 300 }]
  );
  assert.deepEqual(mergedPresets.keep_p.map(p => p.id), ['pre_cloud', 'pre_local']);

  // End-to-end syncAll tombstone + pinned + versions + presets propagation against mock store
  const store = new Map();
  const mockUser = { uid: 'u_tomb', email: 't@example.com', displayName: 'T', photoURL: '', emailVerified: true };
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
    doc: (_db, ...parts) => ({ path: parts.join('/'), id: parts.at(-1) }),
    collection: (_db, ...parts) => ({ path: parts.join('/') }),
    where: (field, op, val) => ({ type: 'where', field, op, val }),
    limit: n => ({ type: 'limit', n }),
    query: (col, ...constraints) => ({ col, constraints }),
    serverTimestamp: () => SERVER_TS,
    getDoc: async ref => ({ exists: () => store.has(ref.path), data: () => store.get(ref.path) }),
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

  store.set('users/u_tomb', buildUserProfilePayload(mockUser, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_tomb/prompts/gone_p', buildSavedPromptPayload('u_tomb', {
    title: 'Deleted on Device A', text: 'old', createdAt: 100, updatedAt: 200
  }, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_tomb/prompts/keep_p', buildSavedPromptPayload('u_tomb', {
    title: 'Pinned on Device B', text: 'keep {{audience}}', pinned: false, createdAt: 100, updatedAt: 200
  }, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_tomb/promptVersions/ver_cloud_1', buildPromptVersionPayload('u_tomb', 'keep_p', {
    id: 'ver_cloud_1', title: 'Cloud V1', text: 'cloud older text', labels: ['cloud'], savedAt: 150, note: 'Cloud'
  }, { serverTime: SERVER_TS }));
  store.set('users/u_tomb/presets/pre_gone', buildVariablePresetPayload('u_tomb', 'keep_p', {
    id: 'pre_gone', name: 'Deleted Preset', values: { audience: 'old' }, updatedAt: 100
  }, { isNew: true, serverTime: SERVER_TS }));

  const sync = createFirebaseSync(mockSdk);
  let savedLib = [];
  let savedTombs = [];
  let savedPresets = {};
  const report = await sync.syncAll({
    user: mockUser,
    direction: 'both',
    localState: {
      settings: { theme: 'dark' },
      library: [{
        id: 'keep_p',
        title: 'Pinned on Device B',
        text: 'keep {{audience}}',
        pinned: true,
        versions: [{ id: 'ver_local_1', title: 'Local V1', text: 'local older text', labels: [], savedAt: 180, note: 'Edited' }],
        createdAt: 100,
        updatedAt: 200
      }],
      frameworks: [{ id: 'smart-expand', name: 'Smart', systemPrompt: 'x' }],
      history: [],
      presets: {
        keep_p: [{ id: 'pre_local_1', name: 'Execs', values: { audience: 'Executives' }, updatedAt: 300 }]
      },
      tombstones: [
        { id: 'prompt__gone_p', entityType: 'prompt', entityId: 'gone_p', deletedAt: 500 },
        { id: 'preset__pre_gone', entityType: 'preset', entityId: 'pre_gone', deletedAt: 500 }
      ]
    },
    writeLocal: {
      saveSettings: async () => {},
      saveLibrary: async items => { savedLib = items; },
      saveFrameworks: async () => {},
      saveHistory: async () => {},
      saveTombstones: async items => { savedTombs = items; },
      savePresets: async map => { savedPresets = map; }
    }
  });

  assert.equal(report.counts.deletedRemote, 2);
  assert.equal(report.counts.pushedTombstones, 2);
  assert.equal(report.counts.versions, 2);
  assert.equal(report.counts.presets, 1);
  assert.equal(store.has('users/u_tomb/prompts/gone_p'), false);
  assert.equal(store.has('users/u_tomb/presets/pre_gone'), false);
  assert.equal(store.has('users/u_tomb/promptVersions/ver_local_1'), true);
  assert.equal(store.has('users/u_tomb/presets/pre_local_1'), true);
  assert.equal(store.get('users/u_tomb/prompts/keep_p').pinned, true);
  assert.deepEqual(savedLib.map(p => p.id), ['keep_p']);
  assert.equal(savedLib[0].versions.length, 2);
  assert.deepEqual(savedPresets.keep_p.map(p => p.id), ['pre_local_1']);
  assert.equal(savedTombs.length, 2);
});

test('extension library storage captures version snapshots, supports undo delete, bulk actions, and presets', async () => {
  const mem = {};
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => (typeof key === 'string' ? { [key]: mem[key] } : { ...mem }),
        set: async patch => { Object.assign(mem, patch); }
      }
    }
  };

  const saved = await saveToLibrary({ title: 'Release brief', text: 'Write notes for {{audience=team}}', labels: ['release'] });
  const updated = await updateLibraryEntry(saved.id, { text: 'Write concise notes for {{audience=execs}}', labels: ['release', 'v2'] });
  assert.equal(updated.versions.length, 1);
  assert.equal(updated.versions[0].text, 'Write notes for {{audience=team}}');

  const rolled = await restoreLibraryVersion(saved.id, updated.versions[0].id);
  assert.equal(rolled.text, 'Write notes for {{audience=team}}');
  assert.equal(rolled.versions.length, 2);

  await bulkPinLibrary([saved.id], true);
  await bulkUpdateLibraryLabels([saved.id], { add: ['core'], remove: ['release'] });
  let current = await getLibrary();
  assert.equal(current[0].pinned, true);
  assert.deepEqual(current[0].labels, ['core']);

  const preset = await savePreset(saved.id, 'Board', { audience: 'Board members' });
  assert.equal((await getPresets())[saved.id].length, 1);
  await deletePreset(saved.id, preset.id);
  assert.equal((await getPresets())[saved.id], undefined);
  assert.ok((await getTombstones()).some(t => t.entityType === 'preset' && t.entityId === preset.id));

  // Delete + Undo restore clears the prompt tombstone
  const snapshot = { ...current[0] };
  assert.equal(await deleteLibraryEntry(saved.id), true);
  assert.equal((await getLibrary()).length, 0);
  assert.ok((await getTombstones()).some(t => t.entityType === 'prompt' && t.entityId === saved.id));

  await restoreDeletedLibraryEntries([snapshot]);
  assert.equal((await getLibrary()).length, 1);
  assert.equal((await getTombstones()).some(t => t.entityType === 'prompt' && t.entityId === saved.id), false);

  // Batch tombstone recording writes all IDs cleanly in one storage call
  const batched = await recordTombstonesBatch('history', ['h_1', 'h_2', 'h_1']);
  assert.equal(batched.filter(t => t.entityType === 'history').length, 2);
});

test('backup normalization, preset merging, framework timestamp merge, and syncAll preference/tombstone hardening', async () => {
  // Legacy { entries } and bare array backups parse cleanly and clamp bad fields
  const legacyParsed = validateBackupPayload(JSON.stringify({
    entries: [{ id: 'leg_1', text: 'Legacy prompt body', versions: [{ id: 'v1', text: 'old', title: 'Old', savedAt: 100 }, { bad: true }] }],
    frameworks: [{ id: 'bad-fw', name: 'Missing prompts' }, { id: 'good-fw', name: 'Good', template: '{{prompt}}' }],
    presets: { leg_1: [{ id: 'p_imp', name: 'Imported', values: { x: 42 }, updatedAt: 300 }] }
  }));
  assert.equal(legacyParsed.library.length, 1);
  assert.equal(legacyParsed.library[0].versions.length, 1);
  assert.equal(legacyParsed.frameworks.length, 1);
  assert.equal(legacyParsed.frameworks[0].id, 'good-fw');
  assert.equal(legacyParsed.presets.leg_1[0].values.x, '42');

  const arrayParsed = validateBackupPayload(JSON.stringify([{ id: 'arr_1', text: 'Bare array prompt' }]));
  assert.equal(arrayParsed.library.length, 1);

  // mergeImportedPresets preserves existing presets on the same promptId
  const mergedPresets = mergeImportedPresets(
    { leg_1: [{ id: 'p_existing', name: 'Existing', values: { a: '1' }, updatedAt: 200 }] },
    legacyParsed.presets,
    'merge'
  );
  assert.equal(mergedPresets.leg_1.length, 2);

  // mergeFrameworks keeps newer local edits over older cloud docs
  const mergedFw = mergeFrameworks(
    [{ id: 'smart-expand', name: 'Local Newer', systemPrompt: 'local', updatedAt: 500 }],
    [{ id: 'smart-expand', name: 'Cloud Older', systemPrompt: 'cloud', updatedAt: 200 }]
  );
  assert.equal(mergedFw[0].name, 'Local Newer');

  // syncAll honors preferLocalSettings, deletes tombstoned frameworks + orphaned versions, and prunes stale tombstones
  const store = new Map();
  let writeCalls = 0;
  const mockUser = { uid: 'u_hard', email: 'h@example.com', displayName: 'H', photoURL: '', emailVerified: true };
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
    doc: (_db, ...parts) => ({ path: parts.join('/'), id: parts.at(-1) }),
    collection: (_db, ...parts) => ({ path: parts.join('/') }),
    where: (field, op, val) => ({ type: 'where', field, op, val }),
    limit: n => ({ type: 'limit', n }),
    query: (col, ...constraints) => ({ col, constraints }),
    serverTimestamp: () => SERVER_TS,
    getDoc: async ref => ({ exists: () => store.has(ref.path), data: () => store.get(ref.path) }),
    setDoc: async (ref, data) => { writeCalls++; store.set(ref.path, { ...data }); },
    updateDoc: async (ref, patch) => { writeCalls++; store.set(ref.path, { ...(store.get(ref.path) || {}), ...patch }); },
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

  store.set('users/u_hard', buildUserProfilePayload(mockUser, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_hard/preferences/portable', buildPreferencesPayload('u_hard', { theme: 'light' }, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_hard/frameworks/fw_keep', buildFrameworkPayload('u_hard', { id: 'fw_keep', name: 'Keep', systemPrompt: 'a', updatedAt: 100 }, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_hard/frameworks/fw_del', buildFrameworkPayload('u_hard', { id: 'fw_del', name: 'Del', systemPrompt: 'b', updatedAt: 100 }, { isNew: true, serverTime: SERVER_TS }));
  store.set('users/u_hard/promptVersions/ver_orphan', buildPromptVersionPayload('u_hard', 'dead_p', { id: 'ver_orphan', title: 'Orphan', text: 'old', savedAt: 100 }, { serverTime: SERVER_TS }));
  store.set('users/u_hard/tombstones/prompt__revived_p', buildTombstonePayload('u_hard', { entityType: 'prompt', entityId: 'revived_p', deletedAt: 200 }, { isNew: true, serverTime: SERVER_TS }));

  const sync = createFirebaseSync(mockSdk);
  let savedSettings = null;
  let savedTombs = [];
  await sync.syncAll({
    user: mockUser,
    direction: 'both',
    localState: {
      settings: { theme: 'midnight' },
      preferLocalSettings: true,
      library: [{ id: 'revived_p', title: 'Revived', text: 'back alive', createdAt: 100, updatedAt: 500 }],
      frameworks: [{ id: 'fw_keep', name: 'Keep', systemPrompt: 'a', updatedAt: 100 }],
      history: [],
      presets: {},
      tombstones: [
        { id: 'framework__fw_del', entityType: 'framework', entityId: 'fw_del', deletedAt: 400 },
        { id: 'prompt__dead_p', entityType: 'prompt', entityId: 'dead_p', deletedAt: 400 }
      ]
    },
    writeLocal: {
      saveSettings: async s => { savedSettings = s; },
      saveLibrary: async () => {},
      saveFrameworks: async () => {},
      saveHistory: async () => {},
      saveTombstones: async t => { savedTombs = t; },
      savePresets: async () => {}
    }
  });

  assert.equal(savedSettings, null, 'Local settings are not clobbered by older cloud preferences when preferLocalSettings is true');
  assert.equal(store.get('users/u_hard/preferences/portable').theme, 'midnight');
  assert.equal(store.has('users/u_hard/frameworks/fw_del'), false, 'Tombstoned framework deleted remotely');
  assert.equal(store.has('users/u_hard/promptVersions/ver_orphan'), false, 'Orphaned prompt version deleted remotely');
  assert.equal(store.has('users/u_hard/tombstones/prompt__revived_p'), false, 'Stale cloud tombstone pruned after restore');
  assert.equal(savedTombs.some(t => t.entityId === 'revived_p'), false);

  // Second no-op sync should perform zero Firestore writes
  const callsBefore = writeCalls;
  await sync.syncAll({
    user: mockUser,
    direction: 'both',
    localState: {
      settings: { theme: 'midnight' },
      library: [{ id: 'revived_p', title: 'Revived', text: 'back alive', createdAt: 100, updatedAt: 500 }],
      frameworks: [{ id: 'fw_keep', name: 'Keep', systemPrompt: 'a', updatedAt: 100 }],
      history: [],
      presets: {},
      tombstones: savedTombs
    },
    writeLocal: {
      saveSettings: async () => {},
      saveLibrary: async () => {},
      saveFrameworks: async () => {},
      saveHistory: async () => {},
      saveTombstones: async () => {},
      savePresets: async () => {}
    }
  });
  assert.equal(writeCalls - callsBefore, 0, 'No-op bidirectional sync should perform zero Firestore writes');
});



test('a full backup merge preserves saved prompts and accepts updates after overflow', () => {
  const before = Array.from({length: 499}, (_, i) => ({id: String(i), updatedAt: 1}));
  const merged = mergeImportedLibrary(before, [
    {id: 'last', updatedAt: 2},
    {id: 'overflow', updatedAt: 3, pinned: true},
    {id: '0', updatedAt: 4, text: 'edited'}
  ]);
  assert.equal(merged.entries.length, 500);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.deepEqual([...merged.skipped], ['overflow']);
  assert.equal(merged.entries.find(p => p.id === '0').text, 'edited');
  assert.deepEqual(new Set(merged.entries.map(p => p.id)), new Set([...before.map(p => p.id), 'last']));
});
