import { MODES, DEFAULT_MODE, recommendMode, getMode } from './modes.js';
import { reviewPromptIntent, intentReviewSummary } from './scorer.js';
import { INTENSITIES, DEFAULT_INTENSITY } from './intensity.js';
import { TARGET_PROFILES } from './target-profiles.js';

// Native selects preserve keyboard navigation and avoid custom menu clipping.
const fields = [
  ['modeId', 'Mode', DEFAULT_MODE, MODES.map(m => [m.id, m.name, m.description])],
  ['preferredTarget', 'Target', '', [['', 'Auto (current site)'], ...TARGET_PROFILES.map(p => [p.id, p.name])]],
  ['optimizationIntensity', 'Intensity', DEFAULT_INTENSITY, INTENSITIES.map(i => [i.value, i.label, i.description])]
];

export function createAdvancedControls({ container, value = {}, onChange, draft }) {
  const wrapper = document.createElement('details');
  wrapper.className = 'pc-advanced';
  wrapper.style.marginBlock = '8px';
  const title = document.createElement('summary');
  title.textContent = 'Optimization controls';
  title.className = 'pc-label';
  wrapper.append(title);
  const selects = {};
  for (const [key, label, fallback, choices] of fields) {
    const row = document.createElement('label');
    row.style.display = 'grid';
    row.style.gridTemplateColumns = 'minmax(65px, 1fr) minmax(0, 2fr)';
    row.style.alignItems = 'center';
    row.style.gap = '8px';
    row.style.marginBlock = '6px';
    const name = document.createElement('span');
    name.textContent = label;
    name.className = 'pc-label';
    const select = document.createElement('select');
    select.className = 'pc-input';
    select.style.width = '100%';
    select.style.minWidth = '0';
    select.style.color = 'var(--text-primary)';
    select.dataset.optimizationField = key;
    for (const [id, text, description] of choices) {
      const option = new Option(text, id);
      if (description) option.title = description;
      select.add(option);
    }
    const setValue = v => { select.value = choices.some(c => c[0] === v) ? v : fallback; };
    setValue(value[key]);
    select.addEventListener('change', () => onChange?.({ [key]: select.value }));
    row.append(name, select);
    wrapper.append(row);
    selects[key] = { getValue: () => select.value, setValue };
  }
  const hint = document.createElement('small');
  function refreshHint() {
    const base = 'Mode and intensity guide AI rewrites. Target shapes the prompt, not the provider. Offline templates may not follow every AI instruction.';
    const text = draft?.value?.trim();
    hint.textContent = base + (text ? ' Suggested mode: ' + getMode(recommendMode(text)).name + '. Select Auto to use it, or choose a mode manually.' : '');
  }
  draft?.addEventListener('input', refreshHint);
  wrapper.addEventListener('toggle', refreshHint);
  refreshHint();
  wrapper.append(hint);
  container.append(wrapper);
  return { selects, update(next) {
    for (const key of Object.keys(selects)) if (Object.hasOwn(next, key)) selects[key].setValue(next[key]);
  }, destroy() { draft?.removeEventListener('input', refreshHint); wrapper.remove(); } };
}


/** A bounded line diff. Large inputs use common prefix/suffix plus a coarse
 * changed block rather than allocating a quadratic table without a limit. */
export function diffLines(a = '', b = '') {
  const A = String(a).split(/\r?\n/), B = String(b).split(/\r?\n/);
  const out = [];
  const push = (type, text) => {
    if (out.length && out.at(-1).type === type) out.at(-1).text += '\n' + text;
    else out.push({ type, text });
  };
  let start = 0, endA = A.length, endB = B.length;
  while (start < endA && start < endB && A[start] === B[start]) {
    push('equal', A[start++]);
  }
  while (endA > start && endB > start && A[endA-1] === B[endB-1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if ((n + 1) * (m + 1) <= 250000) {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[start+i] === B[start+j] ? 1 + dp[i+1][j+1] : Math.max(dp[i+1][j], dp[i][j+1]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[start+i] === B[start+j]) { push('equal', A[start+i++]); j++; }
      else if (i < n && (j === m || dp[i+1][j] >= dp[i][j+1])) push('del', A[start+i++]);
      else push('add', B[start+j++]);
    }
  } else {
    if (n) push('del', A.slice(start, endA).join('\n'));
    if (m) push('add', B.slice(start, endB).join('\n'));
  }
  for (let i = endA; i < A.length; i++) push('equal', A[i]);
  return out;
}

export function createResultTabs({ container, output }) {
  const root = document.createElement('div');
  root.className = 'pc-result-tabs';
  root.hidden = true;
  const bar = document.createElement('div');
  bar.className = 'pc-result-tabs__bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Result view');
  const buttons = ['optimized', 'compare'].map(id => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pc-result-tabs__item';
    button.dataset.tab = id;
    button.textContent = id === 'optimized' ? 'Optimized' : 'Compare';
    bar.append(button);
    return button;
  });
  const pane = document.createElement('div');
  pane.className = 'pc-result-tab';
  pane.dataset.tab = 'compare';
  pane.hidden = true;
  pane.setAttribute('aria-label', 'Changes from original draft');
  root.append(bar, pane);
  container.append(root);
  let current = 'optimized', latest = '', original = '', enabled = false;
  function renderDiff() {
    pane.replaceChildren();
    const hunks = diffLines(original, latest);
    const changes = hunks.filter(h => h.type !== 'equal').length;
    const summary = document.createElement('p');
    summary.className = 'pc-diff__summary';
    summary.textContent = changes ? changes + ' changed blocks · removed lines are struck through' : 'No changes from your draft';
    pane.append(summary);
    const review = document.createElement('p');
    review.className = 'pc-diff__summary';
    review.textContent = intentReviewSummary(reviewPromptIntent(original, latest));
    pane.append(review);
    const body = document.createElement('div');
    body.className = 'pc-diff';
    for (const h of hunks) {
      const line = document.createElement('div');
      line.className = 'pc-diff__line pc-diff__line--' + ({ equal:'same', add:'add', del:'del' })[h.type];
      line.textContent = h.text;
      if (h.type !== 'equal') line.setAttribute('aria-label', (h.type === 'add' ? 'Added: ' : 'Removed: ') + h.text);
      body.append(line);
    }
    pane.append(body);
  }
  function showTab(id) {
    current = enabled && id === 'compare' ? 'compare' : 'optimized';
    const compare = current === 'compare';
    output.hidden = compare;
    pane.hidden = !compare;
    for (const button of buttons) {
      const selected = button.dataset.tab === current;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    if (compare) renderDiff();
  }
  for (const button of buttons) button.addEventListener('click', () => showTab(button.dataset.tab));
  return { showTab, refresh(text, source, busy = false) {
    latest = text || ''; original = source || '';
    enabled = Boolean(latest && original && !busy);
    root.hidden = !enabled;
    showTab(enabled ? current : 'optimized');
  } };
}
