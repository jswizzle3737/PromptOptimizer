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
    value: '',
    textContent: '',
    title: '',
    src: '',
    href: '',
    dataset: {} as Record<string, string>,
    focus() {},
    addEventListener(type: string, fn: (e: any) => void) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type)!.push(fn);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
      if (name === 'href') this.href = '';
    },
    trigger(type: string, event: any = {}) {
      let defaultPrevented = false;
      const ev = {
        currentTarget: this,
        preventDefault: () => { defaultPrevented = true; },
        defaultPrevented,
        ...event
      };
      for (const fn of listeners.get(type) || []) fn(ev);
    }
  };
}

function setupMockDom() {
  const ids = [
    'sync-status-text',
    'sync-dot',
    'sync-signed-out',
    'sync-signed-in',
    'sync-help-link',
    'auto-sync-toggle',
    'account-name',
    'account-avatar',
    'account-initials',
    'sync-trigger-label',
    'card-signin-btn',
    'card-sync-btn',
    'card-pull-btn',
    'card-push-btn',
    'card-signout-btn',
    'sync-verify-box',
    'sync-verify-email',
    'sync-verify-refresh-btn',
    'sync-verify-resend-btn',
    'sync-verify-signout-btn',
    'auth-email-form',
    'auth-name-field',
    'auth-name',
    'auth-email',
    'auth-password',
    'auth-email-submit',
    'auth-mode-toggle',
    'auth-reset-btn',
    'auth-form-error',
    'profile-card',
    'profile-avatar-lg',
    'profile-initials-lg',
    'profile-display-name',
    'profile-email',
    'profile-verified-badge',
    'profile-edit-btn',
    'profile-edit-form',
    'profile-name-input',
    'profile-save-btn',
    'profile-cancel-btn'
  ];
  const elements = new Map(ids.map(id => [id, makeEl(id)]));
  elements.get('sync-help-link')!.hidden = true;
  elements.get('sync-signed-in')!.hidden = true;
  elements.get('sync-verify-box')!.hidden = true;
  elements.get('auth-name-field')!.hidden = true;
  elements.get('profile-edit-form')!.hidden = true;

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevLs = globalThis.localStorage;

  (globalThis as any).document = {
    hidden: false,
    getElementById: (id: string) => elements.get(id) ?? null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  const winObj: any = {
    location: { hostname: 'app.example.com', href: 'https://app.example.com/' },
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

test('email signup creates unverified account, presents verification box, and does not touch Firestore', async () => {
  const dom = setupMockDom();
  try {
    let signUpCalled = false;
    let ensureProfileCalled = false;
    let authCb: ((u: any) => void) | null = null;

    const controller = createSyncController({
      cloudSync: {
        firebaseConfig: { projectId: 'prompt-e0dc6' },
        subscribeAuth: cb => { authCb = cb; cb(null); },
        signUpWithEmail: async (email, password, displayName) => {
          signUpCalled = true;
          assert.equal(email, 'test@example.com');
          assert.equal(password, 'superSecret123');
          assert.equal(displayName, 'Taylor Dev');
          return {
            user: { uid: 'u_taylor', email, displayName, emailVerified: false, photoURL: '' }
          };
        },
        ensureUserProfile: async () => { ensureProfileCalled = true; },
        syncAll: async () => { throw new Error('Must not sync while unverified'); },
        logOut: async () => {}
      },
      toast: () => {},
      applyThemeId: () => {},
      renderAllViews: () => {},
      store: makeStore()
    });

    controller.init();

    // Toggle to sign up mode
    dom.elements.get('auth-mode-toggle')!.trigger('click');
    assert.equal(dom.elements.get('auth-name-field')!.hidden, false);

    dom.elements.get('auth-name')!.value = 'Taylor Dev';
    dom.elements.get('auth-email')!.value = 'test@example.com';
    dom.elements.get('auth-password')!.value = 'superSecret123';

    dom.elements.get('auth-email-form')!.trigger('submit');
    await new Promise(r => setTimeout(r, 10));

    assert.equal(signUpCalled, true);
    assert.equal(ensureProfileCalled, false);
    assert.equal(dom.elements.get('sync-verify-box')!.hidden, false);
    assert.equal(dom.elements.get('sync-signed-in')!.hidden, true);
    assert.equal(dom.elements.get('sync-verify-email')!.textContent, 'test@example.com');
  } finally {
    dom.restore();
  }
});

test('profile editing updates user display name and re-renders initials avatar', async () => {
  const dom = setupMockDom();
  try {
    let updatedName = '';
    const user = { uid: 'u_alex', email: 'alex@example.com', displayName: 'Alex', emailVerified: true, photoURL: '' };

    const controller = createSyncController({
      cloudSync: {
        firebaseConfig: { projectId: 'prompt-e0dc6' },
        subscribeAuth: cb => cb(user),
        updateUserDisplayName: async name => {
          updatedName = name;
          return name;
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

    assert.equal(dom.elements.get('profile-display-name')!.textContent, 'Alex');
    assert.equal(dom.elements.get('account-initials')!.textContent, 'AL');

    // Open edit form
    dom.elements.get('profile-edit-btn')!.trigger('click');
    assert.equal(dom.elements.get('profile-edit-form')!.hidden, false);

    dom.elements.get('profile-name-input')!.value = 'Alex Morgan';
    dom.elements.get('profile-edit-form')!.trigger('submit');
    await new Promise(r => setTimeout(r, 10));

    assert.equal(updatedName, 'Alex Morgan');
    assert.equal(dom.elements.get('profile-display-name')!.textContent, 'Alex Morgan');
    assert.equal(dom.elements.get('account-initials')!.textContent, 'AM');
    assert.equal(dom.elements.get('profile-edit-form')!.hidden, true);
  } finally {
    dom.restore();
  }
});

test('profile save and email verification handle getter-only User objects and update auth autocomplete/ARIA', async () => {
  const dom = setupMockDom();
  try {
    let verified = false;
    let name = 'Init';
    const user: any = { uid: 'u_ro', email: 'ro@example.com', photoURL: '' };
    Object.defineProperty(user, 'emailVerified', { get: () => verified, enumerable: true });
    Object.defineProperty(user, 'displayName', { get: () => name, enumerable: true });

    const controller = createSyncController({
      cloudSync: {
        firebaseConfig: { projectId: 'prompt-e0dc6' },
        subscribeAuth: cb => cb(user),
        refreshEmailVerification: async () => {
          verified = true;
          return true;
        },
        updateUserDisplayName: async next => {
          name = next;
          return next;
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
    dom.elements.get('sync-verify-refresh-btn')!.trigger('click');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(dom.elements.get('sync-signed-in')!.hidden, false);

    dom.elements.get('profile-edit-btn')!.trigger('click');
    dom.elements.get('profile-name-input')!.value = 'ReadOnly Safe';
    dom.elements.get('profile-edit-form')!.trigger('submit');
    await new Promise(r => setTimeout(r, 10));
    assert.equal(dom.elements.get('profile-display-name')!.textContent, 'ReadOnly Safe');

    dom.elements.get('auth-mode-toggle')!.trigger('click');
    assert.equal((dom.elements.get('auth-password') as any).autocomplete, 'new-password');
  } finally {
    dom.restore();
  }
});
