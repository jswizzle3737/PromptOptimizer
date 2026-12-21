/**
 * Quick Optimizer tab controller:
 * - Above-the-fold draft + everyday starters + collapsible Tune options
 * - Instant deterministic mode (default) + Gemini AI + FreeLLMAPI / Custom LLM with clear readiness banners
 * - Encouraging draft strength feedback, clickable coaching tips, and quiet inline change summaries
 * - Honest Compare 3 (AI-aware when active), Preview/Edit/Diff, primary Copy + AI Launchpad, and one-click refinements with Undo
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import {
  generateOfflineOptimization,
  chooseFramework,
  recommendFramework
} from '../shared/frameworks.js';
import {
  scorePrompt,
  contractTraitIds,
  rankVariants,
  suggestImprovements,
  summarizeChanges,
  computeLineDiff,
  evaluateRubric,
  stripFluff
} from '../shared/scorer.js';
import { getOfflineClarifyQuestions, withAnswers } from '../shared/clarify.js';
import { compareTokenCounts } from '../shared/estimate.js';
import { detectSecrets } from '../shared/secrets.js';
import { MODES } from '../shared/modes.js';
import { TARGET_PROFILES } from '../shared/target-profiles.js';
import {
  loadSettings,
  saveLocalSettings,
  loadFrameworks,
  createLocalPrompt,
  appendLocalHistory,
  loadCustomLlmConfig,
  loadProviderKeys,
  recordUsageEvent,
  type WorkspaceEngineId
} from './local-store';
import {
  $,
  toast,
  bindTablistKeyboard,
  fetchApiHealth,
  requestGeminiOptimization,
  requestAnthropicOptimization,
  requestOpenAiOptimization,
  requestCustomLlmOptimization
} from './ui-helpers';
import {
  EVERYDAY_STARTERS,
  TARGET_LAUNCH_OPTIONS,
  getFrameworkDisplayName,
  formatDraftStrength,
  getTipActionLabel,
  applyTipToDraft,
  applyQuickRefinement,
  buildRefinementInstruction,
  type QuickRefinementKind
} from './prompt-ux';
import { initRepoContextUI, type RepoContextController } from './repo-context-ui';

export type OptimizerEngineMode = WorkspaceEngineId;

export interface OptimizerViewDeps {
  onLibraryChanged: () => void;
  onHistoryChanged: () => void;
  onUsageChanged?: () => void;
  onSettingsDirty: () => void;
  onSendToChain?: (promptText: string, frameworkId: string) => void;
  onRepoContextChanged?: () => void;
  onOpenLlmSettings?: () => void;
  onOpenApiKeysSettings?: () => void;
  scheduleAutoSync: (reason: string) => void;
}

export interface OptimizerViewController {
  renderSelectors: () => void;
  updateLiveDraftFeedback: () => void;
  refreshCustomLlmLabel: () => void;
  loadDraft: (draft: string, result?: { optimized: string; framework: string; engine?: string }) => void;
  setTargetProfile: (profileId: string) => void;
  setFramework: (frameworkId: string) => void;
  openRepoModal: () => void;
  closeRepoModal: () => void;
  getRepoContext: () => RepoContextController;
  isGeminiConfigured: () => boolean;
  isAnthropicConfigured: () => boolean;
  isOpenAiConfigured: () => boolean;
  isServerCustomLlmConfigured: () => boolean;
  getServerCustomLlmName: () => string;
}

export function initOptimizerView(deps: OptimizerViewDeps): OptimizerViewController {
  let lastOptimized: {
    original: string;
    optimized: string;
    framework: string;
    engine: OptimizerEngineMode;
    providerLabel?: string;
    targetName?: string;
  } | null = null;
  let currentVariants: Array<{
    label: string;
    framework: string;
    text: string;
    score: number | null;
    engine: OptimizerEngineMode;
    providerLabel?: string;
    targetName?: string;
  }> = [];
  let activeVariantIndex = 0;
  let outputViewMode: 'preview' | 'edit' | 'diff' = 'preview';
  let editedManually = false;
  let currentClarifyQuestions: string[] = [];
  let engineMode: OptimizerEngineMode = 'offline';
  let geminiConfigured = false;
  let serverAnthropicConfigured = false;
  let serverOpenAiConfigured = false;
  let serverCustomLlmConfigured = false;
  let serverCustomLlmName = 'Custom LLM';
  let apiAuthRequired = false;
  let optimizeBusy = false;

  const getSelectedTargetProfile = () => {
    const id = $<HTMLSelectElement>('opt-target')?.value || '';
    return TARGET_PROFILES.find(p => p.id === id) || null;
  };

  function getActiveCustomLlmLabel(): string {
    const cfg = loadCustomLlmConfig();
    if (cfg.mode === 'server') {
      return serverCustomLlmConfigured ? serverCustomLlmName : 'Custom LLM';
    }
    return cfg.name || 'FreeLLMAPI';
  }

  function hasAnthropicReady(): boolean {
    return Boolean(loadProviderKeys().anthropicApiKey || serverAnthropicConfigured);
  }

  function hasOpenAiReady(): boolean {
    return Boolean(loadProviderKeys().openaiApiKey || serverOpenAiConfigured);
  }

  function isSelectedAiEngineReady(mode: OptimizerEngineMode): boolean {
    if (mode === 'gemini') return geminiConfigured;
    if (mode === 'anthropic') return hasAnthropicReady();
    if (mode === 'openai') return hasOpenAiReady();
    if (mode === 'custom') {
      const cfg = loadCustomLlmConfig();
      if (cfg.mode === 'server') return serverCustomLlmConfigured;
      return Boolean(cfg.baseUrl && cfg.baseUrl.trim());
    }
    return true;
  }

  function refreshEngineReadinessBadges() {
    const gemBtn = $<HTMLButtonElement>('opt-engine-gemini');
    const anthBtn = $<HTMLButtonElement>('opt-engine-anthropic');
    const oaiBtn = $<HTMLButtonElement>('opt-engine-openai');
    const custBtn = $<HTMLButtonElement>('opt-engine-custom');
    if (gemBtn) {
      gemBtn.classList.toggle('is-unconfigured', !geminiConfigured);
      gemBtn.title = geminiConfigured
        ? 'Live AI rewrite powered by Gemini'
        : 'Needs a Gemini API key on the server (click for details)';
    }
    if (anthBtn) {
      const ready = hasAnthropicReady();
      anthBtn.classList.toggle('is-unconfigured', !ready);
      anthBtn.title = ready
        ? `Live AI rewrite powered by Claude (${loadProviderKeys().anthropicModel})`
        : 'Add your Anthropic Claude API key in Settings';
    }
    if (oaiBtn) {
      const ready = hasOpenAiReady();
      oaiBtn.classList.toggle('is-unconfigured', !ready);
      oaiBtn.title = ready
        ? `Live AI rewrite powered by OpenAI (${loadProviderKeys().openaiModel})`
        : 'Add your OpenAI API key in Settings';
    }
    if (custBtn) {
      const customReady = isSelectedAiEngineReady('custom');
      custBtn.classList.toggle('is-unconfigured', !customReady);
      custBtn.textContent = getActiveCustomLlmLabel();
    }
  }

  function refreshCustomLlmLabel() {
    refreshEngineReadinessBadges();
    if (engineMode !== 'offline') setEngineMode(engineMode);
  }

  const repoContext: RepoContextController = initRepoContextUI({
    getPromptText: () => lastOptimized?.optimized || $<HTMLTextAreaElement>('opt-draft').value.trim(),
    onInsertPreset: text => {
      $<HTMLTextAreaElement>('opt-draft').value = text;
      updateLiveDraftFeedback();
    },
    onChange: () => {
      updateRepoIndicator();
      deps.onRepoContextChanged?.();
    }
  });

  function updateRepoIndicator() {
    const count = repoContext.getSelectedCount();
    const badge = $('opt-repo-badge');
    const bar = $('opt-repo-bar');
    if (badge) {
      badge.textContent = String(count);
      badge.hidden = count === 0;
    }
    bar.hidden = count === 0;
    if (count > 0) {
      $('opt-repo-summary').textContent = repoContext.getSummary();
    }
  }

  function setEngineMode(next: OptimizerEngineMode) {
    engineMode = next;
    const buttons: Array<[string, OptimizerEngineMode]> = [
      ['opt-engine-offline', 'offline'],
      ['opt-engine-gemini', 'gemini'],
      ['opt-engine-anthropic', 'anthropic'],
      ['opt-engine-openai', 'openai'],
      ['opt-engine-custom', 'custom']
    ];
    for (const [id, mode] of buttons) {
      const btn = $<HTMLButtonElement>(id);
      if (!btn) continue;
      btn.classList.toggle('is-active', next === mode);
      btn.setAttribute('aria-pressed', String(next === mode));
    }

    const banner = $('opt-engine-banner');
    const hintEl = $('opt-engine-hint');
    const actionBtn = $<HTMLButtonElement>('opt-engine-action-btn');
    const fallbackBtn = $<HTMLButtonElement>('opt-engine-fallback-btn');

    actionBtn.hidden = true;
    fallbackBtn.hidden = true;
    delete banner.dataset.state;
    delete actionBtn.dataset.target;

    if (next === 'gemini') {
      if (geminiConfigured) {
        if (apiAuthRequired) {
          banner.dataset.state = 'warn';
          hintEl.textContent = 'Gemini AI is available after signing in (server requires authentication). Use Instant mode right now or sign in from Account.';
          fallbackBtn.hidden = false;
          banner.hidden = false;
        } else {
          banner.hidden = true;
        }
      } else {
        banner.dataset.state = 'warn';
        hintEl.textContent = 'Gemini AI is not connected on this server yet. Use Instant mode right now, or add a Claude or OpenAI API key in Settings.';
        actionBtn.textContent = 'Add API key';
        actionBtn.dataset.target = 'keys';
        actionBtn.hidden = false;
        fallbackBtn.hidden = false;
        banner.hidden = false;
      }
    } else if (next === 'anthropic') {
      const keys = loadProviderKeys();
      if (hasAnthropicReady()) {
        if (!keys.anthropicApiKey && apiAuthRequired) {
          banner.dataset.state = 'warn';
          hintEl.textContent = `Server Claude (${keys.anthropicModel}) requires signing in, or add your own browser API key in Settings.`;
          actionBtn.textContent = 'Add API key';
          actionBtn.dataset.target = 'keys';
          actionBtn.hidden = false;
          fallbackBtn.hidden = false;
        } else {
          hintEl.textContent = `Using Anthropic Claude (${keys.anthropicModel})${keys.anthropicApiKey ? ' with your browser key' : ' via server key'}.`;
          actionBtn.textContent = 'Claude settings';
          actionBtn.dataset.target = 'keys';
          actionBtn.hidden = false;
        }
        banner.hidden = false;
      } else {
        banner.dataset.state = 'warn';
        hintEl.textContent = 'Add your Anthropic Claude API key in Settings to run live Claude optimizations, or use Instant mode right now.';
        actionBtn.textContent = 'Add Claude API key';
        actionBtn.dataset.target = 'keys';
        actionBtn.hidden = false;
        fallbackBtn.hidden = false;
        banner.hidden = false;
      }
    } else if (next === 'openai') {
      const keys = loadProviderKeys();
      if (hasOpenAiReady()) {
        if (!keys.openaiApiKey && apiAuthRequired) {
          banner.dataset.state = 'warn';
          hintEl.textContent = `Server OpenAI (${keys.openaiModel}) requires signing in, or add your own browser API key in Settings.`;
          actionBtn.textContent = 'Add API key';
          actionBtn.dataset.target = 'keys';
          actionBtn.hidden = false;
          fallbackBtn.hidden = false;
        } else {
          hintEl.textContent = `Using OpenAI (${keys.openaiModel})${keys.openaiApiKey ? ' with your browser key' : ' via server key'}.`;
          actionBtn.textContent = 'OpenAI settings';
          actionBtn.dataset.target = 'keys';
          actionBtn.hidden = false;
        }
        banner.hidden = false;
      } else {
        banner.dataset.state = 'warn';
        hintEl.textContent = 'Add your OpenAI API key in Settings to run live OpenAI optimizations, or use Instant mode right now.';
        actionBtn.textContent = 'Add OpenAI API key';
        actionBtn.dataset.target = 'keys';
        actionBtn.hidden = false;
        fallbackBtn.hidden = false;
        banner.hidden = false;
      }
    } else if (next === 'custom') {
      const cfg = loadCustomLlmConfig();
      if (cfg.mode === 'server' && !serverCustomLlmConfigured) {
        banner.dataset.state = 'warn';
        hintEl.textContent = 'No server model is connected yet. Switch to a local gateway (like FreeLLMAPI or Ollama) in Settings, or use Instant mode.';
        actionBtn.textContent = 'Open AI model settings';
        actionBtn.dataset.target = 'llm';
        actionBtn.hidden = false;
        fallbackBtn.hidden = false;
        banner.hidden = false;
      } else {
        hintEl.textContent = cfg.mode === 'server'
          ? `Using ${serverCustomLlmName} via server endpoint.`
          : `Using ${cfg.name} (${cfg.model}) locally. Make sure it is running on your device.`;
        actionBtn.textContent = 'Model settings';
        actionBtn.dataset.target = 'llm';
        actionBtn.hidden = false;
        banner.hidden = false;
      }
    } else {
      banner.hidden = true;
    }
  }

  function renderEverydayStarters() {
    const container = $('opt-starters-list');
    if (!container) return;
    container.innerHTML = '';
    for (const starter of EVERYDAY_STARTERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-starter-btn';
      btn.textContent = starter.label;
      btn.addEventListener('click', () => {
        const draftEl = $<HTMLTextAreaElement>('opt-draft');
        draftEl.value = starter.prompt;
        updateLiveDraftFeedback();
        void runOptimize(starter.prompt);
      });
      container.appendChild(btn);
    }
  }

  function renderLaunchMenu() {
    const list = $('opt-launch-list');
    if (!list) return;
    list.innerHTML = '';
    for (const opt of TARGET_LAUNCH_OPTIONS) {
      const link = document.createElement('a');
      link.className = 'pc-launch-item';
      link.href = opt.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.setAttribute('role', 'menuitem');
      link.innerHTML = `<span>Copy &amp; open ${escapeHtml(opt.label)}</span>${icon('external', { size: 12 })}`;
      link.addEventListener('click', () => {
        const menu = $<HTMLDetailsElement>('opt-launch-menu');
        if (menu) menu.open = false;
        if (!lastOptimized?.optimized) return;
        void navigator.clipboard.writeText(lastOptimized.optimized)
          .then(() => toast(`Copied prompt · opening ${opt.label}`))
          .catch(() => toast(`Opening ${opt.label} — copy from the output box if needed`, 'neutral'));
      });
      list.appendChild(link);
    }
  }

  function renderSelectors() {
    const frameworks = loadFrameworks();
    const fwSelect = $<HTMLSelectElement>('opt-framework');
    const prevFw = fwSelect.value;
    fwSelect.innerHTML = [
      '<option value="auto">Auto (smart)</option>',
      ...frameworks.map(fw => `<option value="${escapeHtml(fw.id)}">${escapeHtml(getFrameworkDisplayName(fw.id, frameworks))}</option>`)
    ].join('');
    if (prevFw === 'auto' || frameworks.some(f => f.id === prevFw)) fwSelect.value = prevFw || 'auto';
    else fwSelect.value = 'auto';

    const modeSelect = $<HTMLSelectElement>('opt-mode');
    if (!modeSelect.options.length) {
      modeSelect.innerHTML = MODES.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.id === 'auto' ? 'Auto' : m.name)}</option>`).join('');
    }

    const targetSelect = $<HTMLSelectElement>('opt-target');
    if (!targetSelect.options.length) {
      targetSelect.innerHTML = [
        '<option value="">Any AI</option>',
        ...TARGET_PROFILES.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
      ].join('');
    }
    const savedTarget = String(loadSettings().preferredTarget || '');
    targetSelect.value = savedTarget && TARGET_PROFILES.some(p => p.id === savedTarget) ? savedTarget : '';
    refreshCustomLlmLabel();
  }

  function updateLiveDraftFeedback() {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const scoreEl = $('opt-draft-score');
    const tipsEl = $('opt-draft-tips');
    const warnEl = $('opt-secret-warning');
    const applyModeBtn = $<HTMLButtonElement>('opt-apply-mode-btn');
    const startersWrap = $('opt-starters');

    if (startersWrap) {
      startersWrap.hidden = Boolean(draft);
    }

    if (!draft) {
      scoreEl.textContent = 'Ctrl/⌘ + Enter to optimize';
      tipsEl.innerHTML = '';
      warnEl.hidden = true;
      applyModeBtn.hidden = true;
      return;
    }

    const frameworks = loadFrameworks();
    const rec = recommendFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand');
    const resolvedId = selectedFw === 'auto' ? rec.frameworkId : selectedFw;
    const resolvedName = getFrameworkDisplayName(resolvedId, frameworks);
    const scored = scorePrompt(draft, { traitIds: contractTraitIds(resolvedId) });
    const strength = formatDraftStrength(scored.score, resolvedName, selectedFw === 'auto');

    scoreEl.textContent = strength.summaryText;

    const currentMode = $<HTMLSelectElement>('opt-mode').value;
    const recModeObj = MODES.find(m => m.id === rec.modeId);
    if (recModeObj && rec.modeId !== currentMode) {
      applyModeBtn.textContent = `Switch task to ${recModeObj.name}`;
      applyModeBtn.dataset.modeId = rec.modeId;
      applyModeBtn.hidden = false;
    } else {
      applyModeBtn.hidden = true;
    }

    // Interactive coaching tip buttons that actually insert helpful cues into the draft
    const tips = suggestImprovements(draft, { frameworkId: resolvedId });
    tipsEl.innerHTML = '';
    for (const t of tips.slice(0, 3)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-tip-btn';
      btn.title = `${t.tip} Click to add a starter line to your draft.`;
      btn.textContent = getTipActionLabel(t.id, t.label);
      btn.addEventListener('click', () => {
        const draftEl = $<HTMLTextAreaElement>('opt-draft');
        const { nextDraft, inserted } = applyTipToDraft(draftEl.value, t.id);
        if (!inserted) {
          toast('That cue is already in your draft', 'neutral');
          return;
        }
        draftEl.value = nextDraft;
        draftEl.focus();
        updateLiveDraftFeedback();
        toast(`Added ${t.label.toLowerCase()} to your draft`, 'neutral');
      });
      tipsEl.appendChild(btn);
    }

    const secrets = detectSecrets(draft);
    if (secrets.length) {
      warnEl.textContent = `Privacy check: looks like ${secrets.join(', ')} is in your draft. Remove sensitive details before sharing.`;
      warnEl.hidden = false;
    } else {
      warnEl.hidden = true;
    }
  }

  function updateRubricScore(text: string) {
    const card = $('opt-rubric-card');
    if (!card) return;
    if (!text || !text.trim()) {
      card.hidden = true;
      return;
    }
    const res = evaluateRubric(text);
    card.hidden = false;

    const badge = $('opt-rubric-badge');
    badge.textContent = `${res.overallScore}/100 · ${res.grade}`;
    badge.dataset.grade = res.grade;

    $('opt-rubric-clarity-val').textContent = `${res.clarity.score}% (${res.clarity.grade})`;
    $('opt-rubric-clarity-bar').style.width = `${res.clarity.score}%`;

    $('opt-rubric-constraints-val').textContent = `${res.constraints.score}% (${res.constraints.grade})`;
    $('opt-rubric-constraints-bar').style.width = `${res.constraints.score}%`;

    $('opt-rubric-efficiency-val').textContent = `${res.efficiency.score}% (${res.efficiency.grade})`;
    $('opt-rubric-efficiency-bar').style.width = `${res.efficiency.score}%`;

    const stripBtn = $<HTMLButtonElement>('opt-rubric-strip-fluff');
    if (res.efficiency.fluffFound.length > 0) {
      stripBtn.hidden = false;
      stripBtn.title = `Remove detected filler: ${res.efficiency.fluffFound.join(', ')}`;
    } else {
      stripBtn.hidden = true;
    }

    const tipsContainer = $('opt-rubric-tips');
    tipsContainer.innerHTML = '';
    const topRecs = res.recommendations.slice(0, 2);
    if (!topRecs.length) {
      const tipRow = document.createElement('div');
      tipRow.className = 'po-rubric-tip-row';
      tipRow.textContent = '✨ Excellent prompt quality across clarity, constraints, and efficiency.';
      tipsContainer.appendChild(tipRow);
    } else {
      for (const rec of topRecs) {
        const row = document.createElement('div');
        row.className = 'po-rubric-tip-row';
        const label = document.createElement('span');
        label.innerHTML = `<strong>${escapeHtml(rec.title)}:</strong> ${escapeHtml(rec.tip)}`;
        row.appendChild(label);

        if (rec.cueToInsert) {
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'pc-link-btn';
          addBtn.textContent = '+ Add cue';
          addBtn.addEventListener('click', () => {
            if (!lastOptimized) return;
            const updated = (lastOptimized.optimized + rec.cueToInsert).trim();
            lastOptimized.optimized = updated;
            $<HTMLTextAreaElement>('opt-output-edit').value = updated;
            setOutputViewMode(outputViewMode);
            updateOutputMetaAndChanges();
            toast(`Added ${rec.title} guideline`, 'neutral');
          });
          row.appendChild(addBtn);
        }
        tipsContainer.appendChild(row);
      }
    }
  }

  function updateOutputMetaAndChanges() {
    if (!lastOptimized) {
      $('opt-result-meta').textContent = '';
      $('opt-changes').hidden = true;
      const card = $('opt-rubric-card');
      if (card) card.hidden = true;
      return;
    }
    const frameworks = loadFrameworks();
    const { original, optimized, framework, engine, providerLabel, targetName } = lastOptimized;
    const fwName = getFrameworkDisplayName(framework, frameworks);
    const tok = compareTokenCounts(original, optimized);
    const engineLabel = providerLabel || (
      engine === 'gemini' ? 'Gemini AI'
      : engine === 'anthropic' ? 'Claude'
      : engine === 'openai' ? 'OpenAI'
      : engine === 'custom' ? getActiveCustomLlmLabel()
      : 'Instant'
    );
    const parts = [engineLabel, fwName];
    if (targetName) parts.push(`for ${targetName}`);
    parts.push(`~${tok.after} tokens`);
    $('opt-result-meta').textContent = parts.join(' · ');

    updateRubricScore(optimized);

    const changes = summarizeChanges(original, optimized, { frameworkId: framework });
    const changesEl = $('opt-changes');
    changesEl.innerHTML = '';
    changesEl.hidden = !changes.length;
    changes.forEach((c, idx) => {
      if (idx > 0) {
        const sep = document.createElement('span');
        sep.className = 'pc-intent-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '·';
        changesEl.appendChild(sep);
      }
      const span = document.createElement('span');
      span.className = 'pc-change-text';
      span.dataset.kind = c.kind;
      span.title = c.detail;
      span.textContent = c.label;
      changesEl.appendChild(span);
    });
  }

  function setOutputViewMode(nextMode: 'preview' | 'edit' | 'diff') {
    outputViewMode = nextMode;
    const hasOutput = Boolean(lastOptimized);
    const previewBtn = $<HTMLButtonElement>('opt-view-preview');
    const editBtn = $<HTMLButtonElement>('opt-view-edit');
    const diffBtn = $<HTMLButtonElement>('opt-view-diff');

    previewBtn.classList.toggle('is-active', nextMode === 'preview');
    previewBtn.setAttribute('aria-pressed', String(nextMode === 'preview'));
    editBtn.classList.toggle('is-active', nextMode === 'edit');
    editBtn.setAttribute('aria-pressed', String(nextMode === 'edit'));
    diffBtn.classList.toggle('is-active', nextMode === 'diff');
    diffBtn.setAttribute('aria-pressed', String(nextMode === 'diff'));
    editBtn.disabled = !hasOutput;
    diffBtn.disabled = !hasOutput;

    const outEl = $('opt-output');
    const editEl = $<HTMLTextAreaElement>('opt-output-edit');
    const diffEl = $('opt-diff-view');

    outEl.hidden = nextMode !== 'preview';
    outEl.classList.toggle('is-empty', !hasOutput);
    editEl.hidden = !hasOutput || nextMode !== 'edit';
    diffEl.hidden = !hasOutput || nextMode !== 'diff';

    if (hasOutput && lastOptimized) {
      outEl.textContent = lastOptimized.optimized;
      if (nextMode === 'edit' && editEl.value !== lastOptimized.optimized) {
        editEl.value = lastOptimized.optimized;
      }
      if (nextMode === 'diff') {
        const lines = computeLineDiff(lastOptimized.original, lastOptimized.optimized);
        diffEl.innerHTML = lines
          .map(l => {
            const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
            return `<div class="pc-diff-line" data-type="${l.type}">${escapeHtml(prefix + l.text)}</div>`;
          })
          .join('');
      }
    }
  }

  function setOutputActionsEnabled(enabled: boolean) {
    $<HTMLButtonElement>('opt-copy-btn').disabled = !enabled;
    $<HTMLButtonElement>('opt-save-btn').disabled = !enabled;
    $<HTMLButtonElement>('opt-iterate-btn').disabled = !enabled;
    $<HTMLButtonElement>('opt-to-chain-btn').disabled = !enabled;
    $<HTMLButtonElement>('opt-clear-btn').disabled = !enabled;
    const launchTrigger = $('opt-launch-trigger');
    if (launchTrigger) {
      launchTrigger.setAttribute('aria-disabled', String(!enabled));
      launchTrigger.tabIndex = enabled ? 0 : -1;
    }
    const launchMenu = $<HTMLDetailsElement>('opt-launch-menu');
    if (launchMenu && !enabled) launchMenu.open = false;
    const refineBar = $('opt-refine-bar');
    if (refineBar) refineBar.hidden = !enabled;
  }

  function renderOptimizationResult(
    draft: string,
    output: string,
    frameworkId: string,
    engine: OptimizerEngineMode = 'offline',
    targetName?: string,
    providerLabel?: string,
    opts: { keepEditedFlag?: boolean } = {}
  ) {
    lastOptimized = { original: draft, optimized: output, framework: frameworkId, engine, providerLabel, targetName };
    if (!opts.keepEditedFlag) editedManually = false;
    $<HTMLTextAreaElement>('opt-output-edit').value = output;
    setOutputActionsEnabled(true);
    updateOutputMetaAndChanges();
    setOutputViewMode(outputViewMode);
  }

  function clearOptimizerOutput(allowUndo = false) {
    const prev = lastOptimized ? { ...lastOptimized } : null;
    const prevVariants = currentVariants.map(v => ({ ...v }));
    const prevVariantIdx = activeVariantIndex;
    const prevEdited = editedManually;
    lastOptimized = null;
    editedManually = false;
    currentVariants = [];
    $('opt-variants-box').hidden = true;
    $('opt-output').textContent = 'Your optimized prompt will appear here. Paste a rough request on the left or pick an example to begin.';
    $<HTMLTextAreaElement>('opt-output-edit').value = '';
    setOutputActionsEnabled(false);
    updateOutputMetaAndChanges();
    setOutputViewMode('preview');
    if (allowUndo && prev) {
      toast('Output cleared', 'neutral', {
        actionLabel: 'Undo',
        onAction: () => {
          currentVariants = prevVariants;
          activeVariantIndex = prevVariantIdx;
          if (currentVariants.length > 1) renderVariantTabs(prev.original);
          renderOptimizationResult(
            prev.original,
            prev.optimized,
            prev.framework,
            prev.engine,
            prev.targetName,
            prev.providerLabel,
            { keepEditedFlag: true }
          );
          editedManually = prevEdited;
          toast('Restored output', 'neutral');
        }
      });
    }
  }

  // Live instant re-optimization when tuning options change while an Instant output is already visible
  function refreshInstantIfActive() {
    if (!lastOptimized || engineMode !== 'offline' || optimizeBusy) return;
    if (editedManually) {
      toast('Manual edits kept — click Optimize to regenerate with new options', 'neutral');
      return;
    }
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) return;
    const frameworks = loadFrameworks();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const frameworkId = selectedFw === 'auto'
      ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
      : selectedFw;
    const modeId = $<HTMLSelectElement>('opt-mode').value;
    const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
    const targetProfile = getSelectedTargetProfile();
    const output = generateOfflineOptimization(draft, frameworkId, frameworks, {
      modeId,
      deepen,
      targetNote: targetProfile?.offlineNote
    });
    currentVariants = [];
    $('opt-variants-box').hidden = true;
    renderOptimizationResult(draft, output, frameworkId, 'offline', targetProfile?.name);
  }

  function renderVariantTabs(draft: string) {
    const box = $('opt-variants-box');
    if (currentVariants.length <= 1) {
      box.innerHTML = '';
      box.hidden = true;
      return;
    }
    box.hidden = false;
    const existing = Array.from(box.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const sameSet =
      existing.length === currentVariants.length
      && box.dataset.draftKey === draft
      && existing.every((btn, i) => btn.textContent === currentVariants[i].label);

    if (sameSet) {
      existing.forEach((btn, idx) => {
        const isSelected = idx === activeVariantIndex;
        btn.setAttribute('aria-selected', String(isSelected));
        btn.classList.toggle('is-active', isSelected);
        btn.tabIndex = isSelected ? 0 : -1;
      });
      return;
    }

    box.dataset.draftKey = draft;
    box.innerHTML = '';
    currentVariants.forEach((v, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.id = `opt-variant-tab-${idx}`;
      btn.setAttribute('aria-controls', 'opt-output');
      const isSelected = idx === activeVariantIndex;
      btn.className = `pc-label-chip${isSelected ? ' is-active' : ''}`;
      btn.setAttribute('aria-selected', String(isSelected));
      btn.tabIndex = isSelected ? 0 : -1;
      btn.textContent = v.label;
      btn.addEventListener('click', () => {
        activeVariantIndex = idx;
        renderVariantTabs(draft);
        renderOptimizationResult(draft, v.text, v.framework, v.engine, v.targetName, v.providerLabel);
      });
      box.appendChild(btn);
    });
  }

  let activeAiAbort: AbortController | null = null;

  function setBusyButtons(
    busy: boolean,
    runLabel = 'Optimize',
    variantsLabel = 'Compare 3',
    cancelTarget: 'run' | 'variants' | null = null
  ) {
    optimizeBusy = busy;
    const runBtn = $<HTMLButtonElement>('opt-run-btn');
    const variantsBtn = $<HTMLButtonElement>('opt-variants-btn');
    runBtn.disabled = busy && cancelTarget !== 'run';
    variantsBtn.disabled = busy && cancelTarget !== 'variants';
    const runSpan = runBtn.querySelector('span:last-child');
    const varSpan = variantsBtn.querySelector('span:last-child');
    if (runSpan) runSpan.textContent = runLabel;
    if (varSpan) varSpan.textContent = variantsLabel;
    document.querySelectorAll<HTMLButtonElement>('[data-refine]').forEach(btn => {
      btn.disabled = busy;
    });
  }

  function isAbortError(err: unknown): boolean {
    return err instanceof Error && err.name === 'AbortError';
  }

  async function runOptimize(overrideDraft?: string) {
    if (optimizeBusy) {
      if (activeAiAbort) {
        activeAiAbort.abort();
      }
      return;
    }
    const draft = (overrideDraft ?? $<HTMLTextAreaElement>('opt-draft').value).trim();
    if (!draft) {
      toast('Enter a rough prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }

    const frameworks = loadFrameworks();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const frameworkId = selectedFw === 'auto'
      ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
      : selectedFw;
    const fwObj = frameworks.find(f => f.id === frameworkId);
    const fwDisplayName = getFrameworkDisplayName(frameworkId, frameworks);
    const modeId = $<HTMLSelectElement>('opt-mode').value;
    const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
    const targetProfile = getSelectedTargetProfile();
    const settings = loadSettings();

    function runSelectedAiEngine(aiParams: Parameters<typeof requestGeminiOptimization>[0], signal: AbortSignal) {
      if (engineMode === 'gemini') {
        return requestGeminiOptimization(aiParams, signal);
      }
      if (engineMode === 'anthropic') {
        const keys = loadProviderKeys();
        return requestAnthropicOptimization(
          aiParams,
          { apiKey: keys.anthropicApiKey, model: keys.anthropicModel },
          signal
        );
      }
      if (engineMode === 'openai') {
        const keys = loadProviderKeys();
        return requestOpenAiOptimization(
          aiParams,
          { apiKey: keys.openaiApiKey, model: keys.openaiModel },
          signal
        );
      }
      return requestCustomLlmOptimization(aiParams, loadCustomLlmConfig(), serverCustomLlmConfigured, signal);
    }

    if (engineMode === 'gemini' && !geminiConfigured) {
      toast('Gemini AI needs a server API key — switch to Instant mode to optimize right now.', 'neutral', {
        actionLabel: 'Use Instant',
        onAction: () => {
          setEngineMode('offline');
          void runOptimize(draft);
        }
      });
      return;
    }

    if ((engineMode === 'anthropic' || engineMode === 'openai') && !isSelectedAiEngineReady(engineMode)) {
      const label = engineMode === 'anthropic' ? 'Claude' : 'OpenAI';
      toast(`${label} API key is not configured yet.`, 'neutral', {
        actionLabel: 'Add API key',
        onAction: () => deps.onOpenApiKeysSettings?.()
      });
      return;
    }

    if (engineMode === 'custom' && !isSelectedAiEngineReady('custom')) {
      toast('Your AI model is not configured yet.', 'neutral', {
        actionLabel: 'Open settings',
        onAction: () => deps.onOpenLlmSettings?.()
      });
      return;
    }

    if (engineMode !== 'offline') {
      const controller = new AbortController();
      activeAiAbort = controller;
      setBusyButtons(true, 'Cancel', 'Compare 3', 'run');
      try {
        let codeContextText = '';
        if (repoContext.getSelectedCount() > 0) {
          const bundle = await repoContext.buildCodeContext('');
          if (bundle) codeContextText = bundle.text.slice(0, 11500);
        }
        const aiParams = {
          draft,
          frameworkId,
          frameworkName: fwDisplayName,
          systemPrompt: fwObj?.systemPrompt || '',
          modeId,
          targetId: targetProfile?.id || '',
          intensity: settings.optimizationIntensity || 'balanced',
          outputLanguage: settings.outputLanguage || 'Auto',
          deepen,
          codeContext: codeContextText
        };
        const res = await runSelectedAiEngine(aiParams, controller.signal);

        const defaultName = engineMode === 'gemini'
          ? 'Gemini AI'
          : engineMode === 'anthropic'
            ? 'Claude'
            : engineMode === 'openai'
              ? 'OpenAI'
              : getActiveCustomLlmLabel();
        const providerLabel = res.providerName
          ? `${res.providerName}${res.model && res.model !== 'auto' ? ` (${res.model})` : ''}`
          : defaultName;

        currentVariants = [];
        $('opt-variants-box').hidden = true;
        renderOptimizationResult(draft, res.optimized, frameworkId, engineMode, targetProfile?.name, providerLabel);

        const tok = compareTokenCounts(draft, res.optimized);
        recordUsageEvent({
          engine: engineMode,
          inputTokens: res.usage?.inputTokens ?? tok.before,
          outputTokens: res.usage?.outputTokens ?? tok.after,
          kind: 'optimize'
        });
        deps.onUsageChanged?.();

        if (settings.recordHistory !== false) {
          appendLocalHistory({
            original: draft,
            optimized: res.optimized,
            framework: frameworkId,
            engine: engineMode === 'custom' ? (res.providerName || 'custom').toLowerCase() : engineMode
          });
          deps.onHistoryChanged();
          deps.scheduleAutoSync('history');
        }
        toast(`Optimized with ${providerLabel}${targetProfile ? ` for ${targetProfile.name}` : ''}`);
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          toast('Optimization cancelled', 'neutral');
        } else {
          toast(err instanceof Error ? err.message : 'AI optimization failed', 'danger', {
            durationMs: 6000,
            actionLabel: 'Try Instant',
            onAction: () => {
              setEngineMode('offline');
              void runOptimize(draft);
            }
          });
        }
      } finally {
        if (activeAiAbort === controller) activeAiAbort = null;
        setBusyButtons(false);
      }
      return;
    }

    // Default Instant browser mode
    try {
      const output = generateOfflineOptimization(draft, frameworkId, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      currentVariants = [];
      $('opt-variants-box').hidden = true;
      renderOptimizationResult(draft, output, frameworkId, 'offline', targetProfile?.name);

      const tok = compareTokenCounts(draft, output);
      recordUsageEvent({
        engine: 'offline',
        inputTokens: tok.before,
        outputTokens: tok.after,
        kind: 'optimize'
      });
      deps.onUsageChanged?.();

      if (settings.recordHistory !== false) {
        appendLocalHistory({
          original: draft,
          optimized: output,
          framework: frameworkId,
          engine: 'offline'
        });
        deps.onHistoryChanged();
        deps.scheduleAutoSync('history');
      }
      const targetSuffix = targetProfile ? ` for ${targetProfile.name}` : '';
      const repoCount = repoContext.getSelectedCount();
      const repoSuffix = repoCount ? ` · use Copy + code to include ${repoCount} attached file${repoCount === 1 ? '' : 's'}` : '';
      toast((selectedFw === 'auto' ? `Optimized with ${fwDisplayName}${targetSuffix}` : `Prompt optimized${targetSuffix}`) + repoSuffix);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Optimization failed', 'danger');
    }
  }

  async function runCompareThree() {
    if (optimizeBusy) {
      if (activeAiAbort) {
        activeAiAbort.abort();
      }
      return;
    }
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a rough prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }
    const frameworks = loadFrameworks();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const primaryId = selectedFw === 'auto'
      ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
      : selectedFw;
    const modeId = $<HTMLSelectElement>('opt-mode').value;
    const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
    const targetProfile = getSelectedTargetProfile();
    const settings = loadSettings();
    const ids = [
      primaryId,
      ...['smart-expand', 'chain-of-thought', 'concise', 'rtf'].filter(id => id !== primaryId && frameworks.some(f => f.id === id))
    ].slice(0, 3);

    // If user selected a ready AI engine, actually compare 3 with that AI engine!
    if (engineMode !== 'offline' && isSelectedAiEngineReady(engineMode)) {
      const controller = new AbortController();
      activeAiAbort = controller;
      setBusyButtons(true, 'Optimize', 'Cancel', 'variants');
      try {
        let codeContextText = '';
        if (repoContext.getSelectedCount() > 0) {
          const bundle = await repoContext.buildCodeContext('');
          if (bundle) codeContextText = bundle.text.slice(0, 11500);
        }
        const cfg = loadCustomLlmConfig();
        const keys = loadProviderKeys();
        const settled = await Promise.allSettled(
          ids.map(async id => {
            const fwObj = frameworks.find(f => f.id === id);
            const fwName = getFrameworkDisplayName(id, frameworks);
            const aiParams = {
              draft,
              frameworkId: id,
              frameworkName: fwName,
              systemPrompt: fwObj?.systemPrompt || '',
              modeId,
              targetId: targetProfile?.id || '',
              intensity: settings.optimizationIntensity || 'balanced',
              outputLanguage: settings.outputLanguage || 'Auto',
              deepen,
              codeContext: codeContextText
            };
            const res = engineMode === 'gemini'
              ? await requestGeminiOptimization(aiParams, controller.signal)
              : engineMode === 'anthropic'
                ? await requestAnthropicOptimization(aiParams, { apiKey: keys.anthropicApiKey, model: keys.anthropicModel }, controller.signal)
                : engineMode === 'openai'
                  ? await requestOpenAiOptimization(aiParams, { apiKey: keys.openaiApiKey, model: keys.openaiModel }, controller.signal)
                  : await requestCustomLlmOptimization(aiParams, cfg, serverCustomLlmConfigured, controller.signal);
            const providerLabel = res.providerName
              ? `${res.providerName}${res.model && res.model !== 'auto' ? ` (${res.model})` : ''}`
              : (engineMode === 'gemini' ? 'Gemini AI' : engineMode === 'anthropic' ? 'Claude' : engineMode === 'openai' ? 'OpenAI' : getActiveCustomLlmLabel());
            return {
              label: fwName,
              framework: id,
              text: res.optimized,
              score: scorePrompt(res.optimized, { traitIds: contractTraitIds(id) }).score,
              engine: engineMode,
              providerLabel,
              targetName: targetProfile?.name
            };
          })
        );
        if (controller.signal.aborted) {
          toast('Comparison cancelled', 'neutral');
          return;
        }
        const succeeded: typeof currentVariants = [];
        let failedCount = 0;
        let firstErr: unknown = null;
        for (const r of settled) {
          if (r.status === 'fulfilled') {
            succeeded.push(r.value);
          } else {
            failedCount++;
            if (firstErr === null) firstErr = r.reason;
          }
        }

        if (!succeeded.length) {
          throw firstErr instanceof Error ? firstErr : new Error('Could not generate AI variations.');
        }

        currentVariants = [succeeded[0], ...rankVariants(succeeded.slice(1))];
        activeVariantIndex = 0;
        renderVariantTabs(draft);
        const first = currentVariants[0];
        renderOptimizationResult(draft, first.text, first.framework, first.engine, first.targetName, first.providerLabel);
        if (failedCount > 0) {
          toast(
            `Compared ${currentVariants.length} of ${ids.length} styles (${failedCount} timed out or failed).`,
            'neutral',
            { durationMs: 4800 }
          );
        } else {
          toast(`Compared ${currentVariants.length} styles with ${first.providerLabel || 'AI'}`);
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          toast('Comparison cancelled', 'neutral');
        } else {
          toast(err instanceof Error ? err.message : 'AI comparison failed', 'danger', {
            durationMs: 5500,
            actionLabel: 'Compare Instant',
            onAction: () => {
              setEngineMode('offline');
              void runCompareThree();
            }
          });
        }
      } finally {
        if (activeAiAbort === controller) activeAiAbort = null;
        setBusyButtons(false);
      }
      return;
    }

    // Honest Instant comparison
    const built = ids.map(id => {
      const text = generateOfflineOptimization(draft, id, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      return {
        label: getFrameworkDisplayName(id, frameworks),
        framework: id,
        text,
        score: scorePrompt(text, { traitIds: contractTraitIds(id) }).score,
        engine: 'offline' as OptimizerEngineMode,
        providerLabel: 'Instant',
        targetName: targetProfile?.name
      };
    });
    currentVariants = [built[0], ...rankVariants(built.slice(1))];
    activeVariantIndex = 0;
    renderVariantTabs(draft);
    const first = currentVariants[0];
    renderOptimizationResult(draft, first.text, first.framework, 'offline', first.targetName, 'Instant');
    toast(`Generated ${currentVariants.length} Instant styles to compare`);
  }

  async function runQuickRefinement(kind: QuickRefinementKind) {
    if (!lastOptimized || optimizeBusy) return;
    const prevSnapshot = { ...lastOptimized };

    if (engineMode !== 'offline' && isSelectedAiEngineReady(engineMode)) {
      const controller = new AbortController();
      activeAiAbort = controller;
      setBusyButtons(true, 'Cancel', 'Compare 3', 'run');
      try {
        const instruction = buildRefinementInstruction(kind);
        const settings = loadSettings();
        const targetProfile = getSelectedTargetProfile();
        const keys = loadProviderKeys();
        const aiParams = {
          draft: `${lastOptimized.optimized}\n\n[Refinement request: ${instruction}]`,
          frameworkId: lastOptimized.framework,
          frameworkName: getFrameworkDisplayName(lastOptimized.framework, loadFrameworks()),
          systemPrompt: `You are refining an existing prompt. ${instruction} Return ONLY the updated prompt.`,
          targetId: targetProfile?.id || '',
          intensity: settings.optimizationIntensity || 'balanced',
          outputLanguage: settings.outputLanguage || 'Auto'
        };
        const res = engineMode === 'gemini'
          ? await requestGeminiOptimization(aiParams, controller.signal)
          : engineMode === 'anthropic'
            ? await requestAnthropicOptimization(aiParams, { apiKey: keys.anthropicApiKey, model: keys.anthropicModel }, controller.signal)
            : engineMode === 'openai'
              ? await requestOpenAiOptimization(aiParams, { apiKey: keys.openaiApiKey, model: keys.openaiModel }, controller.signal)
              : await requestCustomLlmOptimization(aiParams, loadCustomLlmConfig(), serverCustomLlmConfigured, controller.signal);

        renderOptimizationResult(
          prevSnapshot.original,
          res.optimized,
          prevSnapshot.framework,
          engineMode,
          prevSnapshot.targetName,
          res.providerName || prevSnapshot.providerLabel
        );
        toast('Refined prompt', 'success', {
          actionLabel: 'Undo',
          onAction: () => {
            renderOptimizationResult(
              prevSnapshot.original,
              prevSnapshot.optimized,
              prevSnapshot.framework,
              prevSnapshot.engine,
              prevSnapshot.targetName,
              prevSnapshot.providerLabel
            );
            toast('Reverted refinement', 'neutral');
          }
        });
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) {
          toast('Refinement cancelled', 'neutral');
        } else {
          toast(err instanceof Error ? err.message : 'Refinement failed', 'danger');
        }
      } finally {
        if (activeAiAbort === controller) activeAiAbort = null;
        setBusyButtons(false);
      }
      return;
    }

    const { text, note } = applyQuickRefinement(prevSnapshot.optimized, kind);
    if (!text || text === prevSnapshot.optimized) {
      toast(note || 'Already applied', 'neutral');
      return;
    }
    renderOptimizationResult(
      prevSnapshot.original,
      text,
      prevSnapshot.framework,
      prevSnapshot.engine,
      prevSnapshot.targetName,
      prevSnapshot.providerLabel
    );
    if (currentVariants[activeVariantIndex]) {
      currentVariants[activeVariantIndex].text = text;
    }
    toast(note, 'success', {
      actionLabel: 'Undo',
      onAction: () => {
        renderOptimizationResult(
          prevSnapshot.original,
          prevSnapshot.optimized,
          prevSnapshot.framework,
          prevSnapshot.engine,
          prevSnapshot.targetName,
          prevSnapshot.providerLabel
        );
        if (currentVariants[activeVariantIndex]) {
          currentVariants[activeVariantIndex].text = prevSnapshot.optimized;
        }
        toast('Reverted refinement', 'neutral');
      }
    });
  }

  // Render starter chips & AI launchpad menu
  renderEverydayStarters();
  renderLaunchMenu();
  bindTablistKeyboard($('opt-variants-box'), 'horizontal');

  // Guard disabled launch trigger against keyboard Enter/Space or click activation
  const launchTriggerEl = $('opt-launch-trigger');
  launchTriggerEl.addEventListener('click', e => {
    if (launchTriggerEl.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  launchTriggerEl.addEventListener('keydown', e => {
    if (launchTriggerEl.getAttribute('aria-disabled') === 'true' && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
    }
  });

  // Close launchpad menu when clicking outside
  document.addEventListener('click', e => {
    const menu = $<HTMLDetailsElement>('opt-launch-menu');
    if (menu?.open && !menu.contains(e.target as Node)) {
      menu.open = false;
    }
  });

  // Bind UI events
  $('opt-engine-offline').addEventListener('click', () => setEngineMode('offline'));
  $('opt-engine-gemini').addEventListener('click', () => setEngineMode('gemini'));
  $('opt-engine-anthropic').addEventListener('click', () => setEngineMode('anthropic'));
  $('opt-engine-openai').addEventListener('click', () => setEngineMode('openai'));
  $('opt-engine-custom').addEventListener('click', () => setEngineMode('custom'));
  $('opt-engine-action-btn').addEventListener('click', () => {
    const target = $('opt-engine-action-btn').dataset.target;
    if (target === 'keys') deps.onOpenApiKeysSettings?.();
    else deps.onOpenLlmSettings?.();
  });
  $('opt-engine-fallback-btn').addEventListener('click', () => {
    setEngineMode('offline');
    toast('Switched to Instant mode', 'neutral');
  });

  $('opt-repo-btn').addEventListener('click', () => repoContext.open());
  $('opt-repo-manage').addEventListener('click', () => repoContext.open());
  $('opt-repo-clear').addEventListener('click', () => {
    repoContext.clear();
    toast('Code context cleared from memory', 'neutral');
  });
  $('opt-repo-copy-bundle').addEventListener('click', async () => {
    try {
      const promptText = lastOptimized?.optimized || $<HTMLTextAreaElement>('opt-draft').value.trim();
      const bundle = await repoContext.buildCodeContext(promptText);
      if (!bundle) return;
      await navigator.clipboard.writeText(bundle.text);
      const count = repoContext.getSelectedCount();
      toast(`Copied prompt + ${count} file${count === 1 ? '' : 's'} (~${bundle.tokens} tok)`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not copy bundle', 'danger');
    }
  });

  $('opt-draft').addEventListener('input', updateLiveDraftFeedback);
  $('opt-framework').addEventListener('change', () => {
    updateLiveDraftFeedback();
    refreshInstantIfActive();
  });
  $('opt-mode').addEventListener('change', () => {
    updateLiveDraftFeedback();
    refreshInstantIfActive();
  });
  $('opt-deepen-toggle').addEventListener('change', () => {
    refreshInstantIfActive();
  });
  $('opt-target').addEventListener('change', () => {
    const targetId = $<HTMLSelectElement>('opt-target').value;
    saveLocalSettings({ preferredTarget: targetId });
    deps.onSettingsDirty();
    deps.scheduleAutoSync('target model');
    refreshInstantIfActive();
    const profile = getSelectedTargetProfile();
    if (profile) toast(`Tuned for ${profile.name}`, 'neutral');
  });
  $('opt-apply-mode-btn').addEventListener('click', () => {
    const modeId = $('opt-apply-mode-btn').dataset.modeId;
    if (!modeId) return;
    $<HTMLSelectElement>('opt-mode').value = modeId;
    updateLiveDraftFeedback();
    refreshInstantIfActive();
    toast(`Task switched to ${MODES.find(m => m.id === modeId)?.name || modeId}`, 'neutral');
  });
  $('opt-draft').addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void runOptimize();
    }
  });
  $('opt-run-btn').addEventListener('click', () => void runOptimize());
  $('opt-variants-btn').addEventListener('click', () => void runCompareThree());

  document.querySelectorAll<HTMLButtonElement>('[data-refine]').forEach(btn => {
    btn.addEventListener('click', () => {
      const kind = btn.dataset.refine as QuickRefinementKind | undefined;
      if (kind) void runQuickRefinement(kind);
    });
  });

  $('opt-clarify-btn').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a rough prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }
    currentClarifyQuestions = getOfflineClarifyQuestions(draft);
    const fields = $('opt-clarify-fields');
    fields.innerHTML = '';
    currentClarifyQuestions.forEach((q, idx) => {
      const wrap = document.createElement('div');
      wrap.className = 'pc-field';
      wrap.innerHTML = `
        <label class="pc-field__label" for="clarify-ans-${idx}">${escapeHtml(q)}</label>
        <input type="text" id="clarify-ans-${idx}" class="pc-input" placeholder="Optional answer…">
      `;
      fields.appendChild(wrap);
    });
    $('opt-clarify-box').hidden = false;
    fields.querySelector<HTMLInputElement>('input')?.focus();
  });

  $('opt-clarify-close').addEventListener('click', () => {
    $('opt-clarify-box').hidden = true;
  });

  $('opt-clarify-apply').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    const answers = currentClarifyQuestions.map((question, idx) => ({
      question,
      answer: ($<HTMLInputElement>(`clarify-ans-${idx}`)?.value || '').trim()
    }));
    const combined = withAnswers(draft, answers);
    $<HTMLTextAreaElement>('opt-draft').value = combined;
    $('opt-clarify-box').hidden = true;
    updateLiveDraftFeedback();
    void runOptimize(combined);
  });

  $('opt-view-preview').addEventListener('click', () => setOutputViewMode('preview'));
  $('opt-view-edit').addEventListener('click', () => {
    if (lastOptimized) setOutputViewMode('edit');
  });
  $('opt-view-diff').addEventListener('click', () => {
    if (lastOptimized) setOutputViewMode('diff');
  });
  $('opt-output-edit').addEventListener('input', e => {
    if (!lastOptimized) return;
    const nextVal = (e.currentTarget as HTMLTextAreaElement).value;
    editedManually = true;
    lastOptimized.optimized = nextVal;
    if (currentVariants[activeVariantIndex]) {
      currentVariants[activeVariantIndex].text = nextVal;
    }
    updateOutputMetaAndChanges();
  });

  $('opt-rubric-strip-fluff').addEventListener('click', () => {
    if (!lastOptimized) return;
    const cleaned = stripFluff(lastOptimized.optimized);
    lastOptimized.optimized = cleaned;
    $<HTMLTextAreaElement>('opt-output-edit').value = cleaned;
    if (currentVariants[activeVariantIndex]) {
      currentVariants[activeVariantIndex].text = cleaned;
    }
    setOutputViewMode(outputViewMode);
    updateOutputMetaAndChanges();
    toast('Conversational filler removed', 'success');
  });

  $('opt-save-btn').addEventListener('click', () => {
    if (!lastOptimized) return;
    try {
      createLocalPrompt({
        text: lastOptimized.optimized,
        original: lastOptimized.original,
        framework: lastOptimized.framework,
        engine: lastOptimized.engine,
        labels: [lastOptimized.framework]
      });
    } catch (error) {
      toast((error as Error).message, 'danger');
      return;
    }
    deps.onLibraryChanged();
    toast('Saved to prompt library');
    deps.scheduleAutoSync('saved prompt');
  });

  $('opt-iterate-btn').addEventListener('click', () => {
    if (!lastOptimized) return;
    const draftEl = $<HTMLTextAreaElement>('opt-draft');
    const prevDraft = draftEl.value;
    draftEl.value = lastOptimized.optimized;
    draftEl.focus();
    updateLiveDraftFeedback();
    toast('Moved improved prompt into Draft', 'neutral', {
      actionLabel: 'Undo',
      onAction: () => {
        draftEl.value = prevDraft;
        updateLiveDraftFeedback();
        toast('Restored previous draft', 'neutral');
      }
    });
  });

  $('opt-to-chain-btn').addEventListener('click', () => {
    if (!lastOptimized) return;
    deps.onSendToChain?.(lastOptimized.optimized, lastOptimized.framework);
  });

  $('opt-copy-btn').addEventListener('click', async () => {
    if (!lastOptimized) return;
    try {
      await navigator.clipboard.writeText(lastOptimized.optimized);
      toast('Copied prompt — ready to paste into your AI chat');
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  $('opt-clear-btn').addEventListener('click', () => clearOptimizerOutput(true));

  // Probe /api/health so Gemini, Claude, OpenAI & Server Custom LLM readiness states are honest
  void fetchApiHealth().then(health => {
    geminiConfigured = health.geminiConfigured;
    serverAnthropicConfigured = health.anthropicConfigured;
    serverOpenAiConfigured = health.openaiConfigured;
    serverCustomLlmConfigured = health.customLlmConfigured;
    serverCustomLlmName = health.customLlmName || 'Custom LLM';
    apiAuthRequired = Boolean(health.apiAuthRequired);
    refreshEngineReadinessBadges();
    if (engineMode !== 'offline') setEngineMode(engineMode);
  });

  return {
    renderSelectors,
    updateLiveDraftFeedback,
    refreshCustomLlmLabel,
    loadDraft: (draft, result) => {
      $<HTMLTextAreaElement>('opt-draft').value = draft;
      updateLiveDraftFeedback();
      if (result) {
        const mode: OptimizerEngineMode = result.engine === 'gemini'
          ? 'gemini'
          : result.engine === 'anthropic' || result.engine === 'claude'
            ? 'anthropic'
            : result.engine === 'openai'
              ? 'openai'
              : result.engine && result.engine !== 'offline'
                ? 'custom'
                : 'offline';
        const customProviderLabel = mode === 'custom' && result.engine && result.engine !== 'custom'
          ? result.engine
          : undefined;
        setEngineMode(mode);
        renderOptimizationResult(draft, result.optimized, result.framework || 'smart-expand', mode, undefined, customProviderLabel);
      }
    },
    setTargetProfile: profileId => {
      $<HTMLSelectElement>('opt-target').value = profileId;
      saveLocalSettings({ preferredTarget: profileId });
      deps.onSettingsDirty();
      deps.scheduleAutoSync('target model');
      refreshInstantIfActive();
    },
    setFramework: frameworkId => {
      $<HTMLSelectElement>('opt-framework').value = frameworkId;
      updateLiveDraftFeedback();
      refreshInstantIfActive();
    },
    openRepoModal: () => repoContext.open(),
    closeRepoModal: () => repoContext.close(),
    getRepoContext: () => repoContext,
    isGeminiConfigured: () => geminiConfigured,
    isAnthropicConfigured: () => hasAnthropicReady(),
    isOpenAiConfigured: () => hasOpenAiReady(),
    isServerCustomLlmConfigured: () => serverCustomLlmConfigured,
    getServerCustomLlmName: () => serverCustomLlmName
  };
}
