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

import { LIMITS as LIBRARY_LIMITS } from './library.js';
import { OperationType, handleFirestoreError, formatFirebaseUserError, getFirebaseAuthHelp } from './firebase-errors.js';
import {
  SCHEMA_LIMITS,
  sanitizeDocId,
  buildUserProfilePayload,
  buildPreferencesPayload,
  extractPortablePatch,
  portablePreferencesEqual,
  toMillis,
  buildSavedPromptPayload,
  buildFrameworkPayload,
  buildHistoryPayload,
  buildTombstoneId,
  buildTombstonePayload,
  buildPromptVersionPayload,
  buildVariablePresetPayload,
  buildChainPayload,
  mergeSavedPrompts,
  mergeFrameworks,
  mergeHistory,
  mergeTombstones,
  mergePromptVersions,
  mergeVariablePresets,
  mergeChains,
  applyTombstones
} from './firebase-schema.js';

export { OperationType, handleFirestoreError, formatFirebaseUserError, getFirebaseAuthHelp, extractPortablePatch };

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
    updateUserDisplayName,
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
    writeBatch,
    serverTimestamp
  } = sdk;

  const BATCH_MAX_OPS = 450;

  /**
   * Queues Firestore mutations into atomic writeBatch chunks (<= 450 ops each)
   * when `writeBatch` is available, falling back to individual document calls
   * when an injected mock SDK does not implement `writeBatch`.
   */
  function createBatchWriter(user) {
    const useBatch = typeof writeBatch === 'function';
    let batch = null;
    let ops = 0;
    let firstPath = '';

    async function flush() {
      if (!batch || ops === 0) return;
      requireUid(user);
      const pending = batch;
      const batchPath = firstPath || `users/${sanitizeDocId(user?.uid, 'user')}`;
      batch = null;
      ops = 0;
      firstPath = '';
      try {
        await pending.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, batchPath, auth);
      }
    }

    async function enqueue(kind, ref, payload, path, opType) {
      if (!useBatch) {
        try {
          if (kind === 'set') await setDoc(ref, payload);
          else if (kind === 'update') await updateDoc(ref, payload);
          else if (kind === 'delete') await deleteDoc(ref);
        } catch (error) {
          handleFirestoreError(error, opType, path, auth);
        }
        return;
      }
      if (!batch) {
        batch = writeBatch(db);
        firstPath = path;
      }
      if (kind === 'set') batch.set(ref, payload);
      else if (kind === 'update') batch.update(ref, payload);
      else if (kind === 'delete') batch.delete(ref);
      ops++;
      if (ops >= BATCH_MAX_OPS) {
        await flush();
      }
    }

    return {
      set: (ref, payload, path) => enqueue('set', ref, payload, path, OperationType.CREATE),
      update: (ref, payload, path) => enqueue('update', ref, payload, path, OperationType.UPDATE),
      delete: (ref, path) => enqueue('delete', ref, null, path, OperationType.DELETE),
      flush
    };
  }

  function requireUid(user) {
    const active = auth.currentUser;
    if (!active?.uid) throw new Error('Sign in to use cloud sync.');
    if (active.uid !== user?.uid) throw new Error('Account changed. Restart cloud sync.');
    if (active.emailVerified !== true || user.emailVerified !== true) {
      throw new Error('auth/email-not-verified');
    }
    return sanitizeDocId(active.uid, 'user');
  }

  /**
   * Ensure `/users/{uid}` exists and matches the verified Google Auth profile.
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

    requireUid(user);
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
    const rawPhoto = String(user?.photoURL ?? '').trim().slice(0, SCHEMA_LIMITS.PHOTO_URL_MAX);
    const nextPhoto = /^https:\/\//i.test(rawPhoto) ? rawPhoto : '';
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
   * Read portable preferences, saved prompts, frameworks, history, tombstones,
   * versions, and presets in parallel. All collection queries are scoped with
   * `where('uid', '==', uid)` and bounded with `limit(...)`.
   */
  async function pullCloudState(user = auth?.currentUser, { skipProfileCheck = false } = {}) {
    const uid = requireUid(user);
    if (!skipProfileCheck) await ensureUserProfile(user);

    const listScoped = async (subcollection, maxDocs) => {
      const path = `users/${uid}/${subcollection}`;
      try {
        const q = query(
          collection(db, 'users', uid, subcollection),
          where('uid', '==', uid),
          limit(maxDocs)
        );
        const snap = await getDocs(q);
        return snap.docs.map(d => ({ id: d.id, ...d.data() }));
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, path, auth);
      }
    };

    const fetchPreferences = async () => {
      const prefPath = `users/${uid}/preferences/portable`;
      try {
        const prefSnap = await getDoc(doc(db, 'users', uid, 'preferences', 'portable'));
        return prefSnap.exists() ? prefSnap.data() : null;
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, prefPath, auth);
      }
    };

    const [preferences, prompts, frameworks, history, tombstones, promptVersions, presets, chains] = await Promise.all([
      fetchPreferences(),
      listScoped('prompts', SCHEMA_LIMITS.SYNC_PROMPTS_LIMIT),
      listScoped('frameworks', SCHEMA_LIMITS.SYNC_FRAMEWORKS_LIMIT),
      listScoped('history', SCHEMA_LIMITS.SYNC_HISTORY_LIMIT),
      listScoped('tombstones', SCHEMA_LIMITS.SYNC_TOMBSTONES_LIMIT),
      listScoped('promptVersions', SCHEMA_LIMITS.SYNC_VERSIONS_LIMIT),
      listScoped('presets', SCHEMA_LIMITS.SYNC_PRESETS_LIMIT),
      listScoped('chains', SCHEMA_LIMITS.SYNC_CHAINS_LIMIT)
    ]);

    return { preferences, prompts, frameworks, history, tombstones, promptVersions, presets, chains };
  }

  /**
   * Push portable (non-secret) preferences to `/users/{uid}/preferences/portable`.
   */
  async function pushPreferences(settings, user = auth?.currentUser, { knownExisting = null, skipProfileCheck = false, writer = null } = {}) {
    const uid = requireUid(user);
    if (!skipProfileCheck) await ensureUserProfile(user);
    const path = `users/${uid}/preferences/portable`;
    const ref = doc(db, 'users', uid, 'preferences', 'portable');

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    const payload = buildPreferencesPayload(uid, settings, { isNew: !exists, serverTime: serverTimestamp() });
    if (writer) {
      if (exists) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (exists) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return payload;
  }

  /**
   * Upsert a SavedPrompt document under `/users/{uid}/prompts/{promptId}`.
   */
  async function upsertCloudPrompt(entry, user = auth?.currentUser, { knownExisting = null, writer = null } = {}) {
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
    if (writer) {
      if (exists) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (exists) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return { id: promptId, ...payload };
  }

  /**
   * Delete a SavedPrompt document under `/users/{uid}/prompts/{promptId}`.
   */
  async function deleteCloudPrompt(promptId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(promptId, 'lib');
    const path = `users/${uid}/prompts/${safeId}`;
    const ref = doc(db, 'users', uid, 'prompts', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Upsert a CustomFramework document under `/users/{uid}/frameworks/{frameworkId}`.
   */
  async function upsertCloudFramework(fw, user = auth?.currentUser, { knownExisting = null, writer = null } = {}) {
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
    if (writer) {
      if (exists) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (exists) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return { id: frameworkId, ...payload };
  }

  /**
   * Delete a CustomFramework document under `/users/{uid}/frameworks/{frameworkId}`.
   */
  async function deleteCloudFramework(frameworkId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(frameworkId, 'fw');
    const path = `users/${uid}/frameworks/${safeId}`;
    const ref = doc(db, 'users', uid, 'frameworks', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Append an immutable sanitized HistoryEntry under `/users/{uid}/history/{entryId}`.
   */
  async function pushCloudHistoryEntry(entry, user = auth?.currentUser, { knownExisting = null, writer = null } = {}) {
    const uid = requireUid(user);
    const entryId = sanitizeDocId(entry?.id, 'hist');
    const path = `users/${uid}/history/${entryId}`;
    const ref = doc(db, 'users', uid, 'history', entryId);

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }
    if (exists) return { id: entryId, skipped: true };

    const payload = buildHistoryPayload(uid, entry, { serverTime: serverTimestamp() });
    if (writer) {
      await writer.set(ref, payload, path);
    } else {
      try {
        await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path, auth);
      }
    }
    return { id: entryId, skipped: false };
  }

  /**
   * Delete a HistoryEntry document under `/users/{uid}/history/{entryId}`.
   */
  async function deleteCloudHistoryEntry(entryId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(entryId, 'hist');
    const path = `users/${uid}/history/${safeId}`;
    const ref = doc(db, 'users', uid, 'history', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Record or update a deletion tombstone under `/users/{uid}/tombstones/{tombstoneId}`
   * so deletions propagate deterministically to other synced devices.
   */
  async function recordCloudTombstone(entityType, entityId, deletedAt = Date.now(), user = auth?.currentUser, { knownRemote = undefined, writer = null } = {}) {
    const uid = requireUid(user);
    const safeEntityId = sanitizeDocId(entityId, 'item');
    const tombId = buildTombstoneId(entityType, safeEntityId);
    const path = `users/${uid}/tombstones/${tombId}`;
    const ref = doc(db, 'users', uid, 'tombstones', tombId);

    let existing = knownRemote;
    if (existing === undefined) {
      existing = null;
      try {
        const snap = await getDoc(ref);
        if (snap.exists()) existing = snap.data();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    if (existing && (Number(existing.deletedAt) || 0) >= deletedAt) {
      return { id: tombId, entityType, entityId: safeEntityId, deletedAt: Number(existing.deletedAt) || 0, skipped: true };
    }

    const payload = buildTombstonePayload(
      uid,
      { entityType, entityId: safeEntityId, deletedAt },
      { isNew: !existing, serverTime: serverTimestamp() }
    );
    if (writer) {
      if (existing) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (existing) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, existing ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return { id: tombId, entityType, entityId: safeEntityId, deletedAt, skipped: false };
  }

  /**
   * Delete a stale SyncTombstone document (e.g. when a deleted prompt is restored via Undo).
   */
  async function deleteCloudTombstone(tombstoneId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(tombstoneId, 'tomb');
    const path = `users/${uid}/tombstones/${safeId}`;
    const ref = doc(db, 'users', uid, 'tombstones', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Append an immutable PromptVersion snapshot under `/users/{uid}/promptVersions/{versionId}`.
   */
  async function pushCloudPromptVersion(promptId, version, user = auth?.currentUser, { knownExisting = false, writer = null } = {}) {
    const uid = requireUid(user);
    const versionId = sanitizeDocId(version?.id, 'ver');
    if (knownExisting) return { id: versionId, skipped: true };
    const path = `users/${uid}/promptVersions/${versionId}`;
    const ref = doc(db, 'users', uid, 'promptVersions', versionId);
    const payload = buildPromptVersionPayload(uid, promptId, version, { serverTime: serverTimestamp() });
    if (writer) {
      await writer.set(ref, payload, path);
    } else {
      try {
        await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path, auth);
      }
    }
    return { id: versionId, skipped: false };
  }

  /**
   * Delete a PromptVersion document under `/users/{uid}/promptVersions/{versionId}`.
   */
  async function deleteCloudPromptVersion(versionId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(versionId, 'ver');
    const path = `users/${uid}/promptVersions/${safeId}`;
    const ref = doc(db, 'users', uid, 'promptVersions', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Upsert a VariablePreset document under `/users/{uid}/presets/{presetId}`.
   */
  async function upsertCloudPreset(promptId, preset, user = auth?.currentUser, { knownExisting = null, writer = null } = {}) {
    const uid = requireUid(user);
    const presetId = sanitizeDocId(preset?.id, 'pre');
    const path = `users/${uid}/presets/${presetId}`;
    const ref = doc(db, 'users', uid, 'presets', presetId);

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    const payload = buildVariablePresetPayload(uid, promptId, preset, { isNew: !exists, serverTime: serverTimestamp() });
    if (writer) {
      if (exists) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (exists) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return { id: presetId, ...payload };
  }

  /**
   * Delete a VariablePreset document under `/users/{uid}/presets/{presetId}`.
   */
  async function deleteCloudPreset(presetId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(presetId, 'pre');
    const path = `users/${uid}/presets/${safeId}`;
    const ref = doc(db, 'users', uid, 'presets', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Upsert a PromptChain document under `/users/{uid}/chains/{chainId}`.
   */
  async function upsertCloudChain(chain, user = auth?.currentUser, { knownExisting = null, writer = null } = {}) {
    const uid = requireUid(user);
    const chainId = sanitizeDocId(chain?.id, 'chain');
    const path = `users/${uid}/chains/${chainId}`;
    const ref = doc(db, 'users', uid, 'chains', chainId);

    let exists = knownExisting;
    if (exists === null) {
      try {
        exists = (await getDoc(ref)).exists();
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, path, auth);
      }
    }

    const payload = buildChainPayload(uid, chain, { isNew: !exists, serverTime: serverTimestamp() });
    if (writer) {
      if (exists) await writer.update(ref, payload, path);
      else await writer.set(ref, payload, path);
    } else {
      try {
        if (exists) await updateDoc(ref, payload);
        else await setDoc(ref, payload);
      } catch (error) {
        handleFirestoreError(error, exists ? OperationType.UPDATE : OperationType.CREATE, path, auth);
      }
    }
    return { id: chainId, ...payload };
  }

  /**
   * Delete a PromptChain document under `/users/{uid}/chains/{chainId}`.
   */
  async function deleteCloudChain(chainId, user = auth?.currentUser, { writer = null } = {}) {
    const uid = requireUid(user);
    const safeId = sanitizeDocId(chainId, 'chain');
    const path = `users/${uid}/chains/${safeId}`;
    const ref = doc(db, 'users', uid, 'chains', safeId);
    if (writer) {
      await writer.delete(ref, path);
    } else {
      try {
        await deleteDoc(ref);
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path, auth);
      }
    }
    return true;
  }

  /**
   * Bidirectional sync between local state and Firestore.
   * Pulls cloud records and tombstones, merges deterministically by timestamp,
   * drops tombstoned deletions across devices, pushes newer local changes,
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
    const cloud = await pullCloudState(user, { skipProfileCheck: true });

    const localSettings = localState.settings || {};
    const localPrompts = Array.isArray(localState.library) ? localState.library : [];
    const localFrameworks = Array.isArray(localState.frameworks) ? localState.frameworks : [];
    const localHistory = Array.isArray(localState.history) ? localState.history : [];
    const localTombstones = Array.isArray(localState.tombstones) ? localState.tombstones : [];
    const localPresets = localState.presets && typeof localState.presets === 'object' ? localState.presets : {};
    const localChains = Array.isArray(localState.chains) ? localState.chains : [];

    // 0. Merge tombstones (pruning any stale cloud tombstones superseded by a newer local restore)
    const cloudTombMap = new Map((cloud.tombstones || []).map(t => [t.id, t]));
    const localPromptUpdatedById = new Map(localPrompts.map(p => [sanitizeDocId(p?.id, 'lib'), Number(p?.updatedAt) || 0]));
    const localChainUpdatedById = new Map(localChains.map(c => [sanitizeDocId(c?.id, 'chain'), Number(c?.updatedAt) || 0]));
    const mergedTombstones = mergeTombstones(localTombstones, cloud.tombstones || []).filter(t => {
      if (t.entityType === 'prompt') {
        const localUpdated = localPromptUpdatedById.get(t.entityId) || 0;
        if (localUpdated > t.deletedAt) return false;
      }
      if (t.entityType === 'chain') {
        const localUpdated = localChainUpdatedById.get(t.entityId) || 0;
        if (localUpdated > t.deletedAt) return false;
      }
      return true;
    });
    // Resolve deletions before checking capacity. Never evict existing local work.
    const cloudPromptMap = new Map(cloud.prompts.map(p => [p.id, p]));
    const cloudVersionIds = new Set((cloud.promptVersions || []).map(v => sanitizeDocId(v.id, 'ver')));
    const rawMergedPrompts = direction === 'push'
      ? localPrompts.slice()
      : mergePromptVersions(mergeSavedPrompts(localPrompts, cloud.prompts), cloud.promptVersions || []);

    const { prompts: mergedPrompts } = applyTombstones({ prompts: rawMergedPrompts, tombstones: mergedTombstones });
    if (mergedPrompts.length > LIBRARY_LIMITS.entries) {
      throw new Error(`Sync would exceed the ${LIBRARY_LIMITS.entries}-prompt limit. Make room in your library and retry.`);
    }

    // The user can sign out or switch accounts while a cloud read is pending.
    async function saveLocal(method, data) {
      requireUid(user);
      await writeLocal?.[method]?.(data);
    }
    await saveLocal('saveTombstones', mergedTombstones);

    const writer = createBatchWriter(user);

    let pushedTombstones = 0;
    if (direction === 'push' || direction === 'both') {
      const keptTombIds = new Set(mergedTombstones.map(t => t.id));
      for (const remote of (cloud.tombstones || [])) {
        if (!keptTombIds.has(remote.id)) {
          await deleteCloudTombstone(remote.id, user, { writer });
        }
      }
      for (const t of mergedTombstones) {
        const remote = cloudTombMap.get(t.id);
        if (!remote || t.deletedAt > (Number(remote.deletedAt) || 0)) {
          await recordCloudTombstone(t.entityType, t.entityId, t.deletedAt, user, { knownRemote: remote || null, writer });
          pushedTombstones++;
        }
      }
    }

    // 1. Preferences (only pull cloud over local when local wasn't edited, and skip redundant cloud writes)
    let nextPreferences = localSettings;
    if (direction === 'pull' && cloud.preferences) {
      const patch = extractPortablePatch(cloud.preferences);
      await saveLocal('saveSettings', patch);
      nextPreferences = { ...localSettings, ...patch };
    } else if (direction === 'push' || direction === 'both') {
      if (direction === 'both' && cloud.preferences && !localState.preferLocalSettings) {
        const patch = extractPortablePatch(cloud.preferences);
        await saveLocal('saveSettings', patch);
        nextPreferences = { ...localSettings, ...patch };
      }
      const prefsUnchanged = Boolean(cloud.preferences) && portablePreferencesEqual(nextPreferences, cloud.preferences);
      if (!prefsUnchanged || direction === 'push') {
        await pushPreferences(nextPreferences, user, { knownExisting: Boolean(cloud.preferences), skipProfileCheck: true, writer });
      }
    }

    // 3. Custom / Edited Frameworks (respecting tombstones & newer local edits)
    const cloudFrameworkMap = new Map(cloud.frameworks.map(f => [f.id, f]));
    const rawMergedFrameworks = direction === 'push'
      ? localFrameworks.slice()
      : mergeFrameworks(localFrameworks, cloud.frameworks);

    // 4. Sanitized History (respecting tombstones)
    const cloudHistoryIds = new Set(cloud.history.map(h => h.id));
    const maxHistory = nextPreferences.maxHistoryItems || 20;
    const rawMergedHistory = direction === 'push'
      ? localHistory.slice(0, maxHistory)
      : mergeHistory(localHistory, cloud.history, maxHistory);

    // 5. Variable Presets & 6. Prompt Chains (respecting tombstones)
    const cloudPresetMap = new Map((cloud.presets || []).map(p => [sanitizeDocId(p.id, 'pre'), p]));
    const rawMergedPresets = direction === 'push'
      ? { ...localPresets }
      : mergeVariablePresets(localPresets, cloud.presets || []);

    const cloudChainMap = new Map((cloud.chains || []).map(c => [sanitizeDocId(c.id, 'chain'), c]));
    const rawMergedChains = direction === 'push'
      ? localChains.slice()
      : mergeChains(localChains, cloud.chains || []);

    const applied = applyTombstones({
      frameworks: rawMergedFrameworks,
      history: rawMergedHistory,
      presets: rawMergedPresets,
      chains: rawMergedChains,
      tombstones: mergedTombstones
    });
    const mergedFrameworks = applied.frameworks;
    const mergedHistory = applied.history;
    const mergedPresets = applied.presets;
    const mergedChains = applied.chains;

    if (direction === 'pull' || direction === 'both') {
      await saveLocal('saveLibrary', mergedPrompts);
      await saveLocal('saveFrameworks', mergedFrameworks);
      await saveLocal('saveHistory', mergedHistory);
      await saveLocal('savePresets', mergedPresets);
      await saveLocal('saveChains', mergedChains);
    }

    // Remove shadowed cloud docs (prompts, orphaned versions, frameworks, history, presets)
    let deletedRemote = 0;
    if (direction === 'push' || direction === 'both') {
      const deletedPromptIds = new Set();
      for (const p of cloud.prompts) {
        const safeId = sanitizeDocId(p.id, 'lib');
        const key = `prompt:${safeId}`;
        if (applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= (Number(p.clientUpdatedAt) || 0)) {
          await deleteCloudPrompt(p.id, user, { writer });
          deletedPromptIds.add(safeId);
          deletedRemote++;
        }
      }
      // Clean up orphaned promptVersions belonging to tombstoned prompts
      for (const ver of (cloud.promptVersions || [])) {
        const safePid = sanitizeDocId(ver.promptId, 'lib');
        const key = `prompt:${safePid}`;
        if (deletedPromptIds.has(safePid) || (applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= (Number(ver.savedAt) || 0))) {
          await deleteCloudPromptVersion(ver.id, user, { writer });
          cloudVersionIds.delete(sanitizeDocId(ver.id, 'ver'));
          deletedRemote++;
        }
      }
      const survivingFrameworkIds = new Set(mergedFrameworks.map(f => sanitizeDocId(f.id, 'fw')));
      for (const fw of cloud.frameworks) {
        const safeId = sanitizeDocId(fw.id, 'fw');
        const key = `framework:${safeId}`;
        if (!survivingFrameworkIds.has(safeId) && applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= toMillis(fw.updatedAt)) {
          await deleteCloudFramework(fw.id, user, { writer });
          deletedRemote++;
        }
      }
      for (const h of cloud.history) {
        const key = `history:${sanitizeDocId(h.id, 'hist')}`;
        if (applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= (Number(h.clientTimestamp) || 0)) {
          await deleteCloudHistoryEntry(h.id, user, { writer });
          deletedRemote++;
        }
      }
      for (const pre of (cloud.presets || [])) {
        const key = `preset:${sanitizeDocId(pre.id, 'pre')}`;
        if (applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= (Number(pre.clientUpdatedAt) || 0)) {
          await deleteCloudPreset(pre.id, user, { writer });
          deletedRemote++;
        }
      }
      for (const ch of (cloud.chains || [])) {
        const key = `chain:${sanitizeDocId(ch.id, 'chain')}`;
        if (applied.shadowedMap.has(key) && applied.shadowedMap.get(key) >= (Number(ch.clientUpdatedAt) || 0)) {
          await deleteCloudChain(ch.id, user, { writer });
          deletedRemote++;
        }
      }
    }

    let pushedPrompts = 0;
    let pushedVersions = 0;
    if (direction === 'push' || direction === 'both') {
      for (const prompt of mergedPrompts.slice(0, SCHEMA_LIMITS.SYNC_PROMPTS_LIMIT)) {
        const safeId = sanitizeDocId(prompt.id, 'lib');
        const remote = cloudPromptMap.get(safeId);
        const localUpdated = Number(prompt.updatedAt) || 0;
        const remoteUpdated = Number(remote?.clientUpdatedAt) || 0;
        const pinChanged = Boolean(prompt.pinned) !== Boolean(remote?.pinned);
        if (!remote || localUpdated > remoteUpdated || pinChanged || direction === 'push') {
          await upsertCloudPrompt({ ...prompt, id: safeId }, user, { knownExisting: Boolean(remote), writer });
          pushedPrompts++;
        }
        // Push immutable version snapshots not yet in Firestore
        const versions = Array.isArray(prompt.versions) ? prompt.versions : [];
        for (const ver of versions) {
          if (pushedVersions >= SCHEMA_LIMITS.SYNC_VERSIONS_LIMIT) break;
          if (!ver?.id || !ver?.text) continue;
          const safeVerId = sanitizeDocId(ver.id, 'ver');
          if (!cloudVersionIds.has(safeVerId)) {
            await pushCloudPromptVersion(safeId, { ...ver, id: safeVerId }, user, { knownExisting: false, writer });
            cloudVersionIds.add(safeVerId);
            pushedVersions++;
          }
        }
      }
    }

    let pushedFrameworks = 0;
    if (direction === 'push' || direction === 'both') {
      for (const fw of mergedFrameworks.slice(0, SCHEMA_LIMITS.SYNC_FRAMEWORKS_LIMIT)) {
        const safeId = sanitizeDocId(fw.id, 'fw');
        const remote = cloudFrameworkMap.get(safeId);
        const changed = !remote
          || remote.name !== fw.name
          || (remote.tagline || '') !== (fw.tagline || '')
          || (remote.icon || 'wand') !== (fw.icon || 'wand')
          || (remote.systemPrompt || '') !== (fw.systemPrompt || '')
          || (remote.template || '') !== (fw.template || '');
        if (changed || direction === 'push') {
          await upsertCloudFramework({ ...fw, id: safeId }, user, { knownExisting: Boolean(remote), writer });
          pushedFrameworks++;
        }
      }
    }

    let pushedHistory = 0;
    if (direction === 'push' || direction === 'both') {
      for (const entry of mergedHistory.slice(0, SCHEMA_LIMITS.SYNC_HISTORY_LIMIT)) {
        const safeId = sanitizeDocId(entry.id, 'hist');
        if (!cloudHistoryIds.has(safeId)) {
          await pushCloudHistoryEntry({ ...entry, id: safeId }, user, { knownExisting: false, writer });
          pushedHistory++;
        }
      }
    }

    let pushedPresets = 0;
    if (direction === 'push' || direction === 'both') {
      for (const [promptId, list] of Object.entries(mergedPresets)) {
        if (!Array.isArray(list)) continue;
        for (const preset of list) {
          if (pushedPresets >= SCHEMA_LIMITS.SYNC_PRESETS_LIMIT) break;
          const safeId = sanitizeDocId(preset.id, 'pre');
          const remote = cloudPresetMap.get(safeId);
          const localUpdated = Number(preset.updatedAt) || 0;
          const remoteUpdated = Number(remote?.clientUpdatedAt) || 0;
          if (!remote || localUpdated > remoteUpdated || direction === 'push') {
            await upsertCloudPreset(promptId, { ...preset, id: safeId }, user, { knownExisting: Boolean(remote), writer });
            pushedPresets++;
          }
        }
      }
    }

    let pushedChains = 0;
    if (direction === 'push' || direction === 'both') {
      for (const chain of mergedChains.slice(0, SCHEMA_LIMITS.SYNC_CHAINS_LIMIT)) {
        const safeId = sanitizeDocId(chain.id, 'chain');
        const remote = cloudChainMap.get(safeId);
        const localUpdated = Number(chain.updatedAt) || 0;
        const remoteUpdated = Number(remote?.clientUpdatedAt) || 0;
        const pinChanged = Boolean(chain.pinned) !== Boolean(remote?.pinned);
        if (!remote || localUpdated > remoteUpdated || pinChanged || direction === 'push') {
          await upsertCloudChain({ ...chain, id: safeId }, user, { knownExisting: Boolean(remote), writer });
          pushedChains++;
        }
      }
    }

    await writer.flush();
    requireUid(user);
    const totalVersions = mergedPrompts.reduce((sum, p) => sum + (Array.isArray(p.versions) ? p.versions.length : 0), 0);
    const totalPresets = Object.values(mergedPresets).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0);

    return {
      uid,
      direction,
      syncedAt: Date.now(),
      counts: {
        prompts: mergedPrompts.length,
        versions: totalVersions,
        presets: totalPresets,
        chains: mergedChains.length,
        frameworks: mergedFrameworks.length,
        history: mergedHistory.length,
        tombstones: mergedTombstones.length,
        pushedPrompts,
        pushedVersions,
        pushedPresets,
        pushedChains,
        pushedFrameworks,
        pushedHistory,
        pushedTombstones,
        deletedRemote
      },
      merged: {
        settings: nextPreferences,
        library: mergedPrompts,
        frameworks: mergedFrameworks,
        history: mergedHistory,
        tombstones: mergedTombstones,
        presets: mergedPresets,
        chains: mergedChains
      }
    };
  }

  return {
    auth,
    firebaseConfig,
    signInWithGoogle,
    supportsGoogleSignIn: Boolean(supportsGoogleSignIn),
    signUpWithEmail,
    signInWithEmail,
    sendPasswordReset,
    resendVerificationEmail,
    refreshEmailVerification,
    updateUserDisplayName,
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
    recordCloudTombstone,
    deleteCloudTombstone,
    pushCloudPromptVersion,
    deleteCloudPromptVersion,
    upsertCloudPreset,
    deleteCloudPreset,
    upsertCloudChain,
    deleteCloudChain,
    syncAll
  };
}
