# Chrome Web Store Listing — PromptOptimizer

> Unsubmitted draft for PromptOptimizer 3.1.0 · Manifest V3
>
> Items marked **TODO (you supply)** need a real value before submission. They are placeholders on purpose; the review team checks them.

## Store Listing

**Extension Name** [REQUIRED]
PromptOptimizer

**Short Description** [REQUIRED]
Rewrite prompts in ChatGPT, Claude and Gemini with editable frameworks, offline templates or your own AI provider.

**Detailed Description** [REQUIRED]
PromptOptimizer rewrites rough, ambiguous drafts into structured prompts built for clearer, more accurate answers from AI chat assistants. It can also capture a whole web page as one image, so you can show an assistant exactly what you are asking about.

Features:
- Build coding prompts from local files or a public GitHub repository. Review the combined prompt before copying.
- Start offline for free. Switch between Simple actions and Advanced controls.
- Compare individual changes, restore a version or replace a selection without sending the chat.
- Customize profiles, favorite actions and workflows. Review estimated usage before provider requests.
- Optional local learning counts accepted actions and length changes. Providers can receive the resulting style guidance. Project matching is opt-in and stays on the device.
- An Optimize button beside the chat box on ChatGPT, Claude, Google Gemini, Perplexity, DeepSeek, and Mistral. On any other site, turn it on for that site only from the extension panel.
- Seven editable frameworks include ✨ Smart Expand, 📐 RTF, 🏗️ CREATE, 🧠 Reasoning, ⚡ Concise, 🎯 Expert Brief and ⚖️ GC Review.
- On supported chats, approve suggested follow-ups, review a new idea or insert a short continuation. You choose when to send.
- Draft email replies using writing samples you select. Gmail integration is optional.
- Choose where the rewrite happens: your local FreeLLMAPI gateway, built-in offline templates (local rewrites), or a cloud provider with your own API key: Google Gemini, OpenAI, Anthropic Claude, or OpenRouter.
- One click puts the optimized prompt back into the chat box you started from, or copies it.
- On supported web pages, press Alt+O, or right-click selected text or a text field and choose "Optimize with PromptOptimizer". Alt+O can be remapped at chrome://extensions/shortcuts.
- A library of saved prompts: save any result with a name and labels, then search, filter by label, edit, and copy them from the options page.
- Fifteen interface designs to choose from, from a dark terminal look to a cream serif one, all with accessible contrast.
- Full-page screenshot: one click in the side panel saves the entire current page, top to bottom, as a PNG in your Downloads folder, ready to attach to a prompt. Chrome shows its debugging bar for the few seconds this takes.
- A Chrome side panel with recent history, and an options page for engines, API keys, frameworks, saved prompts, and the design.

How to use:
1. Open ChatGPT, Claude, Gemini, or another AI chat.
2. Type a draft question or rough idea into the chat box.
3. Click the Optimize button that appears beside it, or press Alt+O.
4. Pick a framework and click Optimize.
5. Click Insert to replace your draft with the improved prompt, or Copy.

Privacy & Security:
PromptOptimizer has no servers, analytics, or tracking. History, settings, and API keys are stored in your browser. Offline templates process prompts locally. If you choose a cloud provider or gateway, it receives the text required for the action, including page context when enabled. Fallback providers are off by default. If you enable them and choose a provider, you review its destination before each send. The extension reads drafts when you invoke it and ignores password and other credential fields. Full-page screenshots are made in the browser and saved only to your Downloads folder; they are never uploaded.

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Helps users prepare input for AI chat assistants: it rewrites draft prompts into structured ones inside web chat interfaces, and captures a full web page as one image the user can attach to a prompt.

**Primary Language** [REQUIRED]
English

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|---|---|---|---|
| Store Icon [REQUIRED] | 128×128 PNG | Ready | `icons/icon-128.png` |
| Small Icon | 16×16 PNG | Ready | `icons/icon-16.png` |
| Medium Icon | 48×48 PNG | Ready | `icons/icon-48.png` |
| Screenshot 1 [REQUIRED] | 1280×800 | **TODO (you supply)** | `assets/screenshot-inpage.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 | **TODO (you supply)** | `assets/screenshot-popup.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 | **TODO (you supply)** | `assets/screenshot-options.png` |

`design-preview/` holds earlier design captures, including themes that have since been retired. Do not use them as listing screenshots.

---

## Permissions Justification

| Permission | Type | Justification |
|---|---|---|
| `storage` | permissions | Stores the user's engine choice, frameworks, chosen design, recent optimization history, saved prompts and their labels, and any API keys the user enters, locally in the browser. Also remembers which extra sites the user has turned the button on for. |
| `contextMenus` | permissions | Adds actions to optimize text or review selected text and page excerpts in Memory. |
| `activeTab` | permissions | When the user presses the keyboard shortcut or uses the right-click menu on a page that is not one of the listed AI sites, this temporary access lets the optimizer panel open or extract a page excerpt for review on that one page. |
| `scripting` | permissions | Opens the optimizer panel on the current page in the situation above, and on sites the user has enabled, including optional Gmail drafting. Also reads visible text on request for Memory review. |
| `offscreen` | permissions | Reads saved email style from extension local storage for Gmail replies. |
| `sidePanel` | permissions | Opens the optimizer in Chrome's side panel, next to the page, when the user clicks the toolbar icon or the in-page star. |
| `debugger` | permissions | Used only when the user clicks "Full-page screenshot" in the side panel. It attaches to the current tab for a few seconds so Chrome can render the entire page, top to bottom, into one PNG, then detaches. Chrome shows its "started debugging this browser" bar while this runs. No page data leaves the browser; the image is saved to the user's Downloads folder. |
| `http://127.0.0.1/*` | host permissions | FreeLLMAPI model discovery and generation on port 31415. |
| Content script on `chatgpt.com`, `chat.openai.com`, `claude.ai`, `gemini.google.com`, `aistudio.google.com`, `www.perplexity.ai`, `perplexity.ai`, `chat.deepseek.com`, `chat.mistral.ai`, `grok.com`, `copilot.microsoft.com`, `poe.com` | content_scripts (host access) | Shows the Optimize button beside the chat box and, after approval, uses visible chat excerpts for suggested replies. Reads the draft on request and writes the optimized prompt back. These are the AI chat sites the extension is built for. The script ignores password and credential fields. |
| `https://*/*`, `http://*/*` | optional_host_permissions | Not requested at install. Requested for one site at a time, only when the user clicks "Turn on" for that site in the popup, so the Optimize button can appear there. The user can turn it off again, which removes the permission. |
| `https://generativelanguage.googleapis.com/*` | host_permissions | Lets the extension call the Google Gemini API directly when the user selects Gemini and supplies their own key. |
| `https://api.openai.com/*` | host_permissions | Lets the extension call the OpenAI API directly when the user selects OpenAI and supplies their own key. |
| `https://api.anthropic.com/*` | host_permissions | Lets the extension call the Anthropic API directly when the user selects Claude and supplies their own key. |
| `https://openrouter.ai/*` | host_permissions | Lets the extension call the OpenRouter API directly when the user selects OpenRouter and supplies their own key, and load OpenRouter's public model list in Options. |
| `web_accessible_resources` (`shared/*.css`, `shared/*.js`) | manifest | The optimizer panel runs inside a page and loads the extension's own stylesheets and scripts from the extension package. No page content is exposed through these files. |
| Keyboard command open-memory (Alt+Shift+M) | commands | Opens the project workspace in temporary mode. |
| Keyboard command `open-optimizer` (Alt+O) | commands | Opens the optimizer panel from the keyboard. The user can change or remove the shortcut at chrome://extensions/shortcuts. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** The developer does not receive any user data.

PromptOptimizer has no developer-operated server. It stores data in the browser. Request text is sent to the selected provider or gateway, or to a configured fallback destination after the user approves the send. This can include page context, chat excerpts during an approved conversation, email threads and style samples. The local gateway can forward data upstream. User-supplied text may contain sensitive details.

| Data Type | Handled? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|---|---|---|---|---|
| Personally identifiable info | May appear in user content | If included in a request | User-directed drafting and retrieval | Selected provider or gateway and optional picker for selected files |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A | No |
| Authentication info (API keys the user enters) | Stored locally | Only to the provider the key belongs to | Authenticating the user's own requests | Only to that provider |
| Personal communications and website content | Read on demand, during approved chat suggestions or saved locally under project rules | On provider requests or optional Drive file selection | Project memory, prompt rewriting, chat suggestions and email drafts | The selected provider, gateway or optional picker for selected files |
| Location | No | No | N/A | No |
| Web history | Source labels and addresses on saved excerpts only | Addresses can appear in user-provided content or opted-in page context | Attribution | Selected provider or gateway if included |
| User activity | No | No | N/A | No |

Memory stores reviewed content and source labels in extension IndexedDB. The user can enable private auto-saving of manual draft and rewrite pairs for individual supported origins. Search and embeddings run locally. Users can delete entries, expire records, delete projects or export readable project backups. A Memory request includes only selected eligible references alongside the draft or approved chat excerpts. The extension requests approval for each provider destination.

The optional external Google Picker page uses Google Identity Services and per-file Drive authorization. The chosen companion reads the selected file and passes its name and text to the extension for review. Google access tokens stay outside the extension. Synced file selection uses the local file chooser.

Recent optimizations (original and optimized text) are kept in the browser's local extension storage, up to a limit the user sets, and can be cleared from the popup. Prompts the user chooses to save, with their names and labels, are kept the same way, up to 500, and can be edited or deleted one by one from the options page.

The Email replies workspace saves writing samples and style instructions in the browser when the user saves their writing style. The workspace keeps the latest message, notes, draft and unsaved style edits in protected browser session storage for recovery. Users can discard the backup or clear the current email. Working with a provider or gateway requires approval before the workspace shares the incoming email, reply notes, style instructions, and selected writing samples.

Full-page screenshots are rendered in the browser when the user clicks the screenshot button and saved straight to the Downloads folder. The extension does not keep or transmit them.

The optional Gmail reply star reads the visible conversation and text in the reply box after the user clicks it. It uses the saved writing style and inserts a draft for review in Gmail. The user sends the reply through Gmail.

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL**: **TODO (you supply)** — must be a live page that matches this section before submission.

### Summary
PromptOptimizer is local-first and has no servers, analytics, or trackers. Settings, history, API keys and project memories are stored locally in the browser. The optional web picker shares the chosen file with a user-configured companion and uses Google services. Reviewed project excerpts can be included in approved provider requests. A selected provider or gateway receives the prompt and any additional text needed for the action, such as an edited rewrite, custom instruction, opted-in page context, visible conversation excerpts or selected email style material. Cloud fallback is off by default. Each send to a configured fallback displays the destination and requires approval. The extension also pauses when it detects likely credentials in the outgoing text.

---

## Distribution

**Visibility**: Public
**Regions**: All regions
**Pricing**: Free

---

## Developer Info

**Publisher Name**: **TODO (you supply)**
**Contact Email**: **TODO (you supply)**
**Support URL**: **TODO (you supply)**

---

## Release history

See [GitHub releases](https://github.com/jswizzle3737/PromptOptimizer/releases). Store submission and approval are separate from GitHub publication.
