/**
 * Prompt Library tab controller:
 * - Search, label/pinned filters, multi-select bulk actions
 * - Prompt editor modal, typed template variables & presets modal
 * - Version history diff & rollback modal, JSON backup export/import modal
 */

import { icon } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import { collectLabels, filterLibrary, validateBackupPayload } from '../shared/library.js';
import { computeLineDiff } from '../shared/scorer.js';
import { parseTemplateVariables, fillTemplate } from '../shared/templates.js';
import {
  loadSettings,
  buildSafePortablePreferencesForBackup,
  loadLibrary,
  loadFrameworks,
  loadChains,
  createLocalPrompt,
  updateLocalPrompt,
  restoreLocalPromptVersion,
  duplicateLocalPrompt,
  togglePinLocalPrompt,
  bulkApplyTagsLocal,
  bulkPinLocal,
  deleteLocalPrompt,
  restoreDeletedPrompts,
  loadAllPresets,
  loadPresetsForPrompt,
  savePresetForPrompt,
  deletePresetForPrompt,
  applyBackupImport,
  type SavedPromptItem,
  type VariablePreset
} from './local-store';
import { $, toast, bindListboxKeyboard } from './ui-helpers';
import { getFrameworkDisplayName } from './prompt-ux';

export interface LibraryViewDeps {
  onCountChanged: () => void;
  onOpenDraftInOptimizer: (draft: string) => void;
  onImportApplied: (hasPrefs: boolean) => void;
  isSignedIn: () => boolean;
  scheduleAutoSync: (reason: string) => void;
}

export interface LibraryViewController {
  render: () => void;
  openPromptModal: (entry?: SavedPromptItem | null) => void;
  closePromptModal: () => void;
  openVarModal: (item: SavedPromptItem) => void;
  closeVarModal: () => void;
  closeVersionModal: () => void;
  closeImportModal: () => void;
}

export function initLibraryView(deps: LibraryViewDeps): LibraryViewController {
  let activeLabel = '';
  let pinnedOnlyFilter = false;
  const selectedIds = new Set<string>();
  let activeFillTemplate: SavedPromptItem | null = null;
  let activeVersionPromptId = '';
  let selectedVersionId = '';
  let pendingBackup: ReturnType<typeof validateBackupPayload> | null = null;

  function renderBulkBar(filteredIds: string[]) {
    const bar = $('lib-bulk-bar');
    const count = selectedIds.size;
    bar.hidden = count === 0;
    $('lib-bulk-count').textContent = `${count} selected`;

    const selAllBtn = $<HTMLButtonElement>('lib-select-all-btn');
    const allFilteredSelected = filteredIds.length > 0 && filteredIds.every(id => selectedIds.has(id));
    selAllBtn.textContent = allFilteredSelected ? 'Deselect all' : 'Select all';
    selAllBtn.disabled = filteredIds.length === 0;

    const entries = loadLibrary();
    const anyUnpinned = [...selectedIds].some(id => !entries.find(e => e.id === id)?.pinned);
    $('lib-bulk-pin').textContent = anyUnpinned ? 'Pin' : 'Unpin';
  }

  function render() {
    const entries = loadLibrary();
    const existingIdSet = new Set(entries.map(e => e.id));
    for (const id of [...selectedIds]) {
      if (!existingIdSet.has(id)) selectedIds.delete(id);
    }

    const query = $<HTMLInputElement>('lib-search').value;
    const labels = collectLabels(entries);
    if (activeLabel && !labels.some(l => l.label.toLowerCase() === activeLabel.toLowerCase())) {
      activeLabel = '';
    }

    const pinnedCount = entries.filter(e => e.pinned).length;
    const labelContainer = $('lib-labels');
    labelContainer.innerHTML = '';
    if (entries.length) {
      const allChip = document.createElement('button');
      allChip.type = 'button';
      allChip.className = 'pc-label-chip';
      allChip.textContent = `All (${entries.length})`;
      allChip.setAttribute('aria-pressed', String(!activeLabel && !pinnedOnlyFilter));
      allChip.addEventListener('click', () => {
        activeLabel = '';
        pinnedOnlyFilter = false;
        render();
      });
      labelContainer.appendChild(allChip);

      if (pinnedCount > 0 || pinnedOnlyFilter) {
        const pinChip = document.createElement('button');
        pinChip.type = 'button';
        pinChip.className = 'pc-label-chip';
        pinChip.innerHTML = `${icon('pin', { size: 11 })}<span>Pinned (${pinnedCount})</span>`;
        pinChip.setAttribute('aria-pressed', String(pinnedOnlyFilter));
        pinChip.addEventListener('click', () => {
          pinnedOnlyFilter = !pinnedOnlyFilter;
          render();
        });
        labelContainer.appendChild(pinChip);
      }

      for (const item of labels) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'pc-label-chip';
        chip.textContent = `${item.label} (${item.count})`;
        const pressed = activeLabel.toLowerCase() === item.label.toLowerCase();
        chip.setAttribute('aria-pressed', String(pressed));
        chip.addEventListener('click', () => {
          activeLabel = pressed ? '' : item.label;
          render();
        });
        labelContainer.appendChild(chip);
      }
    }

    let filtered: SavedPromptItem[] = filterLibrary(entries, { query, label: activeLabel });
    if (pinnedOnlyFilter) {
      filtered = filtered.filter(item => Boolean(item.pinned));
    }

    renderBulkBar(filtered.map(item => item.id));

    $('lib-summary').textContent = entries.length
      ? `${entries.length} saved prompt${entries.length === 1 ? '' : 's'}${pinnedCount ? ` · ${pinnedCount} pinned` : ''} · ${deps.isSignedIn() ? 'Cloud sync enabled' : 'Saved locally in this browser'}`
      : 'No saved prompts yet. Add your first reusable prompt to start building your library.';

    const listEl = $('lib-list');
    listEl.innerHTML = '';

    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'pc-library__empty';
      empty.innerHTML = entries.length
        ? '<strong>No matching prompts</strong>Try a different search term or clear the active filter.'
        : '<strong>Your prompt library is empty</strong>Click “New prompt” above or save an output from the Prompt optimizer.';
      listEl.appendChild(empty);
      deps.onCountChanged();
      return;
    }

    const frameworks = loadFrameworks();

    for (const item of filtered) {
      const card = document.createElement('article');
      card.className = `pc-saved${item.pinned ? ' is-pinned' : ''}${selectedIds.has(item.id) ? ' is-selected' : ''}`;
      const fwLabel = getFrameworkDisplayName(item.framework || 'custom', frameworks);
      const updatedStr = item.updatedAt ? new Date(item.updatedAt).toLocaleDateString() : '';
      const vars = parseTemplateVariables(item.text);
      const verCount = Array.isArray(item.versions) ? item.versions.length : 0;

      const metaParts: string[] = [escapeHtml(fwLabel)];
      if (updatedStr) metaParts.push(escapeHtml(updatedStr));
      if (vars.length) {
        metaParts.push(
          `<span class="po-inline-meta__accent" title="Typed variables: ${escapeHtml(vars.map(v => v.raw).join(', '))}">${vars.length} variable${vars.length === 1 ? '' : 's'}</span>`
        );
      }
      if (verCount > 0) {
        metaParts.push(`<span title="${verCount} saved snapshot${verCount === 1 ? '' : 's'}">v${verCount + 1}</span>`);
      }
      if ((item.labels || []).length) {
        metaParts.push(escapeHtml((item.labels || []).join(', ')));
      }

      card.innerHTML = `
        <div class="pc-saved__head">
          <div class="pc-saved__lead">
            <input type="checkbox" class="pc-saved__check" data-act="select" ${selectedIds.has(item.id) ? 'checked' : ''} aria-label="Select '${escapeHtml(item.title)}'">
            <div class="pc-saved__title-block">
              <h3 class="pc-saved__title">${escapeHtml(item.title)}</h3>
              <span class="pc-saved__meta">${metaParts.join(' · ')}</span>
            </div>
          </div>
          <div class="pc-saved__actions">
            ${vars.length
              ? '<button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="fill">Fill</button>'
              : '<button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" data-act="use">Use</button>'}
            <button type="button" class="pc-icon-btn" data-act="copy" aria-label="Copy '${escapeHtml(item.title)}'" title="Copy">
              ${icon('copy', { size: 14 })}
            </button>
            <details class="pc-card-menu">
              <summary class="pc-card-menu__trigger" aria-label="More actions for '${escapeHtml(item.title)}'" title="More actions">⋯</summary>
              <div class="pc-card-menu__list" role="menu">
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="pin">
                  ${icon('pin', { size: 13 })}
                  <span>${item.pinned ? 'Unpin' : 'Pin to top'}</span>
                </button>
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="edit">
                  ${icon('edit', { size: 13 })}
                  <span>Edit</span>
                </button>
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="duplicate">
                  ${icon('copy', { size: 13 })}
                  <span>Duplicate</span>
                </button>
                <button type="button" class="pc-card-menu__item" role="menuitem" data-act="versions">
                  ${icon('clock', { size: 13 })}
                  <span>Versions${verCount ? ` (${verCount})` : ''}</span>
                </button>
                <button type="button" class="pc-card-menu__item pc-card-menu__item--danger" role="menuitem" data-act="delete">
                  ${icon('trash', { size: 13 })}
                  <span>Delete</span>
                </button>
              </div>
            </details>
          </div>
        </div>
        <p class="pc-saved__text">${escapeHtml(String(item.text ?? '').replace(/\n{2,}/g, '\n'))}</p>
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

      card.querySelector<HTMLInputElement>('[data-act="select"]')!.addEventListener('change', e => {
        const checked = (e.currentTarget as HTMLInputElement).checked;
        if (checked) selectedIds.add(item.id);
        else selectedIds.delete(item.id);
        card.classList.toggle('is-selected', checked);
        renderBulkBar(filtered.map(f => f.id));
      });

      card.querySelector('[data-act="fill"]')?.addEventListener('click', () => openVarModal(item));
      card.querySelector('[data-act="use"]')?.addEventListener('click', () => {
        deps.onOpenDraftInOptimizer(item.text);
        toast('Loaded into Optimizer');
      });
      card.querySelector('[data-act="pin"]')!.addEventListener('click', () => {
        closeMenu();
        const next = togglePinLocalPrompt(item.id);
        render();
        toast(next.pinned ? 'Pinned to top' : 'Unpinned', 'neutral');
        deps.scheduleAutoSync('pin update');
      });
      card.querySelector('[data-act="versions"]')!.addEventListener('click', () => {
        closeMenu();
        openVersionModal(item);
      });
      card.querySelector('[data-act="duplicate"]')!.addEventListener('click', () => {
        closeMenu();
        try {
          const copy = duplicateLocalPrompt(item.id);
          render();
          toast(`Duplicated as "${copy.title}"`);
          deps.scheduleAutoSync('duplicate');
        } catch (error) {
          toast((error as Error).message, 'danger');
        }
      });
      card.querySelector('[data-act="copy"]')!.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.text);
          toast('Prompt copied to clipboard');
        } catch {
          toast('Could not access clipboard', 'neutral');
        }
      });
      card.querySelector('[data-act="edit"]')!.addEventListener('click', () => {
        closeMenu();
        openPromptModal(item);
      });
      card.querySelector('[data-act="delete"]')!.addEventListener('click', () => {
        closeMenu();
        const deletedCopy = { ...item };
        deleteLocalPrompt(item.id);
        selectedIds.delete(item.id);
        render();
        toast(`Deleted "${item.title}"`, 'neutral', {
          actionLabel: 'Undo',
          onAction: () => {
            restoreDeletedPrompts([deletedCopy]);
            render();
            toast(`Restored "${deletedCopy.title}"`);
            deps.scheduleAutoSync('prompt restore');
          }
        });
        deps.scheduleAutoSync('prompt deletion');
      });

      listEl.appendChild(card);
    }
    deps.onCountChanged();
  }

  function openPromptModal(entry: SavedPromptItem | null = null) {
    const errEl = $('prompt-form-error');
    errEl.hidden = true;
    errEl.textContent = '';

    $('prompt-modal-title').textContent = entry ? `Edit · ${entry.title}` : 'New saved prompt';
    $<HTMLInputElement>('prompt-edit-id').value = entry?.id || '';
    $<HTMLInputElement>('prompt-title-input').value = entry?.title || '';
    $<HTMLInputElement>('prompt-labels-input').value = (entry?.labels || []).join(', ');
    $<HTMLTextAreaElement>('prompt-text-input').value = entry?.text || '';

    $('prompt-modal-backdrop').hidden = false;
    $<HTMLInputElement>('prompt-title-input').focus();
  }

  function closePromptModal() {
    $('prompt-modal-backdrop').hidden = true;
  }

  /* ------------------------------------------- Typed Template Vars & Presets */
  function readVarValuesFromModal(): Record<string, string> {
    const values: Record<string, string> = {};
    $('var-fields').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-var]').forEach(el => {
      values[el.dataset.var!] = el.value;
    });
    return values;
  }

  function applyVarValuesToModal(values: Record<string, string>) {
    $('var-fields').querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[data-var]').forEach(el => {
      const key = el.dataset.var!;
      if (Object.hasOwn(values, key)) el.value = values[key];
    });
  }

  function renderPresetSelect(promptId: string, activePresetId = '') {
    const presets = loadPresetsForPrompt(promptId);
    const sel = $<HTMLSelectElement>('var-preset-select');
    sel.innerHTML = [
      '<option value="">Load preset…</option>',
      ...presets.map(p => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    ].join('');
    sel.value = activePresetId && presets.some(p => p.id === activePresetId) ? activePresetId : '';
    $('var-preset-delete').hidden = !sel.value;
  }

  function openVarModal(item: SavedPromptItem) {
    const vars = parseTemplateVariables(item.text);
    if (!vars.length) return;
    activeFillTemplate = item;
    $('var-modal-title').textContent = `Fill · ${item.title}`;
    $<HTMLInputElement>('var-preset-name').value = '';
    renderPresetSelect(item.id);

    const container = $('var-fields');
    container.innerHTML = '';

    const updatePreview = () => {
      $('var-preview').textContent = fillTemplate(item.text, readVarValuesFromModal());
    };

    vars.forEach((v, idx) => {
      const field = document.createElement('div');
      field.className = 'pc-field';
      const id = `var-inp-${v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${idx}`;
      const labelHtml = `<label class="pc-field__label" for="${id}">${escapeHtml(v.name)}${v.defaultValue ? ` <span class="pc-field__hint">· default: ${escapeHtml(v.defaultValue)}</span>` : ''}</label>`;

      let control: HTMLElement;
      if (v.type === 'select' && v.options.length) {
        const sel = document.createElement('select');
        sel.id = id;
        sel.className = 'pc-input';
        sel.dataset.var = v.name;
        sel.innerHTML = v.options.map(opt => `<option value="${escapeHtml(opt)}">${escapeHtml(opt)}</option>`).join('');
        sel.value = v.defaultValue || v.options[0];
        sel.addEventListener('change', updatePreview);
        control = sel;
      } else if (v.type === 'textarea') {
        const ta = document.createElement('textarea');
        ta.id = id;
        ta.className = 'pc-textarea';
        ta.rows = 3;
        ta.dataset.var = v.name;
        ta.value = v.defaultValue;
        ta.placeholder = `Enter ${v.name}…`;
        ta.addEventListener('input', updatePreview);
        control = ta;
      } else {
        const inp = document.createElement('input');
        inp.type = v.type === 'number' ? 'number' : v.type === 'date' ? 'date' : 'text';
        inp.id = id;
        inp.className = 'pc-input';
        inp.dataset.var = v.name;
        inp.value = v.defaultValue;
        inp.autocomplete = 'off';
        if (v.type === 'text') inp.placeholder = `Value for {{${v.name}}}`;
        inp.addEventListener('input', updatePreview);
        control = inp;
      }

      field.innerHTML = labelHtml;
      field.appendChild(control);
      container.appendChild(field);
    });
    updatePreview();
    $('var-modal-backdrop').hidden = false;
    container.querySelector<HTMLElement>('input, textarea, select')?.focus();
  }

  function closeVarModal() {
    activeFillTemplate = null;
    $('var-modal-backdrop').hidden = true;
  }

  /* ------------------------------------------- Version History & Rollback UI */
  function renderVersionModalBody(prompt: SavedPromptItem) {
    const versions = Array.isArray(prompt.versions) ? prompt.versions : [];
    const emptyEl = $('ver-empty');
    const layoutEl = $('ver-layout');
    const restoreBtn = $<HTMLButtonElement>('ver-restore-btn');

    if (!versions.length) {
      emptyEl.hidden = false;
      layoutEl.hidden = true;
      restoreBtn.disabled = true;
      return;
    }
    emptyEl.hidden = true;
    layoutEl.hidden = false;
    if (!versions.some(v => v.id === selectedVersionId)) {
      selectedVersionId = versions[0].id;
    }

    const listEl = $('ver-list');
    listEl.innerHTML = '';
    versions.forEach((ver, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      const isActive = ver.id === selectedVersionId;
      btn.className = `pc-ver-item${isActive ? ' is-active' : ''}`;
      btn.setAttribute('aria-selected', String(isActive));
      const dateStr = new Date(ver.savedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      btn.innerHTML = `
        <strong>Snapshot ${versions.length - idx}${ver.note ? ` · ${escapeHtml(ver.note)}` : ''}</strong>
        <small>${escapeHtml(dateStr)} · ${escapeHtml(ver.title)}</small>
      `;
      btn.addEventListener('click', () => {
        selectedVersionId = ver.id;
        renderVersionModalBody(prompt);
      });
      listEl.appendChild(btn);
    });

    const activeVer = versions.find(v => v.id === selectedVersionId) || versions[0];
    const lines = computeLineDiff(prompt.text, activeVer.text);
    const added = lines.filter(l => l.type === 'add').length;
    const removed = lines.filter(l => l.type === 'del').length;
    $('ver-diff-meta').textContent = `+${added} / -${removed} lines`;
    $('ver-diff-view').innerHTML = lines
      .map(l => {
        const prefix = l.type === 'add' ? '+ ' : l.type === 'del' ? '- ' : '  ';
        return `<div class="pc-diff-line" data-type="${l.type}">${escapeHtml(prefix + l.text)}</div>`;
      })
      .join('');
    restoreBtn.disabled = false;
  }

  function openVersionModal(item: SavedPromptItem) {
    activeVersionPromptId = item.id;
    selectedVersionId = item.versions?.[0]?.id || '';
    $('ver-modal-title').textContent = `Versions · ${item.title}`;
    renderVersionModalBody(item);
    $('ver-modal-backdrop').hidden = false;
  }

  function closeVersionModal() {
    activeVersionPromptId = '';
    selectedVersionId = '';
    $('ver-modal-backdrop').hidden = true;
  }

  /* ----------------------------------------------------- Backup Import Modal */
  function closeImportModal() {
    pendingBackup = null;
    $('import-modal-backdrop').hidden = true;
    $<HTMLInputElement>('lib-import-file').value = '';
  }

  function openImportModalWithFile(file: File) {
    const errEl = $('import-error');
    const sumEl = $('import-summary');
    const mergeBtn = $<HTMLButtonElement>('import-merge-btn');
    const replaceBtn = $<HTMLButtonElement>('import-replace-btn');
    errEl.hidden = true;
    errEl.textContent = '';

    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = validateBackupPayload(String(reader.result || ''));
        pendingBackup = parsed;
        const parts: string[] = [];
        if (parsed.library.length) parts.push(`${parsed.library.length} prompt${parsed.library.length === 1 ? '' : 's'}`);
        if (parsed.chains?.length) parts.push(`${parsed.chains.length} chain${parsed.chains.length === 1 ? '' : 's'}`);
        if (parsed.frameworks.length) parts.push(`${parsed.frameworks.length} framework${parsed.frameworks.length === 1 ? '' : 's'}`);
        if (parsed.preferences) parts.push('portable preferences');
        if (parsed.presets) parts.push(`${Object.keys(parsed.presets).length} preset group${Object.keys(parsed.presets).length === 1 ? '' : 's'}`);
        sumEl.textContent = `Found ${parts.join(', ')} in “${file.name}”. Choose how to restore.`;
        mergeBtn.disabled = false;
        replaceBtn.disabled = false;
        $('import-modal-backdrop').hidden = false;
      } catch (err) {
        pendingBackup = null;
        sumEl.textContent = `Could not parse “${file.name}”.`;
        errEl.textContent = err instanceof Error ? err.message : 'Invalid backup JSON.';
        errEl.hidden = false;
        mergeBtn.disabled = true;
        replaceBtn.disabled = true;
        $('import-modal-backdrop').hidden = false;
      }
    };
    reader.onerror = () => {
      toast('Could not read backup file', 'danger');
    };
    reader.readAsText(file);
  }

  // Close open card overflow menus when clicking outside
  document.addEventListener('click', e => {
    const target = e.target as Node | null;
    $('lib-list')?.querySelectorAll<HTMLDetailsElement>('.pc-card-menu[open]').forEach(menu => {
      if (target && !menu.contains(target)) menu.open = false;
    });
  });

  // Bind library events
  $('lib-search').addEventListener('input', render);
  $('lib-select-all-btn').addEventListener('click', () => {
    const query = $<HTMLInputElement>('lib-search').value;
    let filtered: SavedPromptItem[] = filterLibrary(loadLibrary(), { query, label: activeLabel });
    if (pinnedOnlyFilter) filtered = filtered.filter(e => Boolean(e.pinned));
    const allSelected = filtered.length > 0 && filtered.every(e => selectedIds.has(e.id));
    if (allSelected) {
      for (const e of filtered) selectedIds.delete(e.id);
    } else {
      for (const e of filtered) selectedIds.add(e.id);
    }
    render();
  });

  $('lib-bulk-add-tag').addEventListener('click', () => {
    const tag = $<HTMLInputElement>('lib-bulk-tag-input').value.trim();
    if (!tag || !selectedIds.size) {
      toast('Enter a tag name first', 'neutral');
      return;
    }
    const changed = bulkApplyTagsLocal([...selectedIds], { add: tag });
    $<HTMLInputElement>('lib-bulk-tag-input').value = '';
    render();
    toast(changed ? `Added “${tag}” to ${changed} prompt${changed === 1 ? '' : 's'}` : 'Tag already present', 'neutral');
    if (changed) deps.scheduleAutoSync('bulk tag');
  });

  $('lib-bulk-rm-tag').addEventListener('click', () => {
    const tag = $<HTMLInputElement>('lib-bulk-tag-input').value.trim();
    if (!tag || !selectedIds.size) {
      toast('Enter a tag name to remove', 'neutral');
      return;
    }
    const changed = bulkApplyTagsLocal([...selectedIds], { remove: tag });
    $<HTMLInputElement>('lib-bulk-tag-input').value = '';
    render();
    toast(changed ? `Removed “${tag}” from ${changed} prompt${changed === 1 ? '' : 's'}` : 'Tag not found on selected prompts', 'neutral');
    if (changed) deps.scheduleAutoSync('bulk tag removal');
  });

  $('lib-bulk-pin').addEventListener('click', () => {
    if (!selectedIds.size) return;
    const entries = loadLibrary();
    const shouldPin = [...selectedIds].some(id => !entries.find(e => e.id === id)?.pinned);
    const changed = bulkPinLocal([...selectedIds], shouldPin);
    render();
    toast(shouldPin ? `Pinned ${changed} prompt${changed === 1 ? '' : 's'}` : `Unpinned ${changed} prompt${changed === 1 ? '' : 's'}`, 'neutral');
    if (changed) deps.scheduleAutoSync('bulk pin');
  });

  $('lib-bulk-delete').addEventListener('click', () => {
    if (!selectedIds.size) return;
    const all = loadLibrary();
    const deletedEntries = all.filter(item => selectedIds.has(item.id)).map(item => ({ ...item }));
    let deleted = 0;
    for (const item of deletedEntries) {
      if (deleteLocalPrompt(item.id)) deleted++;
    }
    selectedIds.clear();
    render();
    if (deleted) {
      toast(`Deleted ${deleted} prompt${deleted === 1 ? '' : 's'}`, 'neutral', {
        actionLabel: 'Undo',
        onAction: () => {
          restoreDeletedPrompts(deletedEntries);
          render();
          toast(`Restored ${deletedEntries.length} prompt${deletedEntries.length === 1 ? '' : 's'}`);
          deps.scheduleAutoSync('bulk restore');
        }
      });
      deps.scheduleAutoSync('bulk deletion');
    }
  });

  $('lib-bulk-clear').addEventListener('click', () => {
    selectedIds.clear();
    render();
  });

  // Prompt Editor Modal
  $('new-prompt-btn').addEventListener('click', () => openPromptModal(null));
  $('prompt-modal-close').addEventListener('click', closePromptModal);
  $('prompt-modal-cancel').addEventListener('click', closePromptModal);
  $('prompt-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('prompt-modal-backdrop')) closePromptModal();
  });

  $('prompt-form').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = $('prompt-form-error');
    const editId = $<HTMLInputElement>('prompt-edit-id').value;
    const title = $<HTMLInputElement>('prompt-title-input').value;
    const labels = $<HTMLInputElement>('prompt-labels-input').value;
    const text = $<HTMLTextAreaElement>('prompt-text-input').value;

    try {
      if (editId) updateLocalPrompt(editId, { title, text, labels });
      else createLocalPrompt({ title, text, labels, framework: 'smart-expand', engine: 'offline' });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closePromptModal();
    render();
    toast(editId ? 'Prompt updated (previous version saved)' : 'Prompt saved');
    deps.scheduleAutoSync(editId ? 'prompt edit' : 'new prompt');
  });

  // Backup Export & Import
  $('lib-export-btn').addEventListener('click', () => {
    try {
      const payload = {
        schemaVersion: 2,
        exportedAt: new Date().toISOString(),
        library: loadLibrary(),
        chains: loadChains(),
        frameworks: loadFrameworks(),
        preferences: buildSafePortablePreferencesForBackup(),
        presets: loadAllPresets()
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `promptoptimizer-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Exported library, chains, frameworks, presets & preferences');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Export failed', 'danger');
    }
  });

  $('lib-import-btn').addEventListener('click', () => {
    $<HTMLInputElement>('lib-import-file').click();
  });
  $('lib-import-file').addEventListener('change', e => {
    const file = (e.currentTarget as HTMLInputElement).files?.[0];
    if (file) openImportModalWithFile(file);
  });
  $('import-modal-close').addEventListener('click', closeImportModal);
  $('import-modal-cancel').addEventListener('click', closeImportModal);
  $('import-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('import-modal-backdrop')) closeImportModal();
  });
  const finishImport = (mode: 'merge' | 'replace') => {
    if (!pendingBackup) return;
    const hasPrefs = Boolean(pendingBackup.preferences);
    const summary = applyBackupImport(pendingBackup, mode);
    closeImportModal();
    deps.onImportApplied(hasPrefs);
    const skipped = summary.skippedPrompts ? `, ${summary.skippedPrompts} skipped at capacity` : '';
    const chainsPart = summary.chainsCount ? `, ${summary.chainsCount} chain${summary.chainsCount === 1 ? '' : 's'}` : '';
    toast(`Imported ${summary.addedPrompts} new prompts, ${summary.updatedPrompts} updated${chainsPart}${skipped}`);
    deps.scheduleAutoSync('backup import');
  };
  $('import-merge-btn').addEventListener('click', () => finishImport('merge'));
  $('import-replace-btn').addEventListener('click', () => finishImport('replace'));

  // Variable Filler & Presets Modal
  $('var-modal-close').addEventListener('click', closeVarModal);
  $('var-modal-cancel').addEventListener('click', closeVarModal);
  $('var-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('var-modal-backdrop')) closeVarModal();
  });
  $('var-preset-select').addEventListener('change', e => {
    if (!activeFillTemplate) return;
    const presetId = (e.currentTarget as HTMLSelectElement).value;
    $('var-preset-delete').hidden = !presetId;
    if (!presetId) return;
    const preset = loadPresetsForPrompt(activeFillTemplate.id).find((p: VariablePreset) => p.id === presetId);
    if (!preset) return;
    applyVarValuesToModal(preset.values);
    $('var-preview').textContent = fillTemplate(activeFillTemplate.text, readVarValuesFromModal());
    toast(`Loaded preset “${preset.name}”`, 'neutral');
  });
  $('var-preset-save').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const nameInput = $<HTMLInputElement>('var-preset-name');
    try {
      const saved = savePresetForPrompt(activeFillTemplate.id, nameInput.value, readVarValuesFromModal());
      nameInput.value = '';
      renderPresetSelect(activeFillTemplate.id, saved.id);
      toast(`Saved preset “${saved.name}”`);
      deps.scheduleAutoSync('preset save');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Enter a preset name', 'danger');
    }
  });
  $('var-preset-delete').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const sel = $<HTMLSelectElement>('var-preset-select');
    if (!sel.value) return;
    deletePresetForPrompt(activeFillTemplate.id, sel.value);
    renderPresetSelect(activeFillTemplate.id);
    toast('Preset deleted', 'neutral');
    deps.scheduleAutoSync('preset delete');
  });
  $('var-modal-use').addEventListener('click', () => {
    if (!activeFillTemplate) return;
    const filled = $('var-preview').textContent || '';
    closeVarModal();
    deps.onOpenDraftInOptimizer(filled);
    toast('Loaded into Prompt optimizer');
  });
  $('var-form').addEventListener('submit', async e => {
    e.preventDefault();
    if (!activeFillTemplate) return;
    const text = $('var-preview').textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast('Filled prompt copied to clipboard');
      closeVarModal();
    } catch {
      toast('Could not access clipboard', 'neutral');
    }
  });

  // Version History Modal
  bindListboxKeyboard($('ver-list'));
  $('ver-modal-close').addEventListener('click', closeVersionModal);
  $('ver-modal-cancel').addEventListener('click', closeVersionModal);
  $('ver-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('ver-modal-backdrop')) closeVersionModal();
  });
  $('ver-restore-btn').addEventListener('click', () => {
    if (!activeVersionPromptId || !selectedVersionId) return;
    try {
      restoreLocalPromptVersion(activeVersionPromptId, selectedVersionId);
      closeVersionModal();
      render();
      toast('Restored selected version');
      deps.scheduleAutoSync('version restore');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Restore failed', 'danger');
    }
  });

  return {
    render,
    openPromptModal,
    closePromptModal,
    openVarModal,
    closeVarModal,
    closeVersionModal,
    closeImportModal
  };
}
