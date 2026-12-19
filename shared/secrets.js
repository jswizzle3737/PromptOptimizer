/**
 * Catch credentials pasted into a draft before the draft leaves the device.
 *
 * Heuristic and deliberately narrow: well-known key prefixes and shapes, so a
 * warning means something. A miss is possible; a false alarm should be rare.
 */

const LITERALS = [
  ['a FreeLLMAPI key', /\bfreellmapi-[A-Za-z0-9_-]{20,}/i],
  ['an AI provider API key (OpenAI, Anthropic, OpenRouter)', /\bsk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['a GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['a Stripe secret key', /\b[rs]k_live_[0-9A-Za-z]{20,}/],
  ['a JSON Web Token', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ['a private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ['a Hugging Face token', /\bhf_[A-Za-z0-9]{25,}\b/],
  ['a Perplexity API key', /\bpplx-[A-Za-z0-9]{30,}\b/],
  ['a Groq API key', /\bgsk_[A-Za-z0-9]{30,}\b/],
  ['a SendGrid API key', /\bSG\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\b/],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['a database URL with credentials', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s/]+:[^@\s]+@[^\s]+/i],
  ['an HTTP Basic credential', /\b(?:proxy-)?authorization["']?\s*[:=]\s*["']?Basic\s+[A-Za-z0-9+/]{4,}={0,2}(?=\s|["'`;,]|$)/i]
];

const PASSWORD = /\b(?:password|passwd|pwd)\s*[:=]\s*\S{6,}/i;
const PATTERNS = [...LITERALS, ['a password', PASSWORD]];

/** Labels of the credential kinds found in `text`, in a stable order. */
export function detectSecrets(text) {
  const s = String(text ?? '');
  return PATTERNS.filter(([, re]) => re.test(s)).map(([label]) => label);
}

// Source files handle assignments separately to preserve identifiers and quotes.
export function redactCredentialLiterals(original) {
  let text = original.replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g, '[REDACTED]');
  for (const [, pattern] of LITERALS) {
    text = text.replace(new RegExp(pattern.source, pattern.flags + 'g'), '[REDACTED]');
  }
  return text;
}

export function redactCredentials(original) {
  let text = redactCredentialLiterals(original);
  text = text.replace(new RegExp(PASSWORD.source, 'gi'), '[REDACTED]');
  text = text.replace(/\b(?:authorization\s*:\s*bearer\s+|(?:api[_-]?key|access[_-]?token|client[_-]?secret)\s*[:=]\s*)[^\s<>,;]{6,}/gi, '[REDACTED]');
  return text;
}

// The table lives in this request closure only. Never restore credentials:
// an untrusted model could echo a secret into a different part of a draft.
export function maskSensitive(value) {
  const original = String(value ?? '');
  let text = redactCredentials(original);
  const table = new Map();
  const ids = new Map();
  const prefix = 'PO_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12) + '_';
  text = text.replace(/(?<![\w+])(?:\+\d{1,3}[ .-]?(?:\(\d{1,5}\)[ .-]?)?(?:\d[ .-]?){6,13}\d|\d{10,11}|(?:\d[ -]?){12,18}\d)(?!\w)|\b[\w.+%-]{1,64}@[\w.-]{1,190}\.[a-z]{2,24}\b|(?<!\w)(?:\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}\b|\b\d{3}-\d{2}-\d{4}\b/gi, match => {
    if (match.startsWith('+') && match.replace(/\D/g,'').length > 15) return match;
    if (!ids.has(match)) {
      const token = prefix + ids.size + '_END';
      ids.set(match, token);
      table.set(token, match);
    }
    return ids.get(match);
  });
  return { text, changed: text !== original, restore: output =>
    String(output).replace(/PO_[0-9a-f]{12}_\d+_END/g, token => table.get(token) ?? token) };
}

export function privateHistoryText(text) {
  return maskSensitive(text).text.replace(/PO_[a-f0-9]{12}_\d+_END/g, '[PRIVATE]');
}

// Accept a dashboard key or a copied Authorization header. Never add two prefixes.
export function gatewayKey(input) {
  return String(input || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
    .replace(/^["'\x60]|["'\x60]$/g,'').trim()
    .replace(/^(?:authorization\s*:\s*)?bearer\s+/i,'').trim()
    .replace(/^["'\x60]|["'\x60]$/g,'').trim();
}
