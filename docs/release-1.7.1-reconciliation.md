# PromptOptimizer 1.7.1 reconciliation — release hold

## Baselines
- Current main: a12fb0f61ff0da0c5f7c92b6de5a7125629f8e99 (merged PRs #6, #7, #8).
- Published v1.7.0: d6a95d27209a38f152d43c6bd582c431f843a333 (annotated tag v1.7.0).
- The two histories have no common ancestor according to the GitHub compare API. Main still declares 1.4.0; v1.7.0 declares 1.7.0. Do not merge unrelated histories or replace files wholesale.
- Main has 101 file entries, published tag has 65; 21 tag-only files, 27 common paths with different blobs, 57 main-only files. Review runtime and test behavior rather than treating file presence as feature parity.

## Reconciliation matrix
Status "ported" means source and regression fixtures added; CI and live acceptance are separate.

| Feature / fix from v1.7.0 | Status | Acceptance |
| --- | --- | --- |
| OpenAI reasoning model temperature handling (OpenAI, OpenRouter, OmniRoute) | Ported in first slice | Request bodies omit temperature for covered families; other models unchanged; real-provider smoke separately |
| GitHub fine-grained / GitLab tokens; OpenRouter label | Ported in first slice | Synthetic token fixtures; approval required for detected secrets |
| Gmail draft / compose / pop-out, subject, Polish, Revise, Summarize, Undo and theme | Added compose, subject, polish, revise and undo browser fixtures; fresh CI pending; real Gmail and pop-out/theme parity unverified | Browser scenarios for each action; preserve stale-thread invalidation, user edits, signatures, quotes and approval gate |
| Session-limited approval preference | Pending design and parity | Explicit opt-in only; scope by surface, destination, model, origin and operation; secrets/fallback always require approval; no silent transfer |
| Credential access isolation and extension-origin checks | Passed exact-head CI 7108933 (47216243338); recheck after new changes | Preserve legitimate page operations while restricting credentials to trusted extension contexts; test denied requests and settings migration |
| Mode, intensity, target controls and saved settings | Restored in candidate; fresh CI pending | Preserve existing settings and frameworks; verify defaults, migrations, engine input and all surfaces |
| Emoji picker, popup Compare and toolbar layout | Compare, emoji persistence and toolbar layout passed CI 880cda4; complete visual parity unverified | Verify selection persistence, undo, variants, restore, edit and loading |
| Scrollable dropdowns / shadow panel positioning and layout | Native hit-tested wheel and Escape passed CI 880cda4 | Real browser wheel and keyboard navigation; scroll position retained, cleanup |
| History restore does not silently change provider | Passed CI 0fbe97a; Compare regression added | Restore across fallback engine; next request uses selected provider |
| Library partial import / 500 limit | Passed CI 0fbe97a (47217740354) | Accurate result and refreshed data after partial import |
| Contrast, Gmail light approval, dialog layout | Email workspace branding, responsive styling and pop-out light/dark regression added; new CI pending | DOM/contrast checks and browser light/dark fixtures |
| Model list and retirement migrations | Official model audit and preset refresh implemented; live endpoint smoke and default decision pending | Review current official provider availability before changing defaults; preserve user-selected models |
| Email writing-style migration | Passed CI 880cda4; conflicting-backup preservation and exact email-page guard added; new CI pending | Existing style retained; same source for Gmail and email page |
| Minimum Chrome version and package contract | Chrome 116 manifest floor restored; fresh packaging CI pending | Verify compatibility, manifest resources, packaging and missing imports; retain main tests |
| Tag-only developer tools and extracted UI modules | Pending | Review feature parity; port needed checks and modules without weakening main CI or adding duplicate publishing workflows |

## Required release gates
1. Preserve all merged Gmail, cancellation and redaction changes and regression fixtures.
2. Complete parity matrix with actual source and test evidence. Do not treat a missing feature as complete.
3. Verify exact-head PR CI (unit, DOM, contrast, browser, package and ZIP); check native composer and Gmail on real sites with synthetic data, and live provider smoke without exposing credentials.
4. Only after parity is complete, bump manifest to 1.7.1 on the draft release candidate and verify full CI against updated main. Main's workflow automatically publishes on a new version after a successful push to main. Do not merge a version bump or create a tag/release before explicit release approval.
5. Verify published ZIP manifest, tag commit and asset identity after authorized publishing. Chrome Web Store publishing is separate.

## Draft release notes (not final)
- Cancel stale Gmail approval and active requests when the incoming message changes.
- Cancel provider retries promptly and clean up retry listeners.
- Redact configured credentials from provider error diagnostics.
- Restore reasoning model request compatibility and broaden pasted-token detection.
- Remaining v1.7.0 parity items must be resolved before release.

Current status: first slice only; no version bump, tag, release, or publication. Live provider and browser-site verification not yet performed.

Second slice: advanced Gmail source port and summary tests; preserve approval on every external email request (session bypass deferred), thread/editor/subject snapshots and protected text. Trusted-context lock now requests Chrome storage isolation and the test harness moves synthetic setup into trusted Options via CDP. Enforcement must be verified by fresh Chrome browser CI; unsupported or failing Chrome APIs do not establish isolation. No release version change.

Third slice: native accessible mode/intensity/target controls on popup, Options and in-page UI; partial validated settings patches, provider prompt regression and credential boundary tests. AI mode/intensity are guidance, not hard drift guarantees; offline templates do not implement every instruction. Browser fixture coverage expanded for consent, subject edits, protected draft content, and controls persistence. No release bump or publication.

Fifth slice: bounded Compare diff, validated emoji picker and persistence, and real wheel/Escape browser regression in the shadow-root menu. The prior exact-head CI at 0fbe97a passed all checks. New candidate requires fresh verification; no publication.

Sixth slice: repaired duplicate dropdown test variable; canonical email-style reads/writes now use trusted extension storage, with legacy offscreen migration serialized against user saves. The email page removes the legacy copy only after confirmed read/migration; Gmail never exposes the profile to the content script. Synthetic migration, access denial and selected-sample tests added. No release publication.

CI at 7e98b10 passed Compare, emoji persistence, partial imports and credential isolation before failing on a wheel fixture with scrollTop=0. Root cause of the zero scroll is not yet proven; the replacement fixture settles viewport/layout, verifies the actual shadow-DOM hit target and trusted wheel delivery, then asserts positive scroll, resize retention and Escape. Scroll chaining is contained, and the v1.7.0 bottom toolbar ordering is restored. Fresh CI required.

Seventh slice: 880cda4 exact-head CI 47219385491 passed. Preserve a differing/unreadable legacy writing-style backup, restrict profile messages to the actual email workspace, restore email header and textarea styling, keep the keyboard-accessible native engine select, and add responsive layout and popped-out Gmail light/dark approval fixtures. No version bump or release. Model/default reconciliation and live site/provider checks remain open.

## Official provider audit — 2026-12-03
- https://platform.claude.com/docs/en/models/overview and https://platform.claude.com/docs/en/about-claude/model-deprecations : Sonnet 5.5, Opus 5.5 and Haiku 5.5 listed; Sonnet 4.5 retired Nov 30, 2026 and Opus 4.1 retired Aug 5, 2026. Haiku 4.5 remains active despite its earliest retirement date. Do not copy the v1.7.0 assumption that it is retired.
- https://aistudio.google.com/docs/models and https://aistudio.google.com/docs/deprecations : Gemini 3.5 Flash-Lite remains listed, 2.5 Flash and Pro redirect as of Dec 1; 2.5 Flash-Lite is restricted to eligible existing accounts.
- https://developers.openai.com/api/docs/models/all and https://developers.openai.com/api/docs/models/gpt-6-luna : GPT-4o mini, GPT-4.1, GPT-4.1 mini and GPT-5 mini deprecated; o4-mini listed as shut down. Luna lists Chat Completions support. Omit explicit temperature on GPT-6 reasoning-family requests. Retain existing default pending live request and cost/quality checks, label deprecated presets; no silent rewrite of user selections or fallback models.
- https://openrouter.ai/openrouter/free : documented free router; provider selection is dynamic. https://github.com/cheaper-inference/OmniRoute/blob/release/v3.8.55/docs/routing/AUTO-COMBO.md : auto routing and tier/task suffix syntax documented, actual gateway configuration and model access not verified.
- https://developer.chrome.com/docs/extensions/reference/api/offscreen : runtime.getContexts introduced in Chrome 116; manifest now declares this minimum. Latest Chrome CI does not prove runtime acceptance on Chrome 116 itself.

This slice builds on concurrent head 26d38a5 and preserves its email backup protection, layout and pop-out fixtures. Adds subject invalidation for popped-out replies, dark-theme consent and protected-text checks. No actual provider calls, minimum-version Chrome run, or real Gmail account test executed. Release remains on hold.
