/**
 * Cloud sync & Firebase authentication controller for the PromptOptimizer web companion.
 * Encapsulates auth state, connection status indicator, debounced auto-sync,
 * offline queueing, and visibility focus sync.
 */

import { formatFirebaseUserError, getFirebaseAuthHelp } from '../shared/firebase-sync-core.js';
import { $, type ToastFn } from './ui-helpers';
import type {
  SavedPromptItem,
  FrameworkItem,
  HistoryItem,
  SyncTombstoneItem,
  VariablePreset,
  PromptChainItem
} from './local-store';

const AUTO_SYNC_KEY = 'po_companion_auto_sync';
const AUTO_SYNC_DELAY_MS = 3500;
const FOCUS_SYNC_COOLDOWN_MS = 120_000;

type DotState = 'local' | 'pending' | 'syncing' | 'ok' | 'error' | 'offline';
export type SettingsRecord = Record<string, unknown>;

export interface SyncUser {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  displayName?: string | null;
  photoURL?: string | null;
  getIdToken?: (forceRefresh?: boolean) => Promise<string>;
}

export interface SyncReport {
  syncedAt: number;
  counts: {
    prompts: number;
    frameworks: number;
    history: number;
    chains?: number;
    versions?: number;
    presets?: number;
    deletedRemote?: number;
  };
}

export interface CloudSyncClient {
  firebaseConfig?: { projectId?: string; authDomain?: string; firestoreDatabaseId?: string };
  getConnectionState?: () => string;
  onConnectionStateChange?: (cb: (state: string) => void) => () => void;
  subscribeAuth: (cb: (user: SyncUser | null) => void, onError?: (err: Error) => void) => unknown;
  signInWithGoogle?: () => Promise<{ user?: SyncUser | null } | null>;
  supportsGoogleSignIn?: boolean;
  signUpWithEmail?: (email: string, password: string, displayName?: string) => Promise<{ user?: SyncUser | null }>;
  signInWithEmail?: (email: string, password: string) => Promise<{ user?: SyncUser | null }>;
  sendPasswordReset?: (email: string) => Promise<void>;
  resendVerificationEmail?: () => Promise<void>;
  refreshEmailVerification?: () => Promise<boolean>;
  updateUserDisplayName?: (displayName: string) => Promise<string>;
  ensureUserProfile: (user: SyncUser) => Promise<unknown>;
  syncAll: (args: {
    user: SyncUser;
    direction: 'both' | 'pull' | 'push';
    localState: Record<string, unknown>;
    writeLocal: Record<string, (val: unknown) => Promise<unknown>>;
  }) => Promise<SyncReport>;
  logOut: () => Promise<unknown>;
}

export interface SyncControllerDeps {
  cloudSync: CloudSyncClient;
  toast: ToastFn;
  applyThemeId: (themeId: string) => void;
  renderAllViews: () => void;
  store: {
    loadSettings: () => SettingsRecord;
    saveLocalSettings: (patch: SettingsRecord) => SettingsRecord;
    loadLibrary: () => SavedPromptItem[];
    saveLocalLibrary: (items: SavedPromptItem[]) => void;
    loadFrameworks: () => FrameworkItem[];
    saveLocalFrameworks: (items: FrameworkItem[]) => void;
    loadHistory: () => HistoryItem[];
    saveLocalHistory: (items: HistoryItem[]) => void;
    loadTombstones: () => SyncTombstoneItem[];
    saveLocalTombstones: (items: SyncTombstoneItem[]) => void;
    loadAllPresets: () => Record<string, VariablePreset[]>;
    saveAllPresets: (map: Record<string, VariablePreset[]>) => void;
    loadChains: () => PromptChainItem[];
    saveLocalChains: (items: PromptChainItem[]) => void;
  };
}

export interface SyncController {
  init: () => void;
  isSignedIn: () => boolean;
  getIdToken: () => Promise<string | null>;
  markSettingsDirty: () => void;
  scheduleAutoSync: (reason?: string) => void;
  runCloudSync: (direction?: 'both' | 'pull' | 'push', opts?: { silent?: boolean }) => Promise<void>;
  handleSignIn: () => Promise<void>;
  handleSignOut: () => Promise<void>;
}

function isRunningInIframe(): boolean {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
}

export function createSyncController(deps: SyncControllerDeps): SyncController {
  const { cloudSync, toast, applyThemeId, renderAllViews, store } = deps;

  let currentUser: SyncUser | null = null;
  let authReady = false;
  let syncBusy = false;
  let signInInProgress = false;
  let lastSyncAt = 0;
  let autoSyncEnabled = (() => {
    try {
      return localStorage.getItem(AUTO_SYNC_KEY) !== '0';
    } catch {
      return true;
    }
  })();
  let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;
  let autoSyncQueued = false;
  let settingsDirtyGen = 0;
  let lastSyncedSettingsGen = 0;
  let verifiedOverrideUid: string | null = null;
  let displayNameOverride: { uid: string; name: string } | null = null;

  function clearUserOverrides() {
    verifiedOverrideUid = null;
    displayNameOverride = null;
  }

  function isUserEmailVerified(user: SyncUser | null): boolean {
    if (!user) return false;
    if (verifiedOverrideUid === user.uid) return true;
    return user.emailVerified !== false;
  }

  function getUserDisplayName(user: SyncUser | null): string | null | undefined {
    if (!user) return '';
    if (displayNameOverride && displayNameOverride.uid === user.uid) {
      return displayNameOverride.name;
    }
    return user.displayName;
  }

  function getAuthErrorContext(authProvider?: 'google' | 'password') {
    const base = cloudSync.firebaseConfig || {};
    const hostname = typeof window !== 'undefined' ? window.location?.hostname || '' : '';
    const currentUrl = typeof window !== 'undefined' ? window.location?.href || '' : '';
    return {
      ...base,
      hostname,
      currentUrl,
      inIframe: isRunningInIframe(),
      authProvider
    };
  }

  function setSyncHelpLink(help: { label: string; href: string } | null) {
    const linkEl = document.getElementById('sync-help-link') as HTMLAnchorElement | null;
    if (!linkEl) return;
    if (help && help.href) {
      linkEl.textContent = help.label;
      linkEl.href = help.href;
      linkEl.hidden = false;
    } else {
      linkEl.textContent = '';
      linkEl.removeAttribute('href');
      linkEl.hidden = true;
    }
  }

  function setSyncStatus(text: string, dotState: DotState = 'ok') {
    const statusEl = $('sync-status-text');
    const dotEl = $('sync-dot');
    statusEl.textContent = text;
    statusEl.dataset.state = dotState === 'error' || dotState === 'offline' ? 'error' : 'ok';
    dotEl.dataset.state = dotState;
  }

  function setSyncBusy(nextBusy: boolean) {
    syncBusy = nextBusy;
    const disabled = nextBusy || !authReady;
    for (const id of [
      'card-signin-btn',
      'card-sync-btn',
      'card-pull-btn',
      'card-push-btn',
      'card-signout-btn'
    ]) {
      const btn = $<HTMLButtonElement>(id);
      if (btn) btn.disabled = disabled;
    }
  }

  function computeInitials(name?: string | null, email?: string | null): string {
    const cleanName = (name || '').trim();
    if (cleanName) {
      const parts = cleanName.split(/\s+/).filter(Boolean);
      if (parts.length >= 2) {
        return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
      }
      return cleanName.slice(0, 2).toUpperCase();
    }
    const cleanEmail = (email || '').trim();
    if (cleanEmail) {
      return cleanEmail.slice(0, 2).toUpperCase();
    }
    return 'PO';
  }

  function renderAuthUI() {
    const signedIn = Boolean(authReady && currentUser);
    const isUnverified = Boolean(currentUser && !isUserEmailVerified(currentUser));
    const effectiveDisplayName = getUserDisplayName(currentUser);

    const signedOutEl = document.getElementById('sync-signed-out');
    const signedInEl = document.getElementById('sync-signed-in');
    const verifyBoxEl = document.getElementById('sync-verify-box');
    const verifyEmailEl = document.getElementById('sync-verify-email');
    const autoSyncEl = document.getElementById('auto-sync-toggle') as HTMLInputElement | null;

    if (signedOutEl) signedOutEl.hidden = signedIn;
    if (signedInEl) signedInEl.hidden = !signedIn || isUnverified;
    if (verifyBoxEl) verifyBoxEl.hidden = !signedIn || !isUnverified;
    if (verifyEmailEl && currentUser?.email) {
      verifyEmailEl.textContent = currentUser.email;
    }
    if (autoSyncEl) autoSyncEl.checked = autoSyncEnabled;
    if (signedIn) setSyncHelpLink(null);

    const googleBtn = document.getElementById('card-signin-btn');
    const authDivider = typeof document.querySelector === 'function'
      ? (document.querySelector('.po-auth-divider') as HTMLElement | null)
      : null;
    if (cloudSync.supportsGoogleSignIn === false) {
      if (googleBtn) googleBtn.hidden = true;
      if (authDivider) authDivider.hidden = true;
    }

    const nameEl = document.getElementById('account-name');
    const avatar = document.getElementById('account-avatar') as HTMLImageElement | null;
    const initialsEl = document.getElementById('account-initials');
    const triggerLabel = document.getElementById('sync-trigger-label');

    const profileAvatarLg = document.getElementById('profile-avatar-lg') as HTMLImageElement | null;
    const profileInitialsLg = document.getElementById('profile-initials-lg');
    const profileDisplayName = document.getElementById('profile-display-name');
    const profileEmail = document.getElementById('profile-email');
    const profileVerifiedBadge = document.getElementById('profile-verified-badge');

    if (signedIn && currentUser) {
      const displayName = effectiveDisplayName || (currentUser.email ? currentUser.email.split('@')[0] : 'Signed in');
      const initials = computeInitials(effectiveDisplayName, currentUser.email);
      if (nameEl) {
        nameEl.textContent = displayName;
        nameEl.title = currentUser.email || '';
        nameEl.hidden = false;
      }
      if (triggerLabel) {
        triggerLabel.textContent = isUnverified ? 'Verify email' : (displayName.split(/\s+/)[0] || 'Synced');
      }

      const hasPhoto = typeof currentUser.photoURL === 'string' && /^https:\/\//i.test(currentUser.photoURL);
      if (avatar) {
        if (hasPhoto) {
          avatar.src = currentUser.photoURL!;
          avatar.hidden = false;
        } else {
          avatar.hidden = true;
        }
      }
      if (initialsEl) {
        if (!hasPhoto) {
          initialsEl.textContent = initials;
          initialsEl.hidden = false;
        } else {
          initialsEl.hidden = true;
        }
      }

      if (profileDisplayName) profileDisplayName.textContent = effectiveDisplayName || (currentUser.email ? currentUser.email.split('@')[0] : 'User');
      if (profileEmail) profileEmail.textContent = currentUser.email || '';
      if (profileVerifiedBadge) profileVerifiedBadge.hidden = isUnverified;
      if (profileAvatarLg) {
        if (hasPhoto) {
          profileAvatarLg.src = currentUser.photoURL!;
          profileAvatarLg.hidden = false;
        } else {
          profileAvatarLg.hidden = true;
        }
      }
      if (profileInitialsLg) {
        if (!hasPhoto) {
          profileInitialsLg.textContent = initials;
          profileInitialsLg.hidden = false;
        } else {
          profileInitialsLg.hidden = true;
        }
      }
    } else {
      if (nameEl) {
        nameEl.hidden = true;
        nameEl.title = '';
      }
      if (avatar) avatar.hidden = true;
      if (initialsEl) initialsEl.hidden = true;
      if (triggerLabel) triggerLabel.textContent = 'Account';
      if (profileAvatarLg) profileAvatarLg.hidden = true;
      if (profileInitialsLg) profileInitialsLg.hidden = true;
    }
    setSyncBusy(syncBusy);
  }

  function scheduleAutoSync(reason = 'edit') {
    if (!authReady || !currentUser || !autoSyncEnabled) return;
    if (!isUserEmailVerified(currentUser)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      autoSyncQueued = true;
      setSyncStatus(`Offline · pending ${reason} will sync when reconnected.`, 'offline');
      return;
    }
    clearTimeout(autoSyncTimer);
    if (!syncBusy) {
      setSyncStatus(`Pending ${reason} sync…`, 'pending');
    }
    autoSyncTimer = setTimeout(() => {
      if (syncBusy) {
        autoSyncQueued = true;
        return;
      }
      void runCloudSync('both', { silent: true });
    }, AUTO_SYNC_DELAY_MS);
  }

  async function runCloudSync(
    direction: 'both' | 'pull' | 'push' = 'both',
    opts: { silent?: boolean } = {}
  ) {
    if (!authReady || !currentUser || syncBusy) return;
    if (!isUserEmailVerified(currentUser)) return;
    clearTimeout(autoSyncTimer);
    autoSyncQueued = false;
    setSyncBusy(true);
    setSyncStatus(
      direction === 'pull'
        ? 'Pulling from cloud…'
        : direction === 'push'
          ? 'Pushing to cloud…'
          : 'Syncing with cloud…',
      'syncing'
    );
    const syncStartSettingsGen = settingsDirtyGen;
    try {
      const preferLocalSettings = syncStartSettingsGen > lastSyncedSettingsGen && direction !== 'pull';
      const report = await cloudSync.syncAll({
        user: currentUser,
        direction,
        localState: {
          settings: store.loadSettings(),
          library: store.loadLibrary(),
          frameworks: store.loadFrameworks(),
          history: store.loadHistory(),
          tombstones: store.loadTombstones(),
          presets: store.loadAllPresets(),
          chains: store.loadChains(),
          preferLocalSettings
        },
        writeLocal: {
          saveSettings: async (patch: unknown) => store.saveLocalSettings((patch || {}) as SettingsRecord),
          saveLibrary: async (items: unknown) => store.saveLocalLibrary(items as SavedPromptItem[]),
          saveFrameworks: async (items: unknown) => store.saveLocalFrameworks(items as FrameworkItem[]),
          saveHistory: async (items: unknown) => store.saveLocalHistory(items as HistoryItem[]),
          saveTombstones: async (items: unknown) => store.saveLocalTombstones(items as SyncTombstoneItem[]),
          savePresets: async (map: unknown) => store.saveAllPresets(map as Record<string, VariablePreset[]>),
          saveChains: async (items: unknown) => store.saveLocalChains(items as PromptChainItem[])
        }
      });
      if (preferLocalSettings || direction === 'pull' || direction === 'push') {
        lastSyncedSettingsGen = Math.max(lastSyncedSettingsGen, syncStartSettingsGen);
      }
      lastSyncAt = report.syncedAt;
      const timeStr = new Date(report.syncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const extras: string[] = [];
      if (report.counts.chains) extras.push(`${report.counts.chains} chains`);
      if (report.counts.versions) extras.push(`${report.counts.versions} versions`);
      if (report.counts.presets) extras.push(`${report.counts.presets} presets`);
      if (report.counts.deletedRemote) extras.push(`${report.counts.deletedRemote} deleted`);
      const extraText = extras.length ? ` · ${extras.join(', ')}` : '';
      setSyncStatus(
        `Synced ${timeStr} · ${report.counts.prompts} prompts, ${report.counts.frameworks} frameworks, ${report.counts.history} history${extraText}`,
        'ok'
      );
      applyThemeId(String(store.loadSettings().theme || 'dark'));
      renderAllViews();
      if (!opts.silent) toast('Cloud sync complete');
    } catch (error) {
      const msg = formatFirebaseUserError(error, getAuthErrorContext());
      setSyncStatus(msg, 'error');
      if (!opts.silent) toast(msg, 'danger');
    } finally {
      setSyncBusy(false);
      if (autoSyncQueued && autoSyncEnabled && authReady && currentUser) {
        autoSyncQueued = false;
        scheduleAutoSync('queued change');
      }
    }
  }

  let authMode: 'signin' | 'signup' = 'signin';

  function clearAuthFieldErrors() {
    for (const id of ['auth-email', 'auth-password']) {
      const el = document.getElementById(id);
      el?.removeAttribute?.('aria-invalid');
      el?.removeAttribute?.('aria-describedby');
    }
  }

  function setAuthError(message: string | null, fieldId?: 'auth-email' | 'auth-password') {
    const errorEl = document.getElementById('auth-form-error');
    clearAuthFieldErrors();
    if (!errorEl) return;
    if (message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
      if (fieldId) {
        const inputEl = document.getElementById(fieldId);
        inputEl?.setAttribute?.('aria-invalid', 'true');
        inputEl?.setAttribute?.('aria-describedby', 'auth-form-error');
      }
    } else {
      errorEl.textContent = '';
      errorEl.hidden = true;
    }
  }

  function updateAuthModeUI() {
    const nameField = document.getElementById('auth-name-field');
    const passwordInput = document.getElementById('auth-password') as HTMLInputElement | null;
    const submitBtn = document.getElementById('auth-email-submit');
    const toggleBtn = document.getElementById('auth-mode-toggle');
    const resetBtn = document.getElementById('auth-reset-btn');

    if (authMode === 'signup') {
      if (nameField) nameField.hidden = false;
      if (passwordInput) {
        passwordInput.autocomplete = 'new-password';
        passwordInput.setAttribute?.('autocomplete', 'new-password');
      }
      if (submitBtn) submitBtn.textContent = 'Create account';
      if (toggleBtn) toggleBtn.textContent = 'Have an account? Sign in';
      if (resetBtn) resetBtn.hidden = true;
    } else {
      if (nameField) nameField.hidden = true;
      if (passwordInput) {
        passwordInput.autocomplete = 'current-password';
        passwordInput.setAttribute?.('autocomplete', 'current-password');
      }
      if (submitBtn) submitBtn.textContent = 'Sign in with email';
      if (toggleBtn) toggleBtn.textContent = 'Create account';
      if (resetBtn) resetBtn.hidden = false;
    }
    setAuthError(null);
  }

  async function handleEmailFormSubmit(e: Event) {
    e.preventDefault();
    if (syncBusy || !authReady) return;
    setAuthError(null);

    const emailInput = document.getElementById('auth-email') as HTMLInputElement | null;
    const passwordInput = document.getElementById('auth-password') as HTMLInputElement | null;
    const nameInput = document.getElementById('auth-name') as HTMLInputElement | null;

    const email = (emailInput?.value || '').trim();
    const password = passwordInput?.value || '';
    const displayName = (nameInput?.value || '').trim();

    if (!email) {
      setAuthError('Please enter your email address.', 'auth-email');
      emailInput?.focus();
      return;
    }
    if (!password) {
      setAuthError('Please enter your password.', 'auth-password');
      passwordInput?.focus();
      return;
    }
    if (authMode === 'signup' && password.length < 8) {
      setAuthError('Password must be at least 8 characters long.', 'auth-password');
      passwordInput?.focus();
      return;
    }

    setSyncBusy(true);
    signInInProgress = true;
    setSyncStatus(authMode === 'signup' ? 'Creating account…' : 'Signing in…', 'syncing');

    try {
      if (authMode === 'signup') {
        if (typeof cloudSync.signUpWithEmail !== 'function') {
          throw new Error('Email sign up is not configured in this environment.');
        }
        const cred = await cloudSync.signUpWithEmail(email, password, displayName);
        clearUserOverrides();
        currentUser = cred?.user ?? null;
        signInInProgress = false;
        setSyncBusy(false);
        renderAuthUI();
        if (passwordInput) passwordInput.value = '';
        toast('Account created. Check your email for a verification link.', 'neutral');
        setSyncStatus('Account created · Confirm your email to unlock cloud sync.', 'pending');
      } else {
        if (typeof cloudSync.signInWithEmail !== 'function') {
          throw new Error('Email sign in is not configured in this environment.');
        }
        const cred = await cloudSync.signInWithEmail(email, password);
        clearUserOverrides();
        currentUser = cred?.user ?? null;
        renderAuthUI();
        if (passwordInput) passwordInput.value = '';

        if (currentUser && !isUserEmailVerified(currentUser)) {
          signInInProgress = false;
          setSyncBusy(false);
          setSyncStatus('Confirm your email to unlock cloud sync.', 'pending');
          toast('Please verify your email to unlock cloud sync.', 'neutral');
          return;
        }

        setSyncStatus('Signed in · Preparing cloud sync…', 'syncing');
        try {
          if (currentUser) await cloudSync.ensureUserProfile(currentUser);
          signInInProgress = false;
          setSyncBusy(false);
          await runCloudSync('both');
        } catch (syncErr) {
          const msg = formatFirebaseUserError(syncErr, getAuthErrorContext());
          signInInProgress = false;
          setSyncBusy(false);
          setSyncStatus(`Signed in, but initial sync failed: ${msg}`, 'error');
          toast(`Signed in, but sync failed: ${msg}`, 'danger');
        }
      }
    } catch (err) {
      signInInProgress = false;
      setSyncBusy(false);
      const msg = formatFirebaseUserError(err, getAuthErrorContext('password'));
      setAuthError(msg);
      setSyncStatus(msg, 'error');
      toast(msg, 'danger');
    }
  }

  async function handlePasswordReset() {
    const emailInput = document.getElementById('auth-email') as HTMLInputElement | null;
    const email = (emailInput?.value || '').trim();
    if (!email) {
      setAuthError('Enter your email address above first, then click Forgot password.', 'auth-email');
      emailInput?.focus();
      return;
    }
    if (typeof cloudSync.sendPasswordReset !== 'function') {
      setAuthError('Password reset is not configured.');
      return;
    }
    setAuthError(null);
    try {
      await cloudSync.sendPasswordReset(email);
      toast(`Password reset email sent to ${email}`, 'neutral');
      setSyncStatus(`Password reset email sent to ${email}`, 'ok');
    } catch (err) {
      const msg = formatFirebaseUserError(err, getAuthErrorContext('password'));
      setAuthError(msg);
      toast(msg, 'danger');
    }
  }

  async function handleRefreshVerification() {
    if (!cloudSync.refreshEmailVerification) return;
    setSyncBusy(true);
    setSyncStatus('Checking verification status…', 'syncing');
    try {
      const verified = await cloudSync.refreshEmailVerification();
      if (verified) {
        if (currentUser) verifiedOverrideUid = currentUser.uid;
        renderAuthUI();
        toast('Email verified. Unlocking cloud sync.', 'success');
        try {
          if (currentUser) await cloudSync.ensureUserProfile(currentUser);
          await runCloudSync('both');
        } catch (syncErr) {
          const msg = formatFirebaseUserError(syncErr, getAuthErrorContext());
          setSyncStatus(`Verified, but initial sync failed: ${msg}`, 'error');
          toast(`Verified, but sync failed: ${msg}`, 'danger');
        }
      } else {
        toast('Email not verified yet. Please check your inbox or spam folder.', 'neutral');
        setSyncStatus('Still unverified · Check your inbox for the link.', 'pending');
      }
    } catch (err) {
      const msg = formatFirebaseUserError(err, getAuthErrorContext('password'));
      toast(msg, 'danger');
      setSyncStatus(msg, 'error');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleResendVerification() {
    if (!cloudSync.resendVerificationEmail) return;
    setSyncBusy(true);
    try {
      await cloudSync.resendVerificationEmail();
      toast('Verification link resent. Check your inbox.', 'neutral');
      setSyncStatus('Verification link resent.', 'ok');
    } catch (err) {
      const msg = formatFirebaseUserError(err, getAuthErrorContext('password'));
      toast(msg, 'danger');
      setSyncStatus(msg, 'error');
    } finally {
      setSyncBusy(false);
    }
  }

  function toggleProfileEdit(open: boolean) {
    const form = document.getElementById('profile-edit-form');
    const input = document.getElementById('profile-name-input') as HTMLInputElement | null;
    if (form) form.hidden = !open;
    if (open && input) {
      input.value = getUserDisplayName(currentUser) || '';
      input.focus();
    }
  }

  async function handleProfileSave(e: Event) {
    e.preventDefault();
    const input = document.getElementById('profile-name-input') as HTMLInputElement | null;
    const newName = (input?.value || '').trim().slice(0, 120);
    if (!newName) {
      toast('Please enter a display name', 'neutral');
      input?.focus();
      return;
    }
    setSyncBusy(true);
    try {
      if (cloudSync.updateUserDisplayName) {
        await cloudSync.updateUserDisplayName(newName);
      }
      if (currentUser) {
        displayNameOverride = { uid: currentUser.uid, name: newName };
      }
      toggleProfileEdit(false);
      renderAuthUI();
      toast('Profile updated', 'success');
    } catch (err) {
      const msg = formatFirebaseUserError(err, getAuthErrorContext());
      toast(`Could not update profile: ${msg}`, 'danger');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleSignIn() {
    if (!authReady || syncBusy) return;
    signInInProgress = true;
    setSyncHelpLink(null);
    setSyncBusy(true);
    setSyncStatus('Opening Google sign-in…', 'syncing');

    let signedInUser: SyncUser | null = null;
    try {
      if (typeof cloudSync.signInWithGoogle !== 'function') {
        throw new Error('Google sign-in is not supported in this environment.');
      }
      const cred = await cloudSync.signInWithGoogle();
      signedInUser = cred?.user ?? null;
    } catch (error) {
      const errCode = typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code?: unknown }).code || '')
        : '';
      console.error('[PromptOptimizer Auth] Sign-in failed:', errCode || error);
      const ctx = getAuthErrorContext();
      const msg = formatFirebaseUserError(error, ctx);
      setSyncStatus(msg, 'error');
      setSyncHelpLink(getFirebaseAuthHelp(error, ctx));
      toast(msg, 'danger');
      signInInProgress = false;
      setSyncBusy(false);
      return;
    }

    if (!signedInUser) {
      signInInProgress = false;
      setSyncBusy(false);
      return;
    }

    // Show signed-in UI immediately so a transient post-login sync error never looks like a failed login.
    clearUserOverrides();
    currentUser = signedInUser;
    renderAuthUI();

    if (!isUserEmailVerified(signedInUser)) {
      signInInProgress = false;
      setSyncBusy(false);
      setSyncStatus('Confirm your email to unlock cloud sync.', 'pending');
      toast('Please verify your email to unlock cloud sync.', 'neutral');
      return;
    }

    setSyncStatus('Signed in · Preparing cloud sync…', 'syncing');

    try {
      await cloudSync.ensureUserProfile(signedInUser);
      signInInProgress = false;
      setSyncBusy(false);
      await runCloudSync('both');
    } catch (error) {
      const msg = formatFirebaseUserError(error, getAuthErrorContext());
      signInInProgress = false;
      setSyncBusy(false);
      setSyncStatus(`Signed in, but initial sync failed: ${msg}`, 'error');
      toast(`Signed in, but sync failed: ${msg}`, 'danger');
    }
  }

  async function handleSignOut() {
    if (!authReady || syncBusy) return;
    clearTimeout(autoSyncTimer);
    autoSyncQueued = false;
    setSyncHelpLink(null);
    setSyncBusy(true);
    try {
      await cloudSync.logOut();
      clearUserOverrides();
      currentUser = null;
      renderAuthUI();
      setSyncStatus('Signed out · Local browser storage active.', 'local');
      toast('Signed out', 'neutral');
    } catch (error) {
      const msg = formatFirebaseUserError(error, getAuthErrorContext());
      setSyncStatus(msg, 'error');
      toast(msg, 'danger');
    } finally {
      setSyncBusy(false);
    }
  }

  function init() {
    $('auto-sync-toggle').addEventListener('change', e => {
      autoSyncEnabled = (e.currentTarget as HTMLInputElement).checked;
      try {
        localStorage.setItem(AUTO_SYNC_KEY, autoSyncEnabled ? '1' : '0');
      } catch { /* ignore storage errors */ }
      toast(autoSyncEnabled ? 'Auto-sync enabled' : 'Auto-sync paused', 'neutral');
      if (autoSyncEnabled && autoSyncQueued) {
        scheduleAutoSync('queued change');
      }
    });

    window.addEventListener('online', () => {
      if (authReady && currentUser && isUserEmailVerified(currentUser) && autoSyncEnabled && autoSyncQueued) {
        scheduleAutoSync('reconnected changes');
      }
    });

    // Background sync on tab focus (throttled >= 120s to protect cloud quota)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (!authReady || !currentUser || !isUserEmailVerified(currentUser) || !autoSyncEnabled || syncBusy) return;
      if (Date.now() - lastSyncAt >= FOCUS_SYNC_COOLDOWN_MS) {
        void runCloudSync('both', { silent: true });
      }
    });

    $('card-signin-btn').addEventListener('click', handleSignIn);
    $('card-sync-btn').addEventListener('click', () => runCloudSync('both'));
    $('card-pull-btn').addEventListener('click', () => runCloudSync('pull'));
    $('card-push-btn').addEventListener('click', () => runCloudSync('push'));
    $('card-signout-btn').addEventListener('click', handleSignOut);

    const modeToggle = document.getElementById('auth-mode-toggle');
    if (modeToggle) {
      modeToggle.addEventListener('click', () => {
        authMode = authMode === 'signin' ? 'signup' : 'signin';
        updateAuthModeUI();
      });
    }

    const emailForm = document.getElementById('auth-email-form');
    if (emailForm) {
      emailForm.addEventListener('submit', handleEmailFormSubmit);
    }

    const resetBtn = document.getElementById('auth-reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', handlePasswordReset);
    }

    const verifyRefreshBtn = document.getElementById('sync-verify-refresh-btn');
    if (verifyRefreshBtn) {
      verifyRefreshBtn.addEventListener('click', handleRefreshVerification);
    }

    const verifyResendBtn = document.getElementById('sync-verify-resend-btn');
    if (verifyResendBtn) {
      verifyResendBtn.addEventListener('click', handleResendVerification);
    }

    const verifySignoutBtn = document.getElementById('sync-verify-signout-btn');
    if (verifySignoutBtn) {
      verifySignoutBtn.addEventListener('click', handleSignOut);
    }

    const profileEditBtn = document.getElementById('profile-edit-btn');
    if (profileEditBtn) {
      profileEditBtn.addEventListener('click', () => toggleProfileEdit(true));
    }

    const profileCancelBtn = document.getElementById('profile-cancel-btn');
    if (profileCancelBtn) {
      profileCancelBtn.addEventListener('click', () => toggleProfileEdit(false));
    }

    const profileEditForm = document.getElementById('profile-edit-form');
    if (profileEditForm) {
      profileEditForm.addEventListener('submit', handleProfileSave);
    }

    setSyncStatus('Connecting to Firebase…', 'local');
    setSyncBusy(true);

    cloudSync.onConnectionStateChange?.((state: string) => {
      if (!authReady || currentUser || syncBusy || signInInProgress) return;
      if (state === 'offline') {
        setSyncStatus('Offline · Local browser storage active.', 'offline');
      } else if (state === 'connected') {
        setSyncStatus('Local mode · Sign in to sync across devices.', 'local');
      }
    });

    cloudSync.subscribeAuth(
      (user: SyncUser | null) => {
        if (currentUser?.uid !== user?.uid) {
          clearUserOverrides();
        }
        authReady = true;
        currentUser = user;
        if (signInInProgress) {
          // handleSignIn or handleEmailFormSubmit owns busy state, profile setup, and initial sync.
          renderAuthUI();
          return;
        }
        setSyncBusy(false);
        renderAuthUI();
        if (user) {
          if (!isUserEmailVerified(user)) {
            setSyncStatus('Confirm your email to unlock cloud sync.', 'pending');
          } else {
            setSyncStatus('Connected · Ready to sync.', 'ok');
          }
        } else {
          const conn = cloudSync.getConnectionState?.() ?? 'connected';
          setSyncStatus(
            conn === 'offline'
              ? 'Offline · Local browser storage active.'
              : 'Local mode · Sign in to sync across devices.',
            conn === 'offline' ? 'offline' : 'local'
          );
        }
      },
      (err: unknown) => {
        clearUserOverrides();
        authReady = true;
        currentUser = null;
        signInInProgress = false;
        setSyncBusy(false);
        renderAuthUI();
        const ctx = getAuthErrorContext();
        setSyncStatus(formatFirebaseUserError(err, ctx), 'error');
        setSyncHelpLink(getFirebaseAuthHelp(err, ctx));
      }
    );
  }

  async function getIdToken(): Promise<string | null> {
    if (!authReady || !currentUser || typeof currentUser.getIdToken !== 'function') return null;
    try {
      return await currentUser.getIdToken();
    } catch {
      return null;
    }
  }

  return {
    init,
    isSignedIn: () => Boolean(authReady && currentUser),
    getIdToken,
    markSettingsDirty: () => { settingsDirtyGen += 1; },
    scheduleAutoSync,
    runCloudSync,
    handleSignIn,
    handleSignOut
  };
}
