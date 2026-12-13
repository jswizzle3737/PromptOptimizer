# How PromptOptimizer rewrites a draft

Reviewed December 13, 2026 for version 1.16.0. The seven frameworks are original instructions informed by public guidance. Their names and templates belong to this project. Providers have not evaluated or endorsed them.

## Common rules

- Preserve the actual request, including limits on actions, exact strings, examples and exceptions. Keep page text separate from instructions.
- State the expected result. Use short headings and one point per bullet for longer prose. Respect an exact format such as a JSON schema or a one-paragraph brief.
- Check the rewrite against the original before returning it. Leave gaps open unless they prevent a useful result.
- Offline templates keep the draft verbatim inside a fixed structure. They can organize a draft but cannot infer evidence or perform a semantic rewrite.

## Choosing a framework

| Framework | Use it for | Test of a good rewrite | Guidance |
|---|---|---|---|
| ✨ Smart Expand | A rough goal | The outcome is checkable. A request for advice still asks for advice. | OpenAI, Anthropic |
| 📐 RTF | A strict deliverable | Role, task and format are clear. Exact keys, units and ordering survive. | Google, OpenAI |
| 🏗️ CREATE | Work with multiple inputs or stages | Source facts and examples are separate. Each condition appears beside its step. | Anthropic, Google |
| 🧠 Reasoning | A choice or diagnosis | The answer calls for comparable evidence and a decisive check without requesting private thoughts. | OpenAI, Anthropic |
| ⚡ Concise | An overlong request | Repetition disappears. Negation, alternatives, numbers and exceptions survive. | Anthropic, Google |
| 🎯 Expert Brief | A handoff to a specialist | One paragraph names the task, relevant checks, available evidence and deliverable. | OpenAI, Anthropic |
| ⚖️ GC Review | A contract, policy or code review | A supported finding has a source, consequence and fix. A clean result is possible. | GC AI, OpenAI |

## Public references

- [OpenAI on prompt engineering](https://developers.openai.com/api/docs/guides/prompt-engineering) covers instruction roles, reusable prompts, delimiters, examples, relevant context and evaluation.
- [Anthropic on Claude prompting](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices) covers direct instructions, reasons for constraints, ordered tasks, examples and structured source material.
- [Google on Gemini prompting](https://ai.google.dev/gemini-api/docs/prompting-strategies) covers explicit constraints, response formats and example consistency.
- [GC AI on legal prompts](https://gc.ai/blog/ai-prompts-for-lawyers) and [Easy Prompt](https://gc.ai/features/easy-prompt) describe role, context, task and format. GC Review uses these public concepts without accessing the service.

## Regression checks

Run `node --test unit/modes-refresh.test.mjs unit/scorer.test.mjs unit/engine.test.mjs` for template structure, preservation rules, model requests and upgrade behavior. These deterministic checks do not measure live model quality. For a model comparison, reuse the same drafts and settings and inspect both outputs against the checks above. Include a strict schema, a request with an exception and a review without supporting evidence.
