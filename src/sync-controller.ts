/**
 * Cloud sync & Firebase authentication controller for the PromptOptimizer web companion.
 * Encapsulates auth state, connection status indicator, debounced auto-sync,
 * offline queueing, and visibility focus sync.
 */

import { formatFirebaseUserError } from '../shared/firebase-sync-core.js';
import type {
  SavedPromptItem,
  FrameworkItem,
  SyncTombstoneItem,
  VariablePreset,
  PromptChainItem
} from './local-store';

const AUTO_SYNC_KEY = 'po_companion_auto_sync';
const AUTO_SYNC_DELAY_MS = 2000;
const FOCUS_SYNC_COOLDOWN_MS = 30000;

type DotState = 'local' | 'pending' | 'syncing' | 'ok' | 'error' | 'offline';
type ToastFn = (
  message: string,
  tone?: 'success' | 'danger' | 'neutral',
  opts?: { actionLabel?: string; onAction?: () => void; durationMs?: number }
) => void;

export interface SyncControllerDeps {
  cloudSync: any;
  toast: ToastFn;
  applyThemeId: (themeId: string) => void;
  renderAllViews: () => void;
  store: {
    loadSettings: () => any;
    saveLocalSettings: (patch: Record<string, any>) => any;
    loadLibrary: () => SavedPromptItem[];
    saveLocalLibrary: (items: SavedPromptItem[]) => void;
    loadFrameworks: () => FrameworkItem[];
    saveLocalFrameworks: (items: FrameworkItem[]) => void;
    loadHistory: () => any[];
    saveLocalHistory: (items: any[]) => void;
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
  markSettingsDirty: () => void;
  scheduleAutoSync: (reason?: string) => void;
  runCloudSync: (direction?: 'both' | 'pull' | 'push', opts?: { silent?: boolean }) => Promise<void>;
  handleSignIn: () => Promise<void>;
  handleSignOut: () => Promise<void>;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function createSyncController(deps: SyncControllerDeps): SyncController {
  const { cloudSync, toast, applyThemeId, renderAllViews, store } = deps;

  let currentUser: any = null;
  let authReady = false;
  let syncBusy = false;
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

    const nameEl = $('account-name');
    const avatar = $<HTMLImageElement>('account-avatar');
    if (signedIn) {
      nameEl.textContent = currentUser.displayName || 'Signed in';
      nameEl.title = currentUser.email || '';
      nameEl.hidden = false;
      if (currentUser.photoURL) {
        avatar.src = currentUser.photoURL;
        avatar.hidden = false;
      } else {
        avatar.hidden = true;
      }
    } else {
      nameEl.hidden = true;
      nameEl.title = '';
      avatar.hidden = true;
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
          saveSettings: async (patch: Record<string, any>) => store.saveLocalSettings(patch),
          saveLibrary: async (items: unknown) => store.saveLocalLibrary(items as SavedPromptItem[]),
          saveFrameworks: async (items: unknown) => store.saveLocalFrameworks(items as FrameworkItem[]),
          saveHistory: async (items: unknown) => store.saveLocalHistory(items as any[]),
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
      applyThemeId(store.loadSettings().theme);
      renderAllViews();
      if (!opts.silent) toast('Cloud sync complete');
    } catch (error) {
      const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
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
    setSyncBusy(true);
    setSyncStatus('Opening Google sign-in…', 'syncing');
    try {
      const cred = await cloudSync.signInWithGoogle();
      if (cred?.user) {
        currentUser = cred.user;
        await cloudSync.ensureUserProfile(cred.user);
        renderAuthUI();
        setSyncBusy(false);
        await runCloudSync('both');
        return;
      }
    } catch (error) {
      const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
      setSyncStatus(msg, 'error');
      toast(msg, 'danger');
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleSignOut() {
    if (!authReady || syncBusy) return;
    clearTimeout(autoSyncTimer);
    autoSyncQueued = false;
    setSyncBusy(true);
    try {
      await cloudSync.logOut();
      currentUser = null;
      renderAuthUI();
      setSyncStatus('Signed out · Local browser storage active.', 'local');
      toast('Signed out', 'neutral');
    } catch (error) {
      const msg = formatFirebaseUserError(error, cloudSync.firebaseConfig);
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
      if (!authReady || currentUser || syncBusy) return;
      if (state === 'offline') {
        setSyncStatus('Offline · Local browser storage active.', 'offline');
      } else if (state === 'connected') {
        setSyncStatus('Local mode · Sign in to sync across devices.', 'local');
      }
    });

    cloudSync.subscribeAuth(
      (user: any) => {
        authReady = true;
        currentUser = user;
        setSyncBusy(false);
        renderAuthUI();
        if (user) {
          setSyncStatus('Connected · Ready to sync.', 'ok');
        } else {
          const conn = cloudSync.getConnectionState();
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
        setSyncBusy(false);
        renderAuthUI();
        setSyncStatus(formatFirebaseUserError(err, cloudSync.firebaseConfig), 'error');
      }
    );
  }

  return {
    init,
    isSignedIn: () => Boolean(authReady && currentUser),
    markSettingsDirty: () => { localSettingsDirty = true; },
    scheduleAutoSync,
    runCloudSync,
    handleSignIn,
    handleSignOut
  };
}
