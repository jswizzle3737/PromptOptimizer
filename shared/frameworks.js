/**
 * PromptOptimizer Frameworks & Rule-Based Optimizers
 * Supports user-editable, customizable, and dynamically extensible frameworks.
 *
 * Framework definitions are persisted to chrome.storage.local on first use, so
 * a change to DEFAULT_FRAMEWORKS below does NOT reach an existing install.
 * Any shape change must go through `migrateFrameworks`.
 */

import { hasIcon, isEmoji } from './icons.js';
import { modeInstructions, recommendMode, resolveMode, RESPONSE_STYLE } from './modes.js';
import { concise } from './action-engine.js';
import { getTargetProfileById, adaptOfflinePromptForTarget } from './target-profiles.js';

const LEGACY_DEFAULT_FRAMEWORKS = [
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

// Update shipped defaults only when their individual fields still match the old
// values. A user-edited field or custom framework is never overwritten.
// Previous values are used only to recognize untouched fields during upgrades.
const V190_DEFAULTS = {
  "smart-expand": {
    "tagline": "Turn a draft into a compact, actionable brief with goal, constraints and acceptance criteria.",
    "systemPrompt": "Rewrite the draft as a focused task brief. State the objective first, give a relevant role only if useful, include explicit constraints and a checkable deliverable. Add only material missing context or edge cases; never invent facts, scope or permissions. Output only the rewritten prompt.",
    "template": "### Objective\n{{prompt}}\n\nAct as a {{persona}} when relevant.\n\n### Requirements\n- Preserve all explicit constraints; identify only material edge cases.\n- State material assumptions and verify the result against the requested goal.\n\n### Output format\n- {{deliverable}}. Follow the requested format."
  },
  "rtf": {
    "tagline": "Role, task and format — compact, distinct output contract.",
    "systemPrompt": "Rewrite the draft using Role, Task and Format. Define the relevant role, state the precise task with its existing constraints, and specify the requested deliverable. Do not add sections or invent details. Output only the rewritten prompt.",
    "template": "### ROLE\nAct as a {{persona}}.\n\n### TASK\n{{prompt}}\n- Follow the original requirements; verify the requested deliverable.\n\n### FORMAT\n- {{deliverable}}. Respect any explicit output format."
  },
  "create": {
    "tagline": "Context, role, instructions, audience, tone and execution without filler.",
    "systemPrompt": "Rewrite into Context, Role, Instructions, Audience, Tone and Expected Output only where they add value. Keep the original facts and boundaries. Do not infer personal facts, audience or tone as requirements; label material assumptions. Output only the rewritten prompt.",
    "template": "### Context\n{{prompt}}\n\n### Role\nAct as a {{persona}} when useful.\n\n### Instructions\n- Preserve constraints and scope; use only relevant context.\n\n### Audience and tone\n- {{audience}} if appropriate; use the requested voice.\n\n### Expected output\n- {{deliverable}} in the requested format."
  },
  "chain-of-thought": {
    "tagline": "Reasoning and verification — evidence, assumptions and concise conclusions.",
    "systemPrompt": "Rewrite as an evidence-based reasoning task. Specify the question, constraints, alternatives and observable verification criteria. Request a concise conclusion, evidence, assumptions and uncertainties, not private chain-of-thought. Output only the rewritten prompt.",
    "template": "### Objective\n{{prompt}}\n\nAct as a {{persona}} when useful.\n\n### Analysis and verification\n1. Identify relevant facts, assumptions and alternatives.\n2. Verify the conclusion against constraints and material edge cases.\n\n### Deliverable\n- Lead with the conclusion and concise supporting evidence; do not narrate private reasoning."
  },
  "concise": {
    "tagline": "Minimal directive and exact deliverable; no boilerplate.",
    "systemPrompt": "Rewrite as the shortest complete instruction that retains every requirement. Keep the goal, constraints and requested format; remove repetition. Do not add generic roles, invented details or unnecessary steps. Output only the rewritten prompt.",
    "template": "### Task\n{{prompt}}\n\n### Deliverable\n- {{deliverable}}. Respect the exact requested format; omit filler."
  }
};
const V1100_DEFAULTS = {
  "smart-expand": {
    "tagline": "A clear goal, essential constraints and a checkable result.",
    "systemPrompt": "Put the goal first. Keep only the context, constraints and success criteria needed to complete it. Leave a clear, simple request short. Return only the rewritten prompt.",
    "template": "### Task\n{{prompt}}\n\nVerify the result against the stated constraints."
  },
  "rtf": {
    "tagline": "Role, task and output format in three short sections.",
    "systemPrompt": "Use Role, Task and Format. Preserve any specified role. Otherwise choose a relevant perspective without inventing credentials. Specify the deliverable once. Return only the rewritten prompt.",
    "template": "### Role\nAct as a {{persona}} unless another role is specified.\n\n### Task\n{{prompt}}\n\n### Format\n- Return the requested deliverable directly."
  },
  "create": {
    "tagline": "Organize the context, task, audience and expected output.",
    "systemPrompt": "Separate context from instructions. Include role, audience and tone only when supplied or essential. End with the expected output. Omit empty sections. Return only the rewritten prompt.",
    "template": "### Context and task\n{{prompt}}\n\n### Expected output\n- Use the stated audience, tone and format. Preserve facts and required wording."
  },
  "chain-of-thought": {
    "tagline": "Compare evidence and verify the conclusion.",
    "systemPrompt": "State the decision and criteria. Request a concise conclusion supported by evidence, material trade-offs and uncertainty. Ask for verification, never private reasoning. Return only the rewritten prompt.",
    "template": "### Question\n{{prompt}}\n\n### Evidence\n1. Check the relevant facts and assumptions.\n2. Verify the conclusion against the stated criteria. Give only the decisive reasons."
  },
  "concise": {
    "tagline": "The shortest instruction that keeps every requirement.",
    "systemPrompt": "Use one direct instruction when possible. Remove filler and repetition. Preserve every constraint and the requested output format. Skip role labels and boilerplate. Return only the rewritten prompt.",
    "template": "{{prompt}}"
  }
};

// 1.11.0: sharper instructions, emoji icons that match each framework, and the
// new Expert Brief framework. Only untouched shipped fields are replaced.
const V1110_DEFAULTS = {
  "smart-expand": {
    "icon": "\u2728",
    "tagline": "Expand a rough ask into a goal-first brief with constraints, edge cases and a checkable result.",
    "systemPrompt": "Rewrite the draft as a goal-first task brief. Lead with the outcome the user wants. Keep every stated fact, constraint and required wording. Add only the context, edge cases and success criteria a strong expert would need to get it right the first time. Mark unknown specifics as [bracketed placeholders]; never invent them. End with a checkable definition of done. Keep a clear, simple request short. Return only the rewritten prompt.",
    "template": "### Goal\n{{prompt}}\n\n### Requirements\n- Keep every stated constraint; handle material edge cases.\n- Verify the result against the goal before answering."
  },
  "rtf": {
    "icon": "\uD83D\uDCD0",
    "tagline": "Role, Task, Format: who answers, what to do, and how to return it.",
    "systemPrompt": "Rewrite the draft in exactly three labelled sections: Role, Task, Format. Role: keep any role the user gave; otherwise choose the most relevant expert perspective, without invented credentials. Task: one precise instruction carrying every stated input, constraint and boundary. Format: the exact deliverable shape (structure, length, tone, file or code type), stated once. Add no other sections. Return only the rewritten prompt.",
    "template": "### Role\nAct as a {{persona}} unless another role is specified.\n\n### Task\n{{prompt}}\n\n### Format\n- Return the requested deliverable directly, in the requested format."
  },
  "create": {
    "icon": "\uD83C\uDFD7\uFE0F",
    "tagline": "Context, Role, Instructions, Audience, Tone, Expected output: only the parts that matter.",
    "systemPrompt": "Rewrite the draft using CREATE: Context, Role, Explicit instructions, Audience, Tone, Expected output. Put background before instructions. Write instructions as numbered, unambiguous steps, including any do-not limits. Include role, audience and tone only when supplied or essential to quality; never invent personal facts. Omit empty sections. End with the expected output. Return only the rewritten prompt.",
    "template": "### Context and task\n{{prompt}}\n\n### Instructions\n1. Use only the relevant context; preserve facts and required wording.\n2. Write for {{audience}} in the stated tone.\n\n### Expected output\n- The requested deliverable in the stated format."
  },
  "chain-of-thought": {
    "icon": "\uD83E\uDDE0",
    "tagline": "Weigh evidence and alternatives, then verify the conclusion.",
    "systemPrompt": "Rewrite the draft as an evidence-based reasoning task. State the question or decision and the criteria that settle it. Ask the model to name key assumptions, compare the main options against the criteria, test the leading answer against edge cases and counter-evidence, then give a concise conclusion with its confidence and what would change it. Request the decisive reasons, never private chain-of-thought. Return only the rewritten prompt.",
    "template": "### Question\n{{prompt}}\n\n### Reasoning\n1. State key assumptions and decision criteria.\n2. Compare the main options.\n3. Verify the leading answer against edge cases.\n\n### Answer\n- Conclusion first, then the decisive reasons and confidence."
  },
  "concise": {
    "icon": "\u26A1",
    "tagline": "The shortest instruction that keeps every requirement.",
    "systemPrompt": "Rewrite the draft as the shortest complete instruction, ideally one direct imperative sentence. Keep every constraint, number, name, required wording and output format. Cut filler, politeness, repetition, role labels and boilerplate. Never add requirements. Return only the rewritten prompt.",
    "template": "{{prompt}}"
  }
};

// Expert Brief reverse-engineers the output pattern of GC AI's Easy Prompt:
// one plain paragraph that names the exact subject, the expert's focus areas,
// the output format and a request for quoted evidence, framed neutrally.
// Unlike the examples it is modelled on, it never invents facts: unknowns
// become [bracketed placeholders] and the model is told to ask for them.
const V1110_EXPERT_BRIEF = {
  id: 'expert-brief',
  name: 'Expert Brief',
  icon: '\uD83C\uDFAF',
  isDefault: true,
  tagline: 'Plain ask in, expert brief out: one tight paragraph with focus areas, format and evidence.',
  systemPrompt: "Rewrite the draft the way a senior expert briefs a capable new colleague: one plain-language paragraph of two to four imperative sentences, with no headings or lists. 1) Open with the action verb and name the exact subject (for example 'the attached supplier contract', not 'this'); spell out acronyms and replace vague pronouns. 2) Name the perspective or side when it matters. 3) Add the two to four specific focus areas a domain expert would check first. 4) State the output format (table, numbered list, short email, plain-English summary) and who will read it. 5) Ask for exact quotes or sources supporting each finding. Keep it neutral: never imply the conclusion. Keep every fact and constraint. Put unknown specifics (jurisdiction, size, dates, parties) in [brackets] instead of inventing them, and tell the model to ask for missing information that would change the answer. Return only the rewritten prompt.",
  template: "Act as a {{persona}}.\n\n{{prompt}}\n\nUse the context given and focus first on what an expert would check. Return the requested format in plain language. Cite the source for each finding; ask for missing facts that would change the answer."
};

// 1.12 keeps paragraph briefs separate from structured source reviews.
// The latter is an original adaptation of GC AI's public Easy Prompt examples.
// https://gc.ai/blog/ai-prompts-for-lawyers and https://gc.ai/features/easy-prompt
const V1150_DEFAULTS = {
  'smart-expand': {
    ...V1110_DEFAULTS['smart-expand'],
    systemPrompt: 'Rewrite as an outcome-first task. Preserve the starting point, explicit limits and exact deliverable. Distinguish completed work from what remains. Add a checkable success criterion only when it follows from the goal. For a build, name the smallest next change and its acceptance check. For a simple ask, stay brief. Leave unknowns open. Return only the rewritten prompt.'
  },
  rtf: {
    ...V1110_DEFAULTS.rtf,
    systemPrompt: 'Return only a prompt with three sections. Role: preserve the requested perspective or choose one relevant specialty without inventing credentials or authority. Task: use one active instruction with the subject, inputs, scope and exclusions. Format: specify the deliverable, audience and exact output constraints once. Preserve literal examples, field names and units. Omit unsupported details.'
  },
  create: {
    ...V1110_DEFAULTS.create,
    systemPrompt: 'Return only the rewritten prompt. Use CREATE in order. Context: separate source material from instructions. Role: identify the perspective if relevant. Explicit instructions: order dependent actions and retain exclusions. Audience: use only the audience given. Tone: preserve the requested voice and examples. Expected output: state the artifact and any acceptance criteria once. Omit empty sections and never supply unstated background.',
    template: '### Context and task\n{{prompt}}\n\n### Instructions\n1. Use the supplied facts and required wording.\n2. Match the stated audience and tone.\n\n### Expected output\n- Return the requested deliverable directly.'
  },
  'chain-of-thought': {
    ...V1110_DEFAULTS['chain-of-thought'],
    systemPrompt: 'Return only a decision or analysis prompt. Preserve the question, constraints and criteria. For a choice, compare viable options on the same criteria. For a diagnosis, test the leading explanation against a counterexample. Ask for the conclusion first, decisive evidence, material uncertainty and what would change the result. Do not ask for private reasoning or invented confidence scores.',
    template: '### Question\n{{prompt}}\n\n### Reasoning\n1. Check assumptions against the evidence.\n2. Test the conclusion against counterexamples.\n\n### Answer\n- Lead with the conclusion, decisive reasons and uncertainty.'
  },
  concise: {
    ...V1110_DEFAULTS.concise,
    systemPrompt: 'Return only the shortest complete version of the draft. Start with a verb. Keep negations, exceptions, quantities, identifiers, quoted text, language and exact output constraints. Combine only equivalent requirements. Use separate bullets if merging clauses would change their meaning. Add no role, context, steps or commentary. Leave an already minimal request intact.'
  },
  'expert-brief': {
    ...V1110_EXPERT_BRIEF,
    systemPrompt: 'Return only one plain paragraph of two to four imperative sentences. Name the action, subject and relevant perspective without inventing facts. Select the few checks that most affect the outcome. Ask for a usable deliverable in the stated format, with exact support for factual findings where applicable. Keep the question neutral. Ask for missing information only when it would change the answer. No headings or lists.',
    template: 'Act as an expert in the subject, using the supplied context. {{prompt}} Cite sources for material findings. Ask only about gaps that could change the result.'
  },
  'gc-review': {
    id: 'gc-review', name: 'GC Review', icon: '⚖️', isDefault: true,
    tagline: 'Turn a rough request into a structured review with evidence, impact and next steps.',
    systemPrompt: 'Rewrite the draft as a neutral, evidence-based review prompt. Return only the prompt. Use short headings and numbered checks. Role: name the relevant reviewer and the side represented only if known. Context: identify the exact material, goal and constraints. Preserve defined terms, dates and jurisdiction. Never assume missing facts, governing law or access to a document. Task: select two to four concrete checks that fit the request. For an NDA, consider exclusions, disclosure duties and survival. For code, consider failure behavior, compatibility and tests. Do not assume a defect exists. Format: respect any explicit output contract. Otherwise rank material findings by impact and pair each with a pinpoint quote or reference, consequence and practical revision. Verification: separate evidence from inference, flag missing sources, and ask only questions that could change the recommendation. Never fabricate quotations or citations.',
    template: '### Role\nAct as a reviewer in the relevant field.\n\n### Context\n{{prompt}}\n\n### Task\n1. Check material issues neutrally.\n2. Flag missing evidence.\n\n### Format\n- Unless specified, rank findings by impact. Include source, consequence and fix.'
  }
};

// v1.16. Keep old strings above for field-by-field upgrades. See docs/prompt-methods.md.
const REFRESHED_DEFAULTS = {
  'smart-expand': {
    ...V1150_DEFAULTS['smart-expand'],
    tagline: 'Clarify the goal, scope and how to check success.',
    systemPrompt: 'Return only a ready-to-use prompt. Lead with the requested outcome and artifact. Keep a simple request to one sentence when possible. For complex work, separate inputs, constraints and the next action. Keep completed work distinct from pending work. Include why a constraint matters only if supplied. Derive one observable success check from the goal when useful. Preserve open decisions and limits on action. Never turn a request for advice into permission to execute.',
    template: '### Goal\n{{prompt}}\n\n### Scope\n- Respect the supplied facts and constraints.\n- Verify the result against the goal. Flag blocking edge cases.'
  },
  rtf: {
    ...V1150_DEFAULTS.rtf,
    tagline: 'Specify who should act, what to do and what to return.',
    systemPrompt: 'Return only three short sections. Role names the requested perspective or the narrowest relevant skill, without claiming credentials or access. Task gives an active instruction, its subject, inputs and boundaries. Format pins down the artifact, audience and any exact schema, order, units or length. Keep literal examples separate from source data. Follow the specified format when examples conflict with it. Omit guessed values.',
    template: '### Role\nAct as a {{persona}}.\n\n### Task\n{{prompt}}\n\n### Format\n- Match the requested structure, field names and units.'
  },
  create: {
    ...V1150_DEFAULTS.create,
    tagline: 'Organize a multi-step brief around its audience and output.',
    systemPrompt: 'Return only a CREATE prompt with short headings in order. Context separates facts, source text and examples with clear labels. Role preserves the intended perspective. Explicit instructions number actions in dependency order and keep conditions beside the steps they govern. Audience identifies who will use the result and why. Tone captures the supplied voice and style examples. Expected output states the deliverable and acceptance criteria once. Skip sections that lack support. Do not invent examples, a reader or background.',
    template: '### Context and task\n{{prompt}}\n\n### Instructions\n1. Distinguish examples from facts.\n2. Follow the stated constraints, audience and tone.\n\n### Expected output\n- Return the requested artifact directly.'
  },
  'chain-of-thought': {
    ...V1150_DEFAULTS['chain-of-thought'],
    tagline: 'Compare options or test a diagnosis against the evidence.',
    systemPrompt: 'Return only an analysis prompt. State the question, known evidence and decision criteria neutrally. For a choice, compare viable options against the same criteria and show the decisive trade-off. For a diagnosis, ask for a discriminating check and evidence that could rule out the leading explanation. For other analyses, separate findings from assumptions. Request the conclusion first, concise supporting evidence and material uncertainty. Never request hidden reasoning, a thought transcript or invented confidence scores.',
    template: '### Question\n{{prompt}}\n\n### Evidence\n- Check assumptions and plausible alternatives against the same evidence.\n\n### Answer\n- Give the conclusion, decisive evidence and what could change it.'
  },
  concise: {
    ...V1150_DEFAULTS.concise,
    tagline: 'Remove repetition while keeping exact requirements.',
    systemPrompt: 'Return only the shortest complete instruction in the original language. Lead with the action or question. Cut filler and duplicates. Preserve each condition, exception, negation, quoted string, placeholder, number, unit and output rule exactly. Keep alternatives distinct from cumulative requirements. Use bullets only to prevent ambiguity. Add no role, steps or explanation. If no safe cut remains, return the draft unchanged.',
    template: '{{prompt}}'
  },
  'expert-brief': {
    ...V1150_DEFAULTS['expert-brief'],
    tagline: 'Write a one-paragraph brief for a specialist.',
    systemPrompt: 'Return only one plain paragraph of two to four sentences. Open with the action and its intended use. Frame the work from the relevant discipline without inventing authority. Select the few domain checks that would change the outcome. Request support for material claims from available evidence and flag any decision-critical gap. End with the deliverable and its stated constraints. Preserve neutrality and the requested scope. No headings or lists.',
    template: 'Act as an expert using the supplied context. {{prompt}} Cite available evidence for key findings. Flag only gaps that affect the result.'
  },
  'gc-review': {
    ...V1150_DEFAULTS['gc-review'],
    tagline: 'Rank review findings by impact and tie each fix to a source.',
    systemPrompt: 'Return only a neutral review prompt with four headings. Role identifies the reviewer and represented party if supplied. Context names the material, objective, defined terms, dates, jurisdiction and limits when known. Never assume missing facts, governing law or access to files. Task numbers the few checks that matter to this request. For an NDA these might cover exclusions and survival. For code they might cover failure behavior and regression tests. Preserve any narrower scope. Format honors the explicit output contract. Otherwise rank supported findings by impact, each with a pinpoint quote or reference, consequence and practical revision. Allow a finding of no material issue. Distinguish unavailable evidence from evidence of absence. Never fabricate citations.',
    template: '### Role\nAct as a neutral reviewer for the stated party.\n\n### Context\n{{prompt}}\n\n### Task\n1. Check the supplied evidence.\n2. Separate findings from gaps.\n\n### Format\n- Rank material issues by impact with source, consequence and fix. Report if none are supported.'
  }
};

/** Default frameworks added after first install. Each is offered once, so a deleted one stays deleted. */
const ADDED_DEFAULTS = [REFRESHED_DEFAULTS['expert-brief'], REFRESHED_DEFAULTS['gc-review']];
const OFFERED_KEY = 'promptcraft_frameworks_offered';

export const DEFAULT_FRAMEWORKS = [...LEGACY_DEFAULT_FRAMEWORKS.map(fw => ({ ...fw, ...REFRESHED_DEFAULTS[fw.id] })), ...ADDED_DEFAULTS];

/**
 * Emoji that shipped as `icon` values before v1.1.0, mapped to icon-set names.
 * Keys are matched with the variation selector stripped — see `normalizeIconKey`.
 */
const LEGACY_ICON_MAP = {
  '\u2728': 'wand',           // sparkles
  '\uD83D\uDCD0': 'ruler',    // triangular ruler
  '\uD83C\uDFD7': 'layers',   // building construction
  '\uD83E\uDDE0': 'brain',    // brain
  '\u26A1': 'minimize'        // high voltage
};

/** Strip the emoji variation selector so the two forms of an emoji match. */
function normalizeIconKey(value) {
  return String(value ?? '').replace(/\uFE0F/g, '');
}

/**
 * Bring a stored framework into the current shape.
 * Migrates legacy icons and only unchanged shipped default fields.
 * User-edited fields and custom frameworks survive. Returns { frameworks, changed }.
 */
export function migrateFrameworks(stored) {
  if (!Array.isArray(stored) || stored.length === 0) {
    return { frameworks: DEFAULT_FRAMEWORKS, changed: false };
  }

  // Readers select by id. One corrupt row must not break the entire picker.
  const valid = stored.filter(fw => typeof fw?.id === 'string' && fw.id.trim());
  if (!valid.length) return { frameworks: DEFAULT_FRAMEWORKS, changed: true };
  let changed = valid.length !== stored.length;
  const frameworks = valid.map(fw => {
    if (fw.isDefault === true) {
      const legacy = LEGACY_DEFAULT_FRAMEWORKS.find(d => d.id === fw.id);
      const next = REFRESHED_DEFAULTS[fw.id];
      const last = fw.id === 'expert-brief' ? V1110_EXPERT_BRIEF : V1110_DEFAULTS[fw.id];
      if (next && Object.hasOwn(REFRESHED_DEFAULTS, fw.id)) {
        const patch = {};
        const prior = [legacy, V190_DEFAULTS[fw.id], V1100_DEFAULTS[fw.id], last, V1150_DEFAULTS[fw.id]];
        for (const field of ['icon', 'tagline', 'systemPrompt', 'template']) {
          if (prior.some(p => p?.[field] !== undefined && fw[field] === p[field]) && fw[field] !== next[field]) patch[field] = next[field];
        }
        if (Object.keys(patch).length) { fw = { ...fw, ...patch }; changed = true; }
      }
    }
    if (!hasIcon(fw.icon)) {
      const mapped = LEGACY_ICON_MAP[normalizeIconKey(fw.icon)];
      // Legacy shipped defaults still migrate; deliberate custom emoji survive.
      if (isEmoji(fw.icon) && (!mapped || !DEFAULT_FRAMEWORKS.some(d => d.id === fw.id && d.icon === mapped))) return fw;
      changed = true;
      return { ...fw, icon: mapped || 'wand' };
    }
    return fw;
  });

  return { frameworks, changed };
}

/**
 * Append default frameworks added after install, each exactly once.
 * `offered` lists ids already offered; a user who deletes one keeps it deleted.
 * Returns { frameworks, offered, changed }.
 */
export function appendNewDefaults(frameworks, offered = []) {
  const seen = new Set(Array.isArray(offered) ? offered : []);
  const missing = ADDED_DEFAULTS.filter(d => !seen.has(d.id) && !frameworks.some(f => f?.id === d.id));
  const nextOffered = [...new Set([...seen, ...ADDED_DEFAULTS.map(d => d.id)])];
  return { frameworks: missing.length ? [...frameworks, ...missing] : frameworks, offered: nextOffered, changed: nextOffered.length !== seen.size || missing.length > 0 };
}

/** Load custom frameworks or initialize the built-ins on first use. */
export async function getFrameworks() {
  const result = await chrome.storage.local.get(['promptcraft_frameworks', OFFERED_KEY]);
  const stored = result.promptcraft_frameworks;

  if (Array.isArray(stored) && stored.length > 0) {
    const migrated = migrateFrameworks(stored);
    const added = appendNewDefaults(migrated.frameworks, result[OFFERED_KEY]);
    // Persist the migration once so the fix is not recomputed on every read.
    if (migrated.changed || added.changed) {
      await chrome.storage.local.set({ promptcraft_frameworks: added.frameworks, [OFFERED_KEY]: added.offered });
    }
    return added.frameworks;
  }

  // Initialize defaults in storage
  await chrome.storage.local.set({ promptcraft_frameworks: DEFAULT_FRAMEWORKS, [OFFERED_KEY]: ADDED_DEFAULTS.map(d => d.id) });
  return DEFAULT_FRAMEWORKS;
}

/**
 * Saves the full list of frameworks.
 */
export async function saveFrameworks(frameworks) {
  await chrome.storage.local.set({ promptcraft_frameworks: frameworks });
  return frameworks;
}

/**
 * Adds or updates a single framework by id.
 */
export async function upsertFramework(framework) {
  const list = await getFrameworks();
  const index = list.findIndex(f => f.id === framework.id);
  if (index >= 0) {
    list[index] = { ...list[index], ...framework };
  } else {
    list.push(framework);
  }
  await saveFrameworks(list);
  return list;
}

/**
 * Deletes a framework by id.
 */
export async function deleteFramework(id) {
  const list = await getFrameworks();
  const filtered = list.filter(f => f.id !== id);
  await saveFrameworks(filtered);
  return filtered;
}

/**
 * Resets all frameworks to the default list.
 */
export async function resetFrameworksToDefault() {
  await chrome.storage.local.set({ promptcraft_frameworks: DEFAULT_FRAMEWORKS, [OFFERED_KEY]: ADDED_DEFAULTS.map(d => d.id) });
  return DEFAULT_FRAMEWORKS;
}

/* Persona cues for the offline heuristic. Precedence: code, writing, analysis, legal, security, product, research. */
const CODE_CUES = /\b(?:code\w*|debug\w*|bugs?|functions?|python|javascript|typescript|css|golang|goroutines?|rust|refactor\w*|sql|regex|docker|kubernetes|api endpoint|unit tests?)\b|\b(?:in|using|with) go\b/i;
const WRITING_CUES = /\b(?:write|writer|rewrite|article|blog|email|copy|memo|press release|newsletter|cover letter)s?\b/i;
const ANALYSIS_CUES = /\b(?:analy[sz]e|analysis|data|metrics?|reports?|sql|forecast\w*|cohort|funnel|dashboard|kpi)\b/i;
const LEGAL_CUES = /\b(?:contract|clause|nda|statute|liability|litigation|jurisdiction|compliance|governing law|indemnit\w*|privacy policy|terms of service|counsel|patent)\b/i;
const SECURITY_CUES = /\b(?:security|vulnerabilit\w*|threat model|owasp|pentest\w*|xss|csrf|ssrf|injection|encryption|zero[- ]trust|iam|rbac|cve)\b/i;
const PRODUCT_CUES = /\b(?:prd|product spec|roadmap|onboarding|user journey|wireframe|feature spec|acceptance criteria|release notes?|postmortem|rfc)\b/i;
const RESEARCH_CUES = /\b(?:research|literature review|primary sources?|citations?|fact[- ]check|survey|study|benchmark|whitepaper)\b/i;

/**
 * Extract the offline heuristic's read of a draft: persona, audience,
 * deliverable, and which cue group fired.
 *
 * Whole-word cues only: substring matching let "go" fire on "good" and
 * "category", and "write" on "overwrite".
 *
 * @returns {{ persona: string, audience: string, deliverable: string,
 *             signal: 'code' | 'writing' | 'analysis' | 'legal' | 'security' | 'product' | 'research' | null }}
 */
export function analyzePromptSignals(trimmed) {
  let persona = 'Senior Domain Expert';
  let audience = 'the intended reader';
  let deliverable = 'The requested result';
  let signal = null;

  if (CODE_CUES.test(trimmed)) {
    signal = 'code';
    persona = 'Software Engineer';
    audience = 'Senior software developers';
    deliverable = 'The requested technical result';
  } else if (WRITING_CUES.test(trimmed)) {
    signal = 'writing';
    persona = 'Communications Strategist';
    audience = 'Target end-users and decision-makers';
    deliverable = 'Copy in the requested format';
  } else if (ANALYSIS_CUES.test(trimmed)) {
    signal = 'analysis';
    persona = 'Data Scientist';
    audience = 'Technical and leadership teams';
    deliverable = 'Findings supported by the supplied data';
  } else if (LEGAL_CUES.test(trimmed)) {
    signal = 'legal';
    persona = 'Commercial Legal Counsel';
    audience = 'Business stakeholders and legal reviewers';
    deliverable = 'Risk-ranked legal analysis tied to specific clauses';
  } else if (SECURITY_CUES.test(trimmed)) {
    signal = 'security';
    persona = 'Application Security Engineer';
    audience = 'Engineering and security teams';
    deliverable = 'Prioritized security findings with concrete mitigations';
  } else if (PRODUCT_CUES.test(trimmed)) {
    signal = 'product';
    persona = 'Staff Product Strategist';
    audience = 'Product, design and engineering leads';
    deliverable = 'A crisp spec with scope, trade-offs and acceptance criteria';
  } else if (RESEARCH_CUES.test(trimmed)) {
    signal = 'research';
    persona = 'Research Analyst';
    audience = 'Decision-makers evaluating evidence';
    deliverable = 'Source-backed findings distinguishing facts from inference';
  }

  return { persona, audience, deliverable, signal };
}

/**
 * Offline Heuristic Generator (works with 0 API calls and zero network latency).
 * Analyzes the user's input and builds an enterprise-grade prompt structure.
 *
 * @param {string} rawPrompt
 * @param {string} [frameworkId]
 * @param {Array|null} [customFrameworks]
 * @param {object} [options]
 * @param {string} [options.modeId]
 * @param {boolean} [options.deepen]
 * @param {string} [options.targetNote] - Target-model formatting note (from
 *   target-profiles.js) appended as a final section when present.
 */
export function generateOfflineOptimization(rawPrompt, frameworkId = 'smart-expand', customFrameworks = null, options = {}) {
  const trimmed = String(rawPrompt ?? '').trim();
  if (!trimmed) return '';

  const frameworks = customFrameworks || DEFAULT_FRAMEWORKS;
  const fw = frameworks.find(f => f.id === frameworkId) || frameworks[0] || DEFAULT_FRAMEWORKS[0];

  const { persona, audience, deliverable } = analyzePromptSignals(trimmed);

  // If the framework has a template defined, interpolate variables. One pass
  // over the template with a function replacer: a string replacement would
  // interpret `$&` / `$'` in the user's text, and chained passes would
  // re-substitute any `{{persona}}` the user typed.
  const targetProfile = options.targetProfile || getTargetProfileById(options.targetId);
  const effectiveTargetNote = options.targetNote || targetProfile?.offlineNote || '';
  const resolvedModeId = options.modeId ? resolveMode(options.modeId, trimmed) : 'general';
  const mode = resolvedModeId && resolvedModeId !== 'general' ? modeInstructions(resolvedModeId) : '';
  const responseSection = '\n\n### Response\n- ' + (mode ? mode + '\n- ' : '') + RESPONSE_STYLE;
  const taskTargetSection = responseSection + (effectiveTargetNote
    ? `\n\n**Target model note:**\n${effectiveTargetNote}`
    : '');
  const deepenNote = options.deepen ? buildDeepenNote(trimmed, frameworkId) : '';
  const finish = text => targetProfile
    ? adaptOfflinePromptForTarget(text, targetProfile, { frameworkId: fw.id })
    : text;

  if (fw.template && typeof fw.template === 'string') {
    const values = { prompt: trimmed, persona, audience, deliverable };
    const task = fw.template.replace(/{{(prompt|persona|audience|deliverable)}}/g, (_, key) => values[key]);
    // Respect the built-in output shape even when a provider falls back to offline.
    // Custom templates retain their normal response section.
    if (fw.isDefault && fw.template === REFRESHED_DEFAULTS[fw.id]?.template) {
      const note = effectiveTargetNote ? '**Target model note:** ' + effectiveTargetNote : '';
      const guidance = [mode, RESPONSE_STYLE.replaceAll('\n- ', ' '), note].filter(Boolean).join(' ');
      if (fw.id === 'expert-brief') {
        return finish(task.trimEnd() + ' ' + guidance + (deepenNote ? ' ' + deepenNote.replace(/^- /gm, '').replace(/\n+/g, ' ') : ''));
      }
      if (['rtf', 'gc-review'].includes(fw.id)) {
        return finish(task + '\n- ' + guidance + (deepenNote ? '\n' + deepenNote : ''));
      }
      if (fw.id === 'concise') return concise(task);
    }
    return finish(task + (deepenNote ? '\n\n### Domain checks\n' + deepenNote : '') + taskTargetSection);
  }

  // Never invent an audience or deliverable for a template-free custom framework.
  return finish([trimmed, fw.tagline].filter(Boolean).join('\n\n')
    + (deepenNote ? '\n\n### Domain checks\n' + deepenNote : '')
    + taskTargetSection);
}

/* Shared multilingual intent regexes used by both detectPromptIntent and chooseFramework. */
const RE_SUMMARIZE = /\b(shorten|concise|briefly|terse|summari[sz]e|tl;dr|cut down|condense|resume|résume|kurz|zusammenfassen|riassumi|resuma)\b|简短|总结|要約|요약/iu;
const RE_LEGAL_REVIEW = /\b(contract|clause|legal|statute|liability|litigation|jurisdiction|compliance|nda|indemnit\w*|governing law|contrat|vertrag|contrato|privacy policy)\b|合同|契約|계약/iu;
const RE_DEBUG = /\b(debug|troubleshoot|diagnose|root cause|stack trace|exception|regression|postmortem|incident|failover)\b|診断/iu;
const RE_COMPARE = /\b(compare|trade-?offs?|pros and cons|vs\.?|versus|decision|evaluate|analy[sz]e|investigate|comparer|analizar|analysieren)\b|分析|比较|분석/iu;
const RE_EXPERT_REVIEW = /\b(review|audit|strategy|design doc|architecture|proposal|recommend|rfc|migration|threat model|security review|revue|revisión)\b|审查|監査|검토/iu;
const RE_EXTRACT = /\b(csv|json|yaml|table|schema|extract|parse|fields?)\b/iu;
const RE_DRAFT = /\b(email|e-mail|reply|letter|memo|slack|announcement|brief|courriel|correo)\b|邮件|メール|이메일/iu;
const RE_FORMAT_CUE = /\bformat\b/iu;
const RE_PLAN = /\b(plan|roadmap|spec|prd|onboarding|checklist|rollout|strategy)\b/iu;
const RE_BUILD = /\b(build|implement|create|design|develop|generate|construire|erstelle|desarrollar)\b|构建|作成|구현/iu;
const RE_EXPLAIN = /\b(explain|teach|walk through|how does|what is|why does)\b/iu;

const INTENT_RULES = [
  { intent: 'summarize', framework: 'concise', mode: 'general', label: 'condense or summarize', re: RE_SUMMARIZE },
  { intent: 'review', framework: 'gc-review', mode: 'reasoning', label: 'review or audit', re: RE_LEGAL_REVIEW },
  { intent: 'debug', framework: 'chain-of-thought', mode: 'coding', label: 'diagnose or debug', re: RE_DEBUG },
  { intent: 'compare', framework: 'chain-of-thought', mode: 'reasoning', label: 'compare or evaluate trade-offs', re: RE_COMPARE },
  { intent: 'review', framework: 'expert-brief', mode: 'reasoning', label: 'expert review or architecture brief', re: RE_EXPERT_REVIEW },
  { intent: 'extract', framework: 'rtf', mode: 'extraction', label: 'structured data or exact format', re: RE_EXTRACT },
  { intent: 'draft', framework: 'rtf', mode: 'writing', label: 'message or formatted draft', re: RE_DRAFT },
  { intent: 'plan', framework: 'create', mode: 'general', label: 'plan or product spec', re: RE_PLAN },
  { intent: 'create', framework: 'create', mode: 'coding', label: 'build or create deliverable', re: RE_BUILD },
  { intent: 'explain', framework: 'smart-expand', mode: 'general', label: 'explain clearly', re: RE_EXPLAIN }
];

const HAS_CONSTRAINTS_RE = /\b(must|must not|do not|don't|never|only|limit|at most|at least|max|min|exclude|except|avoid|preserve|keep|within|under \d+|no more than)\b/i;
const HAS_FORMAT_RE = /\b(json|yaml|csv|table|markdown|bullet|numbered|list|heading|paragraph|sentence|word|page|slide|schema|email|memo|rfc|checklist)\b/i;
const HAS_AUDIENCE_RE = /\b(for (?:executives?|engineers?|developers?|customers?|clients?|beginners?|stakeholders?|leadership|legal|sales|users?|non-technical|a \w+ audience)|audience|reader)\b/i;

function buildDeepenNote(text, frameworkId) {
  if (frameworkId === 'concise') return '';
  const { signal } = analyzePromptSignals(text);
  const { intent } = detectPromptIntent(text);
  const bullets = [];
  if (signal === 'legal') {
    bullets.push('- Preserve defined terms, dates, and stated jurisdiction; flag missing governing law or evidence instead of assuming it.');
  } else if (signal === 'security') {
    bullets.push('- Separate exploitable findings from hardening suggestions and tie each risk to its affected surface and concrete mitigation.');
  } else if (signal === 'code') {
    bullets.push('- Distinguish observed behavior from root cause; include edge cases and verification checks without inventing unseen APIs.');
  } else if (signal === 'analysis' || intent === 'compare') {
    bullets.push('- Evaluate every option against the same explicit criteria and distinguish supplied data from inference.');
  } else if (signal === 'product') {
    bullets.push('- Keep scope boundaries, non-goals, and observable acceptance criteria explicit.');
  } else if (signal === 'research') {
    bullets.push('- Separate primary evidence from interpretation and flag decision-critical gaps.');
  }
  if (intent === 'debug' && signal !== 'code') {
    bullets.push('- Ask for a discriminating check that confirms or rules out the leading explanation.');
  }
  if (intent === 'plan' && !bullets.length) {
    bullets.push('- Order steps by dependency and call out blocking unknowns or rollback triggers.');
  }
  return bullets.join('\n');
}

/**
 * Analyze intent, domain signal, structural completeness, and complexity of a draft prompt.
 * Pure, deterministic, and safe to run live on every keystroke.
 */
export function detectPromptIntent(text, frameworks = DEFAULT_FRAMEWORKS, fallback = 'smart-expand') {
  const trimmed = String(text ?? '').trim();
  const { signal, persona, audience, deliverable } = analyzePromptSignals(trimmed);
  const list = Array.isArray(frameworks) && frameworks.length ? frameworks : DEFAULT_FRAMEWORKS;
  const matched = INTENT_RULES.filter(r => r.re.test(trimmed));
  const primary = matched[0] || null;
  const words = trimmed ? trimmed.split(/\s+/).length : 0;
  const hasConstraints = HAS_CONSTRAINTS_RE.test(trimmed);
  const hasFormat = HAS_FORMAT_RE.test(trimmed);
  const hasAudience = HAS_AUDIENCE_RE.test(trimmed);

  const complexity = words >= 55 || (hasConstraints && hasFormat && trimmed.includes('\n'))
    ? 'complex'
    : words >= 18 || hasConstraints || hasFormat
      ? 'moderate'
      : 'simple';

  const recommendedFramework = chooseFramework(trimmed, list, fallback);
  const lexicalMode = recommendMode(trimmed);
  const recommendedMode = lexicalMode !== 'general'
    ? lexicalMode
    : (primary?.mode || (
      signal === 'code' || signal === 'security' ? 'coding'
        : signal === 'legal' || signal === 'analysis' ? 'reasoning'
          : signal === 'research' ? 'research'
            : signal === 'writing' ? 'writing'
              : 'general'
    ));

  const reasons = [];
  if (primary) reasons.push(`Intent: ${primary.label}`);
  if (signal) reasons.push(`Domain: ${signal}`);
  if (complexity === 'complex') reasons.push('Multi-part draft');
  if (!hasFormat && trimmed) reasons.push('No output format specified');
  if (!hasConstraints && trimmed && complexity !== 'simple') reasons.push('Consider adding constraints');

  return {
    intent: primary?.intent || 'draft',
    signal,
    persona,
    audience,
    deliverable,
    complexity,
    hasConstraints,
    hasFormat,
    hasAudience,
    recommendedFramework,
    recommendedMode,
    confidence: primary ? (matched.length > 1 ? 'high' : 'medium') : (signal ? 'medium' : 'low'),
    reasons
  };
}

/**
 * Recommend the best available framework with confidence and concise rationale.
 */
export function recommendFramework(text, frameworks = DEFAULT_FRAMEWORKS, fallback = 'smart-expand') {
  const analysis = detectPromptIntent(text, frameworks, fallback);
  return {
    frameworkId: analysis.recommendedFramework,
    confidence: analysis.confidence,
    intent: analysis.intent,
    modeId: analysis.recommendedMode,
    reasons: analysis.reasons
  };
}

// Deterministic, local and overridable. Respect deleted built-ins.
export function chooseFramework(text, frameworks, fallback) {
  const input = String(text ?? '');
  const rules = [
    ['concise', [RE_SUMMARIZE]],
    ['gc-review', [RE_LEGAL_REVIEW]],
    ['chain-of-thought', [RE_DEBUG, RE_COMPARE]],
    ['expert-brief', [RE_EXPERT_REVIEW]],
    ['rtf', [RE_EXTRACT, RE_DRAFT, RE_FORMAT_CUE]],
    ['create', [RE_BUILD, RE_PLAN]]
  ];
  return rules.find(([id, patterns]) => frameworks.some(f => f.id === id) && patterns.some(re => re.test(input)))?.[0] || fallback;
}
