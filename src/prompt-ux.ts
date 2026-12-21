/**
 * Pure UX helpers for Quick Optimizer:
 * - Encouraging draft strength formatting & human-readable framework names
 * - Interactive coaching tip insertions into user drafts
 * - Deterministic one-click post-output refinements (Shorter, More specific, Add examples, Friendlier tone)
 * - Everyday starter prompt examples & safe external AI launchpad URLs
 */

export interface EverydayStarter {
  id: string;
  label: string;
  prompt: string;
}

export const EVERYDAY_STARTERS: EverydayStarter[] = [
  {
    id: 'followup-email',
    label: 'Polite follow-up email',
    prompt: 'Write a polite follow-up email to a client who has not replied to my proposal in a week.'
  },
  {
    id: 'explain-concept',
    label: 'Explain a tough topic',
    prompt: 'Explain how compound interest and inflation affect retirement savings in simple terms.'
  },
  {
    id: 'meeting-summary',
    label: 'Summarize meeting notes',
    prompt: 'Turn my rough meeting notes into a clear recap with key decisions, owners, and due dates.'
  }
];

export interface TargetLaunchOption {
  id: string;
  label: string;
  url: string;
}

export const TARGET_LAUNCH_OPTIONS: TargetLaunchOption[] = [
  { id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com/' },
  { id: 'claude', label: 'Claude', url: 'https://claude.ai/new' },
  { id: 'gemini', label: 'Gemini', url: 'https://gemini.google.com/app' },
  { id: 'perplexity', label: 'Perplexity', url: 'https://www.perplexity.ai/' }
];

export type QuickRefinementKind = 'shorter' | 'specific' | 'examples' | 'friendlier';

export interface DraftStrengthInfo {
  label: string;
  tier: 'low' | 'mid' | 'high';
  summaryText: string;
  meterPercent: number;
}

const FRAMEWORK_FALLBACK_NAMES: Record<string, string> = {
  'smart-expand': 'Smart Expand',
  rtf: 'Role · Task · Format',
  create: 'CREATE',
  'chain-of-thought': 'Deep Reasoning',
  concise: 'Concise',
  'gc-review': 'Contract & Policy Review'
};

export function getFrameworkDisplayName(
  frameworkId: string,
  frameworks: Array<{ id: string; name: string }> = []
): string {
  const id = String(frameworkId || '').trim();
  if (!id || id === 'auto') return 'Auto';
  const found = frameworks.find(f => f.id === id);
  if (found?.name) {
    if (found.id === 'rtf' && found.name.trim().toUpperCase() === 'RTF') {
      return 'Role · Task · Format';
    }
    return found.name;
  }
  return FRAMEWORK_FALLBACK_NAMES[id] || id.replace(/[-_]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Turn raw rubric score (0-100 or null) into encouraging, human-readable strength feedback.
 * Avoids discouraging "0/100" labels on normal everyday prompts.
 */
export function formatDraftStrength(
  score: number | null,
  frameworkName: string,
  isAuto: boolean
): DraftStrengthInfo {
  const stylePrefix = isAuto ? `Best match: ${frameworkName}` : frameworkName;

  if (score === null) {
    return {
      label: 'Direct',
      tier: 'high',
      summaryText: `${stylePrefix} · Direct & ready`,
      meterPercent: 100
    };
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  if (clamped < 35) {
    return {
      label: 'Needs detail',
      tier: 'low',
      summaryText: `${stylePrefix} · Needs a bit more detail`,
      meterPercent: Math.max(18, clamped)
    };
  }
  if (clamped < 70) {
    return {
      label: 'Getting clearer',
      tier: 'mid',
      summaryText: `${stylePrefix} · Getting clearer`,
      meterPercent: clamped
    };
  }
  return {
    label: 'Strong prompt',
    tier: 'high',
    summaryText: `${stylePrefix} · Strong prompt`,
    meterPercent: clamped
  };
}

const TIP_SNIPPETS: Record<string, { label: string; snippet: string }> = {
  role: {
    label: '+ Add role',
    snippet: 'Act as an experienced specialist in this topic.'
  },
  format: {
    label: '+ Add output format',
    snippet: 'Format the answer with clear headings and concise bullet points.'
  },
  steps: {
    label: '+ Add step-by-step',
    snippet: 'Walk through the answer step by step.'
  },
  constraints: {
    label: '+ Add constraints',
    snippet: 'Keep it practical, avoid generic filler, and flag key edge cases.'
  },
  verification: {
    label: '+ Ask to verify',
    snippet: 'State any assumptions and double-check the final answer before finishing.'
  },
  context: {
    label: '+ Add context',
    snippet: 'Context: [add your audience, background, or goal here].'
  },
  success: {
    label: '+ Add success criteria',
    snippet: 'Make the final output immediately usable with concrete next steps.'
  },
  ambiguity: {
    label: '+ Make specifics clear',
    snippet: 'Use concrete numbers, timeframe, and target length instead of general terms.'
  }
};

export function getTipActionLabel(tipId: string, fallbackLabel: string): string {
  return TIP_SNIPPETS[tipId]?.label || `+ Add ${fallbackLabel.toLowerCase()}`;
}

export function applyTipToDraft(draft: string, tipId: string): { nextDraft: string; inserted: string } {
  const trimmed = String(draft ?? '').trim();
  const entry = TIP_SNIPPETS[tipId];
  const snippet = entry?.snippet || 'Be specific about the goal, audience, and desired format.';
  if (!trimmed) {
    return { nextDraft: snippet, inserted: snippet };
  }
  if (trimmed.toLowerCase().includes(snippet.toLowerCase())) {
    return { nextDraft: trimmed, inserted: '' };
  }
  const sep = trimmed.endsWith('\n') ? '' : '\n';
  return {
    nextDraft: `${trimmed}${sep}${snippet}`,
    inserted: snippet
  };
}

/**
 * Deterministic instant refinement for the generated prompt in Offline mode.
 * Keeps user intent intact while applying a focused structural adjustment.
 */
export function applyQuickRefinement(promptText: string, kind: QuickRefinementKind): { text: string; note: string } {
  const clean = String(promptText ?? '').trim();
  if (!clean) return { text: '', note: '' };

  if (kind === 'shorter') {
    const lines = clean
      .split(/\r?\n/)
      .map(l => l.trimEnd())
      .filter((line, idx, arr) => {
        if (!line.trim()) return idx > 0 && arr[idx - 1].trim() !== '';
        // Strip verbose boilerplate bullets while preserving headings & core request
        if (/^[-*]\s+(?:highlight critical considerations|conclude with high-impact|avoid generic advice|ensure the solution is immediately|verify the result against)/i.test(line)) {
          return false;
        }
        return true;
      });
    let shortened = lines
      .join('\n')
      .replace(/\s*(?:Omit editorial commentary\.|Use short headings and bullet points for longer prose\.|Number ordered steps\.|Explicit user-requested formats, language, tone and length take priority\.)/gi, '')
      .replace(/\bMaintain an authoritative, precise, and professional tone throughout\./gi, 'Be concise, authoritative, and professional.')
      .replace(/\b(?:in order to)\b/gi, 'to')
      .replace(/\b(?:due to the fact that)\b/gi, 'because')
      .replace(/\b(?:at this point in time)\b/gi, 'now')
      .replace(/\b(?:for the purpose of)\b/gi, 'to')
      .replace(/\b(?:in the event that)\b/gi, 'if')
      .replace(/\b(?:it is important (?:to|that))\s+/gi, '')
      .replace(/\b(?:please be sure to|make sure to|be sure to)\s+/gi, '')
      .replace(/\b(?:throughout|carefully|thoroughly|comprehensive)\s+/gi, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,;:])/g, '$1')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    const alreadyConcise = /\b(concise|brief|short|under \d+ words|zero filler|strictly concise)\b/i.test(shortened);
    const hasStructure = /^###\s+/m.test(shortened);
    const briefLine = '\n\nBe concise (under 150 words).';
    if (!alreadyConcise && hasStructure && shortened.length + briefLine.length < clean.length) {
      shortened += briefLine;
    }

    if (!shortened || shortened.length >= clean.length) {
      return { text: clean, note: alreadyConcise ? 'Already concise' : 'Already as tight as it can be without losing intent' };
    }
    return { text: shortened, note: 'Tightened for brevity' };
  }

  if (kind === 'specific') {
    const addition = '\n\n### Specifics & Constraints\n- Give concrete recommendations with exact steps, numbers, or examples.\n- Call out key trade-offs, edge cases, and what to avoid.\n- State any assumptions briefly up front.';
    if (/###\s+Specifics & Constraints/i.test(clean)) {
      return { text: clean, note: 'Specific constraints already included' };
    }
    return { text: `${clean}${addition}`, note: 'Added specificity & constraints' };
  }

  if (kind === 'examples') {
    const addition = '\n\n### Examples\n- Include 2 concrete, realistic examples showing what a strong result looks like.';
    if (/###\s+Examples\b/i.test(clean)) {
      return { text: clean, note: 'Examples section already included' };
    }
    return { text: `${clean}${addition}`, note: 'Added example request' };
  }

  // friendlier
  const updatedTone = clean
    .replace(/\bauthoritative,\s*precise,\s*and\s*professional\b/gi, 'warm, clear, and approachable')
    .replace(/\bobjective,\s*analytical,\s*structured,\s*and\s*unambiguous\b/gi, 'friendly, clear, and easy to read');

  if (updatedTone !== clean) {
    return { text: updatedTone, note: 'Adjusted to a friendlier tone' };
  }
  if (/warm, approachable/i.test(clean)) {
    return { text: clean, note: 'Friendly tone already set' };
  }
  return {
    text: `${clean}\n\n### Tone\n- Use a warm, approachable, conversational tone in plain everyday English.`,
    note: 'Added warm, conversational tone'
  };
}

export function buildRefinementInstruction(kind: QuickRefinementKind): string {
  switch (kind) {
    case 'shorter':
      return 'Make this prompt noticeably shorter and tighter while keeping the exact core goal and constraints.';
    case 'specific':
      return 'Make this prompt more specific with clearer constraints, concrete deliverables, and edge cases.';
    case 'examples':
      return 'Update this prompt to ask for 2 concrete, realistic examples illustrating the expected output.';
    case 'friendlier':
      return 'Adjust this prompt so the requested tone is warm, friendly, natural, and jargon-free.';
  }
}

export function getRecommendedLaunchOption(targetProfileId: string): TargetLaunchOption {
  const id = String(targetProfileId || '').toLowerCase();
  if (id.includes('claude')) return TARGET_LAUNCH_OPTIONS[1];
  if (id.includes('gemini')) return TARGET_LAUNCH_OPTIONS[2];
  if (id.includes('perplexity')) return TARGET_LAUNCH_OPTIONS[3];
  return TARGET_LAUNCH_OPTIONS[0];
}
