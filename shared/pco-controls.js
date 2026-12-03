import { MODES, DEFAULT_MODE } from './modes.js';
import { INTENSITIES, DEFAULT_INTENSITY } from './intensity.js';
import { TARGET_PROFILES } from './target-profiles.js';

// Native selects preserve keyboard navigation and avoid custom menu clipping.
const fields = [
  ['modeId', 'Mode', DEFAULT_MODE, MODES.map(m => [m.id, m.name, m.description])],
  ['preferredTarget', 'Target', '', [['', 'Auto (current site)'], ...TARGET_PROFILES.map(p => [p.id, p.name])]],
  ['optimizationIntensity', 'Intensity', DEFAULT_INTENSITY, INTENSITIES.map(i => [i.value, i.label, i.description])]
];

export function createAdvancedControls({ container, value = {}, onChange }) {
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
  hint.textContent = 'Mode and intensity guide AI rewrites. Target shapes the prompt, not the provider. Offline templates may not follow every AI instruction.';
  wrapper.append(hint);
  container.append(wrapper);
  return { selects, update(next) {
    for (const key of Object.keys(selects)) if (Object.hasOwn(next, key)) selects[key].setValue(next[key]);
  }, destroy() { wrapper.remove(); } };
}
