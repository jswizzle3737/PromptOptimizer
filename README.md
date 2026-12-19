# PromptOptimizer

Rewrite a draft in your browser, compare alternatives and insert the one you want. Choose a local FreeLLMAPI gateway, offline templates or your own provider.

**[Install in Chrome](#install-in-chrome-140-or-later)** · [Quick tour](#quick-tour) · [Frameworks](#frameworks) · [Changes](CHANGELOG.md)

## Install in Chrome 140 or later

1. [Download the PromptOptimizer 3.1.0 ZIP](https://raw.githubusercontent.com/jswizzle3737/PromptOptimizer/9f5f730825e7a9f198edb03b92353dbc313887b0/promptoptimizer-3.1.0.zip) and extract it into a permanent folder. GitHub hosts this unpacked extension.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`. Pin PromptOptimizer to the toolbar.
4. To update an unpacked installation, replace the files in the same folder and click **Reload**. Refresh open chat tabs. Removing the extension erases local settings.

[View the 3.1.0 build checks](https://github.com/jswizzle3737/PromptOptimizer/actions/runs/50450689955) · [Release notes](CHANGELOG.md#310)

ZIP SHA-256 checksum `2c008efefba941e2db2cf3fdca5eb761d6cb431a03e4356f693e705e6d21771a`

### Connect FreeLLMAPI

1. Start [FreeLLMAPI](https://github.com/tashfeenahmed/freellmapi/blob/main/docs/en/clients/01-agent-clients.md) at `http://127.0.0.1:31415` on the computer running Chrome. Enable at least one upstream account and check it in the FreeLLMAPI Playground.
2. In **Settings → API keys & models**, paste your unified key. Select **Use Auto** or fetch models and choose a chat model.
3. Click **Test & save**. A short request to `/v1/chat/completions` must return text before the extension saves the key, model and timeout. A gateway can forward requests to a paid provider. A failed test keeps the previous setup. The general **Save changes** button saves edits without testing.
4. Select **FreeLLMAPI** under **Engine & defaults** if needed. If task routing is enabled, test the fast and reasoning models separately under **Guidelines**. Clear either override to use the primary model and click **Save changes**.

**Online** in the side panel means the model list loaded from `/v1/models`. If generation fails, check the selected model and the gateway logs for routing, account or quota errors. For slower models, increase the prompt and email timeout from the default 45 seconds to as much as 2 minutes. Offline templates work without a key.

## Quick tour

The toolbar icon and the star beside a draft open the Chrome side panel. **Alt+O** opens the in-page editor. Simple picks a framework, task mode and editing intensity. Choose **Advanced** for manual controls. Returning users start in Advanced.

- Shift-click the star to improve a draft. Alt-click fixes typos. Right-click or focus the star and press Down for more actions. Select text first to review a replacement for just that passage.
- Open **Profile, language & workflows** to choose instructions or run a sequence. In Settings, change favorites, profiles, workflows and provider rates. Offline uses templates and limited spelling rules. Translation and custom profile processing require a provider.
- **Review before sending** shows the destination and estimated usage. The side panel can show the masked request. Prices use your USD rates per million tokens. Output length, retries, routing and actual billing can differ. Each online workflow step needs approval.
- **Compare** shows word changes and possible lost details. Use the arrow beside a change to restore it. **Versions** keeps the original and up to 12 revisions while the current draft is open. Check meaning yourself. Coverage only measures the presence of framework elements.
- **Learn from accepted rewrites** is off by default. When enabled, copying, saving or inserting a rewrite in the side panel or editor records local counts of actions and changes in length. A provider can receive the resulting style guidance. Turn learning off and save to erase the counts.
- **Insert** appears in the side panel when it can verify a supported chat editor. Review before sending in the chat. Save reusable prompts in the library and use `{{variable}}` for details that change.

<img src="assets/popup-live.png" width="440" alt="Side panel with GC Review selected and a sample NDA request">

### Code context

1. Open **Code context** beside **Your draft**. Choose a local folder or load a public GitHub repository by URL or `owner/repo`. GitHub access requests permission for `api.github.com` and reads one commit from the default branch or the branch or commit you enter. For private repositories, choose a local folder.
2. Select up to 12 files. **Match** highlights paths related to the draft. **Import** suggests relative JavaScript and TypeScript dependencies. Only selected files are read. The picker skips hidden files, common credential and build files, and files over 96 KiB. It does not interpret `.gitignore`.
3. Write your task or add a starter for review, debugging, tests or explanation. **Optimize for code** uses the Technical action on the draft. The file contents stay separate from optimizer requests, history and sync.
4. Choose **Review with files** under the result, or **Preview** inside Code context to use the current result or draft. **Request a diff** asks for proposed edits. Check the full text for secrets and adjust the estimated token limit or remove files if needed. **Copy with files** copies the preview. The usual Copy, Save and Insert actions use the rewrite alone.

**Remove all**, clearing the draft, or closing the panel drops the selection. The extension never writes to a repository.

### Project memory

Open **Memory** or press **Alt+Shift+M**. Choose a project to find related notes, decisions and earlier work. New entries start private. Check individual excerpts before a rewrite or a suggested reply in ChatGPT, Claude or Gemini. Temporary mode skips workspace history and draft recovery. Enable **Suggest projects on this device** to match a draft or capture against project names and eligible notes locally. A match offers a project to open. Only references you select are attached. Check possible conflicts, dates and expiration reminders before using a note.

[Try Memory offline, manage privacy and set up optional Google Drive selection](docs/project-memory.md).

### Quick commands and automatic choices

- Type `/improve`, `/shorten` or `/review` followed by a space and your draft in an enabled editor. Press **Ctrl + Space** to open the optimizer. Check the framework, then select **Optimize**.
- With Replies enabled in a supported chat, type `/reply` or `/continue` alone and press **Ctrl + Space**. The first opens suggestions or consent. The second inserts a local continuation. Neither sends your message.
- **Settings → Guidelines** lets you start on **Auto** and override its framework by selecting any tab. Optional FreeLLMAPI routing uses your fast model for grammar and suggested replies and your reasoning model for other provider tasks. Leave an ID blank to keep your usual model.
- In the in-page optimizer, **Include visible excerpt of last answer once** previews up to 4,000 bytes from the latest visible answer. Approve sharing for the rewrite. This option resets after use and the rewrite skips history.
- The side panel separates session drafts by tab and page URL. If Chrome blocks the in-page editor, open the side panel in the same tab within two minutes to pick up the selected text. A local check flags changed requirements, references, scope and quantities. Review the result yourself since the check can miss changes in meaning.
- Before provider requests, common email addresses, North American phone numbers and US Social Security numbers are replaced with temporary codes. Matching codes in a response are restored locally. Recognized credentials are redacted. This is a best-effort filter. Remove sensitive data yourself, especially from page context, examples and chat excerpts.

### Reply preferences and diagnostics

- **Settings → Suggested replies** saves separate chat and email languages. Auto follows the conversation. Set a tone per site, with optional overrides for engineering and email chats.
- Use **Retry** for a missing suggestion after the cooldown. Undo a chat insertion within ten seconds while the editor is unchanged.
- **Settings → Usage & backup → Check connection** tests the saved FreeLLMAPI key against the local model list. Download a JSON report with version, model counts, availability and request timing. It excludes model IDs, keys and conversation content.
- Explicitly routed models must appear in the first 500 accepted model IDs. Discovery caps the response at 1 MiB and retries a connection failure once.
- On update, recognized secrets and personal details in existing prompt history are replaced with labels. Redaction is permanent for matching history text and can miss sensitive content. Draft recovery stores the actual draft for the browser session.

### Quick controls

- **Replies** works independently of **Floating button** on supported sites. Choose **Build next** for a concrete next step, **Senior review** for a targeted test or evidence check, or **New idea** for a different approach. **Continue** inserts a short local follow-up without another provider request. Select **Preview** to read full replies. Use arrow keys to move, Enter to insert or Escape to close. Continue also works before approval and during outages. Settings → Suggested replies lets you choose ChatGPT, Gemini or Claude, set length and tone, add examples and select FreeLLMAPI or OpenRouter. The model comes from the selected provider’s settings. The reply timeout defaults to 30 seconds and can be set to 15, 30, 60 or 90 seconds.
- Click **Replies** in a chat and review the disclosure. After approval, visible excerpts and your optional writing example go to the selected provider. Suggestions never send themselves. Drag the button, press Escape to collapse, or use ↻ beside a suggestion to replace only that choice. A 15-second cooldown limits repeated requests.
- **Quick repair** controls the automatic first step of the floating optimizer. **Fix grammar** in the side panel checks a draft separately. Save prompts with a **Favorite** label to find them in Favorites.
- Usage statistics and JSON preference backups are in Settings under Usage & backup. Backups exclude credentials, provider destinations, samples and chat text. Export prompts and frameworks separately.

### Find a setting

- Press **/** in Settings to search. Use the arrow keys and **Enter** to jump to a control. **Escape** closes search.
- **Quick controls** mirrors the side panel switches. In Settings, use **Save changes** or **Ctrl/Command + S** to apply edits. **Discard** reloads saved preferences. Appearance changes apply immediately.
- **Engine & defaults** includes mode, intensity, target model, number of rewrites, page context and fallbacks. Page context can send the page title, address and selection to the provider. Leave it off for sensitive pages.
- **Site access** lists extra sites enabled in the side panel. Remove access here to disable the optimizer on an added site.
- Turn off **History → Save new history** and save to pause local history. Existing entries stay until removed. This setting does not affect the current popup session, saved prompts or provider retention.

Choose from 15 designs in **Appearance**. These screenshots use the Ink design and example data.

![Settings with quick controls, provider shortcuts and all 15 designs](design-preview/options-dark.png)

## Email replies

Choose Professional, Personal or Technical in **Email replies**. Saving activates that profile in Gmail. Edit a generated draft to see suggested preferences, then add the ones you want to your style and save. The local check flags possible unanswered questions, dates, promises and missing details. Use **Check** in Gmail. No check blocks sending.

Open **Email replies** from the side panel or Settings. Upload up to five UTF-8 text or Markdown samples and save them with your writing instructions. Paste an incoming email, add any points to include, and review and copy the draft. The workspace saves your writing style locally. If you use an AI provider or gateway, you approve sharing the email and the selected style material before it is sent.

- **Summarize** uses the incoming thread alone. **Polish**, **Shorten**, **More formal**, **Friendlier** and **Revise** work on a draft you paste or generate. Compare with the previous version or undo up to ten rewrites.
- The email workspace keeps separate drafts for each workspace tab in extension session storage, including unsaved style edits. Use **Restore** or **Discard** when reopening it. **Clear email** removes the message, notes and draft. A saved writing style remains available in Gmail.
- If the model stops early, inspect the partial draft separately. Continue with fresh approval, retry, discard or explicitly accept the partial draft.

For Gmail, open the side panel while Gmail is active and turn on the **Gmail reply star**. Open an email, click Gmail’s **Reply**, then click **✦ Draft reply** beside the reply box. PromptOptimizer reads the visible conversation and uses your saved writing style. It treats text already in the reply box as notes and inserts the draft when it is ready. You review the result and send it through Gmail. When the extension cannot verify a detached reply’s thread, open the original conversation and reply inline.

## Frameworks

**Draft**

> Write an executive summary for our legal tech startup pitch using the notes below.

**Example rewrite**

> Write a brief executive summary for the pitch using only the supplied notes.
>
> - Lead with the problem and proposed solution.
> - Group supporting facts under short headings. Use one bullet per key point.
> - Omit unsupported claims and flag essential missing figures.

### Default response style

Answer first. Use short headings and bullets for longer prose. Keep the fewest words that preserve meaning and evidence. Explicit requirements for length, language, tone and output format take priority. A JSON-only request should produce JSON without prose or Markdown.

The seven [frameworks and their sources](docs/prompt-methods.md) describe how we apply this guidance to provider and offline rewrites. Upgrades refresh untouched built-in fields and preserve edited fields and custom frameworks.

| Framework | What it does |
|---|---|
| ✨ Smart Expand | Goal-first brief with constraints, edge cases and a checkable definition of done. Missing details stay open. |
| 📐 RTF | Separate Role, Task and Format sections. |
| 🏗️ CREATE | Context, Role, numbered Instructions, Audience, Tone, Expected output. Empty sections are dropped. |
| 🧠 Reasoning | Compare options fairly, test counterexamples and explain the decisive evidence. |
| ⚡ Concise | The shortest complete instruction. Keeps every constraint. |
| 🎯 Expert Brief | Summarize the task, expert perspective and key evidence in one paragraph. |
| ⚖️ GC Review | Structure a neutral review around role, context, numbered checks and a practical deliverable. |

**GC Review** is an independent adaptation of [GC AI’s Easy Prompt](https://gc.ai/features/easy-prompt). GC AI [describes](https://gc.ai/blog/ai-prompts-for-lawyers) expanding a short request into role, context, task and format. Its [numbered prompt examples](https://gc.ai/blog/simple-effective-legal-ai-prompting-tip-use-numbers) show how to bound the checks. The extension uses its own instructions and your selected provider. No data goes to GC AI for this feature.

For example, “Check this NDA for us” could become the following brief.

> **Role** — Review the NDA from our side. Ask which side we represent if it affects the result.
>
> **Context** — Use the supplied agreement. Flag missing exhibits and avoid assuming the governing law.
>
> **Task** — 1. Check exclusions. 2. Examine permitted disclosures. 3. Compare the term with surviving obligations.
>
> **Format** — Rank material findings by impact. Quote each relevant clause, explain the consequence and suggest a revision. State when the evidence supports no change.

The defaults draw on [OpenAI's prompt engineering guide](https://developers.openai.com/api/docs/guides/prompt-engineering), [OpenAI's reasoning guidance](https://developers.openai.com/api/docs/guides/reasoning-best-practices), [Anthropic's prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices), [Google's Gemini prompting strategies](https://ai.google.dev/gemini-api/docs/prompting-strategies) and [Nielsen Norman Group's research on scanning](https://www.nngroup.com/articles/how-users-read-on-the-web/).

---

## Providers and privacy

- **Offline templates** rewrite prompts on your computer without a key. Suggested replies and other provider features have separate settings.
- **FreeLLMAPI** connects to your local gateway. Check where the gateway sends requests before sharing sensitive text.
- **OpenAI, Anthropic, Gemini and OpenRouter** receive requests directly when selected. Offline templates are the default rewrite fallback. You can configure up to two other providers. The extension asks before sending to each fallback.
- **Settings, keys and history** are stored in the browser. Secret detection can miss sensitive data. Review your draft, chat excerpts, email samples and optional page context before sharing them.

## Development

Run these checks from the repository root. Use the Node.js version in [CI](.github/workflows/ci.yml) for parity. Packaging uses the system ZIP utility, or the built-in tar executable on Windows.

```sh
node --test unit/*.test.mjs
node check_dom_contract.selftest.js
node check_dom_contract.js
node check_contrast.js
node package.mjs
```

The browser fixture and packager share the file list in [ship-files.json](ship-files.json). Add new runtime dependencies there. The archive lands in `dist/` with `manifest.json` at its root. [CI](.github/workflows/ci.yml) also exercises Chrome and checks upgrades from published packages. Set `BROWSER_PATH` to [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) or a Chromium executable that allows unpacked extensions and run `node test_extension.js` for the browser checks. They use synthetic chat pages, not signed-in accounts or live providers.

## License

[MIT](LICENSE)
