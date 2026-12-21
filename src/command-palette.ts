/**
 * Command Palette (⌘K / Ctrl+K) and global keyboard shortcut controller
 * for the PromptOptimizer web companion.
 */

import { escapeHtml } from '../shared/select.js';
import { $, getTopOpenModalBackdropId, suppressNextModalFocusRestore } from './ui-helpers';

export interface CommandItem {
  id: string;
  group: string;
  title: string;
  meta: string;
  search: string;
  run: () => void;
}

export interface CommandPaletteDeps {
  getCommands: () => CommandItem[];
  onQuickLibrarySearch: () => void;
  modalClosers: Array<{ backdropId: string; close: () => void }>;
}

export function initCommandPalette(deps: CommandPaletteDeps) {
  let cmdResults: CommandItem[] = [];
  let cmdActiveIndex = 0;

  const updateCommandActiveItem = (scroll = false) => {
    const inputEl = $<HTMLInputElement>('cmd-input');
    const items = $('cmd-list').querySelectorAll<HTMLElement>('.pc-cmd-item');
    let activeId = '';
    items.forEach((el, i) => {
      const active = i === cmdActiveIndex;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
      if (active) {
        activeId = el.id;
        if (scroll) el.scrollIntoView({ block: 'nearest' });
      }
    });
    if (inputEl) {
      if (activeId) inputEl.setAttribute('aria-activedescendant', activeId);
      else inputEl.removeAttribute('aria-activedescendant');
    }
  };

  const close = (opts: { restoreFocus?: boolean } = {}) => {
    if (opts.restoreFocus === false) {
      suppressNextModalFocusRestore('cmd-modal-backdrop');
    }
    const inputEl = $<HTMLInputElement>('cmd-input');
    if (inputEl) {
      inputEl.setAttribute('aria-expanded', 'false');
      inputEl.removeAttribute('aria-activedescendant');
    }
    $('cmd-modal-backdrop').hidden = true;
  };

  const renderCommandList = () => {
    const q = $<HTMLInputElement>('cmd-input').value.trim().toLowerCase();
    const all = deps.getCommands();
    cmdResults = q
      ? all.filter(item => item.title.toLowerCase().includes(q) || item.search.toLowerCase().includes(q)).slice(0, 30)
      : all.slice(0, 24);
    if (cmdActiveIndex >= cmdResults.length) cmdActiveIndex = 0;

    const listEl = $('cmd-list');
    listEl.innerHTML = '';
    if (!cmdResults.length) {
      listEl.innerHTML = '<div class="pc-cmd-empty" role="presentation">No matching commands or prompts.</div>';
      $<HTMLInputElement>('cmd-input')?.removeAttribute('aria-activedescendant');
      return;
    }

    let lastGroup = '';
    cmdResults.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const head = document.createElement('div');
        head.className = 'pc-cmd-group';
        head.setAttribute('role', 'presentation');
        head.textContent = item.group;
        listEl.appendChild(head);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.id = `cmd-opt-${idx}`;
      btn.className = `pc-cmd-item${idx === cmdActiveIndex ? ' is-active' : ''}`;
      btn.setAttribute('aria-selected', String(idx === cmdActiveIndex));
      btn.innerHTML = `
        <span class="pc-cmd-item__title">${escapeHtml(item.title)}</span>
        <span class="pc-cmd-item__meta">${escapeHtml(item.meta)}</span>
      `;
      btn.addEventListener('mouseenter', () => {
        cmdActiveIndex = idx;
        updateCommandActiveItem(false);
      });
      btn.addEventListener('click', () => {
        close({ restoreFocus: false });
        item.run();
      });
      listEl.appendChild(btn);
    });
    updateCommandActiveItem(false);
  };

  const open = () => {
    const inputEl = $<HTMLInputElement>('cmd-input');
    inputEl.value = '';
    inputEl.setAttribute('aria-expanded', 'true');
    cmdActiveIndex = 0;
    $('cmd-modal-backdrop').hidden = false;
    renderCommandList();
    inputEl.focus();
  };

  $('cmd-palette-btn').addEventListener('click', open);
  $('cmd-modal-close').addEventListener('click', () => close());
  $('cmd-modal-backdrop').addEventListener('click', e => {
    if (e.target === $('cmd-modal-backdrop')) close();
  });
  $('cmd-input').addEventListener('input', () => {
    cmdActiveIndex = 0;
    renderCommandList();
  });

  $('cmd-input').addEventListener('keydown', e => {
    if (!cmdResults.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      cmdActiveIndex = (cmdActiveIndex + 1) % cmdResults.length;
      updateCommandActiveItem(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      cmdActiveIndex = (cmdActiveIndex - 1 + cmdResults.length) % cmdResults.length;
      updateCommandActiveItem(true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = cmdResults[cmdActiveIndex];
      if (hit) {
        close({ restoreFocus: false });
        hit.run();
      }
    }
  });

  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('cmd-modal-backdrop').hidden) open();
      else close();
      return;
    }
    const target = e.target as HTMLElement | null;
    const isEditable = target && (
      target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable
    );
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditable) {
      const anyModalOpen = !$('cmd-modal-backdrop').hidden || deps.modalClosers.some(m => !$(m.backdropId).hidden);
      if (!anyModalOpen) {
        e.preventDefault();
        deps.onQuickLibrarySearch();
      }
      return;
    }
    if (e.key === 'Escape') {
      const syncPop = document.getElementById('sync-popover') as HTMLDetailsElement | null;
      if (syncPop?.open) {
        e.preventDefault();
        syncPop.open = false;
        document.getElementById('sync-popover-trigger')?.focus();
        return;
      }
      const openMenus = document.querySelectorAll<HTMLDetailsElement>(
        'details.pc-launch-menu[open], details.pc-card-menu[open]'
      );
      if (openMenus.length > 0) {
        e.preventDefault();
        openMenus.forEach(menu => {
          menu.open = false;
          const summary = menu.querySelector<HTMLElement>('summary');
          if (summary && summary.getAttribute('aria-disabled') !== 'true') {
            summary.focus();
          }
        });
        return;
      }

      const topId = getTopOpenModalBackdropId();
      if (topId === 'cmd-modal-backdrop') {
        e.preventDefault();
        close();
        return;
      }
      if (topId) {
        const match = deps.modalClosers.find(m => m.backdropId === topId);
        if (match) {
          e.preventDefault();
          match.close();
          return;
        }
      }

      if (!$('cmd-modal-backdrop').hidden) {
        e.preventDefault();
        close();
        return;
      }
      for (const modal of deps.modalClosers) {
        if (!$(modal.backdropId).hidden) {
          e.preventDefault();
          modal.close();
          return;
        }
      }
    }
  });

  return { open, close };
}
