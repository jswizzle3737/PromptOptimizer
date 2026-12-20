/**
 * Cloud Sync section controller for PromptOptimizer Settings (options/options.html).
 * Handles Google Sign-In, auth readiness gating, bidirectional Firestore sync
 * (including tombstones, prompt versions, and variable presets), auto-sync on edits,
 * and throttled background sync on tab focus without ever touching API keys.
 */

import { firebaseSync, formatFirebaseUserError } from '../shared/firebase-sync.js';

const AUTOSYNC_KEY = 'promptcraft_cloud_autosync';
const FOCUS_SYNC_COOLDOWN_MS = 30000;
const AUTOSYNC_DEBOUNCE_MS = 2200;

function readAutoSyncPref() {
  try {
    const raw = localStorage.getItem(AUTOSYNC_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

function writeAutoSyncPref(enabled) {
  try {
    localStorage.setItem(AUTOSYNC_KEY, enabled ? '1' : '0');
  } catch {}
}

export function initCloudSyncUI({
  getSettings,
  getLibrary,
  getFrameworks,
  getHistory,
  getTombstones,
  getPresets,
  getChains,
  writeUserData,
  onSynced,
  toast
}) {
  const $ = id => document.getElementById(id);
  const signedOutBox = $('cloud-signed-out');
  const signedInBox = $('cloud-signed-in');
  const signInBtn = $('cloud-signin-btn');
  const signOutBtn = $('cloud-signout-btn');
  const syncNowBtn = $('cloud-sync-btn');
  const pullBtn = $('cloud-pull-btn');
  const pushBtn = $('cloud-push-btn');
  const autoSyncToggle = $('cloud-autosync-toggle');
  const userName = $('cloud-user-name');
  const userEmail = $('cloud-user-email');
  const userAvatar = $('cloud-user-avatar');
  const syncStatus = $('cloud-sync-status');
  const syncCounts = $('cloud-sync-counts');

  if (!signedOutBox || !signedInBox || !signInBtn) {
    return { scheduleAutoSync: () => {}, runSync: async () => {} };
  }

  let currentUser = null;
  let authReady = false;
  let busy = false;
  let queued = false;
  let localSettingsDirty = false;
  let lastSyncAt = 0;
  let autoSyncTimer = null;

  if (autoSyncToggle) {
    autoSyncToggle.checked = readAutoSyncPref();
    autoSyncToggle.addEventListener('change', () => {
      writeAutoSyncPref(autoSyncToggle.checked);
    });
  }

  function isAutoSyncEnabled() {
    return autoSyncToggle ? autoSyncToggle.checked : true;
  }

  function setStatus(message, isError = false) {
    if (!syncStatus) return;
    syncStatus.textContent = message;
    syncStatus.dataset.state = isError ? 'error' : 'ok';
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    for (const btn of [signInBtn, signOutBtn, syncNowBtn, pullBtn, pushBtn]) {
      if (btn) btn.disabled = nextBusy || !authReady;
    }
  }

  function renderAuthState() {
    const signedIn = Boolean(authReady && currentUser);
    signedOutBox.hidden = signedIn;
    signedInBox.hidden = !signedIn;

    if (signedIn) {
      userName.textContent = currentUser.displayName || 'Signed in';
      userEmail.textContent = currentUser.email || '';
      if (currentUser.photoURL) {
        userAvatar.src = currentUser.photoURL;
        userAvatar.hidden = false;
      } else {
        userAvatar.hidden = true;
      }
      if (!syncStatus.textContent || syncStatus.textContent === 'Checking Firebase session…') {
        setStatus('Connected to Firebase. Ready to sync.');
      }
    } else if (authReady) {
      setStatus('Sign in with Google to sync prompts, versions, variable presets, frameworks, portable preferences, and sanitized history.');
      if (syncCounts) syncCounts.textContent = '';
    }
    setBusy(busy);
  }

  async function runSync(direction = 'both', { silent = false } = {}) {
    if (!authReady || !currentUser || busy) return;
    setBusy(true);
    const label = direction === 'pull'
      ? 'Pulling from cloud…'
      : direction === 'push'
        ? 'Pushing to cloud…'
        : 'Syncing with Firebase…';
    setStatus(label);
    try {
      const [settings, library, frameworks, history, tombstones, presets, chains] = await Promise.all([
        getSettings(),
        getLibrary(),
        getFrameworks(),
        getHistory(),
        getTombstones ? getTombstones() : Promise.resolve([]),
        getPresets ? getPresets() : Promise.resolve({}),
        getChains ? getChains() : Promise.resolve([])
      ]);

      const preferLocalSettings = localSettingsDirty && direction !== 'pull';
      const report = await firebaseSync.syncAll({
        user: currentUser,
        direction,
        localState: { settings, library, frameworks, history, tombstones, presets, chains, preferLocalSettings },
        writeLocal: {
          saveSettings: patch => writeUserData('saveSettings', patch),
          saveLibrary: items => writeUserData('replaceLibrary', items),
          saveFrameworks: items => writeUserData('saveFrameworks', items),
          saveHistory: items => writeUserData('replaceHistory', items),
          saveTombstones: items => writeUserData('replaceTombstones', items),
          savePresets: map => writeUserData('replaceAllPresets', map),
          saveChains: items => writeUserData('replaceChains', items)
        }
      });

      if (preferLocalSettings || direction === 'pull' || direction === 'push') {
        localSettingsDirty = false;
      }
      lastSyncAt = report.syncedAt || Date.now();
      const timeStr = new Date(lastSyncAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus(`Last synced at ${timeStr}.`);
      if (syncCounts) {
        const versionsPart = report.counts.versions ? ` (${report.counts.versions} versions)` : '';
        const presetsPart = report.counts.presets ? ` · ${report.counts.presets} presets` : '';
        const chainsPart = report.counts.chains ? ` · ${report.counts.chains} chains` : '';
        syncCounts.textContent =
          `${report.counts.prompts} saved prompts${versionsPart}${presetsPart}${chainsPart} · ${report.counts.frameworks} frameworks · ${report.counts.history} history entries`;
      }
      await onSynced?.(report);
      if (!silent) toast?.('Cloud sync complete');
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      setStatus(msg, true);
      if (!silent) toast?.(msg, 'danger');
    } finally {
      setBusy(false);
      if (queued && authReady && currentUser && isAutoSyncEnabled()) {
        queued = false;
        scheduleAutoSync();
      }
    }
  }

  function scheduleAutoSync(kind = 'edit') {
    if (kind === 'settings') localSettingsDirty = true;
    if (!authReady || !currentUser || !isAutoSyncEnabled()) return;
    if (busy) {
      queued = true;
      return;
    }
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      if (!authReady || !currentUser || !isAutoSyncEnabled()) return;
      if (busy) {
        queued = true;
        return;
      }
      runSync('both', { silent: true });
    }, AUTOSYNC_DEBOUNCE_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!authReady || !currentUser || busy || !isAutoSyncEnabled()) return;
    if (Date.now() - lastSyncAt < FOCUS_SYNC_COOLDOWN_MS) return;
    runSync('both', { silent: true });
  });

  let signInInProgress = false;

  signInBtn.addEventListener('click', async () => {
    if (!authReady || busy) return;
    signInInProgress = true;
    setBusy(true);
    setStatus('Opening Google sign-in…');
    let signedInUser = null;
    try {
      const cred = await firebaseSync.signInWithGoogle();
      signedInUser = cred?.user ?? null;
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      setStatus(msg, true);
      toast?.(msg, 'danger');
      signInInProgress = false;
      setBusy(false);
      return;
    }

    if (!signedInUser) {
      signInInProgress = false;
      setBusy(false);
      return;
    }

    currentUser = signedInUser;
    renderAuthState();
    try {
      await firebaseSync.ensureUserProfile(signedInUser);
      toast?.('Signed in with Google');
      signInInProgress = false;
      setBusy(false);
      if (isAutoSyncEnabled()) {
        await runSync('both', { silent: true });
      }
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      signInInProgress = false;
      setBusy(false);
      setStatus(`Signed in, but initial sync failed: ${msg}`, true);
      toast?.(msg, 'danger');
    }
  });

  signOutBtn?.addEventListener('click', async () => {
    if (!authReady || busy) return;
    clearTimeout(autoSyncTimer);
    setBusy(true);
    try {
      await firebaseSync.logOut();
      currentUser = null;
      lastSyncAt = 0;
      renderAuthState();
      toast?.('Signed out of cloud sync', 'neutral');
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      setStatus(msg, true);
      toast?.(msg, 'danger');
    } finally {
      setBusy(false);
    }
  });

  syncNowBtn?.addEventListener('click', () => runSync('both'));
  pullBtn?.addEventListener('click', () => runSync('pull'));
  pushBtn?.addEventListener('click', () => runSync('push'));

  setStatus('Checking Firebase session…');
  setBusy(true);

  firebaseSync.subscribeAuth(user => {
    authReady = true;
    currentUser = user;
    if (signInInProgress) {
      renderAuthState();
      return;
    }
    if (!busy) setBusy(false);
    renderAuthState();
    if (user && isAutoSyncEnabled() && Date.now() - lastSyncAt >= FOCUS_SYNC_COOLDOWN_MS) {
      runSync('both', { silent: true });
    }
  }, error => {
    authReady = true;
    signInInProgress = false;
    setBusy(false);
    setStatus(formatFirebaseUserError(error, firebaseSync.firebaseConfig), true);
  });

  return { scheduleAutoSync, runSync };
}
