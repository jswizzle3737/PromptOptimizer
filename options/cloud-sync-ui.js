/**
 * Cloud Sync section controller for PromptOptimizer Settings (options/options.html).
 * Handles email/password sign-in, account creation, password reset, email verification,
 * auth readiness gating, bidirectional Firestore sync, and clean error reporting without
 * exposing API keys or credentials.
 *
 * Google popup sign-in is not offered here: Manifest V3 extension pages cannot load the
 * remotely hosted scripts it needs. The bundled SDK is firebase/auth/web-extension.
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
  const verifyBox = $('cloud-verify');
  const authForm = $('cloud-auth-form');
  const authTitle = $('cloud-auth-title');
  const nameField = $('cloud-name-field');
  const nameInput = $('cloud-name');
  const emailInput = $('cloud-email');
  const passwordInput = $('cloud-password');
  const passwordHint = $('cloud-password-hint');
  const submitBtn = $('cloud-signin-btn');
  const submitLabel = $('cloud-submit-label');
  const modeBtn = $('cloud-mode-btn');
  const resetBtn = $('cloud-reset-btn');
  const verifyEmail = $('cloud-verify-email');
  const verifyCheckBtn = $('cloud-verify-check-btn');
  const verifyResendBtn = $('cloud-verify-resend-btn');
  const verifySignOutBtn = $('cloud-verify-signout-btn');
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

  if (!signedOutBox || !signedInBox || !authForm || !submitBtn) {
    return { scheduleAutoSync: () => {}, runSync: async () => {} };
  }

  let mode = 'signin';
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

  const allButtons = [
    submitBtn, modeBtn, resetBtn, verifyCheckBtn, verifyResendBtn, verifySignOutBtn,
    signOutBtn, syncNowBtn, pullBtn, pushBtn
  ];

  function reportError(error) {
    const msg = formatFirebaseUserError(error, { ...firebaseSync.firebaseConfig, authProvider: 'password' });
    setStatus(msg, true);
    toast?.(msg, 'danger');
  }

  function setBusy(nextBusy) {
    busy = nextBusy;
    for (const btn of allButtons) {
      if (btn) btn.disabled = nextBusy || !authReady;
    }
    for (const input of [nameInput, emailInput, passwordInput]) {
      if (input) input.disabled = nextBusy || !authReady;
    }
  }

  function isVerified(user) {
    return Boolean(user?.emailVerified === true);
  }

  function setMode(nextMode) {
    mode = nextMode;
    const signup = mode === 'signup';
    if (authTitle) authTitle.textContent = signup ? 'Create your account' : 'Sign in to sync';
    if (nameField) nameField.hidden = !signup;
    if (passwordHint) passwordHint.hidden = !signup;
    if (passwordInput) passwordInput.autocomplete = signup ? 'new-password' : 'current-password';
    if (submitLabel) submitLabel.textContent = signup ? 'Create account' : 'Sign in';
    if (modeBtn) modeBtn.textContent = signup ? 'I already have an account' : 'Create an account';
    if (resetBtn) resetBtn.hidden = signup;
  }

  function renderAuthState() {
    const signedIn = Boolean(authReady && currentUser);
    const verified = signedIn && isVerified(currentUser);
    signedOutBox.hidden = signedIn;
    if (verifyBox) verifyBox.hidden = !signedIn || verified;
    signedInBox.hidden = !verified;

    if (verified) {
      userName.textContent = currentUser.displayName || 'Signed in';
      userEmail.textContent = currentUser.email || '';
      if (/^https:\/\//i.test(currentUser.photoURL || '')) {
        userAvatar.src = currentUser.photoURL;
        userAvatar.hidden = false;
      } else {
        userAvatar.hidden = true;
      }
      if (!syncStatus.textContent || syncStatus.textContent === 'Checking Firebase session…') {
        setStatus('Connected to Firebase. Ready to sync.');
      }
    } else if (signedIn) {
      if (verifyEmail) verifyEmail.textContent = currentUser.email || 'your email address';
    } else if (authReady) {
      setStatus('Sign in with your email to sync prompts, versions, variable presets, frameworks, portable preferences, and sanitized history.');
      if (syncCounts) syncCounts.textContent = '';
    }
    setBusy(busy);
  }

  function syncAfterSignIn() {
    if (isVerified(currentUser) && isAutoSyncEnabled()) runSync('both', { silent: true });
  }

  async function afterSignIn(user, message) {
    currentUser = user;
    if (isVerified(user)) {
      await firebaseSync.ensureUserProfile(user);
      setStatus('Connected to Firebase. Ready to sync.');
    } else {
      setStatus('Check your inbox to confirm your email address.');
    }
    if (passwordInput) passwordInput.value = '';
    renderAuthState();
    toast?.(message);
  }

  async function runSync(direction = 'both', { silent = false } = {}) {
    if (!authReady || !isVerified(currentUser) || busy) return;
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
    if (!authReady || !isVerified(currentUser) || !isAutoSyncEnabled()) return;
    if (busy) {
      queued = true;
      return;
    }
    clearTimeout(autoSyncTimer);
    autoSyncTimer = setTimeout(() => {
      autoSyncTimer = null;
      if (!authReady || !isVerified(currentUser) || !isAutoSyncEnabled()) return;
      if (busy) {
        queued = true;
        return;
      }
      runSync('both', { silent: true });
    }, AUTOSYNC_DEBOUNCE_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (!authReady || !isVerified(currentUser) || busy || !isAutoSyncEnabled()) return;
    if (Date.now() - lastSyncAt < FOCUS_SYNC_COOLDOWN_MS) return;
    runSync('both', { silent: true });
  });

  let signingIn = false;

  authForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!authReady || busy) return;
    signingIn = true;
    const email = emailInput?.value ?? '';
    const password = passwordInput?.value ?? '';
    setBusy(true);
    setStatus(mode === 'signup' ? 'Creating your account…' : 'Signing in…');
    try {
      if (mode === 'signup') {
        const cred = await firebaseSync.signUpWithEmail(email, password, nameInput?.value ?? '');
        await afterSignIn(cred.user, 'Account created. Check your inbox to confirm your email.');
      } else {
        const cred = await firebaseSync.signInWithEmail(email, password);
        await afterSignIn(cred.user, 'Signed in');
      }
    } catch (error) {
      reportError(error);
    } finally {
      if (passwordInput) passwordInput.value = '';
      signingIn = false;
      setBusy(false);
    }
    syncAfterSignIn();
  });

  modeBtn?.addEventListener('click', () => {
    setMode(mode === 'signup' ? 'signin' : 'signup');
    setStatus(mode === 'signup'
      ? 'Create an account with your email. We will send a link to confirm it.'
      : 'Sign in with your email to sync prompts, frameworks, portable preferences, and sanitized history.');
    emailInput?.focus();
  });

  resetBtn?.addEventListener('click', async () => {
    if (!authReady || busy) return;
    const email = (emailInput?.value ?? '').trim();
    if (!email) {
      setStatus('Enter your email above, then choose "Forgot password?" again.', true);
      emailInput?.focus();
      return;
    }
    setBusy(true);
    try {
      await firebaseSync.sendPasswordReset(email);
      // Same message whether or not the account exists, so the form cannot be used to probe emails.
      setStatus(`If an account exists for ${email}, a reset link is on its way.`);
      toast?.('Password reset email sent');
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  });

  verifyCheckBtn?.addEventListener('click', async () => {
    if (!authReady || busy || !currentUser) return;
    setBusy(true);
    try {
      const verified = await firebaseSync.refreshEmailVerification();
      if (verified) {
        await afterSignIn(firebaseSync.auth?.currentUser || currentUser, 'Email confirmed');
      } else {
        setStatus('Your email is not confirmed yet. Open the link in the email we sent, then try again.', true);
      }
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
    syncAfterSignIn();
  });

  verifyResendBtn?.addEventListener('click', async () => {
    if (!authReady || busy || !currentUser) return;
    setBusy(true);
    try {
      await firebaseSync.resendVerificationEmail();
      setStatus(`Sent a new confirmation link to ${currentUser.email || 'your email'}.`);
      toast?.('Confirmation email sent');
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  });

  async function signOut() {
    if (!authReady || busy) return;
    setBusy(true);
    clearTimeout(autoSyncTimer);
    queued = false;
    try {
      await firebaseSync.logOut();
      currentUser = null;
      lastSyncAt = 0;
      setMode('signin');
      renderAuthState();
      toast?.('Signed out of cloud sync', 'neutral');
    } catch (error) {
      reportError(error);
    } finally {
      setBusy(false);
    }
  }

  signOutBtn?.addEventListener('click', signOut);
  verifySignOutBtn?.addEventListener('click', signOut);
  syncNowBtn?.addEventListener('click', () => runSync('both'));
  pullBtn?.addEventListener('click', () => runSync('pull'));
  pushBtn?.addEventListener('click', () => runSync('push'));

  setMode('signin');
  setStatus('Checking Firebase session…');
  let initializing = true;
  setBusy(true);

  firebaseSync.subscribeAuth(user => {
    authReady = true;
    currentUser = user;
    if (signingIn) {
      renderAuthState();
      return;
    }
    // The first auth result ends startup's busy state; later ones must not clear an action in progress.
    if (initializing || !busy) {
      initializing = false;
      setBusy(false);
    }
    renderAuthState();
    if (isVerified(user) && isAutoSyncEnabled() && Date.now() - lastSyncAt >= FOCUS_SYNC_COOLDOWN_MS) {
      runSync('both', { silent: true });
    }
  }, error => {
    authReady = true;
    signingIn = false;
    initializing = false;
    setBusy(false);
    setStatus(formatFirebaseUserError(error, firebaseSync.firebaseConfig), true);
  });

  return { scheduleAutoSync, runSync };
}
