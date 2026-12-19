/**
 * Fill-in-the-blank prompt templates with optional types, defaults, and select presets.
 *
 * Supported syntaxes (all backwards compatible with plain {{name}}):
 *   {{audience}}
 *   {{audience=executives}}
 *   {{tone:select=Direct|Friendly|Formal}}
 *   {{max words:number=150}}
 *   {{context:textarea}}
 *   {{due date:date}}
 */

const VAR_RE = /\{\{\s*([A-Za-z][\w .-]{0,39}?)(?::(text|textarea|number|date|select))?(?:=([^}\n]{0,200}))?\s*\}\}/g;

/**
 * Parse unique template variables in first-appearance order with type/default/options metadata.
 * @returns {Array<{ name: string, raw: string, type: 'text'|'textarea'|'number'|'date'|'select', defaultValue: string, options: string[] }>}
 */
export function parseTemplateVariables(text) {
  const seen = new Map();
  for (const m of String(text ?? '').matchAll(VAR_RE)) {
    const name = m[1].trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    const rawType = (m[2] || 'text').toLowerCase();
    const rawDefault = m[3] !== undefined ? m[3].trim() : '';
    let options = [];
    let defaultValue = rawDefault;
    if (rawType === 'select' && rawDefault) {
      options = rawDefault.split('|').map(o => o.trim()).filter(Boolean);
      defaultValue = options[0] || '';
    }
    seen.set(key, {
      name,
      raw: m[0],
      type: rawType,
      defaultValue,
      options
    });
  }
  return [...seen.values()];
}

/** Unique variable names, in first-appearance order (backwards compatible). */
export function extractVariables(text) {
  return parseTemplateVariables(text).map(v => v.name);
}

/**
 * Replace each {{name...}} with its supplied value (matched case-insensitively).
 * If blank/omitted, falls back to the placeholder's declared default value (if any),
 * otherwise leaves the raw placeholder in place so nothing silently disappears.
 */
export function fillTemplate(text, values = {}) {
  const lookup = new Map(Object.entries(values).map(([k, v]) => [k.toLowerCase(), String(v ?? '').trim()]));
  const defs = new Map(parseTemplateVariables(text).map(v => [v.name.toLowerCase(), v]));
  return String(text ?? '').replace(VAR_RE, (whole, rawName) => {
    const key = rawName.trim().toLowerCase();
    const supplied = lookup.get(key);
    if (supplied) return supplied;
    const def = defs.get(key);
    if (def && def.defaultValue) return def.defaultValue;
    return whole;
  });
}
