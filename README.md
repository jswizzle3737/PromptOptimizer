# PromptOptimizer

Rewrite a draft in your browser, compare alternatives and insert the one you want. Choose a local FreeLLMAPI gateway, offline templates or your own provider.

**[Download for Chrome](https://github.com/jswizzle3737/PromptOptimizer/releases/latest)** · [Quick tour](#quick-tour) · [Frameworks](#frameworks) · [Changes](CHANGELOG.md)

## Install in Chrome 140 or later

1. Use the **Download PromptOptimizer** link at the top of the [latest release](https://github.com/jswizzle3737/PromptOptimizer/releases/latest) and extract it into a permanent folder.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`. Pin PromptOptimizer to the toolbar.
4. To update an unpacked installation, replace the files in the same folder and click **Reload**. Refresh open chat tabs. Removing the extension erases local settings.

### Connect FreeLLMAPI

Start FreeLLMAPI at `http://127.0.0.1:31415` on the computer running Chrome. In Settings → API keys, paste your local key, fetch models, select a supported model, then test and save. The extension uses the OpenAI-compatible `/v1/models` and `/v1/chat/completions` endpoints. The server may forward requests upstream.

The popup shows local connectivity and models when FreeLLMAPI is selected. Choose a model from the dropdown if the server does not support `auto`. Offline templates work without a key. In **API keys & models**, the FreeLLMAPI prompt and email timeout ranges from 30 seconds to 2 minutes. The default is 45 seconds.

## Quick tour

Open the toolbar popup or press **Alt+O** on a supported page. Enter a draft, select a framework and click **Optimize**. Review the rewrite before inserting or copying it. Save reusable prompts in the library and use `{{variable}}` for details that change.

<img src="assets/popup-live.png" width="440" alt="Toolbar popup with GC Review selected and a sample NDA request">

### Quick controls

- **Replies** works independently of **Floating button** on supported sites. Choose **Build next** for a concrete next step, **Senior review** for a targeted test or evidence check, or **New idea** for a different approach. **Continue** inserts a short local follow-up without another provider request. Select **Preview** to read full replies. Use arrow keys to move, Enter to insert or Escape to close. Continue also works before approval and during outages. Settings → Suggested replies lets you choose ChatGPT, Gemini or Claude, set length and tone, add examples and select FreeLLMAPI or OpenRouter. The model comes from the selected provider’s settings. The reply timeout defaults to 30 seconds and can be set to 15, 30, 60 or 90 seconds.
- Click **Replies** in a chat and review the disclosure. After approval, visible excerpts and your optional writing example go to the selected provider. Suggestions never send themselves. Drag the button, press Escape to collapse, or use ↻ beside a suggestion to replace only that choice. A 15-second cooldown limits repeated requests.
- **Quick repair** controls the automatic first step of the floating optimizer. **Fix grammar** in the popup checks a draft separately. Save prompts with a **Favorite** label to find them in Favorites.
- Usage statistics and JSON preference backups are in Settings under Usage & backup. Backups exclude credentials, provider destinations, samples and chat text. Export prompts and frameworks separately.

### Find a setting

- Press **/** in Settings to search. Use the arrow keys and **Enter** to jump to a control. **Escape** closes search.
- **Quick controls** mirrors the popup switches. In Settings, use **Save changes** or **Ctrl/Command + S** to apply edits. **Discard** reloads saved preferences. Appearance changes apply immediately.
- **Engine & defaults** includes mode, intensity, target model, number of rewrites, page context and fallbacks. Page context can send the page title, address and selection to the provider. Leave it off for sensitive pages.
- **Site access** lists extra sites enabled in the popup. Remove access here to disable the optimizer on an added site.
- Turn off **History → Save new history** and save to pause local history. Existing entries stay until removed. This setting does not affect the current popup session, saved prompts or provider retention.

Choose from 15 designs in **Appearance**. These screenshots use the Ink design and example data.

![Settings with quick controls, provider shortcuts and all 15 designs](design-preview/options-dark.png)

## Email replies

Open **Email replies** from the toolbar popup or Settings. Upload up to five UTF-8 text or Markdown samples and save them with your writing instructions. Paste an incoming email, add any points to include, and review and copy the draft. The workspace saves your writing style locally. If you use an AI provider or gateway, you approve sharing the email and the selected style material before it is sent.

- **Summarize** uses the incoming thread alone. **Polish**, **Shorten**, **More formal**, **Friendlier** and **Revise** work on a draft you paste or generate. Compare with the previous version or undo up to ten rewrites.
- The email workspace keeps the most recent unsaved work in extension session storage, including unsaved style edits. Use **Restore** or **Discard** when reopening it. **Clear email** removes the message, notes and draft. A saved writing style remains available in Gmail.
- If the model stops early, inspect the partial draft separately. Continue with fresh approval, retry, discard or explicitly accept the partial draft.

For Gmail, open the toolbar popup while Gmail is active and turn on the **Gmail reply star**. Open an email, click Gmail’s **Reply**, then click **✦ Draft reply** beside the reply box. PromptOptimizer reads the visible conversation and uses your saved writing style. It treats text already in the reply box as notes and inserts the draft when it is ready. You review the result and send it through Gmail. When the extension cannot verify a detached reply’s thread, open the original conversation and reply inline.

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

The seven frameworks and task modes apply this guidance to provider and offline rewrites. Upgrades refresh untouched built-in fields and preserve edited fields and custom frameworks.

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

Run these commands from the repository root with Node.js 22 or newer and the system ZIP utility. On Windows the packager uses the built-in tar executable.

```sh
node --test unit/*.test.mjs
node check_contrast.js
node check_dom_contract.js
node package.mjs
```

The browser fixture and packager share the file list in [ship-files.json](ship-files.json). Add new runtime dependencies there. The archive lands in `dist/` with `manifest.json` at its root. [CI](.github/workflows/ci.yml) also exercises Chrome and checks upgrades from published packages. Browser fixtures use synthetic chat pages. Live provider behavior depends on your account and configuration.

## License

[MIT](LICENSE)
