/**
 * Prompt quality scoring.
 *
 * Two layers, both on-device:
 *
 * 1. A deterministic rule-based rubric (this file, `scorePrompt`). It checks
 *    the rewrite for concrete, checkable traits — expert role, output format,
 *    step-by-step structure, constraints, verification, success criteria — and
 *    returns 0-100. Deterministic means it is unit-testable as an output
 *    contract: every default framework's offline template must score 100
 *    against its own targeted traits (see unit/scorer.test.mjs).
 *
 * 2. An optional Gemini Nano judge (`judgeWithNano`) that rates the rewrite
 *    like a reader would. Used only when the Nano engine produced the result
 *    and the rule score is uncertain (< 80), so a good rewrite never pays the
 *    extra latency. Any failure degrades silently to rules-only.
 *
 * Scoring is framework-aware: `contractTraitIds` narrows the rubric to the
 * traits a framework actually targets (from FRAMEWORK_TECHNIQUES), so Concise
 * is not punished for dropping the persona it intentionally omits. Custom
 * frameworks fall back to the full rubric.
 */

import { FRAMEWORK_TECHNIQUES } from './target-profiles.js';

const JUDGE_SESSION_OPTIONS = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }]
};

/* ------------------------------------------------------------------ */
/* Rubric                                                              */
/* ------------------------------------------------------------------ */

export const SCORING_TRAITS = [
  {
    id: 'role', label: 'Expert role', weight: 20,
    test: t => /\b(act as|you are|adopt|persona|take the role|as an expert|as a|as the)\b/i.test(t)
  },
  {
    id: 'format', label: 'Output format', weight: 20,
    test: t => /(output format|deliverable|expected output|format(?:ted|ting)?\b|markdown|json|table|headings?|bullets?|sections?)/i.test(t)
  },
  {
    id: 'steps', label: 'Step-by-step', weight: 15,
    test: t => /(step[- ]by[- ]step|\n\s*\d+\.\s|first,|decompose|break\b[^.]*\binto|ordered steps|execution guidelines)/i.test(t)
  },
  {
    id: 'constraints', label: 'Constraints & edge cases', weight: 15,
    test: t => /(constraint|edge case|requirement|must not|do not|don't|limitations?|trade-?offs?|pitfalls?|prerequisites?|failure modes?)/i.test(t)
  },
  {
    id: 'verification', label: 'Verify & cite', weight: 10,
    test: t => /(verif|valid|self-?check|sanity|double-?check|cite|citation|quote|sources?|assumptions?)/i.test(t)
  },
  {
    id: 'context', label: 'Context first', weight: 15,
    test: t => /(context|background|purpose|circumstances|problem statement)/i.test(t)
  },
  {
    id: 'success', label: 'Success criteria', weight: 20,
    test: t => /(success|criteria|quality bar|must include|acceptance|immediately actionable|high-impact|what good looks like|expected deliverable)/i.test(t)
  }
];

/** FRAMEWORK_TECHNIQUES ids → rubric trait ids. `brevity` has no reliable
    text test, so it never enters the denominator. */
const TECHNIQUE_TO_TRAIT = {
  persona: 'role',
  context: 'context',
  decomposition: 'steps',
  outputContract: 'format',
  edgeCases: 'constraints',
  verification: 'verification'
};

/**
 * The trait ids a framework's rewrite contractually targets, or null when the
 * full rubric applies (custom frameworks).
 */
export function contractTraitIds(frameworkId) {
  const ids = FRAMEWORK_TECHNIQUES[frameworkId];
  if (!ids) return null;
  const mapped = [...new Set(ids.map(id => TECHNIQUE_TO_TRAIT[id]).filter(Boolean))];
  return mapped.length ? mapped : null;
}

/* ------------------------------------------------------------------ */
/* Rule-based scoring                                                  */
/* ------------------------------------------------------------------ */

/**
 * Score a prompt against the rubric.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {string[]|null} [options.traitIds] - limit the rubric to these trait
 *   ids (framework contract). Null/undefined = full rubric.
 * @returns {{ score: number|null, hit: Array, missed: Array }}
 *   `score` is null only when the chosen contract has no text-checkable
 *   traits, in which case the UI hides the chip.
 */
export function scorePrompt(text, { traitIds = null } = {}) {
  const traits = traitIds
    ? SCORING_TRAITS.filter(t => traitIds.includes(t.id))
    : SCORING_TRAITS;

  const totalWeight = traits.reduce((sum, t) => sum + t.weight, 0);
  if (!traits.length || totalWeight === 0) return { score: null, hit: [], missed: [] };

  const hit = [];
  const missed = [];
  for (const trait of traits) {
    (trait.test(String(text ?? '')) ? hit : missed).push({ id: trait.id, label: trait.label, weight: trait.weight });
  }

  const earned = hit.reduce((sum, t) => sum + t.weight, 0);
  return { score: Math.round((earned / totalWeight) * 100), hit, missed };
}

/* ------------------------------------------------------------------ */
/* Nano judge (optional refinement)                                    */
/* ------------------------------------------------------------------ */

const JUDGE_SYSTEM_PROMPT =
  'You are a strict prompt-quality reviewer. You will be shown a raw draft and an ' +
  'improved rewrite of it. Rate ONLY the rewrite: how well it specifies the role, ' +
  'context, constraints, structure and success criteria a strong answer needs. ' +
  'Reply with a single JSON object and nothing else: {"score": <0-100>, "note": "<one sentence>"}';

/** Skip the model judge when the rule check is already confident. */
export const NANO_JUDGE_RULE_THRESHOLD = 80;

let nanoJudgeBackend = null;
export function setNanoJudgeBackend(backend) { nanoJudgeBackend = backend; }

function parseJudgeScore(reply) {
  const m = String(reply ?? '').match(/"score"\s*:\s*(\d{1,3})/);
  if (!m) return null;
  const score = Math.max(0, Math.min(100, parseInt(m[1], 10)));
  return Number.isNaN(score) ? null : { score };
}

/**
 * Judge a rewrite with Chrome's built-in model. Never throws: any failure
 * (unsupported, busy, unparseable reply) resolves to null and the caller
 * falls back to the rule score.
 */
export async function judgeWithNano(rawPrompt, optimized, timeoutMs = 15000) {
  let session;
  const userMessage =
    `Raw draft:\n<raw_prompt>\n${String(rawPrompt ?? '').slice(0, 4000)}\n</raw_prompt>\n\n` +
    `Rewrite to judge:\n<rewrite>\n${String(optimized ?? '').slice(0, 6000)}\n</rewrite>`;
  try {
    const LanguageModel = globalThis.LanguageModel;
    if (!LanguageModel) {
      if (!nanoJudgeBackend) return null;
      const status = await nanoJudgeBackend.status().catch(() => null);
      if (!status?.available) return null;
      const out = await nanoJudgeBackend.prompt({
        systemPrompt: JUDGE_SYSTEM_PROMPT,
        userMessage,
        timeoutMs,
        signal: AbortSignal.timeout(timeoutMs)
      });
      return parseJudgeScore(out?.text);
    }

    let availability;
    try {
      availability = await LanguageModel.availability(JUDGE_SESSION_OPTIONS);
    } catch (err) {
      if (err?.name !== 'TypeError') return null;
      try {
        availability = await LanguageModel.availability();
      } catch {
        return null;
      }
    }
    if (availability !== 'available') return null;

    session = await LanguageModel.create({
      initialPrompts: [{ role: 'system', content: JUDGE_SYSTEM_PROMPT }],
      ...JUDGE_SESSION_OPTIONS
    });

    const reply = await session.prompt(
      userMessage,
      { signal: AbortSignal.timeout(timeoutMs) }
    );

    return parseJudgeScore(reply);
  } catch {
    return null;
  } finally {
    try { session?.destroy?.(); } catch { /* already gone */ }
  }
}

/* ------------------------------------------------------------------ */
/* Variant ranking                                                     */
/* ------------------------------------------------------------------ */

/**
 * Rank variants best-first by score. Stable for ties ( Array.prototype.sort is
 * stable in modern engines, and we re-tie on label so the order is fully
 * deterministic for tests).
 */
export function rankVariants(variants) {
  return [...variants].sort((a, b) =>
    ((a.intent && b.intent && !a.intent.limited && !b.intent.limited)
      ? (a.intent.conflictCount ?? 0) - (b.intent.conflictCount ?? 0) ||
        a.intent.missingCount - b.intent.missingCount : 0) ||
    ((b.score ?? -1) - (a.score ?? -1)) || String(a.label).localeCompare(String(b.label)));
}


// Intent checks are deliberately separate from framework coverage. These
// bounded lexical signals are not a proof of semantic equivalence.
const INTENT_LIMIT = 40000;
const INTENT_ITEM_LIMIT = 120;
const INTENT_PATTERNS = {
  literals: /https?:\/\/[^\s<>"'\x60]+|(?:@file:|@)[\w./:-]+|\{\{[^{}\n]{1,120}\}\}|\x60[^\x60\n]{1,160}\x60|(?:[A-Za-z]:\\|(?:^|[\s(])\/)[\w./\\:-]+|\b[\w.-]+(?:\/[\w.-]+)*\.(?:js|mjs|cjs|ts|tsx|jsx|py|rs|go|java|css|html|json|yaml|yml|md|pdf|sql|toml|txt|docx|csv)\b/giu,
  quantities: /(?<![\p{L}\p{N}_])(?:[+\-−]\s*)?(?:[$€£]\s*)?\d+(?:[.,]\d+)*(?:\s*%|\s*(?:ms|seconds?|minutes?|hours?|days?|weeks?|months?|years?|words?|tokens?|pages?))?(?![\p{L}\p{N}_])/giu,
  formats: /\b(?:JSON|YAML|CSV|XML|Markdown|plain text|PDF|DOCX|HTML)\b/giu,
  requirements: /\b(?:must(?:\s+not)?|do\s+not|don['’]t|never|only|exactly|at\s+least|at\s+most|required|without|no\s+(?:merge|deploy(?:ment)?|release|network|external|cloud|paid|changes?))\b[^\r\n;.!?]{0,180}/giu
};

function normalizeIntent(value) {
  return String(value).normalize('NFKC').toLowerCase()
    .replace(/[’‘]/g, "'").replace(/−/g, '-').replace(/[*_#]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function collectIntent(text, kind) {
  const all = new Set();
  const pattern = new RegExp(INTENT_PATTERNS[kind].source, INTENT_PATTERNS[kind].flags);
  let limited = false;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0].trim().replace(/[.,;!?]+$/, '');
    const value = kind === 'literals' ? raw : normalizeIntent(raw);
    if (!value || all.has(value)) continue;
    if (all.size >= INTENT_ITEM_LIMIT) { limited = true; break; }
    if (kind === 'requirements' && match[0].length >= 180) limited = true;
    all.add(value);
  }
  return { all, limited };
}

// Local quantity context catches a changed association even when the same
// numbers are present. Rewording may also trigger this conservative check.
function collectQuantityContexts(text) {
  const all = new Set();
  let limited = false;
  const pattern = new RegExp(INTENT_PATTERNS.quantities.source, INTENT_PATTERNS.quantities.flags);
  for (const match of text.matchAll(pattern)) {
    const prefix = text.slice(Math.max(0, match.index - 80), match.index);
    const clause = prefix.split(/[\r\n;,.!?]/).at(-1);
    const words = (clause.match(/[\p{L}_][\p{L}\p{N}_-]*/gu) || []).slice(-2);
    if (!words.length) continue;
    const value = normalizeIntent(words.join(' ') + ' = ' + match[0]);
    if (all.has(value)) continue;
    if (all.size >= INTENT_ITEM_LIMIT) { limited = true; break; }
    all.add(value);
  }
  return { all, limited };
}

// Narrow, bounded English imperative check. Not a semantic contradiction
// detector: conditional, quoted, indirect and other-language statements may
// need human review. Keep only action polarity internally, never prompt text.
function actionPolarities(text) {
  const positive = new Set(), negative = new Set();
  const actions = /^(merge|deploy|publish|release|delete|send|submit|upload|install|execute|purchase|pay|share|disclose|modify|overwrite)\b/i;
  for (const part of text.split(/[\r\n;!?]+|\.(?=\s|$)/)) {
    let clause = part.trim().replace(/^(?:[-*#]+\s*|\d+[.)]\s*)+/, '');
    clause = clause.replace(/^(?:(?:please|then|now)\s+)+/i, '');
    const prohibited = /^(?:you\s+)?(?:do\s+not|don['’]t|must\s+not|never|no)\s+/i;
    const neg = prohibited.test(clause);
    clause = neg ? clause.replace(prohibited, '') : clause.replace(/^(?:you\s+must|must|go ahead and|proceed to)\s+/i, '');
    // Match only a leading action or directly coordinated actions, not
    // incidental words elsewhere in the sentence.
    while (clause) {
      const found = clause.match(actions);
      if (!found) break;
      (neg ? negative : positive).add(found[1].toLowerCase());
      const tail = clause.slice(found[0].length);
      const conjunction = tail.match(/^\s*(?:and|or)\s+/i);
      if (!conjunction) break;
      clause = tail.slice(conjunction[0].length);
    }
  }
  return { positive, negative };
}

function countNewActionConflicts(source, target) {
  const before = actionPolarities(source), after = actionPolarities(target);
  const conflicts = new Set();
  for (const action of before.negative) {
    if (after.positive.has(action) && !before.positive.has(action)) conflicts.add(action);
  }
  for (const action of before.positive) {
    if (after.negative.has(action) && !before.negative.has(action)) conflicts.add(action);
  }
  return conflicts.size;
}

/** Counts only: do not copy detected identifiers, potential credentials or
 * raw clauses into result metadata, logs or telemetry. */
export function reviewPromptIntent(original, rewrite) {
  const a = String(original ?? ''), b = String(rewrite ?? '');
  const source = a.slice(0, INTENT_LIMIT), target = b.slice(0, INTENT_LIMIT);
  let limited = a.length > INTENT_LIMIT || b.length > INTENT_LIMIT;
  const groups = [];
  for (const kind of [...Object.keys(INTENT_PATTERNS), 'quantity context']) {
    const before = kind === 'quantity context' ? collectQuantityContexts(source) : collectIntent(source, kind);
    const after = kind === 'quantity context' ? collectQuantityContexts(target) : collectIntent(target, kind);
    limited ||= before.limited || after.limited;
    const kept = [...before.all].filter(value => after.all.has(value)).length;
    const added = [...after.all].filter(value => !before.all.has(value)).length;
    groups.push({ kind, checked: before.all.size, retained: kept, missing: before.all.size - kept, added });
  }
  const checked = groups.reduce((n, g) => n + g.checked, 0);
  const missingCount = groups.reduce((n, g) => n + g.missing, 0);
  const addedCount = groups.reduce((n, g) => n + g.added, 0);
  const conflictCount = countNewActionConflicts(source, target);
  return {
    checked, retained: checked - missingCount, missingCount, addedCount, conflictCount, groups, limited,
    score: checked && !limited && !conflictCount ? Math.round((checked - missingCount) * 100 / checked) : null
  };
}

export function intentReviewSummary(review) {
  if (!review) return '';
  const coverage = review.checked
    ? 'Explicit markers retained: ' + review.retained + '/' + review.checked
    : 'No explicit markers detected';
  const changes = review.groups.filter(g => g.missing || g.added)
    .map(g => g.kind + ': ' + g.missing + ' potentially missing, ' + g.added + ' new')
    .join('; ');
  return coverage + (review.conflictCount ? ' · ' + review.conflictCount + ' potential action conflicts' : '') +
    (changes ? ' · ' + changes : '') +
    (review.limited ? ' · Partial scan (size limit)' : '') +
    ' · Lexical check only; review meaning and any new requirements yourself.';
}
