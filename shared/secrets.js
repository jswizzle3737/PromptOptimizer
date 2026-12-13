/**
 * Catch credentials pasted into a draft before the draft leaves the device.
 *
 * Heuristic and deliberately narrow: well-known key prefixes and shapes, so a
 * warning means something. A miss is possible; a false alarm should be rare.
 */

const PATTERNS = [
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
  ['a password', /\b(?:password|passwd|pwd)\s*[:=]\s*\S{6,}/i]
];

/** Labels of the credential kinds found in `text`, in a stable order. */
export function detectSecrets(text) {
  const s = String(text ?? '');
  return PATTERNS.filter(([, re]) => re.test(s)).map(([label]) => label);
}

// The table lives in this request closure only. Never restore credentials:
// an untrusted model could echo a secret into a different part of a draft.
export function maskSensitive(value) {
  const original = String(value ?? '');
  let text = original.replace(/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z]+ )*PRIVATE KEY-----|$)/g, '[REDACTED]');
  for (const [, pattern] of PATTERNS) {
    text = text.replace(new RegExp(pattern.source, pattern.flags + 'g'), '[REDACTED]');
  }
  const table = new Map();
  const ids = new Map();
  const prefix = 'PO_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12) + '_';
  text = text.replace(/\b[\w.+%-]{1,64}@[\w.-]{1,190}\.[a-z]{2,24}\b|(?<!\w)(?:\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}\b|\b\d{3}-\d{2}-\d{4}\b/gi, match => {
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
