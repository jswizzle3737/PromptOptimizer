/**
 * Multi-Step Prompt Chains tab, editor modal (with Library prompt insert), and
 * interactive step-by-step runner with:
 *   - 3-way engine switcher (Offline | Gemini AI | FreeLLMAPI / Custom LLM)
 *   - Shared in-memory Code Context bridge (auto-attached for AI steps, Copy + files in Offline mode)
 *   - Sanitized auto-persisted draft runs, saved run snapshots, Reset run, Copy all, and Export Markdown
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import {
  CHAIN_LIMITS,
  extractChainInputVariables,
  resolveChainStepPrompt,
  runOfflineChainStep,
  sanitizeOutputVar,
  evaluateStepCondition
} from '../shared/chains.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import {
  loadChains,
  createLocalChain,
  updateLocalChain,
  duplicateLocalChain,
  togglePinLocalChain,
  deleteLocalChain,
  restoreDeletedChains,
  loadFrameworks,
  loadLibrary,
  loadSettings,
  createLocalPrompt,
  loadCustomLlmConfig,
  loadProviderKeys,
  recordUsageEvent,
  loadChainDraftRun,
  saveChainDraftRun,
  clearChainDraftRun,
  loadSavedChainRuns,
  saveChainRunSnapshot,
  deleteSavedChainRun,
  restoreSavedChainRun,
  type PromptChainItem,
  type PromptChainStep,
  type WorkspaceEngineId
} from './local-store';
import {
  $,
  toast,
  requestGeminiOptimization,
  requestAnthropicOptimization,
  requestOpenAiOptimization,
  requestCustomLlmOptimization
} from './ui-helpers';
import { compareTokenCounts } from '../shared/estimate.js';
import { getFrameworkDisplayName } from './prompt-ux';
import type { RepoContextController } from './repo-context-ui';

export interface ChainsViewDeps {
  onCountChanged: () => void;
  onLibraryChanged: () => void;
  onUsageChanged?: () => void;
  isSignedIn: () => boolean;
  getRepoContext?: () => RepoContextController;
  isGeminiConfigured?: () => boolean;
  isAnthropicConfigured?: () => boolean;
  isOpenAiConfigured?: () => boolean;
  isServerCustomLlmConfigured?: () => boolean;
  getServerCustomLlmName?: () => string;
  onOpenLlmSettings?: () => void;
  onOpenApiKeysSettings?: () => void;
  scheduleAutoSync: (reason: string) => void;
}

export interface ChainsViewController {
  render: () => void;
  openEditor: (chain?: PromptChainItem | null) => void;
  openEditorFromPrompt: (promptText: string, frameworkId?: string) => void;
  closeEditor: () => void;
  openRunner: (chain: PromptChainItem) => void;
  closeRunner: () => void;
  refreshRunnerContext: () => void;
  refreshCustomLlmLabel: () => void;
}

export function initChainsView(deps: ChainsViewDeps): ChainsViewController {
  let editorSteps: Array<Partial<PromptChainStep>> = [];
  let runningChain: PromptChainItem | null = null;
  let runnerEngine: WorkspaceEngineId = 'offline';
  let runnerOutputs: string[] = [];
  let runnerBusy = false;
  let runningStepIndex = -1;
  let runAllActive = false;
  let activeAbortController: AbortController | null = null;

  function getActiveCustomLlmLabel(): string {
    const cfg = loadCustomLlmConfig();
    if (cfg.mode === 'server') {
      return deps.isServerCustomLlmConfigured?.()
        ? (deps.getServerCustomLlmName?.() || 'Custom LLM')
        : 'Custom LLM';
    }
    return cfg.name || 'FreeLLMAPI';
  }

  function refreshCustomLlmLabel() {
    const btn = $<HTMLButtonElement>('chain-engine-custom');
    if (btn) btn.textContent = getActiveCustomLlmLabel();
    updateRunnerEngineReadiness();
  }

  function isRunnerEngineReady(mode: WorkspaceEngineId): boolean {
    if (mode === 'gemini') return Boolean(deps.isGeminiConfigured?.());
    if (mode === 'anthropic') return Boolean(deps.isAnthropicConfigured?.());
    if (mode === 'openai') return Boolean(deps.isOpenAiConfigured?.());
    if (mode === 'custom') {
      const cfg = loadCustomLlmConfig();
      if (cfg.mode === 'server') return Boolean(deps.isServerCustomLlmConfigured?.());
      return Boolean(cfg.baseUrl && cfg.baseUrl.trim());
    }
    return true;
  }

  function updateRunnerEngineReadiness() {
    const gemBtn = $<HTMLButtonElement>('chain-engine-gemini');
    const anthBtn = $<HTMLButtonElement>('chain-engine-anthropic');
    const oaiBtn = $<HTMLButtonElement>('chain-engine-openai');
    const custBtn = $<HTMLButtonElement>('chain-engine-custom');
    if (gemBtn) {
      const ready = isRunnerEngineReady('gemini');
      gemBtn.classList.toggle('is-unconfigured', !ready);
      gemBtn.title = ready
        ? 'Live AI optimization powered by Gemini'
        : 'Needs a Gemini API key on the server';
    }
    if (anthBtn) {
      const ready = isRunnerEngineReady('anthropic');
      anthBtn.classList.toggle('is-unconfigured', !ready);
      anthBtn.title = ready
        ? `Live AI optimization powered by Claude (${loadProviderKeys().anthropicModel})`
        : 'Add your Anthropic Claude API key in Settings';
    }
    if (oaiBtn) {
      const ready = isRunnerEngineReady('openai');
      oaiBtn.classList.toggle('is-unconfigured', !ready);
      oaiBtn.title = ready
        ? `Live AI optimization powered by OpenAI (${loadProviderKeys().openaiModel})`
        : 'Add your OpenAI API key in Settings';
    }
    if (custBtn) {
      const ready = isRunnerEngineReady('custom');
      custBtn.classList.toggle('is-unconfigured', !ready);
      custBtn.title = ready
        ? `Live AI optimization powered by ${getActiveCustomLlmLabel()}`
        : 'Configure a local or server AI model in Settings';
    }
  }

  function render() {
    const chains = loadChains();
    const q = $<HTMLInputElement>('chains-search').value.trim().toLowerCase();
    const filtered = q
      ? chains.filter(c =>
          c.title.toLowerCase().includes(q)
          || c.description.toLowerCase().includes(q)
          || (c.labels || []).some(l => l.toLowerCase().includes(q))
          || c.steps.some(s => s.title.toLowerCase().includes(q) || s.promptText.toLowerCase().includes(q))
        )
      : chains;

    const pinnedCount = chains.filter(c => c.pinned).length;
    $('chains-summary').textContent = chains.length
      ? `${chains.length} prompt chain${chains.length === 1 ? '' : 's'}${pinnedCount ? ` · ${pinnedCount} pinned` : ''} · ${deps.isSignedIn() ? 'Cloud sync enabled' : 'Saved locally in this browser'}`
      : 'Build multi-step prompt workflows where each step feeds its output into the next step.';

    const listEl = $('chains-list');
    listEl.innerHTML = '';

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'pc-library__empty';
      empty.innerHTML = chains.length
        ? '<strong>No matching chains</strong>Try a different search term.'
        : '<strong>No prompt chains yet</strong>Click “New chain” above to compose a multi-step prompt workflow.';
      listEl.appendChild(empty);
      deps.onCountChanged();
      return;
    }

    for (const chain of filtered) {
      const card = document.createElement('article');
      card.className = `pc-saved${chain.pinned ? ' is-pinned' : ''}`;
      const stepFlow = chain.steps
        .map((s, idx) => `${idx + 1}. ${s.title.replace(/^\s*\d+[.):-]\s+/, '')}`)
        .join('  →  ');
      const updatedStr = chain.updatedAt ? new Date(chain.updatedAt).toLocaleDateString() : '';
      const metaParts = [
        `${chain.steps.length} step${chain.steps.length === 1 ? '' : 's'}`,
        updatedStr || '',
        (chain.labels || []).length ? (chain.labels || []).join(', ') : ''
      ].filter(Boolean);

      card.innerHTML = `
        <div class="pc-saved__head">
          <div class="pc-saved__lead">
            <div class="pc-saved__title-block">
              <h3 class="pc-saved__title">${escapeHtml(chain.title)}</h3>
              <span class="pc-saved__meta">${escapeHtml(metaParts.join(' · '))}</span>
            </div>
          </div>
          <div class="pc-saved__actions">
            <button type="button" class="pc-btn pc-btn--primary pc-btn--sm" data-act="run">
              ${icon('zap', { size: 13 })}
              <span>Run</span>
            </button>
            <details class="pc-card-menu">
              <summary class="pc-card-menu__trigger" aria-label="More actions for '${escapeHtml(chain.title)}'" title="More actions">⋯</summary>
              <div class="pc-card-menu__list" role="menu">
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="pin">
                  ${icon('pin', { size: 13 })}
                  <span>${chain.pinned ? 'Unpin' : 'Pin to top'}</span>
                </button>
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="edit">
                  ${icon('edit', { size: 13 })}
                  <span>Edit</span>
                </button>
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="duplicate">
                  ${icon('copy', { size: 13 })}
                  <span>Duplicate</span>
                </button>
                <button type="button" class="pc-card-menu__item pc-card-menu__item--danger" role="menuitem" data-act="delete">
                  ${icon('trash', { size: 13 })}
                  <span>Delete</span>
                </button>
              </div>
            </details>
          </div>
        </div>
        ${chain.description ? `<p class="pc-saved__text">${escapeHtml(chain.description)}</p>` : ''}
        <p class="po-chain-flow">${escapeHtml(stepFlow)}</p>
      `;

      const menuDetails = card.querySelector<HTMLDetailsElement>('.pc-card-menu');
      const closeMenu = () => {
        if (menuDetails) menuDetails.open = false;
      };
      menuDetails?.addEventListener('toggle', () => {
        if (!menuDetails.open) return;
        listEl.querySelectorAll<HTMLDetailsElement>('.pc-card-menu[open]').forEach(other => {
          if (other !== menuDetails) other.open = false;
        });
      });

      card.querySelector('[data-act="run"]')!.addEventListener('click', () => openRunner(chain));
      card.querySelector('[data-act="pin"]')!.addEventListener('click', () => {
        closeMenu();
        const next = togglePinLocalChain(chain.id);
        render();
        toast(next.pinned ? 'Chain pinned' : 'Chain unpinned', 'neutral');
        deps.scheduleAutoSync('chain pin');
      });
      card.querySelector('[data-act="duplicate"]')!.addEventListener('click', () => {
        closeMenu();
        try {
          const copy = duplicateLocalChain(chain.id);
          render();
          toast(`Duplicated as "${copy.title}"`);
          deps.scheduleAutoSync('chain duplicate');
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Duplicate failed', 'danger');
        }
      });
      card.querySelector('[data-act="edit"]')!.addEventListener('click', () => {
        closeMenu();
        openEditor(chain);
      });
      card.querySelector('[data-act="delete"]')!.addEventListener('click', () => {
        closeMenu();
        const deletedCopy = { ...chain, steps: chain.steps.map(s => ({ ...s })) };
        deleteLocalChain(chain.id);
        render();
        toast(`Deleted chain "${chain.title}"`, 'neutral', {
          actionLabel: 'Undo',
          onAction: () => {
            restoreDeletedChains([deletedCopy]);
            render();
            toast(`Restored "${deletedCopy.title}"`);
            deps.scheduleAutoSync('chain restore');
          }
        });
        deps.scheduleAutoSync('chain deletion');
      });

      listEl.appendChild(card);
    }
    deps.onCountChanged();
  }

  /* --------------------------------------------------- Chain Editor Modal */
  function readEditorStepsFromDom(): Array<Partial<PromptChainStep>> {
    const cards = $('chain-steps-editor').querySelectorAll<HTMLElement>('[data-step-idx]');
    return Array.from(cards).map((card, idx) => {
      const condEnabled = Boolean(card.querySelector<HTMLInputElement>('[data-field="cond-enabled"]')?.checked);
      const condType = (card.querySelector<HTMLSelectElement>('[data-field="cond-type"]')?.value || 'contains') as any;
      const condValue = card.querySelector<HTMLInputElement>('[data-field="cond-value"]')?.value || '';
      const condAction = (card.querySelector<HTMLSelectElement>('[data-field="cond-action"]')?.value || 'continue') as any;
      const condFallback = card.querySelector<HTMLInputElement>('[data-field="cond-fallback"]')?.value || '';
      const condition = condEnabled ? {
        enabled: true,
        type: condType,
        value: condValue,
        action: condAction,
        fallbackText: condFallback
      } : undefined;

      return {
        id: card.dataset.stepId || `step_${idx + 1}`,
        title: card.querySelector<HTMLInputElement>('[data-field="title"]')?.value || `Step ${idx + 1}`,
        framework: card.querySelector<HTMLSelectElement>('[data-field="framework"]')?.value || 'smart-expand',
        outputVar: card.querySelector<HTMLInputElement>('[data-field="outputVar"]')?.value || `step${idx + 1}_output`,
        promptText: card.querySelector<HTMLTextAreaElement>('[data-field="promptText"]')?.value || '',
        condition
      };
    });
  }

  function renderEditorSteps() {
    const container = $('chain-steps-editor');
    container.innerHTML = '';
    const frameworks = loadFrameworks();
    const libraryPrompts = loadLibrary();
    const fwOptions = frameworks
      .map(fw => `<option value="${escapeHtml(fw.id)}">${escapeHtml(fw.name)}</option>`)
      .join('');
    const libOptions = [
      '<option value="">Insert from library…</option>',
      ...libraryPrompts.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`)
    ].join('');

    editorSteps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'pc-chain-step-card';
      card.dataset.stepIdx = String(idx);
      card.dataset.stepId = step.id || `step_${idx + 1}`;

      const isCondActive = Boolean(step.condition?.enabled);
      const condType = step.condition?.type || 'contains';
      const condAction = step.condition?.action || 'continue';

      card.innerHTML = `
        <div class="pc-chain-step-card__head">
          <span class="pc-chain-step-card__title">Step ${idx + 1}</span>
          <div class="pc-btnrow">
            ${libraryPrompts.length ? `<select class="pc-input pc-chain-step-lib-select" data-step-lib="${idx}" aria-label="Insert saved prompt into step ${idx + 1}">${libOptions}</select>` : ''}
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-step-act="up" ${idx === 0 ? 'disabled' : ''}>Move up</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-step-act="down" ${idx === editorSteps.length - 1 ? 'disabled' : ''}>Move down</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm pc-btn--danger-text" data-step-act="remove" ${editorSteps.length <= 1 ? 'disabled' : ''}>Remove</button>
          </div>
        </div>
        <div class="pc-chain-step-grid">
          <input type="text" class="pc-input" data-field="title" maxlength="80" placeholder="Step title" value="${escapeHtml(step.title || '')}" aria-label="Step ${idx + 1} title">
          <select class="pc-input" data-field="framework" aria-label="Step ${idx + 1} framework">${fwOptions}</select>
          <input type="text" class="pc-input" data-field="outputVar" maxlength="40" placeholder="output_var" value="${escapeHtml(step.outputVar || `step${idx + 1}_output`)}" aria-label="Step ${idx + 1} output variable">
        </div>
        <textarea class="pc-textarea" data-field="promptText" rows="3" maxlength="12000" placeholder="Prompt template for step ${idx + 1}. Reference earlier outputs with {{prev_output}} or {{step_var}}…">${escapeHtml(step.promptText || '')}</textarea>
        <details class="pc-chain-branch-details" ${isCondActive ? 'open' : ''}>
          <summary class="pc-chain-branch-summary">
            <span>Branch rule & fallback ${isCondActive ? '<strong class="pc-chain-branch-badge">Active</strong>' : '<span class="pc-chain-branch-opt">(optional)</span>'}</span>
          </summary>
          <div class="pc-chain-branch-body">
            <label class="pc-chain-branch-toggle">
              <input type="checkbox" data-field="cond-enabled" ${isCondActive ? 'checked' : ''}>
              <span>Evaluate condition before executing step</span>
            </label>
            <div class="pc-chain-branch-controls" style="${isCondActive ? '' : 'opacity: 0.6; pointer-events: none;'}">
              <div class="pc-chain-branch-row">
                <label class="pc-field__label">When previous output</label>
                <div class="pc-chain-branch-inputs">
                  <select class="pc-input pc-chain-cond-type" data-field="cond-type" aria-label="Step ${idx + 1} condition type">
                    <option value="contains" ${condType === 'contains' ? 'selected' : ''}>contains text</option>
                    <option value="not_contains" ${condType === 'not_contains' ? 'selected' : ''}>does not contain text</option>
                    <option value="regex" ${condType === 'regex' ? 'selected' : ''}>matches regex</option>
                    <option value="min_length" ${condType === 'min_length' ? 'selected' : ''}>has min character length</option>
                    <option value="is_json" ${condType === 'is_json' ? 'selected' : ''}>is valid JSON</option>
                  </select>
                  <input type="text" class="pc-input pc-chain-cond-val" data-field="cond-value" placeholder="Match string, regex pattern, or min length…" value="${escapeHtml(step.condition?.value || '')}" aria-label="Step ${idx + 1} condition match value">
                </div>
              </div>
              <div class="pc-chain-branch-row">
                <label class="pc-field__label">If condition fails</label>
                <div class="pc-chain-branch-inputs">
                  <select class="pc-input pc-chain-cond-action" data-field="cond-action" aria-label="Step ${idx + 1} condition action">
                    <option value="continue" ${condAction === 'continue' ? 'selected' : ''}>Continue anyway</option>
                    <option value="use_fallback" ${condAction === 'use_fallback' ? 'selected' : ''}>Use fallback text</option>
                    <option value="skip_to_step" ${condAction === 'skip_to_step' ? 'selected' : ''}>Skip this step</option>
                  </select>
                  <input type="text" class="pc-input pc-chain-cond-fallback" data-field="cond-fallback" placeholder="Fallback text to output instead…" value="${escapeHtml(step.condition?.fallbackText || '')}" aria-label="Step ${idx + 1} fallback text">
                </div>
              </div>
            </div>
          </div>
        </details>
      `;

      const fwSelect = card.querySelector<HTMLSelectElement>('[data-field="framework"]')!;
      if (step.framework && frameworks.some(f => f.id === step.framework)) {
        fwSelect.value = step.framework;
      }

      const condToggle = card.querySelector<HTMLInputElement>('[data-field="cond-enabled"]');
      const condControls = card.querySelector<HTMLElement>('.pc-chain-branch-controls');
      condToggle?.addEventListener('change', () => {
        if (condControls) {
          condControls.style.opacity = condToggle.checked ? '1' : '0.6';
          condControls.style.pointerEvents = condToggle.checked ? 'auto' : 'none';
        }
      });

      const libSelect = card.querySelector<HTMLSelectElement>(`[data-step-lib="${idx}"]`);
      libSelect?.addEventListener('change', () => {
        const picked = libraryPrompts.find(p => p.id === libSelect.value);
        if (!picked) return;
        const titleInput = card.querySelector<HTMLInputElement>('[data-field="title"]')!;
        const textArea = card.querySelector<HTMLTextAreaElement>('[data-field="promptText"]')!;
        titleInput.value = picked.title.slice(0, 80);
        textArea.value = idx > 0 && !picked.text.includes('{{prev_output}}')
          ? `${picked.text}\n\nPrevious step output:\n{{prev_output}}`
          : picked.text;
        if (picked.framework && frameworks.some(f => f.id === picked.framework)) {
          fwSelect.value = picked.framework;
        }
        libSelect.value = '';
        toast(`Inserted “${picked.title}” into Step ${idx + 1}`, 'neutral');
      });

      card.querySelector('[data-step-act="up"]')?.addEventListener('click', () => {
        editorSteps = readEditorStepsFromDom();
        if (idx <= 0) return;
        [editorSteps[idx - 1], editorSteps[idx]] = [editorSteps[idx], editorSteps[idx - 1]];
        renderEditorSteps();
        const nextCard = container.querySelector<HTMLElement>(`[data-step-idx="${idx - 1}"]`);
        (nextCard?.querySelector<HTMLButtonElement>('[data-step-act="up"]:not([disabled])')
          || nextCard?.querySelector<HTMLButtonElement>('[data-step-act="down"]:not([disabled])'))?.focus();
      });
      card.querySelector('[data-step-act="down"]')?.addEventListener('click', () => {
        editorSteps = readEditorStepsFromDom();
        if (idx >= editorSteps.length - 1) return;
        [editorSteps[idx + 1], editorSteps[idx]] = [editorSteps[idx], editorSteps[idx + 1]];
        renderEditorSteps();
        const nextCard = container.querySelector<HTMLElement>(`[data-step-idx="${idx + 1}"]`);
        (nextCard?.querySelector<HTMLButtonElement>('[data-step-act="down"]:not([disabled])')
          || nextCard?.querySelector<HTMLButtonElement>('[data-step-act="up"]:not([disabled])'))?.focus();
      });
      card.querySelector('[data-step-act="remove"]')?.addEventListener('click', () => {
        editorSteps = readEditorStepsFromDom();
        if (editorSteps.length <= 1) return;
        editorSteps.splice(idx, 1);
        renderEditorSteps();
        const targetIdx = Math.min(idx, editorSteps.length - 1);
        const nextCard = container.querySelector<HTMLElement>(`[data-step-idx="${targetIdx}"]`);
        nextCard?.querySelector<HTMLElement>('[data-field="title"]')?.focus();
      });

      container.appendChild(card);
    });
  }

  function openEditor(chain: PromptChainItem | null = null) {
    const errEl = $('chain-form-error');
    errEl.hidden = true;
    errEl.textContent = '';

    $('chain-modal-title').textContent = chain ? `Edit · ${chain.title}` : 'New prompt chain';
    $<HTMLInputElement>('chain-edit-id').value = chain?.id || '';
    $<HTMLInputElement>('chain-title-input').value = chain?.title || '';
    $<HTMLInputElement>('chain-labels-input').value = (chain?.labels || []).join(', ');
    $<HTMLInputElement>('chain-desc-input').value = chain?.description || '';

    editorSteps = chain?.steps?.length
      ? chain.steps.map(s => ({ ...s }))
      : [
          {
            id: 'step_1',
            title: 'Draft',
            framework: 'smart-expand',
            outputVar: 'step1_output',
            promptText: 'Draft an initial outline for {{topic}}.'
          },
          {
            id: 'step_2',
            title: 'Refine & Check',
            framework: 'gc-review',
            outputVar: 'step2_output',
            promptText: 'Review and strengthen the draft below with concrete edge cases and acceptance criteria:\n\n{{prev_output}}'
          }
        ];
    renderEditorSteps();
    $('chain-modal-backdrop').hidden = false;
    $<HTMLInputElement>('chain-title-input').focus();
  }

  function openEditorFromPrompt(promptText: string, frameworkId = 'smart-expand') {
    const clean = String(promptText || '').trim();
    if (!clean) {
      openEditor(null);
      return;
    }
    openEditor(null);
    $('chain-modal-title').textContent = 'New chain from optimizer';
    $<HTMLInputElement>('chain-title-input').value = 'Optimized workflow';
    editorSteps = [
      {
        id: 'step_1',
        title: 'Primary prompt',
        framework: frameworkId || 'smart-expand',
        outputVar: 'initial_output',
        promptText: clean
      },
      {
        id: 'step_2',
        title: 'Critique & Verification',
        framework: 'gc-review',
        outputVar: 'final_output',
        promptText: 'Audit the output below for gaps, edge cases, and concrete acceptance criteria:\n\n{{prev_output}}'
      }
    ];
    renderEditorSteps();
    $<HTMLInputElement>('chain-title-input').select();
  }

  function closeEditor() {
    $('chain-modal-backdrop').hidden = true;
  }

  /* --------------------------------------------------- Chain Runner Modal */
  function setRunnerProgress(message: string | null) {
    const bar = $('chain-run-progress');
    const textEl = $('chain-run-progress-text');
    if (!bar || !textEl) return;
    if (!message) {
      bar.hidden = true;
      textEl.textContent = '';
      return;
    }
    textEl.textContent = message;
    bar.hidden = false;
  }

  function updateRunnerEngineHint() {
    const banner = $('chain-engine-banner');
    const hintEl = $('chain-engine-hint');
    const actionBtn = $<HTMLButtonElement>('chain-engine-action-btn');
    const fallbackBtn = $<HTMLButtonElement>('chain-engine-fallback-btn');
    if (!hintEl) return;
    if (actionBtn) {
      actionBtn.hidden = true;
      delete actionBtn.dataset.target;
    }
    if (fallbackBtn) fallbackBtn.hidden = true;
    if (banner) delete banner.dataset.state;

    const showWarn = (text: string, actionLabel: string, target: 'keys' | 'llm') => {
      hintEl.textContent = text;
      hintEl.hidden = false;
      if (banner) {
        banner.dataset.state = 'warn';
        banner.hidden = false;
      }
      if (actionBtn) {
        actionBtn.textContent = actionLabel;
        actionBtn.dataset.target = target;
        actionBtn.hidden = false;
      }
      if (fallbackBtn) fallbackBtn.hidden = false;
    };

    if (runnerEngine === 'gemini' && deps.isGeminiConfigured && !deps.isGeminiConfigured()) {
      showWarn('Gemini AI is not connected on this server yet. Switch to Instant for immediate results, or add a Claude/OpenAI key in Settings.', 'Add API key', 'keys');
      return;
    }
    if (runnerEngine === 'anthropic' && deps.isAnthropicConfigured && !deps.isAnthropicConfigured()) {
      showWarn('Anthropic Claude API key is not configured yet. Add your key in Settings or switch to Instant mode.', 'Add Claude key', 'keys');
      return;
    }
    if (runnerEngine === 'openai' && deps.isOpenAiConfigured && !deps.isOpenAiConfigured()) {
      showWarn('OpenAI API key is not configured yet. Add your key in Settings or switch to Instant mode.', 'Add OpenAI key', 'keys');
      return;
    }
    if (runnerEngine === 'custom') {
      const cfg = loadCustomLlmConfig();
      const missingLocal = cfg.mode === 'local' && !cfg.baseUrl.trim();
      const missingServer = cfg.mode === 'server' && !deps.isServerCustomLlmConfigured?.();
      if (missingLocal || missingServer) {
        showWarn(
          missingServer
            ? 'Server Custom LLM is not configured yet. Switch to Local gateway in Settings or use Instant mode.'
            : 'No custom AI endpoint saved yet. Add your gateway URL in Settings or use Instant mode.',
          'Open model settings',
          'llm'
        );
        return;
      }
    }
    hintEl.hidden = true;
    hintEl.textContent = '';
    if (banner) banner.hidden = true;
  }

  function setRunnerEngine(next: WorkspaceEngineId) {
    runnerEngine = next;
    const buttons: Array<[string, WorkspaceEngineId]> = [
      ['chain-engine-offline', 'offline'],
      ['chain-engine-gemini', 'gemini'],
      ['chain-engine-anthropic', 'anthropic'],
      ['chain-engine-openai', 'openai'],
      ['chain-engine-custom', 'custom']
    ];
    for (const [id, mode] of buttons) {
      const btn = $<HTMLButtonElement>(id);
      if (!btn) continue;
      btn.classList.toggle('is-active', next === mode);
      btn.setAttribute('aria-pressed', String(next === mode));
    }
    updateRunnerEngineReadiness();
    updateRunnerEngineHint();
    persistCurrentDraft();
  }

  function readRunnerInputValues(): Record<string, string> {
    const values: Record<string, string> = {};
    $('chain-run-vars').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-chain-var]').forEach(el => {
      values[el.dataset.chainVar!] = el.value;
    });
    return values;
  }

  function applyRunnerInputValues(values: Record<string, string>) {
    $('chain-run-vars').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-chain-var]').forEach(el => {
      const name = el.dataset.chainVar!;
      if (Object.prototype.hasOwnProperty.call(values, name)) {
        el.value = values[name];
      }
    });
  }

  function persistCurrentDraft() {
    if (!runningChain) return;
    saveChainDraftRun(runningChain.id, {
      engine: runnerEngine,
      inputValues: readRunnerInputValues(),
      outputs: runnerOutputs
    });
  }

  function updateExportButtonsState() {
    const hasAnyOutput = runnerOutputs.some(o => Boolean(o && o.trim()));
    $<HTMLButtonElement>('chain-run-copy-all-btn').disabled = !hasAnyOutput;
    $<HTMLButtonElement>('chain-run-export-md-btn').disabled = !hasAnyOutput;
  }

  function refreshRunnerContext() {
    const repo = deps.getRepoContext?.();
    const count = repo ? repo.getSelectedCount() : 0;
    const badge = $('chain-repo-badge');
    const includeWrap = $('chain-repo-include-wrap');
    const summaryEl = $('chain-repo-summary');
    if (badge) {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
    if (includeWrap) {
      includeWrap.hidden = count === 0;
    }
    if (summaryEl) {
      summaryEl.textContent = count > 0
        ? repo!.getSummary()
        : 'No code files attached (optional)';
    }
    if (runningChain) renderRunnerSteps();
  }

  function renderSavedRunsDropdown(selectedId = '') {
    if (!runningChain) return;
    const runs = loadSavedChainRuns(runningChain.id);
    const select = $<HTMLSelectElement>('chain-run-history-select');
    select.innerHTML = [
      `<option value="">Saved runs (${runs.length})…</option>`,
      ...runs.map(r => `<option value="${escapeHtml(r.id)}">${escapeHtml(r.label)} · ${escapeHtml(r.engine)}</option>`)
    ].join('');
    select.value = selectedId && runs.some(r => r.id === selectedId) ? selectedId : '';
    $('chain-run-delete-saved-btn').hidden = !select.value;
  }

  function buildChainMarkdownReport(): string {
    if (!runningChain) return '';
    const inputs = readRunnerInputValues();
    const lines: string[] = [
      `# ${runningChain.title}`,
      '',
      `- **Engine**: ${
        runnerEngine === 'custom' ? getActiveCustomLlmLabel()
        : runnerEngine === 'gemini' ? 'Gemini AI'
        : runnerEngine === 'anthropic' ? 'Claude'
        : runnerEngine === 'openai' ? 'OpenAI'
        : 'Instant'
      }`,
      `- **Exported**: ${new Date().toISOString()}`
    ];
    const inputEntries = Object.entries(inputs).filter(([, v]) => v.trim());
    if (inputEntries.length) {
      lines.push('', '## Inputs', '');
      for (const [k, v] of inputEntries) {
        lines.push(`- **${k}**: ${v}`);
      }
    }
    runningChain.steps.forEach((step, idx) => {
      const cleanTitle = step.title.replace(/^\s*\d+[.):-]\s+/, '');
      lines.push(
        '',
        `## Step ${idx + 1}: ${cleanTitle}`,
        `_Framework: \`${step.framework}\` · Output variable: \`{{${step.outputVar}}}\`_`,
        '',
        (runnerOutputs[idx] || '_Not run yet._').trim()
      );
    });
    return lines.join('\n') + '\n';
  }

  function buildStepOutputMap(upToIndex: number): { stepOutputs: Record<string, string>; prevOutput: string } {
    const stepOutputs: Record<string, string> = {};
    let prevOutput = '';
    if (!runningChain) return { stepOutputs, prevOutput };
    for (let i = 0; i < upToIndex; i++) {
      const out = runnerOutputs[i] || '';
      const key = sanitizeOutputVar(runningChain.steps[i].outputVar, i);
      stepOutputs[key] = out;
      prevOutput = out;
    }
    return { stepOutputs, prevOutput };
  }

  function renderRunnerSteps() {
    if (!runningChain) return;
    const container = $('chain-run-steps');
    container.innerHTML = '';
    const repo = deps.getRepoContext?.();
    const hasAttachedFiles = Boolean(repo && repo.getSelectedCount() > 0);
    const frameworks = loadFrameworks();

    runningChain.steps.forEach((step, idx) => {
      const output = runnerOutputs[idx] || '';
      const isRunning = idx === runningStepIndex;
      const fwLabel = getFrameworkDisplayName(step.framework, frameworks);
      const card = document.createElement('div');
      card.className = `pc-chain-runner-card${output ? ' is-done' : ''}${isRunning ? ' is-running' : ''}`;
      card.innerHTML = `
        <div class="pc-chain-step-card__head">
          <div>
            <span class="pc-chain-step-card__title">${idx + 1}. ${escapeHtml(step.title.replace(/^\s*\d+[.):-]\s+/, ''))}</span>
            <span class="pc-saved__meta"> · ${escapeHtml(fwLabel)} · saves to <code>{{${escapeHtml(step.outputVar)}}}</code></span>
            ${step.condition?.enabled ? `<span class="pc-chain-branch-tag" title="Condition: ${escapeHtml(step.condition.type)} ${escapeHtml(step.condition.value || '')}">🔀 Branch (${escapeHtml(step.condition.type)})</span>` : ''}
          </div>
          <div class="pc-btnrow">
            <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-run-step="${idx}" ${runnerBusy ? 'disabled' : ''}>${isRunning ? 'Running…' : 'Run step'}</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-copy-step="${idx}" ${output ? '' : 'disabled'}>Copy</button>
            ${hasAttachedFiles ? `<button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-copy-bundle-step="${idx}" ${output ? '' : 'disabled'}>Copy + files</button>` : ''}
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-save-step="${idx}" ${output ? '' : 'disabled'}>Save</button>
          </div>
        </div>
        <textarea class="pc-textarea pc-chain-runner-output" data-step-output="${idx}" rows="4" placeholder="Click Run step or Run all steps to generate output…">${escapeHtml(output)}</textarea>
      `;

      const ta = card.querySelector<HTMLTextAreaElement>(`[data-step-output="${idx}"]`)!;
      ta.addEventListener('input', () => {
        runnerOutputs[idx] = ta.value;
        const hasText = Boolean(ta.value.trim());
        card.classList.toggle('is-done', hasText);
        card.querySelector<HTMLButtonElement>(`[data-copy-step="${idx}"]`)!.disabled = !hasText;
        const bundleBtn = card.querySelector<HTMLButtonElement>(`[data-copy-bundle-step="${idx}"]`);
        if (bundleBtn) bundleBtn.disabled = !hasText;
        card.querySelector<HTMLButtonElement>(`[data-save-step="${idx}"]`)!.disabled = !hasText;
        updateExportButtonsState();
        persistCurrentDraft();
      });

      card.querySelector(`[data-run-step="${idx}"]`)!.addEventListener('click', () => void executeSingleStep(idx));
      card.querySelector(`[data-copy-step="${idx}"]`)!.addEventListener('click', async () => {
        if (!runnerOutputs[idx]) return;
        try {
          await navigator.clipboard.writeText(runnerOutputs[idx]);
          toast(`Copied Step ${idx + 1} output`);
        } catch {
          toast('Could not access clipboard', 'neutral');
        }
      });
      card.querySelector(`[data-copy-bundle-step="${idx}"]`)?.addEventListener('click', async () => {
        if (!runnerOutputs[idx] || !repo) return;
        try {
          const bundle = await repo.buildCodeContext(runnerOutputs[idx]);
          if (!bundle) return;
          await navigator.clipboard.writeText(bundle.text);
          toast(`Copied Step ${idx + 1} + ${repo.getSelectedCount()} files (~${bundle.tokens} tok)`);
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Could not copy bundle', 'danger');
        }
      });
      card.querySelector(`[data-save-step="${idx}"]`)!.addEventListener('click', () => {
        if (!runningChain || !runnerOutputs[idx]?.trim()) return;
        try {
          createLocalPrompt({
            title: `${runningChain.title} · ${step.title}`,
            text: runnerOutputs[idx],
            original: step.promptText,
            framework: step.framework,
            engine: runnerEngine,
            labels: [...(runningChain.labels || []), 'chain']
          });
          deps.onLibraryChanged();
          toast('Saved step output to library');
          deps.scheduleAutoSync('chain output saved');
        } catch (err) {
          toast(err instanceof Error ? err.message : 'Save failed', 'danger');
        }
      });

      container.appendChild(card);
    });
    updateExportButtonsState();
  }

  async function executeSingleStep(stepIndex: number): Promise<boolean> {
    if (!runningChain || runnerBusy) return false;
    const step = runningChain.steps[stepIndex];
    if (!step) return false;
    const errEl = $('chain-run-error');
    errEl.hidden = true;
    errEl.textContent = '';

    const initialValues = readRunnerInputValues();
    const { stepOutputs, prevOutput } = buildStepOutputMap(stepIndex);
    const frameworks = loadFrameworks();
    const settings = loadSettings();
    const targetProfile = TARGET_PROFILES.find(p => p.id === settings.preferredTarget) || null;
    const repo = deps.getRepoContext?.();
    const includeFiles = Boolean(repo && repo.getSelectedCount() > 0 && $<HTMLInputElement>('chain-repo-include')?.checked);

    // Evaluate conditional branch rule before running step
    if (step.condition?.enabled) {
      const condEval = evaluateStepCondition(step.condition, prevOutput);
      if (!condEval.matched) {
        if (condEval.action === 'use_fallback') {
          const fallback = condEval.fallbackText || '[Branch fallback: condition not met]';
          runnerOutputs[stepIndex] = fallback;
          toast(`Step ${stepIndex + 1}: condition "${step.condition.type}" not met — applied fallback`, 'neutral');
          renderRunnerSteps();
          persistCurrentDraft();
          return true;
        } else if (condEval.action === 'skip_to_step') {
          runnerOutputs[stepIndex] = `[Skipped: condition "${step.condition.type}" not met]`;
          toast(`Step ${stepIndex + 1}: skipped by branch rule`, 'neutral');
          renderRunnerSteps();
          persistCurrentDraft();
          return true;
        }
      }
    }

    if (runnerEngine !== 'offline') {
      runnerBusy = true;
      runningStepIndex = stepIndex;
      activeAbortController = new AbortController();
      $<HTMLButtonElement>('chain-run-all-btn').disabled = true;
      const cleanTitle = step.title.replace(/^\s*\d+[.):-]\s+/, '');
      setRunnerProgress(`Running step ${stepIndex + 1} of ${runningChain.steps.length}: ${cleanTitle}…`);
      renderRunnerSteps();
      try {
        const resolved = resolveChainStepPrompt(step, { initialValues, stepOutputs, prevOutput });
        const fwObj = frameworks.find(f => f.id === step.framework);
        let codeContextText = '';
        if (includeFiles && repo) {
          const bundle = await repo.buildCodeContext('');
          if (bundle) codeContextText = bundle.text.slice(0, 11500);
        }
        const aiParams = {
          draft: resolved,
          frameworkId: step.framework,
          frameworkName: fwObj?.name || step.framework,
          systemPrompt: fwObj?.systemPrompt || '',
          targetId: targetProfile?.id || '',
          intensity: settings.optimizationIntensity || 'balanced',
          outputLanguage: settings.outputLanguage || 'Auto',
          codeContext: codeContextText
        };
        const keys = loadProviderKeys();
        const res = runnerEngine === 'gemini'
          ? await requestGeminiOptimization(aiParams, activeAbortController.signal)
          : runnerEngine === 'anthropic'
            ? await requestAnthropicOptimization(aiParams, { apiKey: keys.anthropicApiKey, model: keys.anthropicModel }, activeAbortController.signal)
            : runnerEngine === 'openai'
              ? await requestOpenAiOptimization(aiParams, { apiKey: keys.openaiApiKey, model: keys.openaiModel }, activeAbortController.signal)
              : await requestCustomLlmOptimization(
                  aiParams,
                  loadCustomLlmConfig(),
                  Boolean(deps.isServerCustomLlmConfigured?.()),
                  activeAbortController.signal
                );
        runnerOutputs[stepIndex] = res.optimized;
        const tok = compareTokenCounts(resolved, res.optimized);
        recordUsageEvent({
          engine: runnerEngine,
          inputTokens: res.usage?.inputTokens ?? tok.before,
          outputTokens: res.usage?.outputTokens ?? tok.after,
          kind: 'chain_step'
        });
        deps.onUsageChanged?.();
        persistCurrentDraft();
        return true;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return false;
        }
        errEl.textContent = err instanceof Error ? err.message : 'AI step failed.';
        errEl.hidden = false;
        return false;
      } finally {
        runnerBusy = false;
        runningStepIndex = -1;
        activeAbortController = null;
        if (!runAllActive) setRunnerProgress(null);
        $<HTMLButtonElement>('chain-run-all-btn').disabled = false;
        renderRunnerSteps();
      }
    }

    const res = runOfflineChainStep(step, {
      initialValues,
      stepOutputs,
      prevOutput,
      frameworks,
      targetProfile
    });
    runnerOutputs[stepIndex] = res.optimizedPrompt;
    const tok = compareTokenCounts(step.promptText, res.optimizedPrompt);
    recordUsageEvent({
      engine: 'offline',
      inputTokens: tok.before,
      outputTokens: tok.after,
      kind: 'chain_step'
    });
    deps.onUsageChanged?.();
    renderRunnerSteps();
    persistCurrentDraft();
    return true;
  }

  function openRunner(chain: PromptChainItem) {
    runningChain = chain;
    refreshCustomLlmLabel();
    const savedDraft = loadChainDraftRun(chain.id);
    runnerOutputs = chain.steps.map((_, idx) => savedDraft?.outputs?.[idx] || '');
    $('chain-run-title').textContent = `Run · ${chain.title}`;
    $('chain-run-desc').textContent = chain.description || `${chain.steps.length} chained steps`;
    $('chain-run-error').hidden = true;

    const vars = extractChainInputVariables(chain);
    const varsEl = $('chain-run-vars');
    varsEl.innerHTML = '';
    if (vars.length) {
      vars.forEach((v, idx) => {
        const wrap = document.createElement('div');
        wrap.className = 'pc-field';
        const id = `chain-var-${v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${idx}`;
        wrap.innerHTML = `<label class="pc-field__label" for="${id}">${escapeHtml(v.name)}</label>`;
        const restoredVal = savedDraft?.inputValues?.[v.name];
        if (v.type === 'select' && v.options.length) {
          const sel = document.createElement('select');
          sel.id = id;
          sel.className = 'pc-input';
          sel.dataset.chainVar = v.name;
          sel.innerHTML = v.options.map((opt: string) => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join('');
          sel.value = restoredVal ?? v.defaultValue ?? v.options[0];
          sel.addEventListener('change', persistCurrentDraft);
          wrap.appendChild(sel);
        } else {
          const inp = document.createElement('input');
          inp.id = id;
          inp.type = v.type === 'number' ? 'number' : v.type === 'date' ? 'date' : 'text';
          inp.className = 'pc-input';
          inp.dataset.chainVar = v.name;
          inp.value = restoredVal ?? v.defaultValue ?? '';
          inp.placeholder = `Value for {{${v.name}}}`;
          inp.addEventListener('input', persistCurrentDraft);
          wrap.appendChild(inp);
        }
        varsEl.appendChild(wrap);
      });
    }

    setRunnerEngine(savedDraft?.engine || 'offline');
    renderSavedRunsDropdown();
    refreshRunnerContext();
    $('chain-run-modal-backdrop').hidden = false;
  }

  function closeRunner() {
    runAllActive = false;
    activeAbortController?.abort();
    activeAbortController = null;
    runningStepIndex = -1;
    setRunnerProgress(null);
    runningChain = null;
    $('chain-run-modal-backdrop').hidden = true;
  }

  // Bind events
  $('chains-search').addEventListener('input', render);
  $('new-chain-btn').addEventListener('click', () => openEditor(null));
  $('chain-modal-close').addEventListener('click', closeEditor);
  $('chain-modal-cancel').addEventListener('click', closeEditor);
  $('chain-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('chain-modal-backdrop')) closeEditor();
  });

  $('chain-add-step-btn').addEventListener('click', () => {
    editorSteps = readEditorStepsFromDom();
    if (editorSteps.length >= CHAIN_LIMITS.STEPS_MAX) {
      toast(`Up to ${CHAIN_LIMITS.STEPS_MAX} steps per chain`, 'neutral');
      return;
    }
    const nextIdx = editorSteps.length + 1;
    editorSteps.push({
      id: `step_${nextIdx}_${Math.random().toString(36).slice(2, 5)}`,
      title: `Step ${nextIdx}`,
      framework: 'smart-expand',
      outputVar: `step${nextIdx}_output`,
      promptText: 'Continue from the previous output:\n\n{{prev_output}}'
    });
    renderEditorSteps();
  });

  $('chain-form').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = $('chain-form-error');
    errEl.hidden = true;

    const editId = $<HTMLInputElement>('chain-edit-id').value;
    const title = $<HTMLInputElement>('chain-title-input').value;
    const labels = $<HTMLInputElement>('chain-labels-input').value;
    const description = $<HTMLInputElement>('chain-desc-input').value;
    const steps = readEditorStepsFromDom();

    try {
      if (editId) updateLocalChain(editId, { title, description, labels, steps });
      else createLocalChain({ title, description, labels, steps });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closeEditor();
    render();
    toast(editId ? 'Prompt chain updated' : 'Prompt chain created');
    deps.scheduleAutoSync(editId ? 'chain edit' : 'new chain');
  });

  $('chain-run-close').addEventListener('click', closeRunner);
  $('chain-run-cancel').addEventListener('click', closeRunner);
  $('chain-run-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('chain-run-modal-backdrop')) closeRunner();
  });
  $('chain-engine-offline').addEventListener('click', () => setRunnerEngine('offline'));
  $('chain-engine-gemini').addEventListener('click', () => setRunnerEngine('gemini'));
  $('chain-engine-anthropic').addEventListener('click', () => setRunnerEngine('anthropic'));
  $('chain-engine-openai').addEventListener('click', () => setRunnerEngine('openai'));
  $('chain-engine-custom').addEventListener('click', () => setRunnerEngine('custom'));
  $('chain-engine-action-btn')?.addEventListener('click', () => {
    const target = $('chain-engine-action-btn')?.dataset.target;
    closeRunner();
    if (target === 'keys') deps.onOpenApiKeysSettings?.();
    else deps.onOpenLlmSettings?.();
  });
  $('chain-engine-fallback-btn')?.addEventListener('click', () => {
    setRunnerEngine('offline');
    toast('Switched chain runner to Instant mode', 'neutral');
  });

  $('chain-repo-btn').addEventListener('click', () => {
    deps.getRepoContext?.().open();
  });

  $('chain-run-save-btn').addEventListener('click', () => {
    if (!runningChain) return;
    try {
      const snap = saveChainRunSnapshot({
        chainId: runningChain.id,
        chainTitle: runningChain.title,
        engine: runnerEngine,
        inputValues: readRunnerInputValues(),
        outputs: runnerOutputs
      });
      renderSavedRunsDropdown(snap.id);
      toast('Saved chain run snapshot');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not save run', 'danger');
    }
  });

  $('chain-run-history-select').addEventListener('change', () => {
    if (!runningChain) return;
    const id = $<HTMLSelectElement>('chain-run-history-select').value;
    $('chain-run-delete-saved-btn').hidden = !id;
    if (!id) return;
    const found = loadSavedChainRuns(runningChain.id).find(r => r.id === id);
    if (!found) return;
    runnerOutputs = runningChain.steps.map((_, idx) => found.outputs[idx] || '');
    applyRunnerInputValues(found.inputValues || {});
    setRunnerEngine(found.engine || 'offline');
    renderRunnerSteps();
    toast(`Loaded saved run (${found.label})`, 'neutral');
  });

  $('chain-run-delete-saved-btn').addEventListener('click', () => {
    if (!runningChain) return;
    const id = $<HTMLSelectElement>('chain-run-history-select').value;
    if (!id) return;
    const deletedRun = loadSavedChainRuns(runningChain.id).find(r => r.id === id);
    if (!deletedRun) return;
    deleteSavedChainRun(id);
    renderSavedRunsDropdown();
    toast('Deleted saved run', 'neutral', {
      actionLabel: 'Undo',
      onAction: () => {
        restoreSavedChainRun(deletedRun);
        renderSavedRunsDropdown(deletedRun.id);
        toast('Restored saved run');
      }
    });
  });

  $('chain-run-reset-btn').addEventListener('click', () => {
    if (!runningChain) return;
    const prevOutputs = [...runnerOutputs];
    const prevInputs = readRunnerInputValues();
    const prevEngine = runnerEngine;
    const chainId = runningChain.id;
    clearChainDraftRun(chainId);
    runnerOutputs = runningChain.steps.map(() => '');
    $('chain-run-error').hidden = true;
    renderSavedRunsDropdown();
    renderRunnerSteps();
    const hadAny = prevOutputs.some(o => Boolean(o && o.trim()));
    if (hadAny) {
      toast('Chain run reset', 'neutral', {
        actionLabel: 'Undo',
        onAction: () => {
          if (!runningChain || runningChain.id !== chainId) return;
          runnerOutputs = [...prevOutputs];
          applyRunnerInputValues(prevInputs);
          setRunnerEngine(prevEngine);
          renderRunnerSteps();
          persistCurrentDraft();
          toast('Restored previous chain outputs');
        }
      });
    } else {
      toast('Chain run reset', 'neutral');
    }
  });

  $('chain-run-stop-btn').addEventListener('click', () => {
    if (!runnerBusy && !runAllActive) return;
    runAllActive = false;
    activeAbortController?.abort();
    setRunnerProgress(null);
    toast('Stopped chain run — completed steps kept', 'neutral');
  });

  $('chain-run-copy-all-btn').addEventListener('click', async () => {
    const md = buildChainMarkdownReport();
    if (!md) return;
    try {
      await navigator.clipboard.writeText(md);
      toast('Copied full chain run as Markdown');
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  $('chain-run-export-md-btn').addEventListener('click', () => {
    if (!runningChain) return;
    const md = buildChainMarkdownReport();
    if (!md) return;
    const slug = runningChain.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'prompt-chain';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-run-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported chain run as Markdown');
  });

  $('chain-run-all-btn').addEventListener('click', async () => {
    if (!runningChain || runnerBusy) return;
    runAllActive = true;
    const total = runningChain.steps.length;
    try {
      for (let i = 0; i < total; i++) {
        if (!runAllActive || !runningChain) return;
        const ok = await executeSingleStep(i);
        if (!ok) return;
      }
      toast(`Completed all ${total} chain steps`);
    } finally {
      runAllActive = false;
      setRunnerProgress(null);
    }
  });

  return {
    render,
    openEditor,
    openEditorFromPrompt,
    closeEditor,
    openRunner,
    closeRunner,
    refreshRunnerContext,
    refreshCustomLlmLabel
  };
}
