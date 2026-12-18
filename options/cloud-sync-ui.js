/**
 * Cloud Sync section controller for PromptOptimizer Settings (options/options.html).
 * Handles Google Sign-In, auth readiness gating, bidirectional Firestore sync,
 * and clean error reporting without exposing API keys or credentials.
 */

import { firebaseSync, formatFirebaseUserError } from '../shared/firebase-sync.js';

export function initCloudSyncUI({
  getSettings,
  getLibrary,
  getFrameworks,
  getHistory,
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
  const userName = $('cloud-user-name');
  const userEmail = $('cloud-user-email');
  const userAvatar = $('cloud-user-avatar');
  const syncStatus = $('cloud-sync-status');
  const syncCounts = $('cloud-sync-counts');

  if (!signedOutBox || !signedInBox || !signInBtn) return;

  let currentUser = null;
  let authReady = false;
  let busy = false;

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
      setStatus('Sign in with Google to sync prompts, frameworks, portable preferences, and sanitized history.');
      if (syncCounts) syncCounts.textContent = '';
    }
    setBusy(busy);
  }

  async function runSync(direction) {
    if (!authReady || !currentUser || busy) return;
    setBusy(true);
    const label = direction === 'pull' ? 'Pulling from cloud…' : direction === 'push' ? 'Pushing to cloud…' : 'Syncing with Firebase…';
    setStatus(label);
    try {
      const [settings, library, frameworks, history] = await Promise.all([
        getSettings(),
        getLibrary(),
        getFrameworks(),
        getHistory()
      ]);

      const report = await firebaseSync.syncAll({
        user: currentUser,
        direction,
        localState: { settings, library, frameworks, history },
        writeLocal: {
          saveSettings: patch => writeUserData('saveSettings', patch),
          saveLibrary: items => writeUserData('replaceLibrary', items),
          saveFrameworks: items => writeUserData('saveFrameworks', items),
          saveHistory: items => writeUserData('replaceHistory', items)
        }
      });

      const timeStr = new Date(report.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setStatus(`Last synced at ${timeStr}.`);
      if (syncCounts) {
        syncCounts.textContent =
          `${report.counts.prompts} saved prompts · ${report.counts.frameworks} frameworks · ${report.counts.history} history entries`;
      }
      await onSynced?.(report);
      toast?.('Cloud sync complete');
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      setStatus(msg, true);
      toast?.(msg, 'danger');
    } finally {
      setBusy(false);
    }
  }

  signInBtn.addEventListener('click', async () => {
    if (!authReady || busy) return;
    setBusy(true);
    setStatus('Opening Google sign-in…');
    try {
      const cred = await firebaseSync.signInWithGoogle();
      if (cred?.user) {
        currentUser = cred.user;
        await firebaseSync.ensureUserProfile(cred.user);
        renderAuthState();
        toast?.('Signed in with Google');
      }
    } catch (error) {
      const msg = formatFirebaseUserError(error, firebaseSync.firebaseConfig);
      setStatus(msg, true);
      toast?.(msg, 'danger');
    } finally {
      setBusy(false);
    }
  });

  signOutBtn?.addEventListener('click', async () => {
    if (!authReady || busy) return;
    setBusy(true);
    try {
      await firebaseSync.logOut();
      currentUser = null;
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
    setBusy(false);
    renderAuthState();
  });
}
