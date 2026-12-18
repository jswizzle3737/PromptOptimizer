/** Target-specific guidance and short descriptions of each framework. */
/* ------------------------------------------------------------------ */
/* Target-model profiles                                               */
/* ------------------------------------------------------------------ */

export const TARGET_PROFILES = [
  {
    id: 'claude',
    name: 'Claude',
    hosts: ['claude.ai'],
    systemGuidance: 'Structure the rewritten prompt for Claude. Separate long references from the task with XML tags when useful. Keep simple prompts direct.',
    offlineNote: 'Treat tagged references as data.'
  },
  {
    id: 'openai',
    name: 'ChatGPT',
    hosts: ['chatgpt.com', 'chat.openai.com'],
    systemGuidance: 'Structure the rewritten prompt for ChatGPT. Lead with the task. Separate longer context from requirements.',
    offlineNote: 'Follow the requested output structure.'
  },
  {
    id: 'gemini',
    name: 'Gemini',
    hosts: ['gemini.google.com', 'aistudio.google.com'],
    systemGuidance: 'Structure the rewritten prompt for Google Gemini. Use direct instructions. Separate examples from the task.',
    offlineNote: 'Keep examples distinct from instructions.'
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    hosts: ['perplexity.ai'],
    systemGuidance: 'Structure the rewritten prompt for Perplexity. For search-first tasks, state the scope and request dated sources when freshness matters.',
    offlineNote: 'For research, cite sources with dates when relevant.'
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    hosts: ['chat.deepseek.com'],
    systemGuidance: 'Structure the rewritten prompt for DeepSeek. State the goal and checks. Request only the conclusion and key evidence.',
    offlineNote: 'Check the result against the stated criteria.'
  },
  {
    id: 'grok',
    name: 'Grok',
    hosts: ['grok.com'],
    systemGuidance: 'Structure the rewritten prompt for xAI Grok. Distinguish verified claims from speculation when using live posts.',
    offlineNote: 'Separate facts from speculation.'
  },
  {
    id: 'copilot',
    name: 'Copilot',
    hosts: ['copilot.microsoft.com'],
    systemGuidance: 'Structure the rewritten prompt for Microsoft Copilot. Group related requirements. Cite web sources when used.',
    offlineNote: 'Cite web sources when used.'
  },
  {
    id: 'mistral',
    name: 'Mistral',
    hosts: ['chat.mistral.ai'],
    systemGuidance: 'Structure the rewritten prompt for Mistral Le Chat. Group related requirements under short headings when needed.',
    offlineNote: 'Group related points.'
  }
];

/**
 * Resolve a hostname (or full URL) to a target profile.
 * Returns null on anything unrecognised — no guidance is better than wrong guidance.
 */
export function getTargetProfile(hostOrUrl) {
  let host = String(hostOrUrl ?? '').trim().toLowerCase();
  if (!host) return null;
  if (host.includes('://')) {
    try { host = new URL(host).hostname; } catch { return null; }
  }
  if (host.startsWith('www.')) host = host.slice(4);
  for (const profile of TARGET_PROFILES) {
    if (profile.hosts.some(h => host === h || host.endsWith('.' + h))) return profile;
  }
  return null;
}

/* Platform-prioritized chat input selectors so hidden backing textareas or
   off-target controls are skipped cleanly in favor of the live AI composer. */
export const PLATFORM_INPUT_SELECTORS = {
  gemini: [
    'input-area-v2 rich-textarea div.ql-editor[contenteditable]:not([contenteditable="false"])',
    '.input-area rich-textarea div.ql-editor[contenteditable]:not([contenteditable="false"])',
    'rich-textarea div.ql-editor[contenteditable]:not([contenteditable="false"])',
    'div.ql-editor.textarea[contenteditable]:not([contenteditable="false"])',
    'div.ql-editor[aria-label*="prompt" i][contenteditable]:not([contenteditable="false"])',
    'ms-autosize-textarea textarea',
    'textarea[aria-label*="Enter a prompt" i]',
    'textarea[aria-label*="Type something" i]',
    'div[contenteditable][role="textbox"]:not([contenteditable="false"])'
  ],
  openai: [
    '#prompt-textarea[contenteditable]:not([contenteditable="false"])',
    '#prompt-textarea',
    'textarea[data-id="root"]',
    'div.ProseMirror[contenteditable]:not([contenteditable="false"])'
  ],
  claude: [
    'div.ProseMirror[contenteditable]:not([contenteditable="false"])',
    '[data-testid="chat-input"]',
    'fieldset [contenteditable]:not([contenteditable="false"])',
    'div[contenteditable][role="textbox"]:not([contenteditable="false"])'
  ],
  perplexity: [
    '#ask-input[contenteditable]:not([contenteditable="false"])',
    '#ask-input',
    'textarea[placeholder*="Ask" i]',
    'div[contenteditable][role="textbox"]:not([contenteditable="false"])'
  ],
  deepseek: [
    'textarea#chat-input',
    'textarea[placeholder*="DeepSeek" i]'
  ],
  grok: [
    'div.ProseMirror[contenteditable]:not([contenteditable="false"])',
    'textarea[aria-label*="Grok" i]',
    'textarea[placeholder*="Ask" i]'
  ],
  copilot: [
    '#userInput',
    'textarea[placeholder*="Copilot" i]',
    'div[contenteditable][role="textbox"]:not([contenteditable="false"])'
  ],
  mistral: [
    'div.ProseMirror[contenteditable]:not([contenteditable="false"])',
    'textarea[placeholder*="Mistral" i]'
  ]
};

export const GENERIC_INPUT_SELECTORS = [
  '#prompt-textarea',
  '[role="textbox"][contenteditable]:not([contenteditable="false"])',
  'div[contenteditable]:not([contenteditable="false"])',
  'textarea'
];

export const COMPOSER_ANCHOR_SELECTORS = [
  '[data-testid*="composer" i]',
  '[class*="composer" i]',
  '.input-area',
  '.text-input-field',
  'input-area-v2',
  'ms-prompt-input',
  '.prompt-input-wrapper',
  'fieldset',
  'form',
  '[data-testid*="chat-input" i]',
  'rich-textarea'
];

/**
 * Normalize text read from or written to rich editors: unify CRLF and NBSP.
 */
export function normalizeEditableText(str) {
  return String(str ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim();
}

/**
 * Semantic equality for rich editors (Quill / ProseMirror / Lexical) that may
 * adjust whitespace, NBSP, or consecutive blank paragraphs across ticks while
 * still preserving line structure.
 */
export function editableTextsMatch(actual, expected) {
  const a = normalizeEditableText(actual);
  const b = normalizeEditableText(expected);
  if (a === b) return true;
  if (b.includes('\n') && !a.includes('\n')) return false;
  const canonical = s => s
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return Boolean(b) && canonical(a) === canonical(b);
}

/**
 * Return ordered CSS selectors for finding the primary chat composer on a host.
 * Accepts a hostname, full URL, profile object, or profile id.
 */
export function getChatInputSelectors(hostOrProfile) {
  let profileId = null;
  if (typeof hostOrProfile === 'object' && hostOrProfile?.id) {
    profileId = hostOrProfile.id;
  } else if (typeof hostOrProfile === 'string') {
    if (PLATFORM_INPUT_SELECTORS[hostOrProfile]) {
      profileId = hostOrProfile;
    } else {
      profileId = getTargetProfile(hostOrProfile)?.id || null;
    }
  }
  const specific = profileId && PLATFORM_INPUT_SELECTORS[profileId]
    ? PLATFORM_INPUT_SELECTORS[profileId]
    : [];
  return [...new Set([...specific, ...GENERIC_INPUT_SELECTORS])];
}

/* ------------------------------------------------------------------ */
/* Techniques                                                          */
/* ------------------------------------------------------------------ */

/** Short chip label + the "why" shown on hover. */
export const TECHNIQUES = {
  persona: {
    label: 'Persona & perspective',
    detail: 'Assigns an expert role and point of view, so the answer is framed by the right judgment.'
  },
  context: {
    label: 'Context first',
    detail: 'States background and purpose before the task — context beats one-line asks.'
  },
  decomposition: {
    label: 'Step-by-step',
    detail: 'Breaks the work into ordered, separately checkable steps.'
  },
  outputContract: {
    label: 'Output contract',
    detail: 'Fixes the format, sections and tone of the answer, so it is structured instead of improvised.'
  },
  verification: {
    label: 'Verify & cite',
    detail: 'Checks the result against the request and asks for evidence when relevant.'
  },
  edgeCases: {
    label: 'Constraints',
    detail: 'Keeps the stated limits and requirements visible.'
  },
  brevity: {
    label: 'Zero fluff',
    detail: 'Bans preambles and filler so the answer goes straight to the work.'
  },
  framework: {
    label: 'Custom framework',
    detail: 'Structured with your custom framework from Options.'
  }
};

/** Which techniques each built-in framework already embodies. */
export const FRAMEWORK_TECHNIQUES = {
  'smart-expand': ['edgeCases', 'verification', 'outputContract'],
  rtf: ['persona', 'outputContract'],
  create: ['context', 'outputContract'],
  'chain-of-thought': ['decomposition', 'verification'],
  concise: ['brevity', 'outputContract'],
  'gc-review': ['persona', 'context', 'decomposition', 'outputContract', 'verification'],
  'expert-brief': ['persona', 'context', 'outputContract', 'verification']
};

/* Short names for the persona signals detected by the offline heuristic. */
const PERSONA_CHIP = {
  code: 'Code persona detected',
  writing: 'Writing persona detected',
  analysis: 'Analysis persona detected',
  legal: 'Legal persona detected',
  security: 'Security persona detected',
  product: 'Product persona detected',
  research: 'Research persona detected'
};

/**
 * Build the explanation chips for a result.
 *
 * @param {object} args
 * @param {string} args.frameworkId - framework that produced the result
 * @param {object|null} [args.targetProfile] - from getTargetProfile()
 * @param {string|null} [args.signal] - 'code'|'writing'|'analysis' from the offline
 *   heuristic. Only pass it when the offline heuristic actually produced the
 *   result — an LLM engine picks its own persona, and the chip must not claim
 *   something the engine did not do.
 * @returns {Array<{ label: string, detail: string }>}
 */
export function buildExplanationChips({ frameworkId, targetProfile = null, signal = null }) {
  const chips = [];

  const ids = FRAMEWORK_TECHNIQUES[frameworkId] || ['framework'];
  for (const id of ids) {
    const t = TECHNIQUES[id];
    if (t) chips.push({ label: t.label, detail: t.detail });
  }

  if (signal && PERSONA_CHIP[signal]) {
    chips.unshift({
      label: PERSONA_CHIP[signal],
      detail: 'The offline heuristic read task keywords and picked the matching expert persona.'
    });
  }

  if (targetProfile) {
    chips.push({
      label: `Tuned for ${targetProfile.name}`,
      detail: targetProfile.systemGuidance || targetProfile.offlineNote || ''
    });
  }

  return chips;
}
