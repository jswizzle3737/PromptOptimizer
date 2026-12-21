/**
 * History, Settings, Claude & OpenAI API Keys, Usage & Backup, and Custom LLM
 * (FreeLLMAPI / OpenAI-compatible) workspace controller.
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import { PROMPT_LANGUAGES } from '../shared/preferences.js';
import { CUSTOM_LLM_PRESETS, normalizeCustomLlmBaseUrl } from '../shared/llm-prompt.js';
import {
  loadFrameworks,
  loadHistory,
  saveLocalHistory,
  restoreDeletedHistory,
  recordLocalTombstone,
  recordLocalTombstonesBatch,
  loadSettings,
  saveLocalSettings,
  loadCustomLlmConfig,
  saveCustomLlmConfig,
  loadProviderKeys,
  saveProviderKeys,
  clearProviderKey,
  ANTHROPIC_MODEL_PRESETS,
  OPENAI_MODEL_PRESETS,
  loadUsageStats,
  resetUsageStats,
  restoreUsageStats,
  getWorkspaceStorageSummary,
  type CustomLlmConfig,
  type WorkspaceEngineId
} from './local-store';
import {
  $,
  toast,
  fetchApiHealth,
  fetchCustomLlmModels,
  fetchServerCustomLlmModels,
  testCustomLlmConnection,
  testProviderConnection
} from './ui-helpers';
import { getFrameworkDisplayName } from './prompt-ux';

export interface HistoryPreferencesDeps {
  onCountChanged: () => void;
  onReuseHistory: (original: string, optimized: string, framework: string, engine: string) => void;
  onSettingsDirty: () => void;
  onCustomLlmChanged?: () => void;
  onExportBackup?: () => void;
  onImportBackup?: () => void;
  scheduleAutoSync: (reason: string) => void;
}

export interface HistoryPreferencesController {
  renderHistory: () => void;
  renderPreferences: () => void;
  renderUsageAndBackup: () => void;
}

function formatNumber(n: number): string {
  return new Intl.NumberFormat().format(Math.max(0, Math.round(n)));
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}

const ENGINE_DISPLAY_NAMES: Record<WorkspaceEngineId, string> = {
  offline: 'Instant',
  gemini: 'Gemini AI',
  anthropic: 'Claude',
  openai: 'OpenAI',
  custom: 'FreeLLMAPI / Custom'
};

export function initHistoryPreferencesView(deps: HistoryPreferencesDeps): HistoryPreferencesController {
  let serverAnthropicConfigured = false;
  let serverOpenAiConfigured = false;
  let serverCustomConfigured = false;
  let serverCustomName = 'Custom LLM';
  let serverCustomModel = 'auto';

  function setLlmStatus(message: string, tone: 'ok' | 'err' | 'neutral' = 'neutral') {
    const el = $('llm-status-msg');
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    el.classList.toggle('pc-llm-status--ok', tone === 'ok');
    el.classList.toggle('pc-llm-status--err', tone === 'err');
  }

  function setProviderStatus(
    provider: 'anthropic' | 'openai',
    message: string,
    tone: 'ok' | 'err' | 'neutral' = 'neutral'
  ) {
    const el = $(`key-${provider}-status`);
    if (!el) return;
    el.textContent = message;
    el.hidden = !message;
    el.classList.toggle('pc-llm-status--ok', tone === 'ok');
    el.classList.toggle('pc-llm-status--err', tone === 'err');
  }

  function updateProviderBadges() {
    const keys = loadProviderKeys();
    const anthBadge = $('key-anthropic-badge');
    const oaiBadge = $('key-openai-badge');
    if (anthBadge) {
      const configured = Boolean(keys.anthropicApiKey || serverAnthropicConfigured);
      anthBadge.textContent = keys.anthropicApiKey
        ? 'Browser key saved'
        : serverAnthropicConfigured
          ? 'Server key active'
          : 'Not configured';
      anthBadge.dataset.state = configured ? 'ready' : 'idle';
    }
    if (oaiBadge) {
      const configured = Boolean(keys.openaiApiKey || serverOpenAiConfigured);
      oaiBadge.textContent = keys.openaiApiKey
        ? 'Browser key saved'
        : serverOpenAiConfigured
          ? 'Server key active'
          : 'Not configured';
      oaiBadge.dataset.state = configured ? 'ready' : 'idle';
    }
  }

  function renderProviderKeys() {
    const keys = loadProviderKeys();
    const anthSelect = $<HTMLSelectElement>('key-anthropic-model-preset');
    const oaiSelect = $<HTMLSelectElement>('key-openai-model-preset');

    if (anthSelect && !anthSelect.options.length) {
      anthSelect.innerHTML = [
        ...ANTHROPIC_MODEL_PRESETS.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`),
        '<option value="__custom">Custom model ID…</option>'
      ].join('');
    }
    if (oaiSelect && !oaiSelect.options.length) {
      oaiSelect.innerHTML = [
        ...OPENAI_MODEL_PRESETS.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`),
        '<option value="__custom">Custom model ID…</option>'
      ].join('');
    }

    const anthInput = $<HTMLInputElement>('key-anthropic-input');
    const anthModel = $<HTMLInputElement>('key-anthropic-model');
    if (anthInput) anthInput.value = keys.anthropicApiKey;
    if (anthModel) anthModel.value = keys.anthropicModel;
    if (anthSelect) {
      anthSelect.value = ANTHROPIC_MODEL_PRESETS.some(m => m.id === keys.anthropicModel)
        ? keys.anthropicModel
        : '__custom';
    }

    const oaiInput = $<HTMLInputElement>('key-openai-input');
    const oaiModel = $<HTMLInputElement>('key-openai-model');
    if (oaiInput) oaiInput.value = keys.openaiApiKey;
    if (oaiModel) oaiModel.value = keys.openaiModel;
    if (oaiSelect) {
      oaiSelect.value = OPENAI_MODEL_PRESETS.some(m => m.id === keys.openaiModel)
        ? keys.openaiModel
        : '__custom';
    }

    updateProviderBadges();
  }

  function renderUsageAndBackup() {
    const stats = loadUsageStats();
    const storage = getWorkspaceStorageSummary();

    const runsEl = $('usage-kpi-runs');
    const tokensEl = $('usage-kpi-tokens');
    const chainsEl = $('usage-kpi-chains');
    const storageEl = $('usage-kpi-storage');
    if (runsEl) runsEl.textContent = formatNumber(stats.totalRuns);
    if (tokensEl) tokensEl.textContent = formatNumber(stats.totalInputTokens + stats.totalOutputTokens);
    if (chainsEl) chainsEl.textContent = formatNumber(stats.totalChainSteps);
    if (storageEl) storageEl.textContent = formatBytes(storage.estimatedBytes);

    const breakdownEl = $('usage-engine-breakdown');
    if (breakdownEl) {
      const engines: WorkspaceEngineId[] = ['offline', 'gemini', 'anthropic', 'openai', 'custom'];
      const active = engines.filter(eng => stats.byEngine[eng].runs > 0);
      if (!active.length) {
        breakdownEl.innerHTML = '<p class="pc-field__hint">Run a prompt in the Optimizer or execute a Chain step to see per-engine activity here.</p>';
      } else {
        breakdownEl.innerHTML = active.map(eng => {
          const b = stats.byEngine[eng];
          const totalTok = b.inputTokens + b.outputTokens;
          const pct = stats.totalRuns > 0 ? Math.max(6, Math.round((b.runs / stats.totalRuns) * 100)) : 0;
          return `
            <div class="po-usage-row">
              <div class="po-usage-row__meta">
                <strong>${escapeHtml(ENGINE_DISPLAY_NAMES[eng])}</strong>
                <span class="po-usage-row__nums">${formatNumber(b.runs)} run${b.runs === 1 ? '' : 's'} · ~${formatNumber(totalTok)} tok</span>
              </div>
              <div class="po-usage-bar" aria-hidden="true">
                <div class="po-usage-bar__fill" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    const lastEl = $('usage-last-active');
    if (lastEl) {
      if (stats.lastUsedAt) {
        const activeDays = Object.keys(stats.dailyCounts).length;
        const lastStr = new Date(stats.lastUsedAt).toLocaleString();
        lastEl.textContent = `Last activity: ${lastStr} · Active across ${activeDays} day${activeDays === 1 ? '' : 's'}.`;
      } else {
        lastEl.textContent = 'No optimizations recorded on this device yet.';
      }
    }

    const resetBtn = $<HTMLButtonElement>('usage-reset-btn');
    if (resetBtn) resetBtn.disabled = stats.totalRuns === 0;

    const footprintEl = $('backup-footprint-note');
    if (footprintEl) {
      footprintEl.textContent = `Ready to back up ${storage.prompts} prompt${storage.prompts === 1 ? '' : 's'}, ${storage.chains} chain${storage.chains === 1 ? '' : 's'}, ${storage.frameworks} framework${storage.frameworks === 1 ? '' : 's'}, ${storage.presets} preset${storage.presets === 1 ? '' : 's'}, and portable preferences. API keys are excluded.`;
    }
  }

  function updateLlmModeVisibility() {
    const mode = $<HTMLSelectElement>('llm-mode').value === 'server' ? 'server' : 'local';
    $('llm-local-fields').hidden = mode !== 'local';
    $('llm-fetch-models-btn').hidden = false;
    $('llm-server-info').hidden = mode !== 'server';
    const statusText = $('llm-server-status-text');
    if (statusText) {
      statusText.textContent = serverCustomConfigured
        ? `Server Custom LLM active: ${serverCustomName} (${serverCustomModel}). Click Fetch models to inspect available models or Test connection to verify.`
        : 'No server CUSTOM_LLM_BASE_URL is configured yet. Set CUSTOM_LLM_BASE_URL, CUSTOM_LLM_API_KEY, CUSTOM_LLM_MODEL, and CUSTOM_LLM_NAME in your server environment (or .env locally).';
    }
  }

  function readLlmForm(): CustomLlmConfig {
    const mode = $<HTMLSelectElement>('llm-mode').value === 'server' ? 'server' : 'local';
    return {
      mode,
      name: $<HTMLInputElement>('llm-name').value.trim() || 'FreeLLMAPI',
      baseUrl: $<HTMLInputElement>('llm-base-url').value.trim(),
      model: $<HTMLInputElement>('llm-model').value.trim() || 'auto'
    };
  }

  function setLlmDirty(dirty: boolean) {
    const badge = $('llm-dirty-badge');
    if (badge) badge.hidden = !dirty;
  }

  function renderCustomLlm() {
    const cfg = loadCustomLlmConfig();
    $<HTMLSelectElement>('llm-mode').value = cfg.mode;
    $<HTMLInputElement>('llm-name').value = cfg.name;
    $<HTMLInputElement>('llm-base-url').value = cfg.baseUrl;
    $<HTMLInputElement>('llm-model').value = cfg.model;
    setLlmDirty(false);
    updateLlmModeVisibility();
  }

  function renderHistory() {
    const entries = loadHistory();
    const listEl = $('hist-list');
    const searchEl = $<HTMLInputElement>('hist-search');
    const query = (searchEl?.value || '').trim().toLowerCase();
    listEl.innerHTML = '';

    const frameworks = loadFrameworks();
    const filtered = query
      ? entries.filter(item => {
          const fwLabel = getFrameworkDisplayName(item.framework || 'smart-expand', frameworks).toLowerCase();
          return (
            String(item.original ?? '').toLowerCase().includes(query)
            || String(item.optimized ?? '').toLowerCase().includes(query)
            || fwLabel.includes(query)
            || String(item.engine ?? '').toLowerCase().includes(query)
          );
        })
      : entries;

    if (!filtered.length) {
      listEl.innerHTML = entries.length
        ? `
          <div class="pc-library__empty">
            <strong>No matching history</strong>
            Try a different search term to find past drafts or outputs.
          </div>
        `
        : `
          <div class="pc-library__empty">
            <strong>No optimization history yet</strong>
            Run a prompt in the optimizer or sign in to pull your synced history.
          </div>
        `;
      deps.onCountChanged();
      return;
    }

    for (const item of filtered) {
      const card = document.createElement('article');
      card.className = 'pc-saved';
      const timeStr = new Date(item.timestamp).toLocaleString();
      const fwLabel = getFrameworkDisplayName(item.framework || 'smart-expand', frameworks);
      const engineLabel = item.engine === 'gemini'
        ? 'Gemini AI'
        : item.engine === 'anthropic' || item.engine === 'claude'
          ? 'Claude'
          : item.engine === 'openai'
            ? 'OpenAI'
            : item.engine && item.engine !== 'offline'
              ? item.engine
              : 'Instant';
      card.innerHTML = `
        <div class="pc-saved__head">
          <div class="po-inline-meta">
            <span class="po-inline-meta__accent">${escapeHtml(fwLabel)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(engineLabel)}</span>
            <span aria-hidden="true">·</span>
            <span>${escapeHtml(timeStr)}</span>
          </div>
          <div class="pc-saved__actions">
            <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="reuse">Reuse</button>
            <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete history entry from ${escapeHtml(timeStr)}" title="Delete">
              ${icon('trash', { size: 14 })}
            </button>
          </div>
        </div>
        <div class="po-history-grid">
          <div class="po-history-col">
            <span class="po-history-col__label">Draft</span>
            <p class="pc-saved__text">${escapeHtml(String(item.original ?? '').replace(/\n{2,}/g, '\n'))}</p>
          </div>
          <div class="po-history-col">
            <span class="po-history-col__label">Improved</span>
            <p class="pc-saved__text">${escapeHtml(String(item.optimized ?? '').replace(/\n{2,}/g, '\n'))}</p>
          </div>
        </div>
      `;
      card.querySelector('[data-act="reuse"]')!.addEventListener('click', () => {
        deps.onReuseHistory(item.original, item.optimized, item.framework || 'smart-expand', item.engine || 'offline');
      });
      card.querySelector('[data-act="delete"]')!.addEventListener('click', () => {
        const deletedCopy = { ...item };
        saveLocalHistory(loadHistory().filter(h => h.id !== item.id));
        recordLocalTombstone('history', item.id);
        renderHistory();
        toast('History entry removed', 'neutral', {
          actionLabel: 'Undo',
          onAction: () => {
            restoreDeletedHistory([deletedCopy]);
            renderHistory();
            toast('Restored history entry');
            deps.scheduleAutoSync('history restore');
          }
        });
        deps.scheduleAutoSync('history deletion');
      });
      listEl.appendChild(card);
    }
    deps.onCountChanged();
  }

  function renderPreferences() {
    const s = loadSettings();
    const langSelect = $<HTMLSelectElement>('pref-language');
    if (!langSelect.options.length) {
      langSelect.innerHTML = PROMPT_LANGUAGES.map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('');
    }
    $<HTMLSelectElement>('pref-ui-mode').value = s.uiMode || 'simple';
    $<HTMLSelectElement>('pref-intensity').value = s.optimizationIntensity || 'balanced';
    langSelect.value = s.outputLanguage || 'Auto';
    $<HTMLSelectElement>('pref-reply-tone').value = s.replyTone || 'Friendly';
    $<HTMLSelectElement>('pref-variant-count').value = String(s.variantCount || 1);
    $<HTMLInputElement>('pref-max-history').value = String(s.maxHistoryItems || 20);
    $<HTMLInputElement>('pref-floating-widget').checked = s.enableFloatingWidget !== false;
    $<HTMLInputElement>('pref-suggested-replies').checked = s.suggestedRepliesEnabled !== false;
    $<HTMLInputElement>('pref-record-history').checked = s.recordHistory !== false;
    renderProviderKeys();
    renderUsageAndBackup();
    renderCustomLlm();
  }

  // Bind Claude & OpenAI API key controls
  function bindProviderKeyControls(provider: 'anthropic' | 'openai') {
    const label = provider === 'anthropic' ? 'Claude' : 'OpenAI';
    const presets = provider === 'anthropic' ? ANTHROPIC_MODEL_PRESETS : OPENAI_MODEL_PRESETS;
    const inputEl = $<HTMLInputElement>(`key-${provider}-input`);
    const revealBtn = $<HTMLButtonElement>(`key-${provider}-reveal`);
    const presetSel = $<HTMLSelectElement>(`key-${provider}-model-preset`);
    const modelInput = $<HTMLInputElement>(`key-${provider}-model`);
    const saveBtn = $<HTMLButtonElement>(`key-${provider}-save`);
    const testBtn = $<HTMLButtonElement>(`key-${provider}-test`);
    const clearBtn = $<HTMLButtonElement>(`key-${provider}-clear`);

    revealBtn?.addEventListener('click', () => {
      const showing = inputEl.type === 'text';
      inputEl.type = showing ? 'password' : 'text';
      revealBtn.textContent = showing ? 'Show' : 'Hide';
      revealBtn.setAttribute('aria-pressed', String(!showing));
    });

    presetSel?.addEventListener('change', () => {
      if (presetSel.value && presetSel.value !== '__custom') {
        modelInput.value = presetSel.value;
      }
    });

    modelInput?.addEventListener('input', () => {
      const val = modelInput.value.trim();
      presetSel.value = presets.some(m => m.id === val) ? val : '__custom';
    });

    saveBtn?.addEventListener('click', () => {
      const key = inputEl.value.trim();
      const model = modelInput.value.trim();
      const patch = provider === 'anthropic'
        ? { anthropicApiKey: key, anthropicModel: model }
        : { openaiApiKey: key, openaiModel: model };
      const saved = saveProviderKeys(patch);
      renderProviderKeys();
      const activeModel = provider === 'anthropic' ? saved.anthropicModel : saved.openaiModel;
      setProviderStatus(
        provider,
        key
          ? `Saved ${label} key locally (${activeModel}). Ready in Optimizer and Chains.`
          : `Saved ${label} model (${activeModel}). No browser key stored.`,
        'ok'
      );
      deps.onCustomLlmChanged?.();
      toast(key ? `${label} API key saved locally` : `${label} model updated`);
    });

    clearBtn?.addEventListener('click', () => {
      clearProviderKey(provider);
      inputEl.value = '';
      inputEl.type = 'password';
      if (revealBtn) {
        revealBtn.textContent = 'Show';
        revealBtn.setAttribute('aria-pressed', 'false');
      }
      renderProviderKeys();
      setProviderStatus(provider, `${label} browser key cleared.`, 'neutral');
      deps.onCustomLlmChanged?.();
      toast(`Cleared ${label} API key`, 'neutral');
    });

    testBtn?.addEventListener('click', async () => {
      const key = inputEl.value.trim();
      const model = modelInput.value.trim();
      const hasServer = provider === 'anthropic' ? serverAnthropicConfigured : serverOpenAiConfigured;
      if (!key && !hasServer) {
        setProviderStatus(provider, `Paste your ${label} API key first to test the connection.`, 'err');
        inputEl.focus();
        return;
      }
      testBtn.disabled = true;
      setProviderStatus(provider, `Testing ${label} connection…`, 'neutral');
      try {
        const res = await testProviderConnection(provider, { apiKey: key, model });
        // Automatically save verified key + model so user doesn't lose it
        if (key) {
          saveProviderKeys(
            provider === 'anthropic'
              ? { anthropicApiKey: key, anthropicModel: model }
              : { openaiApiKey: key, openaiModel: model }
          );
          renderProviderKeys();
          deps.onCustomLlmChanged?.();
        }
        setProviderStatus(provider, res.detail, 'ok');
        toast(res.detail);
      } catch (err) {
        const msg = err instanceof Error ? err.message : `${label} connection test failed.`;
        setProviderStatus(provider, msg, 'err');
        toast(msg, 'danger', { durationMs: 4800 });
      } finally {
        testBtn.disabled = false;
      }
    });
  }

  bindProviderKeyControls('anthropic');
  bindProviderKeyControls('openai');

  // Usage & Backup controls
  $('usage-reset-btn')?.addEventListener('click', () => {
    const prev = loadUsageStats();
    if (prev.totalRuns === 0) return;
    resetUsageStats();
    renderUsageAndBackup();
    toast('Usage statistics reset', 'neutral', {
      actionLabel: 'Undo',
      onAction: () => {
        restoreUsageStats(prev);
        renderUsageAndBackup();
        toast('Restored usage statistics');
      }
    });
  });

  $('settings-export-backup-btn')?.addEventListener('click', () => {
    deps.onExportBackup?.();
  });

  $('settings-import-backup-btn')?.addEventListener('click', () => {
    deps.onImportBackup?.();
  });

  $('clear-hist-btn').addEventListener('click', () => {
    const current = loadHistory();
    if (!current.length) return;
    const deletedEntries = current.map(item => ({ ...item }));
    recordLocalTombstonesBatch('history', deletedEntries.map(item => item.id));
    saveLocalHistory([]);
    renderHistory();
    toast(`Cleared ${deletedEntries.length} history entr${deletedEntries.length === 1 ? 'y' : 'ies'}`, 'neutral', {
      actionLabel: 'Undo',
      onAction: () => {
        restoreDeletedHistory(deletedEntries);
        renderHistory();
        toast('Restored history');
        deps.scheduleAutoSync('history restore');
      }
    });
    deps.scheduleAutoSync('history clear');
  });

  function persistPreferences(showToast = false) {
    const rawMax = Number($<HTMLInputElement>('pref-max-history').value);
    const maxHistoryItems = Number.isFinite(rawMax) ? Math.min(100, Math.max(5, Math.round(rawMax))) : 20;
    if (Number.isFinite(rawMax) && rawMax !== maxHistoryItems) {
      toast(`History limit adjusted to ${maxHistoryItems} (allowed range: 5–100)`, 'neutral');
    }
    $<HTMLInputElement>('pref-max-history').value = String(maxHistoryItems);
    saveLocalSettings({
      uiMode: $<HTMLSelectElement>('pref-ui-mode').value,
      optimizationIntensity: $<HTMLSelectElement>('pref-intensity').value,
      outputLanguage: $<HTMLSelectElement>('pref-language').value,
      replyTone: $<HTMLSelectElement>('pref-reply-tone').value,
      variantCount: Number($<HTMLSelectElement>('pref-variant-count').value),
      maxHistoryItems,
      enableFloatingWidget: $<HTMLInputElement>('pref-floating-widget').checked,
      suggestedRepliesEnabled: $<HTMLInputElement>('pref-suggested-replies').checked,
      recordHistory: $<HTMLInputElement>('pref-record-history').checked
    });
    deps.onSettingsDirty();
    const statusEl = $('pref-save-status');
    if (statusEl) {
      statusEl.textContent = 'Saved just now';
    }
    if (showToast) toast('Settings saved');
    deps.scheduleAutoSync('preferences');
  }

  $('hist-search').addEventListener('input', renderHistory);

  [
    'pref-intensity',
    'pref-language',
    'pref-max-history',
    'pref-record-history',
    'pref-ui-mode',
    'pref-reply-tone',
    'pref-variant-count',
    'pref-floating-widget',
    'pref-suggested-replies'
  ].forEach(id => {
    $(id)?.addEventListener('change', () => persistPreferences(false));
  });

  // Custom LLM / FreeLLMAPI controls
  $('llm-mode').addEventListener('change', () => {
    $('llm-models-row').hidden = true;
    setLlmStatus('');
    updateLlmModeVisibility();
    setLlmDirty(true);
  });

  ['llm-name', 'llm-base-url', 'llm-model'].forEach(id => {
    $(id)?.addEventListener('input', () => setLlmDirty(true));
  });

  document.querySelectorAll<HTMLButtonElement>('[data-llm-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = CUSTOM_LLM_PRESETS.find(p => p.id === btn.dataset.llmPreset);
      if (!preset) return;
      $<HTMLSelectElement>('llm-mode').value = 'local';
      $<HTMLInputElement>('llm-name').value = preset.name;
      $<HTMLInputElement>('llm-base-url').value = preset.baseUrl;
      $<HTMLInputElement>('llm-model').value = preset.model;
      updateLlmModeVisibility();
      setLlmDirty(true);
      setLlmStatus(`Preset loaded: ${preset.hint}. Click Save connection or Test connection.`, 'neutral');
    });
  });

  $('llm-models-select').addEventListener('change', () => {
    const val = $<HTMLSelectElement>('llm-models-select').value;
    if (val) {
      $<HTMLInputElement>('llm-model').value = val;
      setLlmDirty(true);
    }
  });

  $('llm-fetch-models-btn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('llm-fetch-models-btn');
    const mode = $<HTMLSelectElement>('llm-mode').value === 'server' ? 'server' : 'local';
    const rawUrl = $<HTMLInputElement>('llm-base-url').value.trim();
    btn.disabled = true;
    setLlmStatus('Fetching models from endpoint…', 'neutral');
    try {
      let models: string[] = [];
      let sourceLabel = '';
      if (mode === 'server') {
        const res = await fetchServerCustomLlmModels();
        models = res.models;
        sourceLabel = res.providerName;
      } else {
        models = await fetchCustomLlmModels(rawUrl);
        sourceLabel = normalizeCustomLlmBaseUrl(rawUrl);
      }
      if (!models.length) {
        $('llm-models-row').hidden = true;
        setLlmStatus('Endpoint responded, but returned no model IDs. Keep "auto" or enter a model ID manually.', 'neutral');
        return;
      }
      const sel = $<HTMLSelectElement>('llm-models-select');
      const currentModel = $<HTMLInputElement>('llm-model').value.trim();
      sel.innerHTML = [
        '<option value="">Select a discovered model…</option>',
        ...models.map(id => `<option value="${escapeHtml(id)}">${escapeHtml(id)}</option>`)
      ].join('');
      if (models.includes(currentModel)) sel.value = currentModel;
      $('llm-models-row').hidden = false;
      setLlmStatus(`Found ${models.length} model${models.length === 1 ? '' : 's'} from ${sourceLabel}.`, 'ok');
    } catch (err) {
      setLlmStatus(err instanceof Error ? err.message : 'Could not fetch models.', 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $('llm-save-btn').addEventListener('click', () => {
    const form = readLlmForm();
    if (form.mode === 'local') {
      const normalized = normalizeCustomLlmBaseUrl(form.baseUrl);
      if (!normalized) {
        setLlmStatus('Enter a valid http(s) Base URL without embedded credentials (e.g. http://127.0.0.1:31415/v1).', 'err');
        $<HTMLInputElement>('llm-base-url').focus();
        return;
      }
      form.baseUrl = normalized;
    }
    const saved = saveCustomLlmConfig(form);
    renderCustomLlm();
    setLlmStatus(
      saved.mode === 'server'
        ? 'Saved: using server-configured Custom LLM.'
        : `Saved: ${saved.name} (${saved.model}) at ${saved.baseUrl}.`,
      'ok'
    );
    deps.onCustomLlmChanged?.();
    toast(`${saved.mode === 'server' ? serverCustomName : saved.name} connection saved`);
  });

  $('llm-test-btn').addEventListener('click', async () => {
    const btn = $<HTMLButtonElement>('llm-test-btn');
    const form = readLlmForm();
    if (form.mode === 'local') {
      const normalized = normalizeCustomLlmBaseUrl(form.baseUrl);
      if (!normalized) {
        setLlmStatus('Enter a valid http(s) Base URL before testing.', 'err');
        return;
      }
      form.baseUrl = normalized;
    }
    btn.disabled = true;
    setLlmStatus(`Testing ${form.mode === 'server' ? serverCustomName : form.name}…`, 'neutral');
    try {
      const res = await testCustomLlmConnection(form, serverCustomConfigured);
      setLlmStatus(res.detail, 'ok');
      toast(res.detail);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Connection test failed.';
      setLlmStatus(msg, 'err');
      toast(msg, 'danger', { durationMs: 4800 });
    } finally {
      btn.disabled = false;
    }
  });

  void fetchApiHealth().then(health => {
    serverAnthropicConfigured = health.anthropicConfigured;
    serverOpenAiConfigured = health.openaiConfigured;
    serverCustomConfigured = health.customLlmConfigured;
    serverCustomName = health.customLlmName || 'Custom LLM';
    serverCustomModel = health.customLlmModel || 'auto';
    updateProviderBadges();
    updateLlmModeVisibility();
    deps.onCustomLlmChanged?.();
  });

  return { renderHistory, renderPreferences, renderUsageAndBackup };
}
