/**
 * PromptOptimizer Web Workspace entry orchestrator.
 * Wires workspace navigation, theme switching, cloud sync, command palette,
 * and modular view controllers.
 */

import '../shared/theme.css';
import '../shared/base.css';
import '../shared/components.css';
import '../options/options.css';
import './companion.css';

import { createFirebaseSync } from '../shared/firebase-sync-core.js';
import { createSyncController, type SyncController } from './sync-controller';
import { initCommandPalette, type CommandItem } from './command-palette';
import { initOptimizerView } from './optimizer-view';
import { initLibraryView } from './library-view';
import { initChainsView } from './chains-view';
import { initFrameworksView } from './frameworks-view';
import { initHistoryPreferencesView } from './history-preferences-view';
import {
  $,
  toast,
  bindTablistKeyboard,
  initAccessibleModalsAndMenus,
  setApiAuthTokenProvider
} from './ui-helpers';
import { THEMES, migrateTheme } from '../shared/theme-picker.js';
import { hydrateIcons } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import { parseTemplateVariables } from '../shared/templates.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import {
  ensureSeeded,
  loadSettings,
  saveLocalSettings,
  loadLibrary,
  saveLocalLibrary,
  loadFrameworks,
  saveLocalFrameworks,
  loadHistory,
  saveLocalHistory,
  loadTombstones,
  saveLocalTombstones,
  loadAllPresets,
  saveAllPresets,
  loadChains,
  saveLocalChains
} from './local-store';

const TABS = ['optimizer', 'library', 'chains', 'frameworks', 'history', 'preferences'] as const;
type TabId = (typeof TABS)[number];

function applyThemeId(id: string) {
  const safe = migrateTheme(id);
  document.documentElement.dataset.theme = safe;
  const select = $<HTMLSelectElement>('companion-theme');
  if (select && select.value !== safe) select.value = safe;
}

function activateTab(tabId: TabId) {
  for (const id of TABS) {
    const btn = $(`tab-${id}`);
    const panel = $(`panel-${id}`);
    const active = id === tabId;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    panel.hidden = !active;
  }
}

function updateNavCounts() {
  $('nav-count-library').textContent = String(loadLibrary().length);
  $('nav-count-chains').textContent = String(loadChains().length);
  $('nav-count-frameworks').textContent = String(loadFrameworks().length);
  $('nav-count-history').textContent = String(loadHistory().length);
}

function boot() {
  ensureSeeded();
  hydrateIcons(document);
  activateTab('optimizer');

  let renderAllViews = () => {};
  let syncController: SyncController | null = null;
  let pendingSettingsDirty = false;

  const markSettingsDirty = () => {
    if (syncController) syncController.markSettingsDirty();
    else pendingSettingsDirty = true;
  };
  const scheduleAutoSync = (reason = 'edit') => syncController?.scheduleAutoSync(reason);
  const isSignedIn = () => Boolean(syncController?.isSignedIn());

  setApiAuthTokenProvider(() => (syncController ? syncController.getIdToken() : Promise.resolve(null)));

  // Theme selector
  const themeSelect = $<HTMLSelectElement>('companion-theme');
  themeSelect.innerHTML = THEMES.map(
    t => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} (${t.mode})</option>`
  ).join('');
  applyThemeId(loadSettings().theme);
  themeSelect.addEventListener('change', () => {
    const nextTheme = themeSelect.value;
    applyThemeId(nextTheme);
    saveLocalSettings({ theme: nextTheme });
    const statusEl = $('pref-save-status');
    if (statusEl) statusEl.textContent = 'Saved just now';
    markSettingsDirty();
    scheduleAutoSync('theme change');
  });

  for (const id of TABS) {
    $(`tab-${id}`).addEventListener('click', () => activateTab(id));
  }
  bindTablistKeyboard($('workspace-tablist'), 'horizontal');

  document.addEventListener('click', e => {
    const target = e.target as Node;
    const syncPop = document.getElementById('sync-popover') as HTMLDetailsElement | null;
    if (syncPop?.open && !syncPop.contains(target)) {
      syncPop.open = false;
    }
    document.querySelectorAll<HTMLDetailsElement>('.pc-card-menu[open]').forEach(menu => {
      if (!menu.contains(target)) menu.open = false;
    });
  });

  // Initialize modular workspace views
  const historyPrefsView = initHistoryPreferencesView({
    onCountChanged: updateNavCounts,
    onReuseHistory: (original, optimized, framework, engine) => {
      activateTab('optimizer');
      optimizerView.loadDraft(original, { optimized, framework, engine });
    },
    onSettingsDirty: markSettingsDirty,
    onCustomLlmChanged: () => {
      optimizerView.refreshCustomLlmLabel();
      chainsView.refreshCustomLlmLabel();
    },
    onExportBackup: () => $('lib-export-btn').click(),
    onImportBackup: () => $<HTMLInputElement>('lib-import-file').click(),
    scheduleAutoSync
  });

  const libraryView = initLibraryView({
    onCountChanged: () => {
      updateNavCounts();
      historyPrefsView.renderUsageAndBackup();
    },
    onOpenDraftInOptimizer: draft => {
      activateTab('optimizer');
      optimizerView.loadDraft(draft);
    },
    onImportApplied: hasPrefs => {
      if (hasPrefs) markSettingsDirty();
      applyThemeId(loadSettings().theme);
      renderAllViews();
    },
    isSignedIn,
    scheduleAutoSync
  });

  const openLlmSettings = () => {
    activateTab('preferences');
    $('custom-llm-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const openApiKeysSettings = () => {
    activateTab('preferences');
    $('provider-keys-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const optimizerView = initOptimizerView({
    onLibraryChanged: () => libraryView.render(),
    onHistoryChanged: () => historyPrefsView.renderHistory(),
    onUsageChanged: () => historyPrefsView.renderUsageAndBackup(),
    onSettingsDirty: markSettingsDirty,
    onSendToChain: (promptText, frameworkId) => {
      activateTab('chains');
      chainsView.openEditorFromPrompt(promptText, frameworkId);
    },
    onRepoContextChanged: () => chainsView.refreshRunnerContext(),
    onOpenLlmSettings: openLlmSettings,
    onOpenApiKeysSettings: openApiKeysSettings,
    scheduleAutoSync
  });

  const chainsView = initChainsView({
    onCountChanged: () => {
      updateNavCounts();
      historyPrefsView.renderUsageAndBackup();
    },
    onLibraryChanged: () => libraryView.render(),
    onUsageChanged: () => historyPrefsView.renderUsageAndBackup(),
    isSignedIn,
    getRepoContext: () => optimizerView.getRepoContext(),
    isGeminiConfigured: () => optimizerView.isGeminiConfigured(),
    isAnthropicConfigured: () => optimizerView.isAnthropicConfigured(),
    isOpenAiConfigured: () => optimizerView.isOpenAiConfigured(),
    isServerCustomLlmConfigured: () => optimizerView.isServerCustomLlmConfigured(),
    getServerCustomLlmName: () => optimizerView.getServerCustomLlmName(),
    onOpenLlmSettings: openLlmSettings,
    onOpenApiKeysSettings: openApiKeysSettings,
    scheduleAutoSync
  });

  const frameworksView = initFrameworksView({
    onCountChanged: () => {
      updateNavCounts();
      historyPrefsView.renderUsageAndBackup();
    },
    onFrameworksChanged: () => optimizerView.renderSelectors(),
    scheduleAutoSync
  });

  renderAllViews = () => {
    libraryView.render();
    chainsView.render();
    optimizerView.renderSelectors();
    frameworksView.render();
    historyPrefsView.renderHistory();
    historyPrefsView.renderPreferences();
    updateNavCounts();
  };

  // Command Palette (⌘K / Ctrl+K)
  const buildCommands = (): CommandItem[] => {
    const items: CommandItem[] = [
      {
        id: 'act-code-context',
        group: 'Actions',
        title: 'Attach local folder or GitHub repo context',
        meta: 'Code context',
        search: 'repo github folder files code context attach',
        run: () => { activateTab('optimizer'); optimizerView.openRepoModal(); }
      },
      {
        id: 'act-new-prompt',
        group: 'Actions',
        title: 'New saved prompt',
        meta: 'Library',
        search: 'new create add prompt library',
        run: () => { activateTab('library'); libraryView.openPromptModal(null); }
      },
      {
        id: 'act-new-chain',
        group: 'Actions',
        title: 'New multi-step prompt chain',
        meta: 'Prompt chains',
        search: 'new create add chain workflow multi step',
        run: () => { activateTab('chains'); chainsView.openEditor(null); }
      },
      {
        id: 'act-custom-llm',
        group: 'Actions',
        title: 'Connect FreeLLMAPI / Custom LLM',
        meta: 'Settings',
        search: 'freellmapi custom llm ollama lm studio openai endpoint model settings',
        run: () => {
          activateTab('preferences');
          $('custom-llm-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      },
      {
        id: 'act-new-framework',
        group: 'Actions',
        title: 'New custom framework',
        meta: 'Frameworks',
        search: 'new create add framework persona',
        run: () => { activateTab('frameworks'); frameworksView.openModal(null); }
      },
      {
        id: 'act-export',
        group: 'Actions',
        title: 'Export JSON backup',
        meta: 'Library & settings',
        search: 'export backup json download',
        run: () => $('lib-export-btn').click()
      },
      {
        id: 'act-import',
        group: 'Actions',
        title: 'Import JSON backup',
        meta: 'Restore',
        search: 'import restore backup json',
        run: () => { activateTab('library'); $('lib-import-btn').click(); }
      }
    ];

    if (isSignedIn()) {
      items.push({
        id: 'act-sync',
        group: 'Actions',
        title: 'Sync to cloud now',
        meta: 'Cloud sync',
        search: 'sync firebase cloud pull push',
        run: () => void syncController?.runCloudSync('both')
      });
    }

    const tabNames: Record<TabId, string> = {
      optimizer: 'Prompt optimizer',
      library: 'Prompt library',
      chains: 'Prompt chains',
      frameworks: 'Frameworks',
      history: 'History',
      preferences: 'Settings'
    };
    for (const tabId of TABS) {
      items.push({
        id: `tab-${tabId}`,
        group: 'Navigation',
        title: `Go to ${tabNames[tabId]}`,
        meta: 'Tab',
        search: `go tab open ${tabNames[tabId]} ${tabId}`,
        run: () => activateTab(tabId)
      });
    }

    for (const chain of loadChains()) {
      items.push({
        id: `chain-${chain.id}`,
        group: 'Prompt chains',
        title: `Run chain: ${chain.title}`,
        meta: `${chain.steps.length} steps`,
        search: `chain workflow ${chain.title} ${chain.description} ${(chain.labels || []).join(' ')}`,
        run: () => {
          activateTab('chains');
          chainsView.openRunner(chain);
        }
      });
    }

    for (const entry of loadLibrary()) {
      const vars = parseTemplateVariables(entry.text);
      const metaParts = [
        entry.pinned ? 'Pinned' : '',
        vars.length ? `${vars.length} var${vars.length === 1 ? '' : 's'}` : '',
        ...(entry.labels || []).slice(0, 2)
      ].filter(Boolean);
      items.push({
        id: `prompt-${entry.id}`,
        group: 'Saved prompts',
        title: entry.title,
        meta: metaParts.join(' · ') || 'Prompt',
        search: `${entry.title} ${entry.text} ${(entry.labels || []).join(' ')}`,
        run: () => {
          if (vars.length) {
            activateTab('library');
            libraryView.openVarModal(entry);
          } else {
            activateTab('optimizer');
            optimizerView.loadDraft(entry.text);
            toast(`Loaded “${entry.title}”`);
          }
        }
      });
    }

    for (const profile of TARGET_PROFILES) {
      items.push({
        id: `target-${profile.id}`,
        group: 'Target AI models',
        title: `Tune for ${profile.name}`,
        meta: 'Target profile',
        search: `target model ai ${profile.name} ${profile.id}`,
        run: () => {
          optimizerView.setTargetProfile(profile.id);
          activateTab('optimizer');
          toast(`Tuned for ${profile.name}`, 'neutral');
        }
      });
    }

    for (const fw of loadFrameworks()) {
      items.push({
        id: `fw-${fw.id}`,
        group: 'Frameworks',
        title: `Use framework: ${fw.name}`,
        meta: fw.id,
        search: `framework ${fw.name} ${fw.id} ${fw.tagline || ''}`,
        run: () => {
          optimizerView.setFramework(fw.id);
          activateTab('optimizer');
          toast(`Selected framework “${fw.name}”`, 'neutral');
        }
      });
    }

    return items;
  };

  initCommandPalette({
    getCommands: buildCommands,
    onQuickLibrarySearch: () => {
      activateTab('library');
      $<HTMLInputElement>('lib-search').focus();
    },
    modalClosers: [
      { backdropId: 'repo-modal-backdrop', close: () => optimizerView.closeRepoModal() },
      { backdropId: 'chain-modal-backdrop', close: () => chainsView.closeEditor() },
      { backdropId: 'chain-run-modal-backdrop', close: () => chainsView.closeRunner() },
      { backdropId: 'prompt-modal-backdrop', close: () => libraryView.closePromptModal() },
      { backdropId: 'fw-modal-backdrop', close: () => frameworksView.closeModal() },
      { backdropId: 'var-modal-backdrop', close: () => libraryView.closeVarModal() },
      { backdropId: 'ver-modal-backdrop', close: () => libraryView.closeVersionModal() },
      { backdropId: 'import-modal-backdrop', close: () => libraryView.closeImportModal() }
    ]
  });

  const modalBackdrops = [
    'cmd-modal-backdrop',
    'repo-modal-backdrop',
    'chain-modal-backdrop',
    'chain-run-modal-backdrop',
    'prompt-modal-backdrop',
    'fw-modal-backdrop',
    'var-modal-backdrop',
    'ver-modal-backdrop',
    'import-modal-backdrop'
  ];
  initAccessibleModalsAndMenus(modalBackdrops);

  renderAllViews();

  // Lazy-load Firebase SDK chunk after initial interactive paint so first-time Instant users load fast
  void import('./firebase')
    .then(firebaseClient => {
      const cloudSync = createFirebaseSync(firebaseClient);
      syncController = createSyncController({
        cloudSync,
        toast,
        applyThemeId,
        renderAllViews: () => renderAllViews(),
        store: {
          loadSettings,
          saveLocalSettings,
          loadLibrary,
          saveLocalLibrary,
          loadFrameworks,
          saveLocalFrameworks,
          loadHistory,
          saveLocalHistory,
          loadTombstones,
          saveLocalTombstones,
          loadAllPresets,
          saveAllPresets,
          loadChains,
          saveLocalChains
        }
      });
      if (pendingSettingsDirty) {
        syncController.markSettingsDirty();
        pendingSettingsDirty = false;
      }
      syncController.init();
    })
    .catch(err => {
      console.error('Failed to initialize Firebase Cloud Sync chunk:', err);
      const statusEl = $('sync-status-text');
      if (statusEl) statusEl.textContent = 'Local only · Cloud sync unavailable';
    });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
