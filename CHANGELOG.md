# PromptOptimizer changes

## Unreleased

- **Full-page screenshot**: A side panel button saves the whole current page, top to bottom, as a PNG in Downloads. Chrome renders the full layout in one pass, so there are no scroll seams and fixed headers appear once. Very tall pages are captured in tiles and joined. This adds the `debugger` permission: Chrome asks existing users to approve it after updating and shows its "started debugging" bar for the few seconds a capture takes. Chrome's own pages and the Web Store can't be captured.

## 3.1.0

- **Email and password sign-in for Cloud Sync**: The extension's Options page and the web workspace now sign in with Firebase email and password (create account, sign in, password reset, email verification). Sync waits until the email is verified, matching the Firestore rules. The extension uses the `firebase/auth/web-extension` build, so the bundle loads no remote Google scripts under Manifest V3; Google sign-in stays in the web workspace only.
- **Code context** lets you find files in a local folder or a public GitHub snapshot. Review the optimized task with selected files, check the token estimate and copy the combined prompt. Code stays out of rewrite requests and saved history.
- **Credential filtering** recognizes HTTP Basic credentials and checks the GitHub branch field for pasted keys. Review the preview for anything the filter missed.
- **Library protection** keeps saved prompts when imports, undo or sync would exceed 500 entries. Sync checks for a verified account and stops if the account changes.
- **Side panel** keeps selected text scoped to the current tab. Settings preserve unsaved edits and offline rewrites respect built-in profiles.

- **Smarter optimization & routing**: Added legal, security, product, and research persona signals; expanded automatic framework selection for engineering workflows (RFCs, postmortems, migrations) and multilingual drafts (French, Spanish, German, Italian, Portuguese, Chinese, Japanese, Korean).
- **Actionable quality feedback**: Added pure `suggestImprovements`, `summarizeChanges`, `computeLineDiff`, and `compareTokenCounts` helpers, and preserved `score.missed` diagnostics on offline and degraded cloud fallback results.
- **Stronger offline cleanup & safety**: Expanded `concise()` hedge stripping and `proofread()` typo coverage while keeping literal/code safety guards; added secret detectors for Hugging Face, Perplexity, Groq, SendGrid, npm, and database URLs with embedded credentials.
- **Bug fixes**: Fixed restoration of masked sensitive placeholders originating inside `customSystemPrompt`; accumulated split Anthropic SSE `input_tokens` and `output_tokens`; respected `recordHistory` toggle in the web workspace.
- **Web workspace upgrades**: Added Firebase Cloud Sync, Auto framework detection, live quality meter with coaching chips and secret warnings, Clarify-first flow, 3-variant comparison, What Changed chips, Diff toggle, fillable `{{variable}}` library templates, `Ctrl/Cmd+Enter` shortcut, and portable JSON export.
- **Reproducible packaging**: Added deterministic Python `zipfile` fallback with CRC verification in `package.mjs` for Unix environments without the `zip` CLI.

## 3.0.3

- The toolbar icon and the in-page star now open PromptOptimizer in Chrome's side panel on the right, instead of a popup over the page. The panel belongs to the tab it was opened on. Adds the `sidePanel` permission.

## 3.0.2

- Offline rewrites recognize French drafts that start with an accented word, such as "Écris".
- Strengthen suggested-reply checks for consequential repository changes, including mixed-language instructions and Unicode punctuation.
- Reject unexpected response fields, hidden display controls and contradictory refusal or tool-call output; recover valid fenced partial responses.
- Add provider compatibility, multilingual and storage-quota regressions. No new extension permissions.

## 3.0.1

- Open the toolbar editor directly from the star. Shift-click improves in place and Alt-click repairs typos.
- Skip introductory prompts and remove passive notices. Keep chat drafts separate from the toolbar scratch draft.

## 3.0.0

- Start offline without an account or connect a provider. Simple offers Improve, Shorten, Add detail, Fix grammar and Ask me first. Advanced keeps editable frameworks and model controls.
- Right-click the star for favorite actions or a workflow. Review selected text before replacing it. The editor checks the original field and draft before insertion or undo.
- Compare words, restore one change or revisit a version. Coverage measures framework elements. The checks flag possible conflicts and omissions for review.
- Choose a rewrite profile, a language or a sequence of up to five actions. Review a provider request before sending and see estimated costs with your own rates. Workflows ask before each provider step.
- Enable optional learning to count accepted actions and length changes locally. Turn it off and save to clear these counts.
- Opt into project suggestions in Memory. Review related references, possible conflicts and aging decisions before choosing what to include.
- Existing users keep their advanced controls. No extra browser permissions are required.

## 2.0.2

- Importing a Memory backup no longer fails when an entry has expired since the export. Expired entries are skipped and the import confirmation says how many.

## 2.0.1

- Explain that a detected credential is replaced with [REDACTED] and never sent. The approval button now reads "Send without it".
- Remove copied third-party web pages from the research folder.

## 2.0.0

- Add [project memory](docs/project-memory.md) with temporary sessions, private entries, searchable notes, retention controls and portable backups.
- Rank related work locally with verified offline embeddings, concepts and keywords. Review individual excerpts before sending a rewrite or chat reply.
- Capture selected text, visible conversations and email drafts on request. Import local or synced text files and optionally connect a separately hosted Google Drive picker.
- Check chat insertion on ChatGPT, Claude and Gemini fixtures and verify upgrades from 1.7.2, 1.8.0 and 1.16.0.

## 1.16.0

- Verify FreeLLMAPI text generation before saving a setup. Test fast and reasoning routes separately and distinguish model discovery from generation.
- Handle copied Bearer headers, multipart text, reasoning budgets and event streams. Show targeted recovery steps for gateway failures.
- Refresh all seven built-in frameworks and offline templates while retaining custom edits. [Review the methods and sources](docs/prompt-methods.md).
- Fit the prompt editor to narrow screens. Show framework guidance, disable unavailable output actions and report clipboard failures.

## 1.15.0

- Redact history, expand masking, isolate tabs and preserve draft recovery during profile changes.
- Detect completed work, repeated requests and missing invoice details. Prioritize decisions and deadlines in long conversations.
- Verify routed models, limit discovery response size and retry individual suggestions. Resolve conflicting learned preferences.
- Add chat insertion Undo, language and tone preferences, gateway checks and local diagnostics.

## 1.14.0

- Separate popup and email drafts. Mask common sensitive values before provider requests and flag changed scope or references.
- Add optional Auto framework selection, two FreeLLMAPI model preferences and adaptive follow-ups.
- Preview a visible chat excerpt before sharing it for one rewrite. Review email completeness and save explicit style preferences in three profiles.
- Use five Ctrl + Space commands and refresh one suggestion at a time.

## 1.13.0

- Verify detached Gmail conversations, filter hidden email text and invalidate stale results after edits.
- Flush popup edits on close and offer session-only email recovery. Review incomplete drafts before using or continuing them.
- Use local Continue without a model, set the suggested reply timeout, and distinguish timeouts from connection failures.
- Switch Replies independently of the floating optimizer and preview complete replies with keyboard navigation.
- Summarize a conversation, polish a draft, adjust tone, request a specific revision, compare and undo in Email replies.

## 1.12.2

- Keep Retry available when scrolling changes the visible answer or a new answer arrives during cooldown. Scrolling alone never requests more suggestions.
- Keep refresh progress visible while the chat layout changes.
- Accept complete JSON replies inside one Markdown code block. Apply all existing content, privacy and context checks to the result.

## 1.12.1

- Show setup for the selected provider even when another key is saved. Discard unsaved keys on provider changes.
- Reject blocked, refused and malformed provider responses. Keep recoverable length limits visible during optimization and reject incomplete suggested replies.
- Recover invalid stored preferences without resetting valid settings.
- Package only runtime files. Exclude documentation images and use a consistent file order, permissions and timestamps on Unix.

## 1.12.0

- Add ⚖️ GC Review and update all seven editable frameworks with matching icons.
- Offer Build next, Senior review and New idea based on the latest visible answer, plus a local Continue action.

## 1.11.2

- Only accept the completion reasons each provider actually uses, so a cut-off rewrite cannot pass as finished.
- Re-check suggested-reply settings right before sending. Turning replies off, switching provider or changing the key stops the request.

## 1.11.1

- Let optimizers that set their own shape, such as 🎯 Expert Brief and ⚡ Concise, keep it.
- Cap each history entry at 20,000 characters so large pastes cannot fill storage.
- Run the framework upgrade in the same save queue as other changes.

## 1.11.0

- Add 🎯 Expert Brief, emoji icons for every optimizer and sharper built-in instructions.
- Offer Continue, Senior review and New idea suggested replies.

## Earlier releases

- **1.10** added searchable settings, quick controls and updated designs.
- **1.9** introduced FreeLLMAPI, a toolbar switch for replies and concise default instructions.

[Full release history](https://github.com/jswizzle3737/PromptOptimizer/releases) · [Archived 1.7 changelog](https://github.com/jswizzle3737/PromptOptimizer/blob/d6a95d27209a38f152d43c6bd582c431f843a333/CHANGELOG.md)
