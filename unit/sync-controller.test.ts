import test from 'node:test';
import assert from 'node:assert/strict';
import { createSyncController } from '../src/sync-controller';

function makeEl(id: string) {
  const listeners = new Map<string, Array<(e: any) => void>>();
  const attrs = new Map<string, string>();
  return {
    id,
    hidden: false,
    disabled: false,
    checked: false,
    textContent: '',
    title: '',
    src: '',
    href: '',
    dataset: {} as Record<string, string>,
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
      if (name === 'href') this.href = '';
    },
    trigger(type: string, event: any = {}) {
      for (const fn of listeners.get(type) || []) fn({ currentTarget: this, ...event });
    }
  };
}

function setupMockDom(hostname = 'my-published-app.run.app') {
  const ids = [
    'sync-status-text',
    'sync-dot',
    'sync-signed-out',
    'sync-signed-in',
    'sync-help-link',
    'auto-sync-toggle',
    'account-name',
    'account-avatar',
    'card-signin-btn',
    'card-sync-btn',
    'card-pull-btn',
    'card-push-btn',
    'card-signout-btn'
  ];
  const elements = new Map(ids.map(id => [id, makeEl(id)]));
  elements.get('sync-help-link')!.hidden = true;
  elements.get('sync-signed-in')!.hidden = true;

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLs = globalThis.localStorage;

  (globalThis as any).document = {
    hidden: false,
    getElementById: (id: string) => elements.get(id) ?? null,
    addEventListener: () => {}
  };
  const winObj: any = {
    location: { hostname, href: `https://${hostname}/` },
    addEventListener: () => {}
  };
  winObj.self = winObj;
  winObj.top = winObj;
  (globalThis as any).window = winObj;
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => {}
  };

  return {
    elements,
    restore() {
      (globalThis as any).document = prevDoc;
      (globalThis as any).window = prevWin;
      (globalThis as any).localStorage = prevLs;
    }
  };
}

function makeStore() {
  return {
    loadSettings: () => ({ theme: 'dark' }),
    saveLocalSettings: (p: any) => p,
    loadLibrary: () => [],
    saveLocalLibrary: () => {},
    loadFrameworks: () => [],
    saveLocalFrameworks: () => {},
    loadHistory: () => [],
    saveLocalHistory: () => {},
    loadTombstones: () => [],
    saveLocalTombstones: () => {},
    loadAllPresets: () => ({}),
    saveAllPresets: () => {},
    loadChains: () => [],
    saveLocalChains: () => {}
  };
}

test('createSyncController guards subscribeAuth race during handleSignIn and preserves signed-in state when initial sync fails', async () => {
  const dom = setupMockDom('app.example.run.app');
  try {
    let authCb: ((user: any) => void) | null = null;
    const user = { uid: 'u1', email: 'a@b.com', emailVerified: true, displayName: 'Alex', photoURL: '' };
    let statusDuringProfile = '';
    let busyDuringProfile = false;

    const controller = createSyncController({
      cloudSync: {
        firebaseConfig: { projectId: 'prompt-e0dc6' },
        getConnectionState: () => 'connected',
        subscribeAuth: (cb: (u: any) => void) => {
          authCb = cb;
          cb(null);
        },
        signInWithGoogle: async () => {
          // Simulate Firebase firing onAuthStateChanged right before signInWithPopup resolves
          authCb?.(user);
          return { user };
        },
        ensureUserProfile: async () => {
          statusDuringProfile = dom.elements.get('sync-status-text')!.textContent;
          busyDuringProfile = dom.elements.get('card-sync-btn')!.disabled;
          throw new Error('Missing or insufficient permissions');
        },
        syncAll: async () => {
          throw new Error('should not run when ensureUserProfile failed');
        },
        logOut: async () => {}
      },
      toast: () => {},
      applyThemeId: () => {},
      renderAllViews: () => {},
      store: makeStore()
    });

    controller.init();
    await controller.handleSignIn();

    assert.match(statusDuringProfile, /Preparing cloud sync/);
    assert.equal(busyDuringProfile, true);
    assert.equal(controller.isSignedIn(), true);
    assert.equal(dom.elements.get('sync-signed-in')!.hidden, false);
    assert.equal(dom.elements.get('sync-signed-out')!.hidden, true);
    assert.match(dom.elements.get('sync-status-text')!.textContent, /Signed in, but initial sync failed/);
    assert.equal(dom.elements.get('card-sync-btn')!.disabled, false);
  } finally {
    dom.restore();
  }
});

test('createSyncController reveals Firebase Console help link on auth/unauthorized-domain', async () => {
  const dom = setupMockDom('custom-deploy.run.app');
  const origErr = console.error;
  console.error = () => {};
  try {
    const controller = createSyncController({
      cloudSync: {
        firebaseConfig: { projectId: 'prompt-e0dc6' },
        getConnectionState: () => 'connected',
        subscribeAuth: (cb: (u: any) => void) => cb(null),
        signInWithGoogle: async () => {
          const err = Object.assign(new Error('Firebase: Error (auth/unauthorized-domain).'), {
            code: 'auth/unauthorized-domain'
          });
          throw err;
        },
        ensureUserProfile: async () => {},
        syncAll: async () => ({ syncedAt: Date.now(), counts: { prompts: 0, frameworks: 0, history: 0 } }),
        logOut: async () => {}
      },
      toast: () => {},
      applyThemeId: () => {},
      renderAllViews: () => {},
      store: makeStore()
    });

    controller.init();
    await controller.handleSignIn();

    const status = dom.elements.get('sync-status-text')!.textContent;
    const helpLink = dom.elements.get('sync-help-link')!;
    assert.match(status, /custom-deploy\.run\.app/);
    assert.equal(helpLink.hidden, false);
    assert.equal(helpLink.textContent, 'Authorize domain');
    assert.equal(helpLink.href, 'https://console.firebase.google.com/project/prompt-e0dc6/authentication/settings');
  } finally {
    console.error = origErr;
    dom.restore();
  }
});

test('createSyncController preserves mid-sync settings dirty flag using generation counter', async () => {
  const dom = setupMockDom();
  try {
    const seenPreferLocal: boolean[] = [];
    const user = { uid: 'u2', email: 'a@b.com', emailVerified: true, displayName: 'Alex', photoURL: '' };
    let resolveFirst!: () => void;
    let calls = 0;

    const controller = createSyncController({
      cloudSync: {
        subscribeAuth: cb => cb(user),
        ensureUserProfile: async () => {},
        syncAll: async ({ localState }) => {
          calls += 1;
          seenPreferLocal.push(Boolean(localState.preferLocalSettings));
          if (calls === 1) {
            await new Promise<void>(r => { resolveFirst = r; });
          }
          return { syncedAt: Date.now(), counts: { prompts: 0, frameworks: 0, history: 0 } };
        },
        logOut: async () => {}
      },
      toast: () => {},
      applyThemeId: () => {},
      renderAllViews: () => {},
      store: makeStore()
    });

    controller.init();
    controller.markSettingsDirty();
    const first = controller.runCloudSync('both');
    // Simulate a new settings edit while the first sync is in flight
    controller.markSettingsDirty();
    resolveFirst();
    await first;

    await controller.runCloudSync('both');
    assert.deepEqual(seenPreferLocal, [true, true]);
  } finally {
    dom.restore();
  }
});

test('createSyncController skips auto-sync for unverified users', async () => {
  const dom = setupMockDom();
  try {
    let syncCalls = 0;
    const unverified = { uid: 'u3', email: 'u@b.com', emailVerified: false, displayName: 'Unverified', photoURL: '' };

    const controller = createSyncController({
      cloudSync: {
        subscribeAuth: cb => cb(unverified),
        ensureUserProfile: async () => {},
        syncAll: async () => {
          syncCalls += 1;
          return { syncedAt: Date.now(), counts: { prompts: 0, frameworks: 0, history: 0 } };
        },
        logOut: async () => {}
      },
      toast: () => {},
      applyThemeId: () => {},
      renderAllViews: () => {},
      store: makeStore()
    });

    controller.init();
    controller.scheduleAutoSync('edit');
    await controller.runCloudSync('both');
    assert.equal(syncCalls, 0);
    assert.notEqual(dom.elements.get('sync-dot')!.dataset.state, 'error');
  } finally {
    dom.restore();
  }
});
