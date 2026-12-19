import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateChain,
  sanitizeOutputVar,
  extractChainInputVariables,
  resolveChainStepPrompt,
  runOfflineChainStep,
  getChains,
  saveChains,
  upsertChain,
  deleteChain,
  CHAINS_KEY,
  STARTER_CHAINS
} from '../shared/chains.js';
import { DEFAULT_FRAMEWORKS } from '../shared/frameworks.js';
import {
  buildChainPayload,
  mergeChains,
  applyTombstones
} from '../shared/firebase-schema.js';
import { createFirebaseSync } from '../shared/firebase-sync-core.js';

test('sanitizeOutputVar produces clean variable identifiers', () => {
  assert.equal(sanitizeOutputVar('Spec Doc!', 0), 'Spec_Doc');
  assert.equal(sanitizeOutputVar('123invalid', 1), 'step2_output');
  assert.equal(sanitizeOutputVar('', 2), 'step3_output');
});

test('validateChain normalizes valid chains and rejects empty/oversized inputs', () => {
  const valid = validateChain({
    title: '  Release Checklist  ',
    description: 'Draft release notes and QA checklist',
    labels: ['Release', 'QA'],
    steps: [
      { title: 'Draft notes', promptText: 'Summarize {{changes}}', outputVar: 'notes' },
      { title: 'QA checks', promptText: 'Check risks in {{notes}}', outputVar: 'qa_list' }
    ]
  });
  assert.equal(valid.title, 'Release Checklist');
  assert.equal(valid.steps.length, 2);
  assert.equal(valid.steps[0].outputVar, 'notes');
  assert.equal(valid.steps[1].outputVar, 'qa_list');

  assert.throws(() => validateChain({ title: '', steps: [{ promptText: 'x' }] }), /title is required/i);
  assert.throws(() => validateChain({ title: 'No steps', steps: [] }), /at least one step/i);
  assert.throws(() => validateChain({ title: 'Blank step', steps: [{ promptText: '   ' }] }), /requires prompt text/i);
});

test('extractChainInputVariables excludes prev_output and prior step outputVars', () => {
  const chain = STARTER_CHAINS[0];
  const vars = extractChainInputVariables(chain);
  const names = vars.map(v => v.name);
  assert.deepEqual(names, ['feature', 'stack']);
  assert.ok(!names.includes('spec_doc'));
  assert.ok(!names.includes('impl_plan'));
  assert.ok(!names.includes('prev_output'));
});

test('resolveChainStepPrompt and runOfflineChainStep feed step 1 output into step 2', () => {
  const chain = STARTER_CHAINS[0];
  const step1 = runOfflineChainStep(chain.steps[0], {
    initialValues: { feature: 'WebAuthn passkeys', stack: 'Node + React' },
    frameworks: DEFAULT_FRAMEWORKS
  });
  assert.match(step1.resolvedPrompt, /WebAuthn passkeys/);
  assert.match(step1.optimizedPrompt, /WebAuthn passkeys/);

  const step2Resolved = resolveChainStepPrompt(chain.steps[1], {
    initialValues: { feature: 'WebAuthn passkeys', stack: 'Node + React' },
    stepOutputs: { spec_doc: step1.optimizedPrompt },
    prevOutput: step1.optimizedPrompt
  });
  assert.ok(step2Resolved.includes(step1.optimizedPrompt.slice(0, 40)));
  assert.ok(!step2Resolved.includes('{{spec_doc}}'));
});

test('buildChainPayload, mergeChains, and applyTombstones handle chain cloud sync', () => {
  const payload = buildChainPayload('user_1', STARTER_CHAINS[0], { isNew: true, serverTime: 'SERVER_TS' });
  assert.equal(payload.uid, 'user_1');
  assert.equal(payload.stepCount, 3);
  assert.equal(typeof payload.stepsJson, 'string');
  assert.equal(payload.createdAt, 'SERVER_TS');

  const local = [{ ...STARTER_CHAINS[0], updatedAt: 1000 }];
  const cloud = [{
    id: STARTER_CHAINS[0].id,
    title: 'Updated Cloud Chain',
    description: 'From other device',
    labels: ['synced'],
    stepsJson: JSON.stringify(STARTER_CHAINS[0].steps),
    stepCount: 3,
    pinned: false,
    clientCreatedAt: 900,
    clientUpdatedAt: 2000
  }];

  const merged = mergeChains(local, cloud);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, 'Updated Cloud Chain');

  const applied = applyTombstones({
    chains: merged,
    tombstones: [{ entityType: 'chain', entityId: STARTER_CHAINS[0].id, deletedAt: 2500 }]
  });
  assert.equal(applied.chains.length, 0);
});

test('syncAll syncs PromptChains bidirectionally and deletes tombstoned cloud chains', async () => {
  const docs = new Map();
  const user = { uid: 'u_chain', email: 'u@example.com', displayName: 'Tester', photoURL: '', emailVerified: true };
  docs.set('users/u_chain', { uid: 'u_chain', email: 'u@example.com', displayName: 'Tester', photoURL: '' });
  docs.set('users/u_chain/chains/chain_old', {
    uid: 'u_chain',
    title: 'Deleted Chain',
    description: '',
    labels: [],
    stepsJson: JSON.stringify([{ id: 's1', title: 'S1', promptText: 'Hello', framework: 'concise', outputVar: 'out' }]),
    stepCount: 1,
    pinned: false,
    clientCreatedAt: 100,
    clientUpdatedAt: 200
  });

  const mockSdk = {
    db: {},
    auth: { currentUser: user },
    firebaseConfig: {},
    collection: (_db, ...segs) => segs.join('/'),
    doc: (_db, ...segs) => segs.join('/'),
    where: () => ({}),
    limit: () => ({}),
    query: colPath => colPath,
    serverTimestamp: () => 'SERVER_TS',
    getDoc: async path => ({ exists: () => docs.has(path), data: () => docs.get(path) }),
    getDocs: async colPath => ({
      docs: [...docs.entries()]
        .filter(([k]) => k.startsWith(`${colPath}/`) && !k.slice(colPath.length + 1).includes('/'))
        .map(([k, v]) => ({ id: k.slice(colPath.length + 1), data: () => v }))
    }),
    setDoc: async (path, data) => { docs.set(path, data); },
    updateDoc: async (path, patch) => { docs.set(path, { ...(docs.get(path) || {}), ...patch }); },
    deleteDoc: async path => { docs.delete(path); }
  };

  const sync = createFirebaseSync(mockSdk);
  let savedChains = [];
  const report = await sync.syncAll({
    user,
    direction: 'both',
    localState: {
      settings: {},
      library: [],
      frameworks: DEFAULT_FRAMEWORKS,
      history: [],
      presets: {},
      chains: [STARTER_CHAINS[0]],
      tombstones: [{ id: 'chain__chain_old', entityType: 'chain', entityId: 'chain_old', deletedAt: 500 }]
    },
    writeLocal: {
      saveSettings: async () => {},
      saveLibrary: async () => {},
      saveFrameworks: async () => {},
      saveHistory: async () => {},
      saveTombstones: async () => {},
      savePresets: async () => {},
      saveChains: async items => { savedChains = items; }
    }
  });

  assert.equal(report.counts.chains, 1);
  assert.equal(report.counts.pushedChains, 1);
  assert.equal(savedChains.length, 1);
  assert.equal(docs.has('users/u_chain/chains/chain_old'), false);
  assert.equal(docs.has(`users/u_chain/chains/${STARTER_CHAINS[0].id}`), true);
});

test('extension chain storage helpers support CRUD and tombstones via chrome.storage.local', async () => {
  // Outside Chrome extension context, getChains degrades gracefully
  assert.deepEqual(await getChains(), []);

  const backing = new Map();
  const prevChrome = globalThis.chrome;
  globalThis.chrome = {
    storage: {
      local: {
        get: async key => {
          if (typeof key === 'string') return { [key]: backing.get(key) };
          return Object.fromEntries(backing.entries());
        },
        set: async patch => {
          for (const [k, v] of Object.entries(patch)) backing.set(k, v);
        }
      }
    }
  };

  try {
    const created = await upsertChain({
      title: 'Extension Review Chain',
      description: 'Runs in options and popup',
      labels: ['review'],
      steps: [
        { title: 'Outline', promptText: 'Outline {{topic}}', outputVar: 'outline' },
        { title: 'Critique', promptText: 'Critique {{outline}}', outputVar: 'critique' }
      ]
    });
    assert.ok(created.id);
    const list1 = await getChains();
    assert.equal(list1.length, 1);
    assert.equal(list1[0].title, 'Extension Review Chain');
    assert.ok(Array.isArray(backing.get(CHAINS_KEY)));

    await saveChains([...list1, STARTER_CHAINS[0]]);
    assert.equal((await getChains()).length, 2);

    const removed = await deleteChain(created.id);
    assert.equal(removed, true);
    assert.equal((await getChains()).length, 1);
    const tombstones = backing.get('promptcraft_tombstones') || [];
    assert.ok(tombstones.some(t => t.entityType === 'chain' && t.entityId === created.id));
  } finally {
    if (prevChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = prevChrome;
  }
});
