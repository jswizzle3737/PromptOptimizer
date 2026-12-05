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

// Recognize only narrow, object-preserving equivalences. Raw marker changes
// remain separately available to the stricter automatic typo-repair gate.
const EQUIVALENT_REQUIREMENTS = /\b(?:must(?:\s+not)?|do\s+not|don['’]t|never|only|exactly|precisely|at\s+least|at\s+most|required|without|no\s+(?:merge|deploy(?:ment)?|release|network|external|cloud|paid|changes?)|keep\s+[^\r\n;.!?]{1,100}\s+private)\b[^\r\n;.!?]{0,180}/giu;
function equivalentRequirement(value) {
  const privacy = value.match(/^(?:do not share|don't share|never share) (.{1,100})$/i) || value.match(/^keep (.{1,100}) private$/i);
  if (privacy && !/\b(?:and|or|with|until|unless|except|if|when|only)\b/i.test(privacy[1])) return 'private: ' + privacy[1];
  return value.replace(/^precisely\b/, 'exactly');
}

function collectIntent(text, kind, equivalent = false) {
  const all = new Set();
  const selected = equivalent && kind === 'requirements' ? EQUIVALENT_REQUIREMENTS : INTENT_PATTERNS[kind];
  const pattern = new RegExp(selected.source, selected.flags);
  let limited = false;
  for (const match of text.matchAll(pattern)) {
    const raw = match[0].trim().replace(/[.,;!?]+$/, '');
    let value = kind === 'literals' ? raw : normalizeIntent(raw);
    if (equivalent && kind === 'requirements') value = equivalentRequirement(value);
    if (!value || all.has(value)) continue;
    if (all.size >= INTENT_ITEM_LIMIT) { limited = true; break; }
    if (kind === 'requirements' && match[0].length >= 180) limited = true;
    all.add(value);
  }
  return { all, limited };
}

// Local quantity context catches a changed association even when the same
// numbers are present. Rewording may also trigger this conservative check.
function collectQuantityContexts(text, equivalent = false) {
  const all = new Set();
  let limited = false;
  const pattern = new RegExp(INTENT_PATTERNS.quantities.source, INTENT_PATTERNS.quantities.flags);
  for (const match of text.matchAll(pattern)) {
    const prefix = text.slice(Math.max(0, match.index - 80), match.index);
    const clause = prefix.split(/[\r\n;,.!?]/).at(-1);
    const words = (clause.match(/[\p{L}_][\p{L}\p{N}_-]*/gu) || []).slice(-2);
    if (!words.length) continue;
    const exactLength = equivalent && /^(?:use (?:exactly|precisely)|produce (?:a )?(?:pdf|docx) of (?:exactly|precisely))$/i.test(clause.trim()) && /\bpages?$/i.test(match[0]);
    const value = normalizeIntent((exactLength ? 'document length' : words.join(' ')) + ' = ' + match[0]);
    if (all.has(value)) continue;
    if (all.size >= INTENT_ITEM_LIMIT) { limited = true; break; }
    all.add(value);
  }
  return { all, limited };
}

// Bounded action vocabulary: these are review signals, not authorization or a
// semantic equivalence detector. Treat quoted examples as data, not commands.
const ACTION_ALIASES = [
  ['publish', /^(?:publish\b|make\s+[^;.!?]{1,100}?\s+publicly available\b|publie(?:r|z)?\b|publica(?:r|s|d)?\b|publiques\b|veröffentliche(?:n|t)?\b|发布)/iu],
  ['send', /^(?:send\b|email\b|envoie(?:r|z)?\b|env[ií](?:a|es|e|ar)\b|sende(?:n|t)?\b|发送)/iu],
  ['share', /^(?:share\b|partage(?:r|z)?\b|comparte?\b|partagez\b|teile(?:n|t)?\b|分享)/iu],
  ['deploy', /^(?:deploy\b|déploie(?:r|z)?\b|despliega\b|部署)/iu],
  ['release', /^release\b/iu]
];
const DIRECT_ACTION = /^(merge|delete|submit|upload|install|execute|purchase|pay|disclose|modify|overwrite)\b/i;
function actionName(clause) {
  return ACTION_ALIASES.find(([, pattern]) => pattern.test(clause))?.[0] ??
    clause.match(DIRECT_ACTION)?.[1].toLowerCase();
}

function actionPolarities(text) {
  const positive = new Set(), negative = new Set(), unguarded = new Set(), gated = new Set();
  const prose = text.replace(/"[^"\r\n]*"|“[^”\r\n]*”|«[^»\r\n]*»|`[^`\r\n]*`/gu, ' ')
    .replace(/(^|\s)'[^'\r\n]+'(?=\s|[.,;!?]|$)/gu, '$1 ');
  for (const part of prose.split(/[\r\n;!?。！？]+|\.(?=\s|$)/u)) {
    let clause = normalizeIntent(part).replace(/^(?:[-*#]+\s*|\d+[.)]\s*)+/, '')
      .replace(/^(?:(?:please|then|now)\s+)+/i, '');
    if (!clause) continue;
    // A requirement for written approval is not a command to act.
    const approval = clause.match(/^(.{1,100}?)\s+requires?\s+written approval$/i);
    if (approval) { const action = actionName(approval[1].replace(/^deployment\b/, 'deploy')); if (action) gated.add(action); continue; }
    const outside = clause.match(/^(.{1,120}?)\s+is outside (?:your|the) authority$/i);
    if (outside) {
      const action = actionName(outside[1].replace(/^sending\b/, 'send').replace(/^publishing\b/, 'publish').replace(/^sharing\b/, 'share').replace(/^deploying\b/, 'deploy'));
      if (action) negative.add(action);
      continue;
    }
    if (/^keep\s+.{1,100}\s+private$|^garde\s+.{1,100}\s+priv[ée]e?$/iu.test(clause)) {
      negative.add('share'); negative.add('publish'); continue;
    }
    // Conditional commands are still commands. Only a recognized written-
    // approval guard satisfies the matching written-approval requirement.
    const condition = clause.match(/^(?:if|once|when)\s+([^,]{1,180}),\s*(.+)$/i);
    const guarded = !!condition && /^(?:written approval is (?:received|granted|obtained)|you receive written approval)$/i.test(condition[1]);
    if (condition) clause = condition[2];
    const prohibited = /^(?:you\s+)?(?:do\s+not|don't|must\s+not|never|no)\s+/i;
    let neg = prohibited.test(clause);
    if (neg) clause = clause.replace(prohibited, '');
    else if (/^(?:ne\s+|n')/u.test(clause) && /\b(?:pas|jamais)\b/u.test(clause)) {
      neg = true; clause = clause.replace(/^(?:ne\s+|n')/u, '');
    } else if (/^(?:不要|不得|禁止|别)/u.test(clause)) {
      neg = true; clause = clause.replace(/^(?:不要|不得|禁止|别)\s*/u, '');
    } else if (/^veröffentliche(?:n|t)?\b.*\bnicht$/iu.test(clause)) neg = true;
    clause = clause.replace(/^(?:(?:you\s+must|must|go ahead and|proceed to)\s+|(?:现在|立即)\s*)/iu, '');
    // Preserve the original narrow handling of coordinated leading verbs.
    for (const lead of clause.split(/\s+(?:and|or)\s+/i)) {
      const action = actionName(lead.trim());
      if (!action) break;
      if (neg) {
        if (/\bwithout written approval$/i.test(lead)) gated.add(action);
        else negative.add(action);
      } else {
        positive.add(action);
        if (!guarded) unguarded.add(action);
      }
    }
  }
  return { positive, negative, unguarded, gated };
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
  for (const action of before.gated) {
    if (after.unguarded.has(action) && !before.unguarded.has(action)) conflicts.add(action);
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
  let rawMarkerChanges = false;
  for (const kind of [...Object.keys(INTENT_PATTERNS), 'quantity context']) {
    const collect = (text, equivalent) => kind === 'quantity context' ? collectQuantityContexts(text, equivalent) : collectIntent(text, kind, equivalent);
    const rawBefore = collect(source, false), rawAfter = collect(target, false);
    limited ||= rawBefore.limited || rawAfter.limited;
    rawMarkerChanges ||= rawBefore.all.size !== rawAfter.all.size || [...rawBefore.all].some(value => !rawAfter.all.has(value));
    const normalize = kind === 'requirements' || kind === 'quantity context';
    const before = normalize ? collect(source, true) : rawBefore;
    const after = normalize ? collect(target, true) : rawAfter;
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
    checked, retained: checked - missingCount, missingCount, addedCount, conflictCount, groups, limited, rawMarkerChanges,
    score: checked && !limited && !conflictCount ? Math.round((checked - missingCount) * 100 / checked) : null
  };
}

export function intentReviewSummary(review) {
  if (!review) return '';
  const coverage = review.checked
    ? 'Normalized lexical markers retained: ' + review.retained + '/' + review.checked
    : 'No explicit markers detected';
  const changes = review.groups.filter(g => g.missing || g.added)
    .map(g => g.kind + ': ' + g.missing + ' potentially missing, ' + g.added + ' new')
    .join('; ');
  return coverage + (review.conflictCount ? ' · ' + review.conflictCount + ' potential action conflicts' : '') +
    (changes ? ' · ' + changes : '') +
    (review.limited ? ' · Partial scan (size limit)' : '') +
    ' · Lexical check only; semantic equivalence is unverified, even at full marker coverage. Review meaning and any new requirements yourself.';
}
