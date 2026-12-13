<p align="center">
  <img src="assets/banner.png" alt="PromptOptimizer Hero Banner" width="100%" style="border-radius: 12px; box-shadow: 0 8px 24px rgba(0,0,0,0.5);" />
</p>

<h1 align="center">PromptOptimizer</h1>

<p align="center">
  <b>Transform raw, lazy prompts into high-performance, structured instructions for every major AI model.</b><br>
  Connects to your local <b>FreeLLMAPI</b> server, or connects to your own API keys for <b>Claude</b>, <b>GPT-4o</b>, <b>Gemini</b>, <b>DeepSeek</b>, and <b>OpenRouter</b>.
</p>

<p align="center">
  <a href="https://developer.chrome.com/docs/extensions/mv3/intro/"><img src="https://img.shields.io/badge/Chrome%20Extension-Manifest%20V3-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Manifest V3"></a>
  <a href="#-privacy--security-perimeter"><img src="https://img.shields.io/badge/Privacy-100%25%20On--Device%20Capable-7B2CBF?style=for-the-badge&logo=shield&logoColor=white" alt="Privacy First"></a>
  <a href="#-15-accessible-design-themes"><img src="https://img.shields.io/badge/Accessibility-WCAG%20AA%20Contrast-2EC4B6?style=for-the-badge&logo=w3c&logoColor=white" alt="WCAG AA Compliant"></a>
  <a href="#-project-architecture"><img src="https://img.shields.io/badge/Dependencies-0%20(Pure%20Vanilla)-FF9F1C?style=for-the-badge" alt="Zero Dependencies"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-06D6A0?style=for-the-badge" alt="MIT License"></a>
  <a href="https://github.com/jswizzle3737/PromptOptimizer/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/jswizzle3737/PromptOptimizer/ci.yml?branch=main&style=for-the-badge&label=CI" alt="CI status"></a>
</p>

<p align="center">
  <a href="#-quick-tour--screenshots">Screenshots</a> •
  <a href="#-before--after-comparison">Before & After</a> •
  <a href="#-key-features">Key Features</a> •
  <a href="#-supported-ai-engines">Engines</a> •
  <a href="#-15-accessible-design-themes">Themes</a> •
  <a href="#-installation-guide">Installation</a> •
  <a href="#-project-architecture">Architecture</a>
</p>

---

## ⚡ Quick Tour & Live Interface

PromptOptimizer delivers a consistent, distraction-free optimization experience directly inside your workflow — available as both a toolbar popup and an in-page floating companion (`Alt+O`) on ChatGPT, Claude, Gemini, DeepSeek, and any custom web app.

<p align="center">
  <img src="assets/popup-live.png" alt="PromptOptimizer Live Extension Interface" width="460" style="border-radius: 12px; box-shadow: 0 12px 36px rgba(0,0,0,0.6);" />
  <br>
  <em>Live PromptOptimizer interface featuring the <b>yourlegalaid</b> brand lockup, instant framework selectors, page context toggles, and multi-engine streaming.</em>
</p>

### 🎨 Theme Variations & Control Center

<table align="center" width="100%">
  <tr>
    <td align="center" width="33%">
      <b>⚡ Cyberpunk Glow</b><br><br>
      <img src="design-preview/popup-cyberpunk.png" alt="Popup Cyberpunk Theme" width="100%" />
    </td>
    <td align="center" width="33%">
      <b>❄️ Nord Frost</b><br><br>
      <img src="design-preview/popup-nord.png" alt="Popup Nord Theme" width="100%" />
    </td>
    <td align="center" width="33%">
      <b>☀️ Clean Light (Paper)</b><br><br>
      <img src="design-preview/popup-light.png" alt="Popup Light Mode" width="100%" />
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <b>🎨 15-Theme Swatch Picker</b><br><br>
      <img src="design-preview/popup-theme-menu.png" alt="Theme Selector" width="100%" />
    </td>
    <td align="center" width="50%">
      <b>⚙️ Engine & API Key Control</b><br><br>
      <img src="design-preview/options-dark.png" alt="Options Settings View" width="100%" />
    </td>
  </tr>
</table>

---

## 🎯 Before & After Comparison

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
| 📐 RTF | Exactly three sections: Role, Task, Format. |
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

## ✨ Key Features

### 1. 🚀 In-Page Companion & Native Insertion
- **Shadow DOM Isolation**: The in-page widget injects into a closed Shadow DOM root, guaranteeing that host page CSS cannot distort its layout.
- **Auto-Discovery**: Focus a chatbox on ChatGPT, Claude, Gemini, Perplexity, DeepSeek, Mistral, Grok, Copilot, or Poe to see the one-click **Optimize** trigger.
- **Smart Keyboard Shortcut (`Alt+O`)**: Instantly trigger the floating assistant on any page without leaving your keyboard (fully remappable in `chrome://extensions/shortcuts`).
- **Framework-Aware Insertion**: The **Insert** action emulates native keyboard and input events required by complex web editors (ProseMirror, Lexical, Draft.js, and React).

### 2. 🎯 Model-Specific Target Tuning
Choose a target or let the extension use the active site. Guidance adapts to the task, such as separating long reference material with XML tags for Claude or requesting dated citations for time-sensitive searches on Perplexity. Your explicit output requirements take priority.

### 3. 🛡️ Secret & Credential Leak Guard
PromptOptimizer guards your sensitive credentials before drafts ever touch a remote network. Built-in regex patterns detect:
- AWS access keys, GitHub personal access tokens, OpenAI/Anthropic API keys
- Private keys (`BEGIN RSA PRIVATE KEY`, etc.)
- Database connection strings and hardcoded passwords
- The extension checks outgoing drafts, page context, edited rewrites, and custom instructions for likely credentials. It asks for approval before sending a flagged request.

### 4. 📚 Prompt Library & `{{variable}}` Templates
- **Template Variables**: Create re-usable prompts containing dynamic parameters like `{{client_name}}`, `{{jurisdiction}}`, or `{{deadline}}`.
- **Bookmark Drawer**: One-click drawer in both popup and floating panel to fill variables and insert in seconds.
- **Local Storage**: Stores up to 500 prompts with tags and instant search, completely confined to your local browser storage.

### 5. 🌊 Real-Time Streaming & Refinement
- **Full Streaming**: Real-time token streaming for FreeLLMAPI and cloud engines with instant **Cancel** support.
- **Cut-Off Detection**: Automatically senses when an LLM truncates at its token limit and provides a 1-click **Continue** continuation.
- **One-Tap Refinements**: Instantly ask the engine to make the prompt *Shorter*, *More formal*, or *Add concrete examples*.
- **"Ask Me First" Clarifications**: Generates up to 3 diagnostic questions highlighting missing details before finalizing the prompt.

---

## Email replies

Open **Email replies** from the toolbar popup or Settings. Upload up to five UTF-8 text or Markdown samples and save them with your writing instructions. Paste an incoming email, add any points to include, and review and copy the draft. The workspace saves your writing style locally. If you use an AI provider or gateway, you approve sharing the email and the selected style material before it is sent.

For Gmail, open the toolbar popup while Gmail is active and turn on the **Gmail reply star**. Open an email, click Gmail’s **Reply**, then click **✦ Draft reply** beside the reply box. PromptOptimizer reads the visible conversation and uses your saved writing style. It treats text already in the reply box as notes and inserts the draft when it is ready. You review the result and send it through Gmail.

## 🤖 Supported AI Engines

| Engine | Type | Privacy | Latency | Key Required? |
| :--- | :---: | :---: | :---: | :---: |
| **FreeLLMAPI** | Local gateway | Depends on configured upstream | Model dependent | Yes, local API key |
| **Anthropic Claude** | Cloud API | 🔑 Secure Direct API | ⚡ Streaming | BYOK (Claude 3.5 Sonnet / Haiku) |
| **OpenAI** | Cloud API | 🔑 Secure Direct API | ⚡ Streaming | BYOK (GPT-4o / GPT-4o-mini) |
| **Google Gemini Cloud** | Cloud API | 🔑 Secure Direct API | ⚡ Streaming | BYOK (Gemini 1.5 Pro / Flash) |
| **OpenRouter** | Cloud Multi-Model | 🔑 Secure Direct API | ⚡ Streaming | BYOK (Access 200+ models) |
| **Offline Templates** | Rule-Based | 🔒 100% Offline | ⚡ 0ms Instant | None (Instant fallback) |

> **Fallback:** The offline template is the default backup for rewrites. In Settings, you can enable provider fallback and choose up to two destinations. PromptOptimizer asks before sending to each fallback provider.

---

## 🎨 15 Accessible Design Themes

Each theme has its own preview and palette. The automated contrast checks cover 450 color pairs across 15 themes. Body text, labels and hints target at least 7:1 on the four base surfaces.

<div align="center">

| Theme | Mood | Palette | Mode |
| :--- | :--- | :--- | :---: |
| **Ink** | Default Obsidian | Deep carbon, crisp white, cyan accents | Dark |
| **Terminal** | Hacker Green | Matrix black, phosphor green `#00FF66` | Dark |
| **Ember** | High Voltage | Warm charcoal, vibrant flame orange `#FF5722` | Dark |
| **Harbor** | Oceanic Navy | Deep maritime blue, seafoam accents | Dark |
| **Contrast** | Maximum Legibility | Pure black `#000000` & crisp white `#FFFFFF` | Dark |
| **Amethyst** | Royal Purple | Velvet plum, glowing violet `#9D4EDD` | Dark |
| **Midnight** | Deep Space | Obsidian blue, starlight silver | Dark |
| **Aurora** | Northern Lights | Dark teal, shimmering emerald | Dark |
| **Paper** | Clean Editorial | Warm off-white `#F8F9FA`, graphite text | Light |
| **Manuscript**| Classic Print | Ivory parchment, serif accents, sepia ink | Light |
| **Sand** | Dune Minimal | Desert beige, warm clay highlights | Light |
| **Glacier** | Nordic Frost | Cool mist blue, steel slate text | Light |
| **Meadow** | Botanical | Fresh linen, forest sage `#2D6A4F` | Light |
| **Rose** | Soft Pastel | Blush chalk, terracotta rose `#C85A5A` | Light |
| **Ochre** | Architectural | Muted sandstone, burnt amber | Light |

</div>

---

## 🚀 Installation Guide

### Install in Chrome 140 or later

1. Use the **Download PromptOptimizer** link at the top of the [latest release](https://github.com/jswizzle3737/PromptOptimizer/releases/latest) and extract it into a permanent folder.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the extracted folder containing `manifest.json`. Pin PromptOptimizer to the toolbar.
4. To update an unpacked installation, replace the files in the same folder and click **Reload**. Refresh open chat tabs. Removing the extension erases local settings.

### Connect FreeLLMAPI

Start FreeLLMAPI at `http://127.0.0.1:31415` on the computer running Chrome. In Settings → API keys, paste your local key, fetch models, select a supported model, then test and save. The extension uses the OpenAI-compatible `/v1/models` and `/v1/chat/completions` endpoints. The server may forward requests upstream.

The popup shows local connectivity and models when FreeLLMAPI is selected. Choose a model from the dropdown if the server does not support `auto`. Offline templates work without a key.

### Find a setting

- Press **/** in Settings to search. Use the arrow keys and **Enter** to jump to a control. **Escape** closes search.
- **Quick controls** mirrors the popup switches. In Settings, use **Save changes** or **Ctrl/Command + S** to apply edits. **Discard** reloads saved preferences. Appearance changes apply immediately.
- **Engine & defaults** includes mode, intensity, target model, number of rewrites, page context and fallbacks. Page context can send the page title, address and selection to the provider. Leave it off for sensitive pages.
- **Site access** lists extra sites enabled in the popup. Remove access here to disable the optimizer on an added site.
- Turn off **History → Save new history** and save to pause local history. Existing entries stay until removed. This setting does not affect the current popup session, saved prompts or provider retention.

### Quick controls

- **Replies** shows the chat control on supported sites when **Floating button** is on. Choose **Build next** for a concrete next step, **Senior review** for a targeted test or evidence check, or **New idea** for a different approach. **Continue** inserts a short local follow-up without another provider request. Hover over a suggestion to read its full text. Settings → Suggested replies lets you choose ChatGPT, Gemini or Claude, set length and tone, add examples and select FreeLLMAPI or OpenRouter. The model comes from the selected provider’s settings.
- Click **Replies** in a chat and review the disclosure. After approval, visible excerpts and your optional writing example go to the selected provider. Suggestions never send themselves. Drag the button, press Escape to collapse, or use ↻ beside a suggestion to replace only that choice. A 15-second cooldown limits repeated requests.
- **Quick repair** controls the automatic first step of the floating optimizer. **Fix grammar** in the popup checks a draft separately. Save prompts with a **Favorite** label to find them in Favorites.
- Usage statistics and JSON preference backups are in Settings under Usage & backup. Backups exclude credentials, provider destinations, samples and chat text. Export prompts and frameworks separately.

---

## 🏗️ Project Architecture

Built purely with modern web standards — **Zero external npm dependencies**, zero build step required, pure native **Manifest V3**:

```text
prompt-optimizer-extension/
├── manifest.json              # Chrome Manifest V3 declaration
├── assets/                    # Hero banners, brand icons, and visual assets
│   ├── banner.png             # GitHub hero banner
│   └── logo.png               # Brand logomark
├── background/
│   ├── service-worker.js      # Streaming port dispatcher, context menus, shortcuts
│   └── email-style-bridge.js  # Read saved email style
├── content/
│   ├── content.js             # Shadow DOM floating widget & keyboard listeners
│   └── content.css            # Root container styles (isolated from host page)
├── popup/                     # Browser action toolbar interface
├── options/                   # Settings, API key manager, and library explorer
├── offscreen/                 # Document runtime hosting the Prompt API for the service worker
├── shared/
│   ├── optimizer-engine.js    # Multi-engine orchestrator (Streaming, Fallbacks)
│   ├── assist.js              # Refine, Ask-Me-First, and Secret Protection UI
│   ├── clarify.js             # Clarification questionnaire parser
│   ├── secrets.js             # Client-side credential & key detection heuristics
│   ├── frameworks.js          # Optimization frameworks (Smart Expand, RTF, CREATE, Reasoning, Concise, Expert Brief, GC Review)
│   ├── target-profiles.js     # Model-specific XML/Markdown prompt shaping profiles
│   ├── theme-picker.js        # Dynamic theme token dispatcher (15 designs)
│   ├── theme.css              # Single-source-of-truth CSS custom property tokens
│   └── library.js             # Local prompt vault storage and search index
└── unit/                      # Native node:test validation suite
```

---

## 🧪 Testing & Verification

All tests run using Node.js's built-in test runner without requiring third-party libraries:

```bash
# Run unit tests across engines, migrations, frameworks & streaming
node --no-warnings --test "unit/*.test.mjs"

# Verify WCAG AA color contrast across all 15 themes
node check_contrast.js

# Validate DOM IDs and class contracts
node check_dom_contract.js

# Build production Chrome Web Store zip package
node package.mjs
```

---

## 🔒 Privacy & Security Perimeter

- **No Remote Telemetry**: PromptOptimizer does not track analytics, telemetry, or user behavior.
- **Air-Gapped Option**: With Offline Templates enabled, zero bytes ever leave your machine.
- **BYOK (Bring Your Own Key)**: When using cloud providers, requests are dispatched directly from your browser to the official provider endpoint (Google, OpenAI, Anthropic, OpenRouter) using your stored keys.
- **Secure Storage**: Keys are stored exclusively within Chrome's local extension storage and are never logged or exported.

---

## 📄 License

Distributed under the **MIT License**. See [`LICENSE`](LICENSE) for complete details.

<p align="center">
  <sub>Developed by <b>Jswizzle</b> • Designed for developers, researchers, and prompt engineers.</sub>
</p>
