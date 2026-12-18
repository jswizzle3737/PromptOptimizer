import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatFirebaseUserError } from '../shared/firebase-errors.js';
import { createFirebaseSync } from '../shared/firebase-sync-core.js';

function mockSdk(user, extra = {}) {
  const calls = [];
  return {
    calls,
    sdk: {
      db: {},
      auth: { currentUser: user },
      firebaseConfig: { projectId: 'hjhkh-00b2cd', firestoreDatabaseId: 'test-db' },
      logOut: async () => {},
      subscribeAuth: () => () => {},
      onConnectionStateChange: () => () => {},
      getConnectionState: () => 'connected',
      testConnection: async () => true,
      doc: (_db, ...parts) => ({ path: parts.join('/') }),
      collection: (_db, ...parts) => ({ path: parts.join('/') }),
      where: () => ({}),
      limit: () => ({}),
      query: col => ({ col }),
      serverTimestamp: () => ({ __serverTimestamp: true }),
      getDoc: async ref => { calls.push(['getDoc', ref.path]); return { exists: () => false, data: () => ({}) }; },
      setDoc: async ref => { calls.push(['setDoc', ref.path]); },
      updateDoc: async () => {},
      deleteDoc: async () => {},
      getDocs: async () => ({ docs: [] }),
      ...extra
    }
  };
}

test('cloud sync refuses unverified email/password users before touching Firestore', async () => {
  const user = { uid: 'u_unverified', email: 'new@example.com', displayName: '', photoURL: '', emailVerified: false };
  const { sdk, calls } = mockSdk(user);
  const sync = createFirebaseSync(sdk);
  await assert.rejects(() => sync.ensureUserProfile(user), /auth\/email-not-verified/);
  assert.equal(calls.length, 0);
});

test('cloud sync allows verified users and requires a signed-in user', async () => {
  const user = { uid: 'u_ok', email: 'ok@example.com', displayName: 'Ok', photoURL: '', emailVerified: true };
  const { sdk, calls } = mockSdk(user);
  const sync = createFirebaseSync(sdk);
  const res = await sync.ensureUserProfile(user);
  assert.equal(res.created, true);
  assert.deepEqual(calls.map(c => c[0]), ['getDoc', 'setDoc']);

  const anon = mockSdk(null).sdk;
  await assert.rejects(() => createFirebaseSync(anon).ensureUserProfile(null), /Sign in to use cloud sync/);
});

test('sync core exposes email auth functions and reports Google support from the sdk', () => {
  const signInWithEmail = async () => 'ok';
  const noGoogle = createFirebaseSync(mockSdk(null, { signInWithEmail, supportsGoogleSignIn: false }).sdk);
  assert.equal(noGoogle.signInWithEmail, signInWithEmail);
  assert.equal(noGoogle.supportsGoogleSignIn, false);
  const withGoogle = createFirebaseSync(mockSdk(null, { signInWithGoogle: async () => ({}) }).sdk);
  assert.equal(withGoogle.supportsGoogleSignIn, true);
});

test('email/password auth errors map to plain messages', () => {
  const cases = [
    ['Firebase: Error (auth/operation-not-allowed).', /email and password sign-in is turned off/i],
    ['PASSWORD_LOGIN_DISABLED', /email and password sign-in is turned off/i],
    ['auth/email-not-verified', /verif/i],
    ['Firebase: Error (auth/email-already-in-use).', /already/i],
    ['Firebase: Error (auth/invalid-credential).', /email and password do not match/i],
    ['Firebase: Error (auth/weak-password).', /password/i],
    ['Firebase: Error (auth/too-many-requests).', /attempts|later/i]
  ];
  for (const [raw, expected] of cases) {
    const msg = formatFirebaseUserError(new Error(raw), { projectId: 'hjhkh-00b2cd' });
    assert.match(msg, expected, raw);
    assert.doesNotMatch(msg, /Firebase: Error/, raw);
  }
});
