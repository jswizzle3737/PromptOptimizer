/**
 * Sanitized History, Portable Preferences, and Custom LLM (FreeLLMAPI / OpenAI-compatible)
 * tabs controller.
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
  type CustomLlmConfig
} from './local-store';
import {
  $,
  toast,
  fetchApiHealth,
  fetchCustomLlmModels,
  fetchServerCustomLlmModels,
  testCustomLlmConnection
} from './ui-helpers';
import { getFrameworkDisplayName } from './prompt-ux';

export interface HistoryPreferencesDeps {
  onCountChanged: () => void;
  onReuseHistory: (original: string, optimized: string, framework: string, engine: string) => void;
  onSettingsDirty: () => void;
  onCustomLlmChanged?: () => void;
  scheduleAutoSync: (reason: string) => void;
}

export interface HistoryPreferencesController {
  renderHistory: () => void;
  renderPreferences: () => void;
}

export function initHistoryPreferencesView(deps: HistoryPreferencesDeps): HistoryPreferencesController {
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

  function updateLlmModeVisibility() {
    const mode = $<HTMLSelectElement>('llm-mode').value === 'server' ? 'server' : 'local';
    $('llm-local-fields').hidden = mode !== 'local';
    $('llm-fetch-models-btn').hidden = false;
    $('llm-server-info').hidden = mode !== 'server';
    const statusText = $('llm-server-status-text');
    if (statusText) {
      statusText.textContent = serverCustomConfigured
        ? `Server Custom LLM active: ${serverCustomName} (${serverCustomModel}). Click Fetch models to inspect available models or Test connection to verify.`
        : 'No server CUSTOM_LLM_BASE_URL is configured yet. Add CUSTOM_LLM_BASE_URL, CUSTOM_LLM_API_KEY, CUSTOM_LLM_MODEL, and CUSTOM_LLM_NAME in Settings > Secrets (or .env locally).';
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
        : item.engine === 'custom'
          ? 'Custom AI'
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
    renderCustomLlm();
  }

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
    serverCustomConfigured = health.customLlmConfigured;
    serverCustomName = health.customLlmName || 'Custom LLM';
    serverCustomModel = health.customLlmModel || 'auto';
    updateLlmModeVisibility();
    deps.onCustomLlmChanged?.();
  });

  return { renderHistory, renderPreferences };
}
