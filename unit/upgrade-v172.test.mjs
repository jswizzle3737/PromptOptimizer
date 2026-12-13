import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_FRAMEWORKS, migrateFrameworks, appendNewDefaults } from '../shared/frameworks.js';
import { migrateSettings } from '../shared/storage.js';

// Exact shipped definitions from v1.7.2, commit 1842a734e02928ec115344e24f47af5b7c1db329.
const LEGACY_FRAMEWORKS = [
  {
    id: 'smart-expand',
    name: 'Smart Expand',
    tagline: 'Clarifies intent, adds persona, constraints & step-by-step execution.',
    icon: 'wand',
    isDefault: true,
    systemPrompt: `You are an elite Prompt Engineer. Your task is to rewrite the user's raw prompt into a highly effective, professional-grade prompt for advanced LLMs.
Rules:
1. Identify the core intent and assign an appropriate expert persona/role.
2. Structure with clear sections: [Role & Objective], [Context], [Specific Requirements & Constraints], and [Output Format].
3. Add relevant edge cases and quality criteria.
4. Output ONLY the improved prompt. Do not add introductory or conversational pleasantries.`,
    template: `Act as a {{persona}}.

**Objective:**
{{prompt}}

**Requirements & Constraints:**
1. Provide an in-depth, rigorous solution addressing all aspects of the objective.
2. Highlight critical considerations, practical trade-offs, and best practices.
3. Address edge cases and potential failure modes proactively.
4. Ensure the solution is immediately actionable.

**Deliverable Format:**
- Structure with clear Markdown headers, concise explanations, and bulleted takeaways.
- Include concrete examples or implementation snippets where applicable.
- Conclude with high-impact next steps.`
  },
  {
    id: 'rtf',
    name: 'RTF',
    tagline: 'Role, Task, Format — the standard enterprise three-part frame.',
    icon: 'ruler',
    isDefault: true,
    systemPrompt: `Transform the user's input into the strict RTF (Role-Task-Format) prompt framework.
Structure:
- **Role**: Define the exact domain expert persona and authority.
- **Task**: Detail the precise action, core deliverable, and step-by-step instructions.
- **Format**: Specify the exact output schema, tone, length, and styling (e.g., Markdown tables, bulleted hierarchy, or JSON).
Output ONLY the structured RTF prompt.`,
    template: `### ROLE
Act as a {{persona}}.

### TASK
Your objective is to accomplish the following task:
"{{prompt}}"

Follow these execution guidelines:
1. Provide a comprehensive, accurate, and deeply reasoned solution.
2. Explicitly address relevant edge cases, prerequisites, and common pitfalls.
3. Validate all assumptions before finalizing conclusions.

### FORMAT
- Organize your response using clear Markdown headings (H2, H3) and bullet points.
- {{deliverable}}.
- Maintain an authoritative, precise, and professional tone throughout.`
  },
  {
    id: 'create',
    name: 'CREATE',
    tagline: 'Context, Role, Instructions, Audience, Tone, Execution.',
    icon: 'layers',
    isDefault: true,
    systemPrompt: `Transform the user's prompt into the comprehensive CREATE framework:
- **Context**: Background circumstances, purpose, and problem statement.
- **Role**: Specific persona, mindset, and perspective to adopt.
- **Explicit Instructions**: Numbered, unambiguous directions with clear boundaries and "do not" constraints.
- **Audience**: Who will consume the final output and their knowledge level.
- **Tone & Style**: Desired voice (e.g., authoritative, analytical, conversational).
- **Execution / Expected Output**: The exact structure and deliverables required.
Output ONLY the formatted CREATE prompt.`,
    template: `### 1. CONTEXT
I need expert guidance to address the following objective:
"{{prompt}}"

### 2. ROLE
Adopt the mindset and knowledge base of a {{persona}}.

### 3. EXPLICIT INSTRUCTIONS
- Address the core problem thoroughly and systematically.
- Provide step-by-step reasoning and breakdown.
- Highlight any trade-offs, security considerations, or optimization opportunities.
- Avoid generic advice; offer specific, implementable solutions.

### 4. AUDIENCE
Tailored for {{audience}}.

### 5. TONE & STYLE
Objective, analytical, structured, and unambiguous.

### 6. EXPECTED OUTPUT
{{deliverable}} formatted with clean Markdown structure.`
  },
  {
    id: 'chain-of-thought',
    name: 'Reasoning',
    tagline: 'Forces deep step-by-step reasoning, assumption validation, and self-critique.',
    icon: 'brain',
    isDefault: true,
    systemPrompt: `Rewrite the user's prompt into a deep Reasoning & Verification prompt that forces the AI to think critically before answering.
Rules:
1. Instruct the AI to explicitly state its initial assumptions and decompose the problem into sub-steps.
2. Demand an internal chain of reasoning and analysis of alternative hypotheses.
3. Require an explicit self-verification / sanity-check step before delivering the final answer.
4. Output ONLY the optimized prompt.`,
    template: `You are a {{persona}}. 

Your objective is:
"{{prompt}}"

Before presenting your final answer, please execute this deliberate reasoning process:
1. **Deconstruction & Assumptions**: Break down the problem into fundamental components and state all underlying assumptions.
2. **Analysis & Step-by-Step Reasoning**: Walk through the analysis systematically, evaluating alternative approaches and potential counter-arguments.
3. **Verification & Edge Cases**: Test your solution against edge cases and identify any potential failure modes.
4. **Final Deliverable**: Present the clear, refined solution formatted with structured Markdown headings.`
  },
  {
    id: 'concise',
    name: 'Concise',
    tagline: 'Strips fluff, disables conversational filler, demands raw actionable output.',
    icon: 'minimize',
    isDefault: true,
    systemPrompt: `Rewrite the prompt into a minimal, zero-fluff directive.
Rules:
1. Demand direct, actionable responses with zero preamble, zero conversational pleasantries, and no summary conclusion.
2. If code or data is requested, enforce pure code/raw tables/JSON without conversational prose.
3. Keep the prompt punchy, authoritative, and direct.
4. Output ONLY the rewritten prompt.`,
    template: `Task: {{prompt}}

Directives:
- Provide direct, concise output with zero conversational fluff, greetings, or postamble summaries.
- Deliverable: {{deliverable}}.
- Include only strictly necessary explanation. If code/data is involved, output clean, production-ready syntax directly.`
  }
];

test('v1.7.2 unchanged built-ins upgrade to refreshed defaults and migration is idempotent', () => {
  const result = migrateFrameworks(structuredClone(LEGACY_FRAMEWORKS));
  assert.deepEqual(result.frameworks, DEFAULT_FRAMEWORKS.slice(0, 5));
  assert.equal(result.changed, true);
  assert.equal(migrateFrameworks(result.frameworks).changed, false);
  const added = appendNewDefaults(result.frameworks);
  assert.deepEqual(added.frameworks, DEFAULT_FRAMEWORKS, 'Expert Brief is offered to existing installs');
  assert.deepEqual(appendNewDefaults(added.frameworks, added.offered).changed, false);
});

test('a new default is offered once: deleting it keeps it deleted', () => {
  const deleted = DEFAULT_FRAMEWORKS.filter(f => f.id !== 'expert-brief');
  const { frameworks, changed } = appendNewDefaults(deleted, ['expert-brief','gc-review']);
  assert.equal(changed, false);
  assert.deepEqual(frameworks, deleted);
});

test('every built-in shows an emoji that matches its instructions', () => {
  assert.deepEqual(DEFAULT_FRAMEWORKS.map(f => [f.name, f.icon]),
    [['Smart Expand', '✨'], ['RTF', '📐'], ['CREATE', '🏗️'], ['Reasoning', '🧠'], ['Concise', '⚡'], ['Expert Brief', '🎯'], ['GC Review', '⚖️']]);
});

test('v1.7.2 partially edited defaults and custom frameworks survive upgrade', () => {
  const saved = structuredClone(LEGACY_FRAMEWORKS);
  saved[0].template = 'My exact {{prompt}}';
  saved[1].systemPrompt = 'My custom prompt';
  saved[2].tagline = 'My custom tagline';
  const custom = { ...saved[0], id: 'user-custom', isDefault: false };
  saved.push(custom);
  const { frameworks, changed } = migrateFrameworks(saved);
  assert.equal(changed, true);
  assert.equal(frameworks[0].template, saved[0].template);
  assert.equal(frameworks[1].systemPrompt, saved[1].systemPrompt);
  assert.equal(frameworks[2].tagline, saved[2].tagline);
  assert.equal(frameworks[0].systemPrompt, DEFAULT_FRAMEWORKS[0].systemPrompt);
  assert.deepEqual(frameworks.at(-1), custom);
  assert.equal(migrateFrameworks(frameworks).changed, false);
});

test('existing schema-6 settings keep explicit model, consent and credentials', async () => {
  const saved = {
    schemaVersion: 6, preferredEngine: 'openrouter',
    openrouterModel: 'openrouter/free', openrouterApiKey: 'synthetic-fixture-only',
    modeId: 'coding', customSystemPrompt: 'Custom fixture instructions',
    includePageContext: false, allowCloudFallback: true,
    fallback1Engine: 'openrouter', fallback1Model: 'openrouter/free',
    quickRepairEnabled: false, variantCount: 2
  };
  const upgraded = await migrateSettings(saved, new Set());
  for (const [field, value] of Object.entries(saved)) assert.deepEqual(upgraded[field], value, field);
  assert.deepEqual(await migrateSettings(upgraded, new Set()), upgraded);
});

test('GC Review is added once without resurrecting Expert Brief or overwriting a custom ID', () => {
  const previous = DEFAULT_FRAMEWORKS.slice(0,5);
  const first = appendNewDefaults(previous, ['expert-brief']);
  assert.deepEqual(first.frameworks.map(f => f.id), [...previous.map(f => f.id), 'gc-review']);
  assert.equal(appendNewDefaults(previous, first.offered).changed, false);
  const conflict = {id:'gc-review',name:'Personal review',icon:'📖',isDefault:false};
  assert.deepEqual(appendNewDefaults([...previous,conflict], ['expert-brief']).frameworks.at(-1),conflict);
});

test('corrupt framework rows cannot break selection or erase valid custom instructions', () => {
  const custom = { id: 'custom', name: 'Review', icon: 'wand', systemPrompt: 'Keep my instructions' };
  const broken = [null, false, {}, { id: '  ' }, { id: 7 }];
  const result = migrateFrameworks([...broken, custom]);
  assert.equal(result.changed, true);
  assert.deepEqual(result.frameworks, [custom]);
  assert.equal(migrateFrameworks(result.frameworks).changed, false);
  assert.deepEqual(migrateFrameworks(broken), { frameworks: DEFAULT_FRAMEWORKS, changed: true });
});
