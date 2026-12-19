/**
 * Local folder & public GitHub repository code context picker for the web workspace.
 * Reuses shared/repo-context.js; keeps all file contents strictly in memory
 * (never saved to localStorage, optimization history, or Firestore).
 */

import {
  localSnapshot,
  githubSnapshot,
  readSource,
  relatedPaths,
  rankedPaths,
  composeBundle,
  MAX_FILES
} from '../shared/repo-context.js';
import { escapeHtml } from '../shared/select.js';
import { $, toast } from './ui-helpers';

export type RepoSnapshot = ReturnType<typeof localSnapshot>;
export type RepoSelectedSource = Awaited<ReturnType<typeof readSource>>;
export type RepoBundle = ReturnType<typeof composeBundle>;

const TASK_PRESETS: Record<string, string> = {
  review: 'Review these files for bugs, security risks, and maintainability gaps. Prioritize concrete fixes with file references.',
  debug: 'Trace the likely root cause in these files and explain the exact reproduction path and minimal fix.',
  tests: 'Write focused unit tests covering core flows and edge cases for the attached files.',
  explain: 'Explain the architecture, data flow, and key invariants across the attached files concisely.'
};

export interface RepoContextController {
  open: () => void;
  close: () => void;
  clear: () => void;
  getSelectedCount: () => number;
  getSummary: () => string;
  buildCodeContext: (promptText: string) => Promise<RepoBundle | null>;
}

export interface RepoContextDeps {
  getPromptText: () => string;
  onInsertPreset: (text: string) => void;
  onChange: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function initRepoContextUI(deps: RepoContextDeps): RepoContextController {
  let snapshot: RepoSnapshot | null = null;
  let loadController: AbortController | null = null;
  const selected = new Map<string, RepoSelectedSource>();

  const setError = (msg = '') => {
    const el = $('repo-error-msg');
    el.textContent = msg;
    el.hidden = !msg;
  };

  const setStatus = (msg = '') => {
    $('repo-status-msg').textContent = msg;
  };

  const getBudget = () => Number($<HTMLSelectElement>('repo-budget-select').value) || 4000;

  const getSummary = () => {
    if (!snapshot || !selected.size) return '';
    return `${snapshot.label} · ${selected.size} file${selected.size === 1 ? '' : 's'} attached (in-memory only, secrets redacted)`;
  };

  const updateActionButtons = () => {
    const hasSelection = Boolean(snapshot && selected.size);
    $<HTMLButtonElement>('repo-preview-btn').disabled = !hasSelection;
    $<HTMLButtonElement>('repo-copy-btn').disabled = !hasSelection;
    $<HTMLButtonElement>('repo-attach-btn').disabled = !hasSelection;

    const relatedBtn = $<HTMLButtonElement>('repo-related-btn');
    if (snapshot && selected.size) {
      const related = relatedPaths(selected, snapshot.entries);
      relatedBtn.hidden = !related.size;
      if (related.size) {
        relatedBtn.textContent = `+ ${related.size} related import${related.size === 1 ? '' : 's'}`;
      }
    } else {
      relatedBtn.hidden = true;
    }

    const stats = $('repo-selection-stats');
    if (!snapshot) {
      stats.textContent = '';
    } else {
      stats.textContent = `${selected.size} of ${MAX_FILES} max files selected · ${snapshot.entries.size} indexed`;
    }
  };

  const renderFileList = () => {
    const listEl = $('repo-file-list');
    listEl.innerHTML = '';
    if (!snapshot) {
      $('repo-browser').hidden = true;
      updateActionButtons();
      return;
    }
    $('repo-browser').hidden = false;

    const query = $<HTMLInputElement>('repo-file-search').value.trim();
    const related = relatedPaths(selected, snapshot.entries);
    const ranked = rankedPaths(snapshot.entries, deps.getPromptText(), related, query);

    const visible = ranked.slice(0, 120);
    if (!visible.length) {
      listEl.innerHTML = '<div class="pc-cmd-empty">No matching source files.</div>';
      updateActionButtons();
      return;
    }

    for (const item of visible) {
      const entry = snapshot.entries.get(item.path);
      const checked = selected.has(item.path);
      const row = document.createElement('label');
      row.className = 'pc-repo-file-item';
      row.innerHTML = `
        <input type="checkbox" ${checked ? 'checked' : ''}>
        <span class="pc-repo-file-item__path" title="${escapeHtml(item.path)}">${escapeHtml(item.path)}</span>
        <span class="pc-repo-file-item__size">${entry ? formatBytes(entry.size) : ''}</span>
      `;
      const input = row.querySelector<HTMLInputElement>('input')!;
      input.addEventListener('change', async () => {
        if (!snapshot) return;
        if (input.checked) {
          if (selected.size >= MAX_FILES) {
            input.checked = false;
            toast(`Up to ${MAX_FILES} files can be attached at once`, 'neutral');
            return;
          }
          input.disabled = true;
          try {
            const source = await readSource(snapshot, item.path);
            selected.set(item.path, source);
            setError('');
          } catch (err) {
            input.checked = false;
            setError(err instanceof Error ? err.message : 'Could not read selected file.');
            return;
          } finally {
            input.disabled = false;
          }
        } else {
          selected.delete(item.path);
        }
        $('repo-preview-wrap').hidden = true;
        updateActionButtons();
        deps.onChange();
      });
      listEl.appendChild(row);
    }
    updateActionButtons();
  };

  const setSourceTab = (next: 'local' | 'github') => {
    const localBtn = $<HTMLButtonElement>('repo-tab-local');
    const ghBtn = $<HTMLButtonElement>('repo-tab-github');
    localBtn.classList.toggle('is-active', next === 'local');
    localBtn.setAttribute('aria-pressed', String(next === 'local'));
    ghBtn.classList.toggle('is-active', next === 'github');
    ghBtn.setAttribute('aria-pressed', String(next === 'github'));
    $('repo-local-pane').hidden = next !== 'local';
    $('repo-github-form').hidden = next !== 'github';
    setError('');
  };

  const buildCodeContext = async (promptText: string): Promise<RepoBundle | null> => {
    if (!snapshot || !selected.size) return null;
    return composeBundle({
      prompt: promptText.trim(),
      label: snapshot.label,
      selected,
      patch: false,
      budget: getBudget()
    });
  };

  const open = () => {
    setError('');
    $('repo-modal-backdrop').hidden = false;
    renderFileList();
  };

  const close = () => {
    loadController?.abort();
    loadController = null;
    $('repo-modal-backdrop').hidden = true;
  };

  const clear = () => {
    snapshot = null;
    selected.clear();
    $('repo-source-label').textContent = 'No folder loaded yet';
    $('repo-preview-wrap').hidden = true;
    $('repo-preview').textContent = '';
    setStatus('');
    setError('');
    renderFileList();
    deps.onChange();
  };

  // Wire events
  $('repo-modal-close').addEventListener('click', close);
  $('repo-modal-cancel').addEventListener('click', close);
  $('repo-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('repo-modal-backdrop')) close();
  });

  $('repo-tab-local').addEventListener('click', () => setSourceTab('local'));
  $('repo-tab-github').addEventListener('click', () => setSourceTab('github'));

  $('repo-pick-folder-btn').addEventListener('click', () => {
    $<HTMLInputElement>('repo-folder-input').click();
  });

  $('repo-folder-input').addEventListener('change', e => {
    const fileList = (e.currentTarget as HTMLInputElement).files;
    if (!fileList || !fileList.length) return;
    setError('');
    try {
      const files = Array.from(fileList);
      const next = localSnapshot(files);
      snapshot = next;
      selected.clear();
      const skippedCount = Math.max(0, files.length - next.entries.size);
      $('repo-source-label').textContent = `${next.label} (${next.entries.size} readable files)`;
      setStatus(
        skippedCount
          ? `Loaded ${next.entries.size} files (${skippedCount} binary/ignored skipped).`
          : `Loaded ${next.entries.size} files from ${next.label}.`
      );
      $('repo-preview-wrap').hidden = true;
      renderFileList();
      deps.onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not index the selected folder.');
    } finally {
      $<HTMLInputElement>('repo-folder-input').value = '';
    }
  });

  $('repo-github-form').addEventListener('submit', async e => {
    e.preventDefault();
    const repoName = $<HTMLInputElement>('repo-gh-name').value.trim();
    const ref = $<HTMLInputElement>('repo-gh-ref').value.trim();
    if (!repoName) {
      setError('Enter a public GitHub repository like owner/repo.');
      return;
    }
    setError('');
    loadController?.abort();
    loadController = new AbortController();
    const btn = $<HTMLButtonElement>('repo-gh-load-btn');
    btn.disabled = true;
    setStatus(`Indexing ${repoName}…`);
    try {
      const next = await githubSnapshot(repoName, ref, loadController.signal);
      snapshot = next;
      selected.clear();
      setStatus(`Indexed ${next.entries.size} source files from ${next.label}.`);
      $('repo-preview-wrap').hidden = true;
      renderFileList();
      deps.onChange();
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'Could not load public GitHub repository.');
        setStatus('');
      }
    } finally {
      btn.disabled = false;
      loadController = null;
    }
  });

  $('repo-file-search').addEventListener('input', renderFileList);
  $('repo-budget-select').addEventListener('change', () => {
    $('repo-preview-wrap').hidden = true;
  });

  $('repo-related-btn').addEventListener('click', async () => {
    if (!snapshot) return;
    const related = [...relatedPaths(selected, snapshot.entries)];
    const room = Math.max(0, MAX_FILES - selected.size);
    const toAdd = related.slice(0, room);
    if (!toAdd.length) return;
    let added = 0;
    for (const filePath of toAdd) {
      try {
        const source = await readSource(snapshot, filePath);
        selected.set(filePath, source);
        added++;
      } catch {
        // Ignore individual unreadable related paths
      }
    }
    renderFileList();
    deps.onChange();
    if (added) toast(`Selected ${added} related file${added === 1 ? '' : 's'}`, 'neutral');
  });

  document.querySelectorAll<HTMLButtonElement>('[data-repo-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.repoPreset || '';
      const text = TASK_PRESETS[key];
      if (!text) return;
      deps.onInsertPreset(text);
      toast(`Loaded “${btn.textContent}” prompt into draft`, 'neutral');
    });
  });

  $('repo-preview-btn').addEventListener('click', async () => {
    setError('');
    try {
      const bundle = await buildCodeContext(deps.getPromptText());
      if (!bundle) return;
      $('repo-preview').textContent = bundle.text;
      $('repo-preview-wrap').hidden = false;
      const redactedNote = bundle.redacted ? ' · secrets redacted' : '';
      const budgetNote = bundle.over ? ' · over token budget' : '';
      setStatus(`Bundle ready: ${selected.size} file${selected.size === 1 ? '' : 's'} (~${bundle.tokens} tokens)${redactedNote}${budgetNote}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not compose code bundle.');
    }
  });

  $('repo-copy-btn').addEventListener('click', async () => {
    setError('');
    try {
      const bundle = await buildCodeContext(deps.getPromptText());
      if (!bundle) return;
      await navigator.clipboard.writeText(bundle.text);
      toast(`Copied prompt + ${selected.size} file${selected.size === 1 ? '' : 's'} (~${bundle.tokens} tok)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not copy bundle.');
    }
  });

  $('repo-attach-btn').addEventListener('click', () => {
    deps.onChange();
    close();
    toast(`Attached ${selected.size} file${selected.size === 1 ? '' : 's'} as in-memory context`);
  });

  return {
    open,
    close,
    clear,
    getSelectedCount: () => selected.size,
    getSummary,
    buildCodeContext
  };
}
