/**
 * Automated Rubric Scoring Engine for Prompt Quality.
 *
 * Evaluates prompts across three core dimensions:
 * 1. Clarity & Specificity (40% weight): Unambiguous objective, target audience/role, defined deliverables, step-by-step structure.
 * 2. Constraints & Guardrails (35% weight): Negative boundaries (what to avoid), format requirements, edge cases, validation.
 * 3. Token & Context Efficiency (25% weight): High signal-to-noise ratio, elimination of conversational fluff, concise directives.
 */

import { estimateTokens } from './estimate.js';

// Conversational filler phrases that waste tokens without providing semantic value
const FLUFF_PATTERNS = [
  { phrase: 'I would like you to', pattern: /\bi would like you to\b/gi },
  { phrase: 'Could you please kindly', pattern: /\bcould you (?:please )?(?:kindly )?\b/gi },
  { phrase: 'Please feel free to', pattern: /\bplease feel free to\b/gi },
  { phrase: 'As an AI model', pattern: /\bas an (?:ai|language model)\b/gi },
  { phrase: 'I need your help with', pattern: /\bi need your help with\b/gi },
  { phrase: 'Can you help me', pattern: /\bcan you (?:help me )?(?:to )?\b/gi },
  { phrase: 'Hope you are doing well', pattern: /\bhope you (?:are doing|find this) well\b/gi },
  { phrase: 'In order to', pattern: /\bin order to\b/gi },
  { phrase: 'At your earliest convenience', pattern: /\bat your earliest convenience\b/gi },
  { phrase: 'Basically / Essentially', pattern: /\b(?:basically|essentially),?\b/gi }
];

function calculateGrade(score) {
  if (score >= 88) return 'Exceptional';
  if (score >= 70) return 'Strong';
  if (score >= 50) return 'Adequate';
  return 'Needs Work';
}

/**
 * Evaluate Clarity & Specificity (0 - 100)
 */
function evaluateClarity(text) {
  const clean = String(text ?? '').trim();
  const checks = [
    {
      id: 'active_verbs',
      label: 'Actionable directive verbs',
      weight: 25,
      passed: /\b(analyze|generate|synthesize|extract|refactor|design|audit|compare|implement|evaluate|formulate|summarize|convert|debug|draft)\b/i.test(clean),
      tip: 'Use concrete action verbs (e.g. "Analyze", "Generate", "Refactor") rather than vague requests ("Help with", "Do something").',
      cueToInsert: '\n\n### Objective\nAnalyze and summarize the following details:'
    },
    {
      id: 'role_context',
      label: 'Persona & domain context',
      weight: 20,
      passed: /\b(act as|you are|role:|persona|as an? (?:senior|expert|lead|specialist|principal))\b/i.test(clean),
      tip: 'Establish an expert persona to align tone, depth, and domain expectations.',
      cueToInsert: '\n\n### Role\nAct as a senior software engineer and technical architect.'
    },
    {
      id: 'output_format',
      label: 'Defined deliverable format',
      weight: 25,
      passed: /\b(format:|deliverable|output format|markdown|json|table|bullet(?:ed)?|numbered list|sections?|csv|schema)\b/i.test(clean),
      tip: 'Specify the exact expected output structure (e.g. Markdown sections, JSON schema, or comparison table).',
      cueToInsert: '\n\n### Output Format\nProvide the deliverable in structured Markdown with headings and a summary table.'
    },
    {
      id: 'step_structure',
      label: 'Step-by-step logic',
      weight: 15,
      passed: /(step[- ]by[- ]step|\n\s*\d+\.\s|first,|step \d|workflow:|phases?)\b/i.test(clean),
      tip: 'Break complex tasks into numbered steps or phases for predictable reasoning.',
      cueToInsert: '\n\n### Steps\n1. Review input requirements.\n2. Identify edge cases.\n3. Produce final deliverable.'
    },
    {
      id: 'audience_purpose',
      label: 'Target audience or purpose',
      weight: 15,
      passed: /\b(audience:|for (?:executives?|engineers?|developers?|beginners?|stakeholders?)|purpose:|intended for)\b/i.test(clean),
      tip: 'State who will consume the output so the model calibrates technical depth.',
      cueToInsert: '\n\n### Target Audience\nWritten for technical leads and engineering managers.'
    }
  ];

  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  const earned = checks.filter(c => c.passed).reduce((sum, c) => sum + c.weight, 0);
  const score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 0;

  return {
    score: clean ? score : 0,
    grade: calculateGrade(clean ? score : 0),
    checks
  };
}

/**
 * Evaluate Constraints & Guardrails (0 - 100)
 */
function evaluateConstraints(text) {
  const clean = String(text ?? '').trim();
  const checks = [
    {
      id: 'negative_constraints',
      label: 'Negative boundaries & exclusions',
      weight: 30,
      passed: /\b(do not|must not|never|avoid|without|excluding|no (?:fluff|hallucination|assumptions?|placeholders?))\b/i.test(clean),
      tip: 'State explicit negative boundaries to prevent common AI drift and filler.',
      cueToInsert: '\n\n### Constraints\n- Do not use conversational filler or preamble.\n- Never invent missing facts; ask if key details are absent.'
    },
    {
      id: 'boundary_limits',
      label: 'Length, schema, or bounds limits',
      weight: 25,
      passed: /\b(limit|maximum|minimum|under \d+|at most|at least|\d+ words?|\d+ bullets?|strictly json)\b/i.test(clean),
      tip: 'Provide quantitative bounds (e.g. "Under 200 words", "Max 5 bullet points").',
      cueToInsert: '\n- Keep response concise: under 250 words total.'
    },
    {
      id: 'edge_cases',
      label: 'Edge cases & fallbacks',
      weight: 25,
      passed: /\b(edge case|if (?:invalid|missing|ambiguous|unknown)|fallback|error handling|failure mode)\b/i.test(clean),
      tip: 'Instruct how the model should behave when input data is invalid, incomplete, or ambiguous.',
      cueToInsert: '\n- If essential information is omitted, note the assumptions made before answering.'
    },
    {
      id: 'verification_criteria',
      label: 'Verification & self-check',
      weight: 20,
      passed: /\b(verify|validate|self-?check|confirm|criteria|acceptance|cite|sources?)\b/i.test(clean),
      tip: 'Require a self-verification or validation check against success criteria.',
      cueToInsert: '\n\n### Verification\nSelf-check that all acceptance criteria are met before concluding.'
    }
  ];

  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  const earned = checks.filter(c => c.passed).reduce((sum, c) => sum + c.weight, 0);
  const score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 0;

  return {
    score: clean ? score : 0,
    grade: calculateGrade(clean ? score : 0),
    checks
  };
}

/**
 * Evaluate Token & Context Efficiency (0 - 100)
 */
function evaluateEfficiency(text) {
  const clean = String(text ?? '').trim();
  const words = clean ? clean.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const estimatedTokens = estimateTokens(clean);

  const fluffFound = [];
  for (const item of FLUFF_PATTERNS) {
    if (item.pattern.test(clean)) {
      fluffFound.push(item.phrase);
    }
  }

  const checks = [
    {
      id: 'zero_fluff',
      label: 'No conversational filler',
      weight: 40,
      passed: fluffFound.length === 0,
      tip: fluffFound.length
        ? `Remove conversational filler phrases (${fluffFound.slice(0, 3).join(', ')}).`
        : 'Prompt is direct with zero conversational filler phrases.',
      cueToInsert: undefined
    },
    {
      id: 'high_density',
      label: 'Information density',
      weight: 35,
      passed: wordCount >= 10 && wordCount <= 600,
      tip: wordCount < 10
        ? 'Prompt is too short to convey full context and structure.'
        : wordCount > 600
          ? 'Consider modularizing into a Prompt Chain to preserve context window tokens.'
          : 'Word count is balanced for high signal-to-noise ratio.',
      cueToInsert: undefined
    },
    {
      id: 'structured_hierarchy',
      label: 'Markdown headings & lists',
      weight: 25,
      passed: /(?:^|\n)#{1,4}\s+|\n[-*]\s+|\n\d+\.\s+/m.test(clean),
      tip: 'Use Markdown headers and bullet lists so models parse instructions faster with fewer misinterpretations.',
      cueToInsert: '\n\n### Task\n- Specify exact deliverable\n- Follow guidelines'
    }
  ];

  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  let earned = checks.filter(c => c.passed).reduce((sum, c) => sum + c.weight, 0);

  if (fluffFound.length > 1) {
    earned = Math.max(0, earned - (fluffFound.length - 1) * 10);
  }

  const score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 0;

  return {
    score: clean ? score : 0,
    grade: calculateGrade(clean ? score : 0),
    checks,
    fluffFound,
    estimatedTokens,
    wordCount
  };
}

/**
 * Perform complete multi-dimensional rubric evaluation.
 * @param {string} text
 * @returns {{
 *   overallScore: number,
 *   grade: 'Exceptional' | 'Strong' | 'Adequate' | 'Needs Work',
 *   clarity: { score: number, grade: string, checks: Array },
 *   constraints: { score: number, grade: string, checks: Array },
 *   efficiency: { score: number, grade: string, checks: Array, fluffFound: string[], estimatedTokens: number, wordCount: number },
 *   recommendations: Array<{ dimension: string, severity: string, title: string, tip: string, cueToInsert?: string }>
 * }}
 */
export function evaluateRubric(text) {
  const clean = String(text ?? '').trim();
  const clarity = evaluateClarity(clean);
  const constraints = evaluateConstraints(clean);
  const efficiency = evaluateEfficiency(clean);

  // Weighted average: Clarity 40%, Constraints 35%, Efficiency 25%
  const overallScore = clean
    ? Math.round(clarity.score * 0.4 + constraints.score * 0.35 + efficiency.score * 0.25)
    : 0;

  const recommendations = [];

  for (const check of clarity.checks) {
    if (!check.passed) {
      recommendations.push({
        dimension: 'clarity',
        severity: check.weight >= 25 ? 'high' : 'medium',
        title: check.label,
        tip: check.tip,
        cueToInsert: check.cueToInsert
      });
    }
  }

  for (const check of constraints.checks) {
    if (!check.passed) {
      recommendations.push({
        dimension: 'constraints',
        severity: check.weight >= 25 ? 'high' : 'medium',
        title: check.label,
        tip: check.tip,
        cueToInsert: check.cueToInsert
      });
    }
  }

  for (const check of efficiency.checks) {
    if (!check.passed) {
      recommendations.push({
        dimension: 'efficiency',
        severity: check.weight >= 30 ? 'high' : 'low',
        title: check.label,
        tip: check.tip,
        cueToInsert: check.cueToInsert
      });
    }
  }

  return {
    overallScore,
    grade: calculateGrade(overallScore),
    clarity,
    constraints,
    efficiency,
    recommendations
  };
}

/**
 * Remove identified fluff phrases from text cleanly.
 * @param {string} text
 * @returns {string}
 */
export function stripFluff(text) {
  let result = String(text ?? '');
  for (const item of FLUFF_PATTERNS) {
    result = result.replace(item.pattern, '');
  }
  return result
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n/g, '\n\n')
    .trim();
}
