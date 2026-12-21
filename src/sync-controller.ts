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
  signInWithGoogle: () => Promise<{ user?: SyncUser | null } | null>;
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
  let localSettingsDirty = false;

  function getAuthErrorContext() {
    const base = cloudSync.firebaseConfig || {};
    const hostname = typeof window !== 'undefined' ? window.location?.hostname || '' : '';
    const currentUrl = typeof window !== 'undefined' ? window.location?.href || '' : '';
    return {
      ...base,
      hostname,
      currentUrl,
      inIframe: isRunningInIframe()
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

  function renderAuthUI() {
    const signedIn = Boolean(authReady && currentUser);
    $('sync-signed-out').hidden = signedIn;
    $('sync-signed-in').hidden = !signedIn;
    $<HTMLInputElement>('auto-sync-toggle').checked = autoSyncEnabled;
    if (signedIn) setSyncHelpLink(null);

    const nameEl = $('account-name');
    const avatar = $<HTMLImageElement>('account-avatar');
    const triggerLabel = document.getElementById('sync-trigger-label');
    if (signedIn && currentUser) {
      const displayName = currentUser.displayName || 'Signed in';
      nameEl.textContent = displayName;
      nameEl.title = currentUser.email || '';
      nameEl.hidden = false;
      if (triggerLabel) {
        triggerLabel.textContent = displayName.split(/\s+/)[0] || 'Synced';
      }
      if (typeof currentUser.photoURL === 'string' && /^https:\/\//i.test(currentUser.photoURL)) {
        avatar.src = currentUser.photoURL;
        avatar.hidden = false;
      } else {
        avatar.hidden = true;
      }
    } else {
      nameEl.hidden = true;
      nameEl.title = '';
      avatar.hidden = true;
      if (triggerLabel) {
        triggerLabel.textContent = 'Sync';
      }
    }
    setSyncBusy(syncBusy);
  }

  function scheduleAutoSync(reason = 'edit') {
    if (!authReady || !currentUser || !autoSyncEnabled) return;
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
    clearTimeout(autoSyncTimer);
    autoSyncQueued = false;
    setSyncBusy(true);
    setSyncStatus(
      direction === 'pull'
        ? 'Pulling from Firestore…'
        : direction === 'push'
          ? 'Pushing to Firestore…'
          : 'Syncing with Firestore…',
      'syncing'
    );
    try {
      const preferLocalSettings = localSettingsDirty && direction !== 'pull';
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
        localSettingsDirty = false;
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

  async function handleSignIn() {
    if (!authReady || syncBusy) return;
    signInInProgress = true;
    setSyncHelpLink(null);
    setSyncBusy(true);
    setSyncStatus('Opening Google sign-in…', 'syncing');

    let signedInUser: SyncUser | null = null;
    try {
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
    currentUser = signedInUser;
    renderAuthUI();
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
      if (authReady && currentUser && autoSyncEnabled && autoSyncQueued) {
        scheduleAutoSync('reconnected changes');
      }
    });

    // Background sync on tab focus (throttled >= 30s to protect Firestore quota)
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (!authReady || !currentUser || !autoSyncEnabled || syncBusy) return;
      if (Date.now() - lastSyncAt >= FOCUS_SYNC_COOLDOWN_MS) {
        void runCloudSync('both', { silent: true });
      }
    });

    $('card-signin-btn').addEventListener('click', handleSignIn);
    $('card-sync-btn').addEventListener('click', () => runCloudSync('both'));
    $('card-pull-btn').addEventListener('click', () => runCloudSync('pull'));
    $('card-push-btn').addEventListener('click', () => runCloudSync('push'));
    $('card-signout-btn').addEventListener('click', handleSignOut);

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
        authReady = true;
        currentUser = user;
        if (signInInProgress) {
          // handleSignIn owns busy state, profile setup, and initial sync.
          renderAuthUI();
          return;
        }
        setSyncBusy(false);
        renderAuthUI();
        if (user) {
          setSyncStatus('Connected · Ready to sync.', 'ok');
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
    markSettingsDirty: () => { localSettingsDirty = true; },
    scheduleAutoSync,
    runCloudSync,
    handleSignIn,
    handleSignOut
  };
}
