/**
 * Frameworks tab & custom framework editor modal controller.
 */

import { icon, iconValue } from '../shared/icons.js';
import { escapeHtml } from '../shared/select.js';
import {
  loadFrameworks,
  upsertLocalFramework,
  deleteLocalFramework,
  restoreDeletedFramework,
  type FrameworkItem
} from './local-store';
import { $, toast } from './ui-helpers';

export interface FrameworksViewDeps {
  onCountChanged: () => void;
  onFrameworksChanged: () => void;
  scheduleAutoSync: (reason: string) => void;
}

export interface FrameworksViewController {
  render: () => void;
  openModal: (fw?: FrameworkItem | null) => void;
  closeModal: () => void;
}

export function initFrameworksView(deps: FrameworksViewDeps): FrameworksViewController {
  function render() {
    const frameworks = loadFrameworks();
    const listEl = $('fw-list');
    listEl.innerHTML = '';

    for (const fw of frameworks) {
      const only = frameworks.length <= 1;
      const card = document.createElement('div');
      card.className = 'pc-framework';
      card.innerHTML = `
        <span class="pc-framework__glyph">${icon(iconValue(fw.icon), { size: 16 })}</span>
        <div class="pc-framework__body">
          <div class="pc-framework__title">
            <span class="pc-framework__name">${escapeHtml(fw.name)}</span>
            <span class="pc-framework__id">${escapeHtml(fw.id)}</span>
          </div>
          <div class="pc-framework__tagline">${escapeHtml(fw.tagline || '—')}</div>
          ${fw.systemPrompt ? `<div class="pc-framework__snippet">${escapeHtml(fw.systemPrompt)}</div>` : ''}
        </div>
        <div class="pc-framework__actions">
          <button type="button" class="pc-icon-btn" data-act="edit" aria-label="Edit framework '${escapeHtml(fw.name)}'" title="Edit">
            ${icon('edit', { size: 14 })}
          </button>
          <button type="button" class="pc-icon-btn" data-act="delete" aria-label="Delete framework '${escapeHtml(fw.name)}'" title="Delete" ${only ? 'disabled' : ''}>
            ${icon('trash', { size: 14 })}
          </button>
        </div>
      `;

      card.querySelector('[data-act="edit"]')!.addEventListener('click', () => openModal(fw));
      const delBtn = card.querySelector<HTMLButtonElement>('[data-act="delete"]')!;
      if (!only) {
        delBtn.addEventListener('click', () => {
          const deletedCopy: FrameworkItem = { ...fw };
          try {
            deleteLocalFramework(fw.id);
            render();
            deps.onFrameworksChanged();
            toast(`Deleted "${fw.name}"`, 'neutral', {
              actionLabel: 'Undo',
              onAction: () => {
                restoreDeletedFramework(deletedCopy);
                render();
                deps.onFrameworksChanged();
                toast(`Restored "${deletedCopy.name}"`);
                deps.scheduleAutoSync('framework restore');
              }
            });
            deps.scheduleAutoSync('framework deletion');
          } catch (err) {
            toast(err instanceof Error ? err.message : String(err), 'danger');
          }
        });
      }
      listEl.appendChild(card);
    }
    deps.onCountChanged();
  }

  function openModal(fw: FrameworkItem | null = null) {
    const errEl = $('fw-form-error');
    errEl.hidden = true;
    errEl.textContent = '';

    $('fw-modal-title').textContent = fw ? `Edit · ${fw.name}` : 'New framework';
    $<HTMLInputElement>('fw-edit-id').value = fw?.id || '';
    $<HTMLInputElement>('fw-name-input').value = fw?.name || '';
    $<HTMLInputElement>('fw-tagline-input').value = fw?.tagline || '';
    $<HTMLTextAreaElement>('fw-system-input').value = fw?.systemPrompt || '';
    $<HTMLTextAreaElement>('fw-template-input').value = fw?.template || '';

    $('fw-modal-backdrop').hidden = false;
    $<HTMLInputElement>('fw-name-input').focus();
  }

  function closeModal() {
    $('fw-modal-backdrop').hidden = true;
  }

  $('new-framework-btn').addEventListener('click', () => openModal(null));
  $('fw-modal-close').addEventListener('click', closeModal);
  $('fw-modal-cancel').addEventListener('click', closeModal);
  $('fw-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('fw-modal-backdrop')) closeModal();
  });

  $('fw-form').addEventListener('submit', e => {
    e.preventDefault();
    const errEl = $('fw-form-error');
    const id = $<HTMLInputElement>('fw-edit-id').value;
    const name = $<HTMLInputElement>('fw-name-input').value;
    const tagline = $<HTMLInputElement>('fw-tagline-input').value;
    const systemPrompt = $<HTMLTextAreaElement>('fw-system-input').value;
    const template = $<HTMLTextAreaElement>('fw-template-input').value;

    try {
      upsertLocalFramework({ id: id || undefined, name, tagline, systemPrompt, template });
    } catch (err) {
      errEl.textContent = err instanceof Error ? err.message : String(err);
      errEl.hidden = false;
      return;
    }

    closeModal();
    render();
    deps.onFrameworksChanged();
    toast(id ? 'Framework updated' : 'Framework created');
    deps.scheduleAutoSync('framework edit');
  });

  return { render, openModal, closeModal };
}
