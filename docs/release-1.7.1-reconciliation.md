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

Current status: integrated feature reconciliation in draft PR #9. No version bump, tag, release, or publication. Live provider and browser-site verification not yet performed.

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

## Final v1.7.1 release-readiness checklist (release hold)

Evidence baseline: 26d38a526e48d83a0293f1ee6f4d34e4833f41c7 passed full CI (47219928414). Exact-head run 47220555033 at 166f9645d15d0d4a84ebf921990fcb5a539d2516 passed unit and DOM/contrast checks but failed Options browser persistence: it attempted to select the removed gemini-2.5-pro preset. Packaging and subsequent browser scenarios were skipped. This correction selects gemini-3.6-flash, explicitly requires its option to exist, and still checks persisted model equality. No weakening of the original assertions. A new exact-head run is required.

| Gate | Evidence / status | Required acceptance before release |
| --- | --- | --- |
| P0: Integrated CI | Prior green 26d38a5; 166f964 red; corrective fixture committed | Exact current head and base main, all unit, DOM, contrast, browser, package and ZIP steps pass; publish job skipped on draft |
| P0: Credentials and authorization | Prior green browser isolation, trusted-origin and profile tests; safeguards retained | Current head proves content scripts cannot read trusted storage, privileged writes/reads rejected from other origins, provider requests require appropriate approval, error diagnostics redact keys |
| P0: Gmail and native composer | Prior fixture tests green; new dark pop-out subject test not reached in failed run | Current synthetic fixtures pass, then actual Gmail test account: inline, pop-out, compose, polish, revise, summary, undo, subject/thread changes, cancellation, theme and preserved signature/quote; native AI composer insertion verified with synthetic prompts only |
| P0: Provider compatibility | Official documentation audit completed; no live calls | Verify model listing/access and nonstream/stream requests for configured Gemini, OpenAI, Anthropic, OpenRouter and OmniRoute; cancellation, fallback, refusal/401/429, token limits and redaction. Use user-authorized test credentials, synthetic inputs and bounded cost. Verify Nano on supported hardware separately. Decide replacement for deprecated GPT-4o mini default before release; do not silently modify saved selections |
| P0: Compatibility and upgrade | Manifest floor 116 implemented; latest Chrome fixture only | Test unpacked extension on Chrome 116 and current Chrome; verify unsupported Nano falls back safely; upgrade from published v1.7.0 with existing settings, library, history, framework emoji and writing profile; verify backups, no silent loss or disclosure |
| P1: Session approval preference | Intentionally not restored; per-request approval retained | Either explicitly accept this security-first behavior difference as release scope, or implement isolated opt-in with exact destination/model/surface/operation scoping and mandatory fresh approval for secrets/fallback/material changes; test reset and revoke |
| P1: Visual and feature parity | Main retains scorer, quick repair, privacy checks, expanded test suite; most released behavior ported | Finish visual/manual review of all surfaces and remaining release-only editor/panel modules and developer tooling; document justified non-ports; do not replace stronger main tests or add competing release workflows |
| P0: Release package | Version remains 1.4.0; no new published asset | Only after above gates: draft bump to 1.7.1; package and verify actual ZIP manifest/version, shipped dependencies, no dev files or credentials, SHA-256 and install/upgrade smoke; run full CI at that exact head against current main |
| P0: Publication approval | HOLD | Explicit approval after checklist evidence. Main push auto-publishes new manifest version: do not merge version bump, tag, release or submit to Chrome Web Store without approval. After approval confirm main CI, release tag/commit and asset hash. Store submission separate |
| Rollback | Not exercised | Retain v1.7.0 ZIP and record SHA-256, backup user data safely, document reversible settings migration; if post-release defect, stop distribution and use separately approved forward-fix version rather than silently rewriting published tags |

This is a release decision checklist, not a release-ready certification. No real credentials, live Gmail data, or provider traffic used in this pass.

## Acceptance follow-up — 2026-12-03

Exact-head 3201e39c47ae97cfc359604006f4bbc3aa3ab31a passed CI 47220961783: all unit, DOM/contrast, browser, package and ZIP checks green; release job skipped. Logs explicitly confirm corrected preset persistence, trusted-context storage, writing-style backup preservation, native dropdown scrolling, Gmail pop-out light/dark approval and subject invalidation, signature/quote preservation.

- Source parity audit: 17 of 17 internal editor functions in released content/editor-dom.js have same-named counterparts in the integrated content/content.js (the remaining outer createEditorDom wrapper is a structural extraction). All 39 panel IDs and all 32 distinct panel CSS selectors are represented in the integrated file. This establishes structural coverage only, not identical semantics or visual parity. Do not copy the separate modules wholesale. Existing integrated CI has stronger native-editor, approval and package checks; tag-only duplicate development tooling is not itself a runtime feature.
- The published v1.7.0 ZIP remains available at https://github.com/jswizzle3737/PromptOptimizer/releases/download/v1.7.0/promptoptimizer-1.7.0.zip ; GitHub asset metadata reports 207679 bytes, SHA-256 de9eed87e7322cfea42154717259c34372074415f0784e28eaaa046db92cf096. This digest was retrieved from release metadata, not independently recomputed.
- Add a Chrome 116 synthetic browser job using Google's official Chrome for Testing inventory. Keep the latest Chrome job intact and require both jobs for future publication. Old Chrome is for disposable CI fixtures only, not normal browsing. Chrome minimum acceptance remains pending until this job actually passes.
- Add v1.7.0-shaped synthetic stored-state upgrade regression via the service worker installation handler. It covers preserved settings, custom model and fallback, credentials, framework emoji, history, library and writing profile, plus public state exclusion of private fields. This does not constitute a real installation upgrade from the published ZIP.
- Local runtime has Chromium 144 and Node 22, but GitHub DNS is unavailable; no local full-repository checkout or live provider calls were possible. Real Gmail/native site acceptance, supported Nano hardware, real install upgrade, visual acceptance and publication approval remain blocked. Do not restore session approval bypass without an explicit scope decision. Keep draft and manifest at 1.4.0 until release gates are met.

## Release blocker correction
CI 47221622372 on ec7a3ea confirmed Chrome 116 fails direct content-script storage isolation. Chromium change a8f1f337c692360aaec9470a0a91f965011d37a3 (July 4, 2025) added setAccessLevel for local and sync storage: https://chromium.googlesource.com/chromium/src/+/a8f1f337c692360aaec9470a0a91f965011d37a3%5E%21/ . Chrome 116 is therefore not a safe minimum for this implementation. Raise the candidate floor to Chrome 140, test that floor with the unchanged full browser suite, and retain the latest Chrome job and both required publication dependencies. Chrome 140 remains unverified until CI passes. This supersedes the earlier Chrome 116 compatibility target. User requested deployment; publication remains blocked on failed compatibility and outstanding acceptance evidence. Do not claim a published release before verification.

## Authorized release candidate
Owner explicitly requested merge and deployment on 2026-12-03. Prepare manifest 1.7.1, preserving mandatory per-request approval and all credential safeguards. Chrome 140 synthetic browser suite passed on 45a7705; the latest Chrome browser suite also passed, with packaging still running when this candidate was prepared. Require full exact-head CI on the versioned candidate and successful main CI before the automatic GitHub ZIP release. Live provider/Gmail, real installed-version upgrade, hardware Nano and manual visual acceptance remain unverified; no certification of those capabilities is made. Do not submit to Chrome Web Store or expose real user data. No release tag or asset v1.7.1 existed at preflight.
