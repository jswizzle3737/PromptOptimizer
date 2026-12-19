/**
 * Prompt Chains section & modals controller for Chrome Extension Settings (options/options.html).
 * Mirrors the web workspace's multi-step Prompt Chains so chains sync seamlessly via Firestore.
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import {
  CHAIN_LIMITS,
  getChains,
  extractChainInputVariables,
  runOfflineChainStep,
  sanitizeOutputVar
} from '../shared/chains.js';

export function initChainsUI({
  getFrameworks,
  getLibrary,
  writeUserData,
  onLibraryChanged,
  onChanged,
  toast
}) {
  const $ = id => document.getElementById(id);
  const listEl = $('opt-chains-list');
  const searchEl = $('opt-chains-search');
  const summaryEl = $('opt-chains-summary');
  const newBtn = $('opt-new-chain-btn');

  // Editor modal
  const editBackdrop = $('opt-chain-modal-backdrop');
  const editTitle = $('opt-chain-modal-title');
  const editClose = $('opt-chain-modal-close');
  const editCancel = $('opt-chain-modal-cancel');
  const editForm = $('opt-chain-form');
  const editId = $('opt-chain-edit-id');
  const titleInput = $('opt-chain-title-input');
  const labelsInput = $('opt-chain-labels-input');
  const descInput = $('opt-chain-desc-input');
  const addStepBtn = $('opt-chain-add-step-btn');
  const stepsEditorEl = $('opt-chain-steps-editor');
  const formErrorEl = $('opt-chain-form-error');

  // Runner modal
  const runBackdrop = $('opt-chain-run-backdrop');
  const runTitle = $('opt-chain-run-title');
  const runDesc = $('opt-chain-run-desc');
  const runClose = $('opt-chain-run-close');
  const runCancel = $('opt-chain-run-cancel');
  const runVarsEl = $('opt-chain-run-vars');
  const runStepsEl = $('opt-chain-run-steps');
  const runAllBtn = $('opt-chain-run-all-btn');
  const copyAllBtn = $('opt-chain-copy-all-btn');
  const exportMdBtn = $('opt-chain-export-md-btn');

  if (!listEl || !editBackdrop || !runBackdrop) {
    return { refresh: async () => {}, isModalOpen: () => false };
  }

  let chainsCache = [];
  let editorSteps = [];
  let runningChain = null;
  let runnerOutputs = [];

  async function refresh() {
    chainsCache = await getChains();
    renderList();
  }

  function renderList() {
    const q = (searchEl?.value || '').trim().toLowerCase();
    const filtered = q
      ? chainsCache.filter(c =>
          c.title.toLowerCase().includes(q)
          || (c.description || '').toLowerCase().includes(q)
          || (c.labels || []).some(l => l.toLowerCase().includes(q))
          || c.steps.some(s => s.title.toLowerCase().includes(q) || s.promptText.toLowerCase().includes(q))
        )
      : chainsCache;

    if (summaryEl) {
      const pinned = chainsCache.filter(c => c.pinned).length;
      summaryEl.textContent = chainsCache.length
        ? `${chainsCache.length} prompt chain${chainsCache.length === 1 ? '' : 's'}${pinned ? ` · ${pinned} pinned` : ''} · synced with Cloud sync when signed in.`
        : 'Create reusable multi-step prompt workflows where each step passes {{prev_output}} to the next.';
    }

    listEl.innerHTML = '';
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'pc-library__empty';
      empty.innerHTML = chainsCache.length
        ? '<strong>No matching chains</strong>Try a different search term.'
        : '<strong>No prompt chains yet</strong>Click “New chain” above or sync your chains from the web workspace.';
      listEl.appendChild(empty);
      return;
    }

    for (const chain of filtered) {
      const card = document.createElement('article');
      card.className = `pc-saved${chain.pinned ? ' pc-saved--pinned' : ''}`;
      const stepPills = chain.steps
        .map((s, idx) => `<span class="pc-badge pc-badge--mono">${idx + 1}. ${escapeHtml(s.title.replace(/^\s*\d+[.):-]\s+/, ''))} → {{${escapeHtml(s.outputVar)}}}</span>`)
        .join('');
      const labels = (chain.labels || []).map(l => `<span class="pc-badge pc-badge--mono">${escapeHtml(l)}</span>`).join('');

      card.innerHTML = `
        <div class="pc-saved__head">
          <div class="pc-saved__head-left">
            <div>
              <h3 class="pc-saved__title">${escapeHtml(chain.title)}</h3>
              <span class="pc-saved__meta">${chain.steps.length} step${chain.steps.length === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div class="pc-saved__actions">
            <button type="button" class="pc-btn pc-btn--primary pc-btn--sm" data-act="run">${icon('zap', { size: 13 })}<span>Run</span></button>
            <button type="button" class="pc-icon-btn${chain.pinned ? ' is-pinned' : ''}" data-act="pin" aria-label="${chain.pinned ? 'Unpin' : 'Pin'} ${escapeHtml(chain.title)}" title="${chain.pinned ? 'Unpin' : 'Pin'}">${icon('pin', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-act="edit" aria-label="Edit ${escapeHtml(chain.title)}" title="Edit">${icon('edit', { size: 14 })}</button>
            <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete ${escapeHtml(chain.title)}" title="Delete">${icon('trash', { size: 14 })}</button>
          </div>
        </div>
        ${chain.description ? `<p class="pc-saved__text">${escapeHtml(chain.description)}</p>` : ''}
        <div class="pc-saved__labels">${stepPills}</div>
        ${labels ? `<div class="pc-saved__labels">${labels}</div>` : ''}
      `;

      card.querySelector('[data-act="run"]').addEventListener('click', () => openRunner(chain));
      card.querySelector('[data-act="pin"]').addEventListener('click', async () => {
        try {
          await writeUserData('upsertChain', { ...chain, pinned: !chain.pinned });
          await refresh();
          toast(chain.pinned ? 'Chain unpinned' : 'Chain pinned', 'neutral');
          onChanged?.();
        } catch (err) {
          toast(err.message, 'danger');
        }
      });
      card.querySelector('[data-act="edit"]').addEventListener('click', () => void openEditor(chain));
      card.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        const deletedCopy = { ...chain, steps: chain.steps.map(s => ({ ...s })) };
        try {
          await writeUserData('deleteChain', chain.id);
          await refresh();
          onChanged?.();
          toast(`Deleted "${chain.title}"`, 'neutral', {
            actionLabel: 'Undo',
            onAction: async () => {
              await writeUserData('upsertChain', deletedCopy);
              await refresh();
              onChanged?.();
              toast(`Restored "${deletedCopy.title}"`);
            }
          });
        } catch (err) {
          toast(err.message, 'danger');
        }
      });

      listEl.appendChild(card);
    }
  }

  /* ------------------------------------------------------------- Editor */
  function readStepsFromDom() {
    return Array.from(stepsEditorEl.querySelectorAll('[data-step-idx]')).map((card, idx) => ({
      id: card.dataset.stepId || `step_${idx + 1}`,
      title: card.querySelector('[data-field="title"]')?.value || `Step ${idx + 1}`,
      framework: card.querySelector('[data-field="framework"]')?.value || 'smart-expand',
      outputVar: card.querySelector('[data-field="outputVar"]')?.value || `step${idx + 1}_output`,
      promptText: card.querySelector('[data-field="promptText"]')?.value || ''
    }));
  }

  async function renderEditorSteps() {
    const [frameworks, library] = await Promise.all([getFrameworks(), getLibrary()]);
    const fwOptions = frameworks.map(f => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.name)}</option>`).join('');
    const libOptions = ['<option value="">Insert from library…</option>', ...library.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.title)}</option>`)].join('');

    stepsEditorEl.innerHTML = '';
    editorSteps.forEach((step, idx) => {
      const card = document.createElement('div');
      card.className = 'pc-opt-chain-step';
      card.dataset.stepIdx = String(idx);
      card.dataset.stepId = step.id || `step_${idx + 1}`;
      card.innerHTML = `
        <div class="pc-opt-chain-step__head">
          <strong>Step ${idx + 1}</strong>
          <div class="pc-btnrow">
            ${library.length ? `<select class="pc-input pc-opt-chain-lib" data-lib="${idx}" aria-label="Insert saved prompt into step ${idx + 1}">${libOptions}</select>` : ''}
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-act="up" ${idx === 0 ? 'disabled' : ''}>Up</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-act="down" ${idx === editorSteps.length - 1 ? 'disabled' : ''}>Down</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm pc-btn--danger-text" data-act="rm" ${editorSteps.length <= 1 ? 'disabled' : ''}>Remove</button>
          </div>
        </div>
        <div class="pc-opt-chain-grid">
          <input type="text" class="pc-input" data-field="title" maxlength="80" placeholder="Step title" value="${escapeHtml(step.title || '')}" aria-label="Step ${idx + 1} title">
          <select class="pc-input" data-field="framework" aria-label="Step ${idx + 1} framework">${fwOptions}</select>
          <input type="text" class="pc-input" data-field="outputVar" maxlength="40" placeholder="output_var" value="${escapeHtml(step.outputVar || `step${idx + 1}_output`)}" aria-label="Step ${idx + 1} output variable">
        </div>
        <textarea class="pc-textarea" data-field="promptText" rows="3" maxlength="12000" placeholder="Use {{prev_output}} to chain from previous step…">${escapeHtml(step.promptText || '')}</textarea>
      `;

      const fwSel = card.querySelector('[data-field="framework"]');
      if (step.framework && frameworks.some(f => f.id === step.framework)) fwSel.value = step.framework;

      const libSel = card.querySelector(`[data-lib="${idx}"]`);
      libSel?.addEventListener('change', () => {
        const picked = library.find(p => p.id === libSel.value);
        if (!picked) return;
        card.querySelector('[data-field="title"]').value = picked.title.slice(0, 80);
        card.querySelector('[data-field="promptText"]').value = idx > 0 && !picked.text.includes('{{prev_output}}')
          ? `${picked.text}\n\nPrevious step output:\n{{prev_output}}`
          : picked.text;
        if (picked.framework && frameworks.some(f => f.id === picked.framework)) fwSel.value = picked.framework;
        libSel.value = '';
      });

      card.querySelector('[data-act="up"]').addEventListener('click', () => {
        editorSteps = readStepsFromDom();
        if (idx <= 0) return;
        [editorSteps[idx - 1], editorSteps[idx]] = [editorSteps[idx], editorSteps[idx - 1]];
        void renderEditorSteps();
      });
      card.querySelector('[data-act="down"]').addEventListener('click', () => {
        editorSteps = readStepsFromDom();
        if (idx >= editorSteps.length - 1) return;
        [editorSteps[idx + 1], editorSteps[idx]] = [editorSteps[idx], editorSteps[idx + 1]];
        void renderEditorSteps();
      });
      card.querySelector('[data-act="rm"]').addEventListener('click', () => {
        editorSteps = readStepsFromDom();
        if (editorSteps.length <= 1) return;
        editorSteps.splice(idx, 1);
        void renderEditorSteps();
      });

      stepsEditorEl.appendChild(card);
    });
  }

  async function openEditor(chain = null) {
    formErrorEl.hidden = true;
    formErrorEl.textContent = '';
    editTitle.textContent = chain ? `Edit · ${chain.title}` : 'New prompt chain';
    editId.value = chain?.id || '';
    titleInput.value = chain?.title || '';
    labelsInput.value = (chain?.labels || []).join(', ');
    descInput.value = chain?.description || '';
    editorSteps = chain?.steps?.length
      ? chain.steps.map(s => ({ ...s }))
      : [
          { id: 'step_1', title: 'Draft', framework: 'smart-expand', outputVar: 'step1_output', promptText: 'Draft a structured plan for {{topic}}.' },
          { id: 'step_2', title: 'Review', framework: 'gc-review', outputVar: 'step2_output', promptText: 'Review and strengthen this plan with edge cases:\n\n{{prev_output}}' }
        ];
    await renderEditorSteps();
    editBackdrop.hidden = false;
    titleInput.focus();
  }

  function closeEditor() {
    editBackdrop.hidden = true;
  }

  /* ------------------------------------------------------------- Runner */
  function readRunInputs() {
    const out = {};
    runVarsEl.querySelectorAll('[data-var]').forEach(el => {
      out[el.dataset.var] = el.value;
    });
    return out;
  }

  function buildMarkdown() {
    if (!runningChain) return '';
    const lines = [`# ${runningChain.title}`, ''];
    runningChain.steps.forEach((step, idx) => {
      lines.push(`## Step ${idx + 1}: ${step.title.replace(/^\s*\d+[.):-]\s+/, '')}`, '', (runnerOutputs[idx] || '_Not run yet._').trim(), '');
    });
    return lines.join('\n');
  }

  function updateExportState() {
    const hasOut = runnerOutputs.some(o => Boolean(o && o.trim()));
    copyAllBtn.disabled = !hasOut;
    exportMdBtn.disabled = !hasOut;
  }

  function renderRunnerSteps() {
    if (!runningChain) return;
    runStepsEl.innerHTML = '';
    runningChain.steps.forEach((step, idx) => {
      const output = runnerOutputs[idx] || '';
      const card = document.createElement('div');
      card.className = 'pc-opt-chain-step';
      card.innerHTML = `
        <div class="pc-opt-chain-step__head">
          <span><strong>${idx + 1}. ${escapeHtml(step.title.replace(/^\s*\d+[.):-]\s+/, ''))}</strong> · <code>{{${escapeHtml(step.outputVar)}}}</code></span>
          <div class="pc-btnrow">
            <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-run="${idx}">Run step</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-copy="${idx}" ${output ? '' : 'disabled'}>Copy</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-save="${idx}" ${output ? '' : 'disabled'}>Save</button>
          </div>
        </div>
        <textarea class="pc-textarea" data-out="${idx}" rows="4" placeholder="Click Run step or Run all steps…">${escapeHtml(output)}</textarea>
      `;
      const ta = card.querySelector(`[data-out="${idx}"]`);
      ta.addEventListener('input', () => {
        runnerOutputs[idx] = ta.value;
        const ok = Boolean(ta.value.trim());
        card.querySelector(`[data-copy="${idx}"]`).disabled = !ok;
        card.querySelector(`[data-save="${idx}"]`).disabled = !ok;
        updateExportState();
      });
      card.querySelector(`[data-run="${idx}"]`).addEventListener('click', () => void runStep(idx));
      card.querySelector(`[data-copy="${idx}"]`).addEventListener('click', async () => {
        if (!runnerOutputs[idx]) return;
        await navigator.clipboard.writeText(runnerOutputs[idx]).catch(() => {});
        toast(`Copied Step ${idx + 1}`);
      });
      card.querySelector(`[data-save="${idx}"]`).addEventListener('click', async () => {
        if (!runningChain || !runnerOutputs[idx]?.trim()) return;
        try {
          await writeUserData('saveToLibrary', {
            title: `${runningChain.title} · ${step.title}`,
            text: runnerOutputs[idx],
            original: step.promptText,
            framework: step.framework,
            engine: 'offline',
            labels: [...(runningChain.labels || []), 'chain']
          });
          await onLibraryChanged?.();
          onChanged?.();
          toast('Saved step output to library');
        } catch (err) {
          toast(err.message, 'danger');
        }
      });
      runStepsEl.appendChild(card);
    });
    updateExportState();
  }

  async function runStep(idx) {
    if (!runningChain) return;
    const step = runningChain.steps[idx];
    if (!step) return;
    const frameworks = await getFrameworks();
    const initialValues = readRunInputs();
    const stepOutputs = {};
    let prevOutput = '';
    for (let i = 0; i < idx; i++) {
      const out = runnerOutputs[i] || '';
      stepOutputs[sanitizeOutputVar(runningChain.steps[i].outputVar, i)] = out;
      prevOutput = out;
    }
    const res = runOfflineChainStep(step, { initialValues, stepOutputs, prevOutput, frameworks });
    runnerOutputs[idx] = res.optimizedPrompt;
    renderRunnerSteps();
  }

  function openRunner(chain) {
    runningChain = chain;
    runnerOutputs = chain.steps.map(() => '');
    runTitle.textContent = `Run · ${chain.title}`;
    runDesc.textContent = chain.description || `${chain.steps.length} chained steps`;
    runVarsEl.innerHTML = '';

    for (const v of extractChainInputVariables(chain)) {
      const wrap = document.createElement('div');
      wrap.className = 'pc-field';
      const id = `opt-cvar-${v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      wrap.innerHTML = `<label class="pc-field__label" for="${id}">${escapeHtml(v.name)}</label>`;
      if (v.type === 'select' && v.options.length) {
        const sel = document.createElement('select');
        sel.id = id;
        sel.className = 'pc-input';
        sel.dataset.var = v.name;
        sel.innerHTML = v.options.map(o => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
        sel.value = v.defaultValue || v.options[0];
        wrap.appendChild(sel);
      } else {
        const inp = document.createElement('input');
        inp.id = id;
        inp.className = 'pc-input';
        inp.dataset.var = v.name;
        inp.value = v.defaultValue || '';
        inp.placeholder = `Value for {{${v.name}}}`;
        wrap.appendChild(inp);
      }
      runVarsEl.appendChild(wrap);
    }

    renderRunnerSteps();
    runBackdrop.hidden = false;
  }

  function closeRunner() {
    runningChain = null;
    runBackdrop.hidden = true;
  }

  // Events
  searchEl?.addEventListener('input', renderList);
  newBtn?.addEventListener('click', () => void openEditor(null));
  editClose?.addEventListener('click', closeEditor);
  editCancel?.addEventListener('click', closeEditor);
  editBackdrop.addEventListener('click', e => { if (e.target === editBackdrop) closeEditor(); });

  addStepBtn?.addEventListener('click', () => {
    editorSteps = readStepsFromDom();
    if (editorSteps.length >= CHAIN_LIMITS.STEPS_MAX) {
      toast(`Up to ${CHAIN_LIMITS.STEPS_MAX} steps per chain`, 'neutral');
      return;
    }
    const n = editorSteps.length + 1;
    editorSteps.push({
      id: `step_${n}_${Math.random().toString(36).slice(2, 5)}`,
      title: `Step ${n}`,
      framework: 'smart-expand',
      outputVar: `step${n}_output`,
      promptText: 'Continue from the previous output:\n\n{{prev_output}}'
    });
    void renderEditorSteps();
  });

  editForm?.addEventListener('submit', async e => {
    e.preventDefault();
    formErrorEl.hidden = true;
    const steps = readStepsFromDom();
    const payload = {
      ...(editId.value ? { id: editId.value } : {}),
      title: titleInput.value,
      labels: labelsInput.value,
      description: descInput.value,
      steps
    };
    try {
      await writeUserData('upsertChain', payload);
      closeEditor();
      await refresh();
      onChanged?.();
      toast(editId.value ? 'Prompt chain updated' : 'Prompt chain created');
    } catch (err) {
      formErrorEl.textContent = err.message;
      formErrorEl.hidden = false;
    }
  });

  runClose?.addEventListener('click', closeRunner);
  runCancel?.addEventListener('click', closeRunner);
  runBackdrop.addEventListener('click', e => { if (e.target === runBackdrop) closeRunner(); });

  runAllBtn?.addEventListener('click', async () => {
    if (!runningChain) return;
    for (let i = 0; i < runningChain.steps.length; i++) {
      await runStep(i);
    }
    toast(`Completed ${runningChain.steps.length} steps`);
  });

  copyAllBtn?.addEventListener('click', async () => {
    const md = buildMarkdown();
    if (!md) return;
    await navigator.clipboard.writeText(md).catch(() => {});
    toast('Copied chain run as Markdown');
  });

  exportMdBtn?.addEventListener('click', () => {
    if (!runningChain) return;
    const md = buildMarkdown();
    if (!md) return;
    const slug = runningChain.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '') || 'chain';
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-run.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Exported Markdown');
  });

  return {
    refresh,
    isModalOpen: () => !editBackdrop.hidden || !runBackdrop.hidden
  };
}
