# PromptOptimizer changes

## 1.14.1

- Explain that a detected credential is replaced with [REDACTED] and never sent. The approval button now reads "Send without it".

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
