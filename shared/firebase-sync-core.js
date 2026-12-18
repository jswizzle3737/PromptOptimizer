/**
 * PromptOptimizer Cloud Sync Engine core (pure factory, zero bundled SDK import).
 *
 * Web companion imports this directly with its single Vite-managed Firebase client (`src/firebase.ts`).
 * Chrome MV3 extension pages import `shared/firebase-sync.js`, which binds `shared/firebase-client.js`.
 *
 * - Strictly gates every read/write on a verified authenticated user.
 * - Ensures parent `/users/{uid}` exists before any subcollection access (Master Gate).
 * - Uses bounded one-time reads (`getDoc` / `getDocs` with `where('uid', '==', uid)` + `limit`).
 * - Wraps every Firestore operation in `handleFirestoreError` for full diagnostic context.
 * - Never syncs API keys or provider credentials.
 */

import { OperationType, handleFirestoreError, formatFirebaseUserError } from './firebase-errors.js';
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
} from './firebase-schema.js';

export { OperationType, handleFirestoreError, formatFirebaseUserError, extractPortablePatch };

/**
 * Factory accepting an injectable Firebase client for single-instance web bundling
 * and deterministic Node unit testing.
 */
export function createFirebaseSync(sdk) {
  if (!sdk || !sdk.db || !sdk.auth) {
    throw new Error('createFirebaseSync requires a Firebase client providing db and auth.');
  }

  const {
    db,
    auth,
    firebaseConfig,
    signInWithGoogle,
    signUpWithEmail,
    signInWithEmail,
    sendPasswordReset,
    resendVerificationEmail,
    refreshEmailVerification,
    supportsGoogleSignIn = typeof signInWithGoogle === 'function',
    logOut,
    subscribeAuth,
    onConnectionStateChange,
    getConnectionState,
    testConnection,
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    query,
    where,
    limit,
    serverTimestamp
  } = sdk;

  function requireUid(user) {
    const uid = user?.uid || auth?.currentUser?.uid;
    if (!uid) throw new Error('Sign in to use cloud sync.');
    // Firestore rules require email_verified; fail fast with a clear message instead of a permission error.
    const candidate = user || auth?.currentUser;
    if (candidate && candidate.emailVerified === false) throw new Error('auth/email-not-verified');
    return sanitizeDocId(uid, 'user');
  }

  /**
   * Ensure `/users/{uid}` exists and matches the signed-in (verified) Firebase Auth profile.
   * Must run before subcollection reads/writes to satisfy the Firestore Master Gate.
   */
  async function ensureUserProfile(user = auth?.currentUser) {
    const uid = requireUid(user);
    const path = `users/${uid}`;
    const ref = doc(db, 'users', uid);

    let snap;
    try {
      snap = await getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path, auth);
    }

    if (!snap.exists()) {
      const payload = buildUserProfilePayload(user, { isNew: true, serverTime: serverTimestamp() });
      try {
        await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path, auth);
      }
      return { created: true, uid };
    }

    const existing = snap.data() || {};
    const nextEmail = String(user?.email ?? '').trim().slice(0, SCHEMA_LIMITS.EMAIL_MAX);
    const nextName = String(user?.displayName ?? '').trim().slice(0, SCHEMA_LIMITS.DISPLAY_NAME_MAX);
    const nextPhoto = String(user?.photoURL ?? '').trim().slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX);
    if (existing.email !== nextEmail || existing.displayName !== nextName || existing.photoURL !== nextPhoto) {
      const patch = buildUserProfilePayload(user, { isNew: false, serverTime: serverTimestamp() });
      try {
        await updateDoc(ref, patch);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path, auth);
      }
    }
    return { created: false, uid };
  }

  /**
   * Read portable preferences, saved prompts, frameworks, and history from Firestore.
   * All collection queries are scoped with `where('uid', '==', uid)` and bounded with `limit(...)`.
   */
  async function pullCloudState(user = auth?.currentUser) {
    const uid = requireUid(user);
    await ensureUserProfile(user);

    const prefPath = `users/${uid}/preferences/portable`;
    const promptsPath = `users/${uid}/prompts`;
    const frameworksPath = `users/${uid}/frameworks`;
    const historyPath = `users/${uid}/history`;

    let preferences = null;
    try {
      const prefSnap = await getDoc(doc(db, 'users', uid, 'preferences', 'portable'));
      if (prefSnap.exists()) preferences = prefSnap.data();
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, prefPath, auth);
    }

    let prompts = [];
    try {
      const q = query(
        collection(db, 'users', uid, 'prompts'),
        where('uid', '==', uid),
        limit(SCHEMA_LIMITS.SYNC_PROMPTS_LIMIT)
      );
      const snap = await getDocs(q);
      prompts = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, promptsPath, auth);
    }

    let frameworks = [];
    try {
      const q = query(
        collection(db, 'users', uid, 'frameworks'),
        where('uid', '==', uid),
        limit(SCHEMA_LIMITS.SYNC_FRAMEWORKS_LIMIT)
      );
      const snap = await getDocs(q);
      frameworks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, frameworksPath, auth);
    }

    let history = [];
    try {
      const q = query(
        collection(db, 'users', uid, 'history'),
        where('uid', '==', uid),
        limit(SCHEMA_LIMITS.SYNC_HISTORY_LIMIT)
      );
      const snap = await getDocs(q);
      history = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, historyPath, auth);
    }

    return { preferences, prompts, frameworks, history };
  }

  /**
   * Push portable (non-secret) preferences to `/users/{uid}/preferences/portable`.
   */
  async function pushPreferences(settings, user = auth?.currentUser) {
    const uid = requireUid(user);
    await ensureUserProfile(user);
    const path = `users/${uid}/preferences/portable`;
    const ref = doc(db, 'users', uid, 'preferences', 'portable');

    let exists = false;
    try {
      exists = (await getDoc(ref)).exists();
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path, auth);
    }

    const payload = buildPreferencesPayload(uid, settings, { isNew: !exists, serverTime: serverTimestamp() });
    try {
      if (exists) await updateDoc(ref, payload);
      else await setDoc(ref, payload);
    } catch (error) {
      handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
    }
    return payload;
  }

  /**
   * Upsert a SavedPrompt document under `/users/{uid}/prompts/{promptId}`.
   */
  async function upsertCloudPrompt(entry, user = auth?.currentUser, { knownExisting = null } = {}) {
    const uid = requireUid(user);
    const promptId = sanitizeDocId(entry?.id, 'lib');
    const path = `users/${uid}/prompts/${promptId}`;
    const ref = doc(db, 'users', uid, 'prompts', promptId);

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    const payload = buildSavedPromptPayload(uid, entry, { isNew: !exists, serverTime: serverTimestamp() });
    try {
      if (exists) await updateDoc(ref, payload);
      else await setDoc(ref, payload);
    } catch (error) {
      handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
    }
    return { id: promptId, ...payload };
  }

  /**
   * Delete a SavedPrompt document under `/users/{uid}/prompts/{promptId}`.
   */
  async function deleteCloudPrompt(promptId, user = auth?.currentUser) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(promptId, 'lib');
    const path = `users/${uid}/prompts/${safeId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'prompts', safeId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path, auth);
    }
    return true;
  }

  /**
   * Upsert a CustomFramework document under `/users/{uid}/frameworks/{frameworkId}`.
   */
  async function upsertCloudFramework(fw, user = auth?.currentUser, { knownExisting = null } = {}) {
    const uid = requireUid(user);
    const frameworkId = sanitizeDocId(fw?.id, 'fw');
    const path = `users/${uid}/frameworks/${frameworkId}`;
    const ref = doc(db, 'users', uid, 'frameworks', frameworkId);

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    const payload = buildFrameworkPayload(uid, fw, { isNew: !exists, serverTime: serverTimestamp() });
    try {
      if (exists) await updateDoc(ref, payload);
      else await setDoc(ref, payload);
    } catch (error) {
      handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
    }
    return { id: frameworkId, ...payload };
  }

  /**
   * Delete a CustomFramework document under `/users/{uid}/frameworks/{frameworkId}`.
   */
  async function deleteCloudFramework(frameworkId, user = auth?.currentUser) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(frameworkId, 'fw');
    const path = `users/${uid}/frameworks/${safeId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'frameworks', safeId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path, auth);
    }
    return true;
  }

  /**
   * Append an immutable sanitized HistoryEntry under `/users/{uid}/history/{entryId}`.
   */
  async function pushCloudHistoryEntry(entry, user = auth?.currentUser) {
    const uid = requireUid(user);
    const entryId = sanitizeDocId(entry?.id, 'hist');
    const path = `users/${uid}/history/${entryId}`;
    const ref = doc(db, 'users', uid, 'history', entryId);

    let exists = false;
    try {
      exists = (await getDoc(ref)).exists();
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path, auth);
    }
    if (exists) return { id: entryId, skipped: true };

    const payload = buildHistoryPayload(uid, entry, { serverTime: serverTimestamp() });
    try {
      await setDoc(ref, payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path, auth);
    }
    return { id: entryId, skipped: false };
  }

  /**
   * Delete a HistoryEntry document under `/users/{uid}/history/{entryId}`.
   */
  async function deleteCloudHistoryEntry(entryId, user = auth?.currentUser) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(entryId, 'hist');
    const path = `users/${uid}/history/${safeId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'history', safeId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path, auth);
    }
    return true;
  }

  /**
   * Bidirectional sync between local state and Firestore.
   * Pulls cloud records, merges deterministically by timestamp, pushes local-newer records,
   * and invokes `writeLocal` callbacks to persist merged data locally.
   */
  async function syncAll({
    user = auth?.currentUser,
    direction = 'both',
    localState,
    writeLocal
  }) {
    const uid = requireUid(user);
    await ensureUserProfile(user);
    const cloud = await pullCloudState(user);

    const localSettings = localState.settings || {};
    const localPrompts = Array.isArray(localState.library) ? localState.library : [];
    const localFrameworks = Array.isArray(localState.frameworks) ? localState.frameworks : [];
    const localHistory = Array.isArray(localState.history) ? localState.history : [];

    // 1. Preferences
    let nextPreferences = localSettings;
    if (direction === 'pull' && cloud.preferences) {
      const patch = extractPortablePatch(cloud.preferences);
      if (writeLocal?.saveSettings) await writeLocal.saveSettings(patch);
      nextPreferences = { ...localSettings, ...patch };
    } else if (direction === 'push' || direction === 'both') {
      if (direction === 'both' && cloud.preferences && !localState.preferLocalSettings) {
        const patch = extractPortablePatch(cloud.preferences);
        if (writeLocal?.saveSettings) await writeLocal.saveSettings(patch);
        nextPreferences = { ...localSettings, ...patch };
      }
      await pushPreferences(nextPreferences, user);
    }

    // 2. Saved Prompts Library
    const cloudPromptMap = new Map(cloud.prompts.map(p => [p.id, p]));
    const mergedPrompts = direction === 'push'
      ? localPrompts.slice()
      : mergeSavedPrompts(localPrompts, cloud.prompts);

    if (direction === 'pull' || direction === 'both') {
      if (writeLocal?.saveLibrary) await writeLocal.saveLibrary(mergedPrompts);
    }

    let pushedPrompts = 0;
    if (direction === 'push' || direction === 'both') {
      for (const prompt of mergedPrompts.slice(0, SCHEMA_LIMITS.SYNC_PROMPTS_LIMIT)) {
        const safeId = sanitizeDocId(prompt.id, 'lib');
        const remote = cloudPromptMap.get(safeId);
        const localUpdated = Number(prompt.updatedAt) || 0;
        const remoteUpdated = Number(remote?.clientUpdatedAt) || 0;
        if (!remote || localUpdated > remoteUpdated || direction === 'push') {
          await upsertCloudPrompt({ ...prompt, id: safeId }, user, { knownExisting: Boolean(remote) });
          pushedPrompts++;
        }
      }
    }

    // 3. Custom / Edited Frameworks
    const cloudFrameworkMap = new Map(cloud.frameworks.map(f => [f.id, f]));
    const mergedFrameworks = direction === 'push'
      ? localFrameworks.slice()
      : mergeFrameworks(localFrameworks, cloud.frameworks);

    if (direction === 'pull' || direction === 'both') {
      if (writeLocal?.saveFrameworks) await writeLocal.saveFrameworks(mergedFrameworks);
    }

    let pushedFrameworks = 0;
    if (direction === 'push' || direction === 'both') {
      for (const fw of mergedFrameworks.slice(0, SCHEMA_LIMITS.SYNC_FRAMEWORKS_LIMIT)) {
        const safeId = sanitizeDocId(fw.id, 'fw');
        const remote = cloudFrameworkMap.get(safeId);
        const changed = !remote
          || remote.name !== fw.name
          || (remote.tagline || '') !== (fw.tagline || '')
          || (remote.systemPrompt || '') !== (fw.systemPrompt || '')
          || (remote.template || '') !== (fw.template || '');
        if (changed || direction === 'push') {
          await upsertCloudFramework({ ...fw, id: safeId }, user, { knownExisting: Boolean(remote) });
          pushedFrameworks++;
        }
      }
    }

    // 4. Sanitized History
    const cloudHistoryIds = new Set(cloud.history.map(h => h.id));
    const maxHistory = nextPreferences.maxHistoryItems || 20;
    const mergedHistory = direction === 'push'
      ? localHistory.slice(0, maxHistory)
      : mergeHistory(localHistory, cloud.history, maxHistory);

    if (direction === 'pull' || direction === 'both') {
      if (writeLocal?.saveHistory) await writeLocal.saveHistory(mergedHistory);
    }

    let pushedHistory = 0;
    if (direction === 'push' || direction === 'both') {
      for (const entry of mergedHistory.slice(0, SCHEMA_LIMITS.SYNC_HISTORY_LIMIT)) {
        const safeId = sanitizeDocId(entry.id, 'hist');
        if (!cloudHistoryIds.has(safeId)) {
          await pushCloudHistoryEntry({ ...entry, id: safeId }, user);
          pushedHistory++;
        }
      }
    }

    return {
      uid,
      direction,
      syncedAt: Date.now(),
      counts: {
        prompts: mergedPrompts.length,
        frameworks: mergedFrameworks.length,
        history: mergedHistory.length,
        pushedPrompts,
        pushedFrameworks,
        pushedHistory
      },
      merged: {
        settings: nextPreferences,
        library: mergedPrompts,
        frameworks: mergedFrameworks,
        history: mergedHistory
      }
    };
  }

  return {
    firebaseConfig,
    signInWithGoogle,
    supportsGoogleSignIn: Boolean(supportsGoogleSignIn),
    signUpWithEmail,
    signInWithEmail,
    sendPasswordReset,
    resendVerificationEmail,
    refreshEmailVerification,
    logOut,
    subscribeAuth,
    onConnectionStateChange,
    getConnectionState,
    testConnection,
    ensureUserProfile,
    pullCloudState,
    pushPreferences,
    upsertCloudPrompt,
    deleteCloudPrompt,
    upsertCloudFramework,
    deleteCloudFramework,
    pushCloudHistoryEntry,
    deleteCloudHistoryEntry,
    syncAll
  };
}
