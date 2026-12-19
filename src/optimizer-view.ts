/**
 * Quick Optimizer tab controller:
 * - Instant deterministic Offline mode (default) + optional Gemini AI + user-connected FreeLLMAPI / Custom LLM
 * - Live draft quality score, intent detection, domain tips, and secret warning
 * - Clarifying questions, Compare 3 variants, Preview/Edit/Diff output, Code Context, and Use-in-Chain bridge
 */

import { escapeHtml } from '../shared/select.js';
import {
  generateOfflineOptimization,
  chooseFramework,
  detectPromptIntent,
  recommendFramework
} from '../shared/frameworks.js';
import {
  scorePrompt,
  contractTraitIds,
  rankVariants,
  suggestImprovements,
  summarizeChanges,
  computeLineDiff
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
  loadCustomLlmConfig
} from './local-store';
import {
  $,
  toast,
  fetchApiHealth,
  requestGeminiOptimization,
  requestCustomLlmOptimization
} from './ui-helpers';
import { initRepoContextUI, type RepoContextController } from './repo-context-ui';

export type OptimizerEngineMode = 'offline' | 'gemini' | 'custom';

export interface OptimizerViewDeps {
  onLibraryChanged: () => void;
  onHistoryChanged: () => void;
  onSettingsDirty: () => void;
  onSendToChain?: (promptText: string, frameworkId: string) => void;
  onRepoContextChanged?: () => void;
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
  let currentVariants: Array<{ label: string; framework: string; text: string; score: number | null; targetName?: string }> = [];
  let activeVariantIndex = 0;
  let outputViewMode: 'preview' | 'edit' | 'diff' = 'preview';
  let currentClarifyQuestions: string[] = [];
  let engineMode: OptimizerEngineMode = 'offline';
  let geminiConfigured = false;
  let serverCustomLlmConfigured = false;
  let serverCustomLlmName = 'Custom LLM';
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

  function refreshCustomLlmLabel() {
    const customBtn = $<HTMLButtonElement>('opt-engine-custom');
    if (customBtn) {
      customBtn.textContent = getActiveCustomLlmLabel();
    }
    if (engineMode === 'custom') setEngineMode('custom');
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
    badge.textContent = String(count);
    badge.hidden = count === 0;
    bar.hidden = count === 0;
    if (count > 0) {
      $('opt-repo-summary').textContent = repoContext.getSummary();
    }
  }

  function setEngineMode(next: OptimizerEngineMode) {
    engineMode = next;
    const offBtn = $<HTMLButtonElement>('opt-engine-offline');
    const gemBtn = $<HTMLButtonElement>('opt-engine-gemini');
    const custBtn = $<HTMLButtonElement>('opt-engine-custom');
    offBtn.classList.toggle('is-active', next === 'offline');
    offBtn.setAttribute('aria-pressed', String(next === 'offline'));
    gemBtn.classList.toggle('is-active', next === 'gemini');
    gemBtn.setAttribute('aria-pressed', String(next === 'gemini'));
    custBtn.classList.toggle('is-active', next === 'custom');
    custBtn.setAttribute('aria-pressed', String(next === 'custom'));

    const hintEl = $('opt-engine-hint');
    if (next === 'gemini') {
      hintEl.textContent = geminiConfigured
        ? 'Gemini AI live rewrite active'
        : 'Server GEMINI_API_KEY required for Gemini AI mode';
      hintEl.hidden = false;
    } else if (next === 'custom') {
      const cfg = loadCustomLlmConfig();
      hintEl.textContent = cfg.mode === 'server'
        ? (serverCustomLlmConfigured
            ? `${serverCustomLlmName} server endpoint active`
            : 'Configure CUSTOM_LLM_BASE_URL in Settings > Secrets or switch to Local gateway in Preferences')
        : `${cfg.name} (${cfg.model}) at ${cfg.baseUrl}`;
      hintEl.hidden = false;
    } else {
      hintEl.hidden = true;
    }
  }

  function renderSelectors() {
    const frameworks = loadFrameworks();
    const fwSelect = $<HTMLSelectElement>('opt-framework');
    const prevFw = fwSelect.value;
    fwSelect.innerHTML = [
      '<option value="auto">Auto</option>',
      ...frameworks.map(fw => `<option value="${escapeHtml(fw.id)}">${escapeHtml(fw.name)}</option>`)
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
        '<option value="">Any model</option>',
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
    const fillEl = $('opt-draft-meter-fill');
    const tipsEl = $('opt-draft-tips');
    const warnEl = $('opt-secret-warning');
    const intentBar = $('opt-intent-bar');
    const applyModeBtn = $<HTMLButtonElement>('opt-apply-mode-btn');

    if (!draft) {
      scoreEl.textContent = 'Score —';
      fillEl.style.width = '0%';
      delete fillEl.dataset.tier;
      tipsEl.innerHTML = '';
      warnEl.hidden = true;
      intentBar.hidden = true;
      intentBar.innerHTML = '';
      applyModeBtn.hidden = true;
      return;
    }

    const frameworks = loadFrameworks();
    const rec = recommendFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand');
    const intent = detectPromptIntent(draft, frameworks, frameworks[0]?.id || 'smart-expand');
    const resolvedId = selectedFw === 'auto' ? rec.frameworkId : selectedFw;
    const scored = scorePrompt(draft, { traitIds: contractTraitIds(resolvedId) });
    const scoreVal = scored.score;

    if (scoreVal === null) {
      scoreEl.textContent = `Auto · ${resolvedId}`;
      fillEl.style.width = '100%';
      fillEl.dataset.tier = 'high';
    } else {
      scoreEl.textContent = `${selectedFw === 'auto' ? `Auto (${resolvedId}) · ` : ''}${scoreVal}/100`;
      fillEl.style.width = `${scoreVal}%`;
      fillEl.dataset.tier = scoreVal < 40 ? 'low' : scoreVal < 75 ? 'mid' : 'high';
    }

    const tags: string[] = [
      `<span class="pc-intent-pill" data-kind="intent">${escapeHtml(intent.intent)}</span>`,
      `<span class="pc-intent-pill">${escapeHtml(intent.complexity)}</span>`
    ];
    if (intent.signal) tags.push(`<span class="pc-intent-pill" data-kind="domain">${escapeHtml(intent.signal)}</span>`);
    if (intent.reasons.length) {
      tags.push(`<span class="pc-intent-reason">${escapeHtml(intent.reasons[0])}</span>`);
    }
    intentBar.innerHTML = tags.join('');
    intentBar.hidden = false;

    const currentMode = $<HTMLSelectElement>('opt-mode').value;
    const recModeObj = MODES.find(m => m.id === rec.modeId);
    if (recModeObj && rec.modeId !== currentMode) {
      applyModeBtn.textContent = `Switch to ${recModeObj.name}`;
      applyModeBtn.dataset.modeId = rec.modeId;
      applyModeBtn.hidden = false;
    } else {
      applyModeBtn.hidden = true;
    }

    const tips = suggestImprovements(draft, { frameworkId: resolvedId });
    tipsEl.innerHTML = '';
    for (const t of tips.slice(0, 3)) {
      const chip = document.createElement('span');
      chip.className = 'pc-tip-note';
      chip.title = t.tip;
      chip.textContent = `Add ${t.label.toLowerCase()}`;
      tipsEl.appendChild(chip);
    }

    const secrets = detectSecrets(draft);
    if (secrets.length) {
      warnEl.textContent = `Privacy check: detected ${secrets.join(', ')}. Redact before sharing externally.`;
      warnEl.hidden = false;
    } else {
      warnEl.hidden = true;
    }
  }

  function updateOutputMetaAndChanges() {
    if (!lastOptimized) {
      $('opt-result-meta').textContent = '';
      $('opt-changes').hidden = true;
      return;
    }
    const { original, optimized, framework, engine, providerLabel, targetName } = lastOptimized;
    const traitIds = contractTraitIds(framework);
    const before = scorePrompt(original, { traitIds }).score;
    const after = scorePrompt(optimized, { traitIds }).score;
    const tok = compareTokenCounts(original, optimized);
    const engineLabel = providerLabel || (engine === 'gemini' ? 'Gemini AI' : engine === 'custom' ? getActiveCustomLlmLabel() : 'Offline');
    const parts = [engineLabel, framework];
    if (targetName) parts.push(`for ${targetName}`);
    if (before !== null && after !== null) parts.push(`Score ${before} → ${after}`);
    parts.push(`${tok.before} → ${tok.after} tok`);
    $('opt-result-meta').textContent = parts.join(' · ');

    const changes = summarizeChanges(original, optimized, { frameworkId: framework });
    const changesEl = $('opt-changes');
    changesEl.innerHTML = '';
    changesEl.hidden = !changes.length;
    for (const c of changes) {
      const chip = document.createElement('span');
      chip.className = 'pc-change-note';
      chip.dataset.kind = c.kind;
      chip.title = c.detail;
      chip.textContent = c.label;
      changesEl.appendChild(chip);
    }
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

  function renderOptimizationResult(
    draft: string,
    output: string,
    frameworkId: string,
    engine: OptimizerEngineMode = 'offline',
    targetName?: string,
    providerLabel?: string
  ) {
    lastOptimized = { original: draft, optimized: output, framework: frameworkId, engine, providerLabel, targetName };
    $<HTMLTextAreaElement>('opt-output-edit').value = output;
    $<HTMLButtonElement>('opt-save-btn').disabled = false;
    $<HTMLButtonElement>('opt-to-chain-btn').disabled = false;
    $<HTMLButtonElement>('opt-copy-btn').disabled = false;
    $<HTMLButtonElement>('opt-clear-btn').disabled = false;
    updateOutputMetaAndChanges();
    setOutputViewMode(outputViewMode);
  }

  function clearOptimizerOutput() {
    lastOptimized = null;
    currentVariants = [];
    $('opt-variants-box').hidden = true;
    $('opt-output').textContent = 'Write a draft on the left and click Optimize to generate structured output.';
    $<HTMLTextAreaElement>('opt-output-edit').value = '';
    $<HTMLButtonElement>('opt-save-btn').disabled = true;
    $<HTMLButtonElement>('opt-to-chain-btn').disabled = true;
    $<HTMLButtonElement>('opt-copy-btn').disabled = true;
    $<HTMLButtonElement>('opt-clear-btn').disabled = true;
    updateOutputMetaAndChanges();
    setOutputViewMode('preview');
  }

  function renderVariantTabs(draft: string) {
    const box = $('opt-variants-box');
    box.innerHTML = '';
    if (currentVariants.length <= 1) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    currentVariants.forEach((v, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'tab';
      btn.className = 'pc-label-chip';
      btn.setAttribute('aria-selected', String(idx === activeVariantIndex));
      btn.setAttribute('aria-pressed', String(idx === activeVariantIndex));
      btn.textContent = `${v.label}${v.score !== null ? ` (${v.score})` : ''}`;
      btn.addEventListener('click', () => {
        activeVariantIndex = idx;
        renderVariantTabs(draft);
        renderOptimizationResult(draft, v.text, v.framework, 'offline', v.targetName);
      });
      box.appendChild(btn);
    });
  }

  async function runOptimize(overrideDraft?: string) {
    if (optimizeBusy) return;
    const draft = (overrideDraft ?? $<HTMLTextAreaElement>('opt-draft').value).trim();
    if (!draft) {
      toast('Enter a draft prompt first', 'danger');
      $<HTMLTextAreaElement>('opt-draft').focus();
      return;
    }

    const frameworks = loadFrameworks();
    const selectedFw = $<HTMLSelectElement>('opt-framework').value;
    const frameworkId = selectedFw === 'auto'
      ? chooseFramework(draft, frameworks, frameworks[0]?.id || 'smart-expand')
      : selectedFw;
    const fwObj = frameworks.find(f => f.id === frameworkId);
    const modeId = $<HTMLSelectElement>('opt-mode').value;
    const deepen = $<HTMLInputElement>('opt-deepen-toggle').checked;
    const targetProfile = getSelectedTargetProfile();
    const settings = loadSettings();

    if (engineMode === 'gemini' || engineMode === 'custom') {
      optimizeBusy = true;
      const runBtn = $<HTMLButtonElement>('opt-run-btn');
      const labelSpan = runBtn.querySelector('span:last-child');
      runBtn.disabled = true;
      if (labelSpan) labelSpan.textContent = 'Optimizing…';
      try {
        let codeContextText = '';
        if (repoContext.getSelectedCount() > 0) {
          const bundle = await repoContext.buildCodeContext('');
          if (bundle) codeContextText = bundle.text.slice(0, 11500);
        }
        const aiParams = {
          draft,
          frameworkId,
          frameworkName: fwObj?.name || frameworkId,
          systemPrompt: fwObj?.systemPrompt || '',
          modeId,
          targetId: targetProfile?.id || '',
          intensity: settings.optimizationIntensity || 'balanced',
          outputLanguage: settings.outputLanguage || 'Auto',
          deepen,
          codeContext: codeContextText
        };
        const res = engineMode === 'gemini'
          ? await requestGeminiOptimization(aiParams)
          : await requestCustomLlmOptimization(aiParams, loadCustomLlmConfig(), serverCustomLlmConfigured);

        const providerLabel = res.providerName
          ? `${res.providerName}${res.model && res.model !== 'auto' ? ` (${res.model})` : ''}`
          : (engineMode === 'gemini' ? 'Gemini AI' : getActiveCustomLlmLabel());

        currentVariants = [];
        $('opt-variants-box').hidden = true;
        renderOptimizationResult(draft, res.optimized, frameworkId, engineMode, targetProfile?.name, providerLabel);

        if (settings.recordHistory !== false) {
          appendLocalHistory({
            original: draft,
            optimized: res.optimized,
            framework: frameworkId,
            engine: engineMode === 'gemini' ? 'gemini' : (res.providerName || 'custom').toLowerCase()
          });
          deps.onHistoryChanged();
          deps.scheduleAutoSync('history');
        }
        toast(`Rewritten with ${providerLabel}${targetProfile ? ` for ${targetProfile.name}` : ''}`);
      } catch (err) {
        toast(err instanceof Error ? err.message : 'AI optimization failed', 'danger', { durationMs: 5200 });
      } finally {
        optimizeBusy = false;
        runBtn.disabled = false;
        if (labelSpan) labelSpan.textContent = 'Optimize';
      }
      return;
    }

    // Default instant Offline mode
    try {
      const output = generateOfflineOptimization(draft, frameworkId, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      currentVariants = [];
      $('opt-variants-box').hidden = true;
      renderOptimizationResult(draft, output, frameworkId, 'offline', targetProfile?.name);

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
      toast((selectedFw === 'auto' ? `Auto-selected ${frameworkId}${targetSuffix}` : `Prompt structured${targetSuffix}`) + repoSuffix);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Optimization failed', 'danger');
    }
  }

  // Bind UI events
  $('opt-engine-offline').addEventListener('click', () => setEngineMode('offline'));
  $('opt-engine-gemini').addEventListener('click', () => setEngineMode('gemini'));
  $('opt-engine-custom').addEventListener('click', () => setEngineMode('custom'));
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
  $('opt-framework').addEventListener('change', updateLiveDraftFeedback);
  $('opt-mode').addEventListener('change', updateLiveDraftFeedback);
  $('opt-target').addEventListener('change', () => {
    const targetId = $<HTMLSelectElement>('opt-target').value;
    saveLocalSettings({ preferredTarget: targetId });
    deps.onSettingsDirty();
    deps.scheduleAutoSync('target model');
    const profile = getSelectedTargetProfile();
    if (profile) toast(`Tuned for ${profile.name}`, 'neutral');
  });
  $('opt-apply-mode-btn').addEventListener('click', () => {
    const modeId = $('opt-apply-mode-btn').dataset.modeId;
    if (!modeId) return;
    $<HTMLSelectElement>('opt-mode').value = modeId;
    updateLiveDraftFeedback();
    toast(`Mode switched to ${MODES.find(m => m.id === modeId)?.name || modeId}`, 'neutral');
  });
  $('opt-draft').addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void runOptimize();
    }
  });
  $('opt-run-btn').addEventListener('click', () => void runOptimize());

  $('opt-variants-btn').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a draft prompt first', 'danger');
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
    const ids = [
      primaryId,
      ...['smart-expand', 'chain-of-thought', 'concise', 'rtf'].filter(id => id !== primaryId && frameworks.some(f => f.id === id))
    ].slice(0, 3);
    const built = ids.map(id => {
      const fw = frameworks.find(f => f.id === id);
      const text = generateOfflineOptimization(draft, id, frameworks, {
        modeId,
        deepen,
        targetNote: targetProfile?.offlineNote
      });
      return {
        label: fw?.name || id,
        framework: id,
        text,
        score: scorePrompt(text, { traitIds: contractTraitIds(id) }).score,
        targetName: targetProfile?.name
      };
    });
    currentVariants = [built[0], ...rankVariants(built.slice(1))];
    activeVariantIndex = 0;
    renderVariantTabs(draft);
    renderOptimizationResult(draft, currentVariants[0].text, currentVariants[0].framework, 'offline', currentVariants[0].targetName);
    toast(`Generated ${currentVariants.length} alternative${currentVariants.length === 1 ? '' : 's'}`);
  });

  $('opt-clarify-btn').addEventListener('click', () => {
    const draft = $<HTMLTextAreaElement>('opt-draft').value.trim();
    if (!draft) {
      toast('Enter a draft prompt first', 'danger');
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
    lastOptimized.optimized = nextVal;
    if (currentVariants[activeVariantIndex]) {
      currentVariants[activeVariantIndex].text = nextVal;
    }
    updateOutputMetaAndChanges();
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

  $('opt-to-chain-btn').addEventListener('click', () => {
    if (!lastOptimized) return;
    deps.onSendToChain?.(lastOptimized.optimized, lastOptimized.framework);
  });

  $('opt-copy-btn').addEventListener('click', async () => {
    if (!lastOptimized) return;
    try {
      await navigator.clipboard.writeText(lastOptimized.optimized);
      toast('Copied optimized prompt');
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  $('opt-clear-btn').addEventListener('click', clearOptimizerOutput);

  // Silently probe /api/health so Gemini AI & Server Custom LLM toggles reflect server readiness
  void fetchApiHealth().then(health => {
    geminiConfigured = health.geminiConfigured;
    serverCustomLlmConfigured = health.customLlmConfigured;
    serverCustomLlmName = health.customLlmName || 'Custom LLM';
    refreshCustomLlmLabel();
    if (engineMode === 'gemini') setEngineMode('gemini');
    if (engineMode === 'custom') setEngineMode('custom');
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
          : result.engine && result.engine !== 'offline'
            ? 'custom'
            : 'offline';
        renderOptimizationResult(draft, result.optimized, result.framework || 'smart-expand', mode);
      }
    },
    setTargetProfile: profileId => {
      $<HTMLSelectElement>('opt-target').value = profileId;
      saveLocalSettings({ preferredTarget: profileId });
      deps.onSettingsDirty();
      deps.scheduleAutoSync('target model');
    },
    setFramework: frameworkId => {
      $<HTMLSelectElement>('opt-framework').value = frameworkId;
      updateLiveDraftFeedback();
    },
    openRepoModal: () => repoContext.open(),
    closeRepoModal: () => repoContext.close(),
    getRepoContext: () => repoContext,
    isGeminiConfigured: () => geminiConfigured,
    isServerCustomLlmConfigured: () => serverCustomLlmConfigured,
    getServerCustomLlmName: () => serverCustomLlmName
  };
}
