# PromptOptimizer changes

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

## Earlier releases

- **1.10** added searchable settings, quick controls and updated designs.
- **1.9** introduced FreeLLMAPI, a toolbar switch for replies and concise default instructions.

[Full release history](https://github.com/jswizzle3737/PromptOptimizer/releases) · [Archived 1.7 changelog](https://github.com/jswizzle3737/PromptOptimizer/blob/d6a95d27209a38f152d43c6bd582c431f843a333/CHANGELOG.md)
