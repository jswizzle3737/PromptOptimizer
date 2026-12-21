/**
 * Multi-step Prompt Chains — pure domain model, validation, variable extraction,
 * and step-by-step chaining helpers. Zero DOM or Firebase SDK dependencies.
 */

import { normalizeLabels, recordTombstone, removeTombstone } from './library.js';
import { parseTemplateVariables, fillTemplate } from './templates.js';
import { generateOfflineOptimization } from './frameworks.js';

export const CHAINS_KEY = 'promptcraft_chains';

export const CHAIN_LIMITS = Object.freeze({
  MAX_CHAINS: 60,
  TITLE_MAX: 120,
  DESCRIPTION_MAX: 300,
  STEPS_MIN: 1,
  STEPS_MAX: 10,
  STEP_TITLE_MAX: 80,
  STEP_PROMPT_MAX: 12000,
  OUTPUT_VAR_MAX: 40,
  STEPS_JSON_MAX: 30000
});

const OUTPUT_VAR_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/**
 * Sanitize a step output variable name (e.g. "Step 1 Output" -> "step_1_output").
 */
export function sanitizeOutputVar(raw, index = 0) {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, CHAIN_LIMITS.OUTPUT_VAR_MAX);
  if (cleaned && OUTPUT_VAR_PATTERN.test(cleaned)) return cleaned;
  return `step${index + 1}_output`;
}

/**
 * Normalize an optional conditional branching rule on a step.
 */
export function normalizeStepCondition(raw) {
  if (!raw || typeof raw !== 'object' || !raw.enabled) return null;
  const type = ['contains', 'not_contains', 'regex', 'min_length', 'is_json'].includes(raw.type)
    ? raw.type
    : 'contains';
  const value = String(raw.value ?? '').slice(0, 240);
  const action = ['continue', 'skip_to_step', 'use_fallback'].includes(raw.action)
    ? raw.action
    : 'continue';
  const targetStepIndex = Number.isInteger(raw.targetStepIndex) && raw.targetStepIndex >= 0
    ? raw.targetStepIndex
    : undefined;
  const fallbackText = String(raw.fallbackText ?? '').slice(0, 2000);
  return {
    enabled: true,
    type,
    value,
    action,
    ...(targetStepIndex !== undefined ? { targetStepIndex } : {}),
    ...(fallbackText ? { fallbackText } : {})
  };
}

/**
 * Evaluate a step condition against previous step output.
 */
export function evaluateStepCondition(condition, previousOutput = '') {
  if (!condition || !condition.enabled) return { matched: true, action: 'continue' };
  const text = String(previousOutput ?? '');
  let matched = true;

  switch (condition.type) {
    case 'contains':
      matched = text.toLowerCase().includes((condition.value || '').toLowerCase());
      break;
    case 'not_contains':
      matched = !text.toLowerCase().includes((condition.value || '').toLowerCase());
      break;
    case 'regex':
      try {
        matched = new RegExp(condition.value, 'i').test(text);
      } catch {
        matched = false;
      }
      break;
    case 'min_length': {
      const min = parseInt(condition.value, 10) || 0;
      matched = text.length >= min;
      break;
    }
    case 'is_json':
      try {
        JSON.parse(text);
        matched = true;
      } catch {
        matched = false;
      }
      break;
  }

  return {
    matched,
    action: condition.action || 'continue',
    targetStepIndex: condition.targetStepIndex,
    fallbackText: condition.fallbackText
  };
}

/**
 * Normalize a single step in a prompt chain.
 */
export function normalizeChainStep(raw, index = 0) {
  const promptText = String(raw?.promptText ?? raw?.text ?? '').trim().slice(0, CHAIN_LIMITS.STEP_PROMPT_MAX);
  const title = (String(raw?.title ?? '').trim() || `Step ${index + 1}`).slice(0, CHAIN_LIMITS.STEP_TITLE_MAX);
  const id = String(raw?.id ?? '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48)
    || `step_${index + 1}_${Math.random().toString(36).slice(2, 6)}`;
  const framework = String(raw?.framework ?? 'smart-expand').trim().slice(0, 64) || 'smart-expand';
  const outputVar = sanitizeOutputVar(raw?.outputVar, index);
  const condition = normalizeStepCondition(raw?.condition);
  return {
    id,
    title,
    promptText,
    framework,
    outputVar,
    ...(condition ? { condition } : {})
  };
}

/**
 * Validate and normalize a full prompt chain object.
 * Throws descriptive errors when required fields are missing or out of bounds.
 */
export function validateChain(input) {
  if (!input || typeof input !== 'object') {
    throw new Error('Chain data is required.');
  }
  const title = String(input.title ?? '').trim().slice(0, CHAIN_LIMITS.TITLE_MAX);
  if (!title) throw new Error('Chain title is required.');

  const description = String(input.description ?? '').trim().slice(0, CHAIN_LIMITS.DESCRIPTION_MAX);
  const labels = normalizeLabels(input.labels);

  const rawSteps = Array.isArray(input.steps) ? input.steps : [];
  if (rawSteps.length < CHAIN_LIMITS.STEPS_MIN) {
    throw new Error('Add at least one step to the prompt chain.');
  }
  if (rawSteps.length > CHAIN_LIMITS.STEPS_MAX) {
    throw new Error(`A prompt chain supports up to ${CHAIN_LIMITS.STEPS_MAX} steps.`);
  }

  const steps = rawSteps.map((step, idx) => {
    const normalized = normalizeChainStep(step, idx);
    if (!normalized.promptText) {
      throw new Error(`Step ${idx + 1} (${normalized.title}) requires prompt text.`);
    }
    return normalized;
  });

  const stepsJson = JSON.stringify(steps);
  if (stepsJson.length > CHAIN_LIMITS.STEPS_JSON_MAX) {
    throw new Error('Combined step prompts exceed the sync size limit. Trim long steps and retry.');
  }

  const now = Date.now();
  const createdAt = Number.isSafeInteger(input.createdAt) && input.createdAt >= 0 ? input.createdAt : now;
  const updatedAt = Number.isSafeInteger(input.updatedAt) && input.updatedAt >= 0 ? input.updatedAt : createdAt;
  const id = String(input.id ?? '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 128)
    || `chain_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  return {
    id,
    title,
    description,
    labels,
    steps,
    pinned: input.pinned === true,
    createdAt,
    updatedAt
  };
}

/**
 * Sort prompt chains with pinned chains first, then most recently updated.
 */
export function sortChains(chains = []) {
  return [...chains].sort(
    (a, b) => (Number(Boolean(b?.pinned)) - Number(Boolean(a?.pinned))) || ((Number(b?.updatedAt) || 0) - (Number(a?.updatedAt) || 0))
  );
}

/**
 * Collect user-supplied input variables required across all steps of a chain,
 * automatically excluding `prev_output` and any `outputVar` produced by an earlier step.
 * @param {any} chain
 * @returns {Array<{ name: string; raw: string; type: string; defaultValue: string; options: string[] }>}
 */
export function extractChainInputVariables(chain) {
  const steps = Array.isArray(chain?.steps) ? chain.steps : [];
  const produced = new Set(['prev_output']);
  const seen = new Map();

  for (const step of steps) {
    const vars = parseTemplateVariables(step?.promptText || '');
    for (const v of vars) {
      if (produced.has(v.name)) continue;
      if (!seen.has(v.name)) seen.set(v.name, v);
    }
    if (step?.outputVar) produced.add(step.outputVar);
  }

  return [...seen.values()];
}

/**
 * Resolve a chain step's template using initial user variables plus outputs
 * produced by earlier steps (`{{prev_output}}` and `{{stepN_output}}` / custom `outputVar`).
 * @param {any} step
 * @param {{ initialValues?: Record<string, string>; stepOutputs?: Record<string, string>; prevOutput?: string }} [opts]
 */
export function resolveChainStepPrompt(step, { initialValues = {}, stepOutputs = {}, prevOutput = '' } = {}) {
  const combined = {
    ...initialValues,
    ...stepOutputs,
    prev_output: prevOutput
  };
  return fillTemplate(String(step?.promptText ?? ''), combined);
}

/**
 * Run a single chain step deterministically offline using the chosen framework and target profile.
 * @param {any} step
 * @param {{ initialValues?: Record<string, string>; stepOutputs?: Record<string, string>; prevOutput?: string; frameworks?: any[]; targetProfile?: { id?: string; name?: string; offlineNote?: string } | null }} [opts]
 */
export function runOfflineChainStep(step, {
  initialValues = {},
  stepOutputs = {},
  prevOutput = '',
  frameworks = [],
  targetProfile = null
} = {}) {
  const resolved = resolveChainStepPrompt(step, { initialValues, stepOutputs, prevOutput });
  const frameworkId = step?.framework || 'smart-expand';
  const optimized = generateOfflineOptimization(resolved, frameworkId, frameworks, {
    targetNote: targetProfile?.offlineNote
  });
  return {
    resolvedPrompt: resolved,
    optimizedPrompt: optimized,
    framework: frameworkId
  };
}

/**
 * Starter multi-step chains seeded into fresh workspaces.
 */
export const STARTER_CHAINS = [
  {
    id: 'chain_starter_feature_spec',
    title: 'Feature Spec -> Plan -> Test Cases',
    description: 'Turn a product idea into a technical specification, phased rollout plan, and edge-case test matrix.',
    labels: ['engineering', 'planning'],
    pinned: true,
    steps: [
      {
        id: 'step_spec',
        title: 'Product & Technical Spec',
        framework: 'smart-expand',
        outputVar: 'spec_doc',
        promptText: 'Draft a clear technical specification for {{feature=passkey login}} in {{stack=React + Express}}. Include user flows, security assumptions, data schema, and non-goals.'
      },
      {
        id: 'step_plan',
        title: 'Implementation Plan',
        framework: 'chain-of-thought',
        outputVar: 'impl_plan',
        promptText: 'Based on the specification below, break delivery into incremental milestones with file-level changes, migration steps, and rollback triggers.\n\nSpecification:\n{{spec_doc}}'
      },
      {
        id: 'step_tests',
        title: 'QA & Edge-Case Matrix',
        framework: 'gc-review',
        outputVar: 'test_matrix',
        promptText: 'Write a prioritized verification checklist and unit/integration test cases covering failure modes, auth edge cases, and regressions for this plan.\n\nImplementation Plan:\n{{impl_plan}}'
      }
    ],
    createdAt: 1734000200000,
    updatedAt: 1734000200000
  },
  {
    id: 'chain_starter_bug_postmortem',
    title: 'Incident Triage -> Root Cause -> Postmortem',
    description: 'Structure raw incident notes into a debugging checklist, root-cause hypothesis, and blameless postmortem.',
    labels: ['debugging', 'ops'],
    pinned: false,
    steps: [
      {
        id: 'step_triage',
        title: 'Triage & Repro Steps',
        framework: 'chain-of-thought',
        outputVar: 'triage_notes',
        promptText: 'Analyze the incident symptoms for {{service=checkout API}} and list the top 3 root-cause hypotheses with exact logs/metrics to check first. Symptoms: {{symptoms=504 timeouts under peak load}}.'
      },
      {
        id: 'step_postmortem',
        title: 'Blameless Postmortem',
        framework: 'concise',
        outputVar: 'postmortem',
        promptText: 'Convert these triage findings into a concise blameless postmortem with Impact, Timeline, Root Cause, Immediate Mitigation, and Follow-Up Action Items.\n\nFindings:\n{{prev_output}}'
      }
    ],
    createdAt: 1734000250000,
    updatedAt: 1734000250000
  }
];

/* --------------------------------------------------- Extension storage API */
function hasChromeLocalStorage() {
  return typeof chrome !== 'undefined' && Boolean(chrome?.storage?.local);
}

/**
 * Read saved prompt chains from chrome.storage.local (returns sorted list).
 * Safe to import in Node/web contexts where chrome.storage is absent.
 * @returns {Promise<any[]>}
 */
export async function getChains() {
  if (!hasChromeLocalStorage()) return [];
  const data = await chrome.storage.local.get(CHAINS_KEY);
  const raw = data?.[CHAINS_KEY];
  if (!Array.isArray(raw)) return [];
  const clean = [];
  for (const item of raw) {
    try { clean.push(validateChain(item)); } catch {}
  }
  return sortChains(clean);
}

/**
 * Replace all saved prompt chains in chrome.storage.local after validation.
 * @param {any[]} chains
 * @returns {Promise<any[]>}
 */
export async function saveChains(chains) {
  if (!Array.isArray(chains)) throw new Error('Invalid chains payload.');
  const clean = [];
  const seen = new Set();
  for (const item of chains) {
    if (clean.length >= CHAIN_LIMITS.MAX_CHAINS) break;
    try {
      const valid = validateChain(item);
      if (seen.has(valid.id)) continue;
      seen.add(valid.id);
      clean.push(valid);
    } catch {}
  }
  const sorted = sortChains(clean);
  if (hasChromeLocalStorage()) {
    await chrome.storage.local.set({ [CHAINS_KEY]: sorted });
  }
  return sorted;
}

/**
 * Create or update a single prompt chain in chrome.storage.local.
 * @param {any} input
 * @returns {Promise<any>}
 */
export async function upsertChain(input) {
  const existing = await getChains();
  const prev = input?.id ? existing.find(c => c.id === input.id) : null;
  const now = Date.now();
  const valid = validateChain({
    ...(prev || {}),
    ...input,
    createdAt: prev?.createdAt ?? input?.createdAt ?? now,
    updatedAt: Math.max(now, (Number(prev?.updatedAt) || 0) + 1)
  });
  const idx = existing.findIndex(c => c.id === valid.id);
  if (idx >= 0) {
    existing[idx] = valid;
  } else {
    if (existing.length >= CHAIN_LIMITS.MAX_CHAINS) {
      throw new Error(`Up to ${CHAIN_LIMITS.MAX_CHAINS} prompt chains are supported. Delete one to make room.`);
    }
    existing.unshift(valid);
  }
  await saveChains(existing);
  if (hasChromeLocalStorage()) {
    try { await removeTombstone('chain', valid.id); } catch {}
  }
  return valid;
}

/**
 * Delete a prompt chain by id and record a sync tombstone so deletion propagates via Firestore.
 * @param {string} id
 * @returns {Promise<boolean>}
 */
export async function deleteChain(id) {
  const targetId = String(id || '').trim();
  if (!targetId) return false;
  const existing = await getChains();
  const next = existing.filter(c => c.id !== targetId);
  if (next.length === existing.length) return false;
  await saveChains(next);
  if (hasChromeLocalStorage()) {
    try { await recordTombstone('chain', targetId); } catch {}
  }
  return true;
}

