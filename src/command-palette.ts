/**
 * Command Palette (⌘K / Ctrl+K) and global keyboard shortcut controller
 * for the PromptOptimizer web companion.
 */

import { escapeHtml } from '../shared/select.js';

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

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function initCommandPalette(deps: CommandPaletteDeps) {
  let cmdResults: CommandItem[] = [];
  let cmdActiveIndex = 0;

  const updateCommandActiveItem = (scroll = false) => {
    const items = $('cmd-list').querySelectorAll<HTMLElement>('.pc-cmd-item');
    items.forEach((el, i) => {
      const active = i === cmdActiveIndex;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-selected', String(active));
      if (active && scroll) el.scrollIntoView({ block: 'nearest' });
    });
  };

  const close = () => {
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
      listEl.innerHTML = '<div class="pc-cmd-empty">No matching commands or prompts.</div>';
      return;
    }

    let lastGroup = '';
    cmdResults.forEach((item, idx) => {
      if (item.group !== lastGroup) {
        lastGroup = item.group;
        const head = document.createElement('div');
        head.className = 'pc-cmd-group';
        head.textContent = item.group;
        listEl.appendChild(head);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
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
        close();
        item.run();
      });
      listEl.appendChild(btn);
    });
  };

  const open = () => {
    $<HTMLInputElement>('cmd-input').value = '';
    cmdActiveIndex = 0;
    $('cmd-modal-backdrop').hidden = false;
    renderCommandList();
    $<HTMLInputElement>('cmd-input').focus();
  };

  $('cmd-palette-btn').addEventListener('click', open);
  $('cmd-modal-close').addEventListener('click', close);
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
        close();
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
      if (!$('cmd-modal-backdrop').hidden) close();
      for (const modal of deps.modalClosers) {
        if (!$(modal.backdropId).hidden) modal.close();
      }
    }
  });

  return { open, close };
}
