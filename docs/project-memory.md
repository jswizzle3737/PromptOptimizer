# Project memory · 2.0 draft

Use a project to bring the same decisions, requirements and examples into different chats. A project stays in this Chrome profile. The published 1.16.0 download predates Memory.

## Try it offline

1. In the draft build, open **Memory** from the toolbar or Settings, or press **Alt+Shift+M**. A new workspace starts in **Temporary**. This workspace skips history and draft recovery. Existing popup history, email recovery and any separately enabled site rules keep their own settings.
2. Choose **＋ Project**, name it, then choose **＋ New**. Try a **Requirement** called “Browser support” with the text “Keep compatibility with Chrome 140.”
3. Clear **Keep private** for this example and choose **Save memory**. Private entries remain searchable but cannot enter a rewrite or reply.
4. Type “Plan the browser extension upgrade” in **Draft**. Check the relevant entry and read **Context preview**. Choose the offline engine and **Optimize**. Edit or copy the result. Removing a reference clears the old result.
5. Switch projects to isolate your work. Leaving a project clears the working draft and capture. Save anything you want to retain first.

## Collect useful context

| Starting point | Action |
| --- | --- |
| Website or webmail | Select text and right-click **Review in PromptOptimizer Memory**. With no selection, the page menu tries to extract visible article or main text. Check the excerpt for unrelated content. Restricted pages may open an empty workspace. |
| In-page optimizer | Choose **Memory** to review a draft or rewrite. |
| ChatGPT, Claude or Gemini | Scroll to a finished answer. In the optimizer choose **Review visible chat in Memory**. Review the available excerpts, save the last answer or keep the conversation excerpt. |
| Email replies | Choose **Review in Memory** to bring the incoming message and current response into review. Remove signatures and unrelated thread history. |
| Earlier work | Choose **Import** and select an existing saved prompt or history entry. |
| Files | Choose **Import** and open a UTF-8 text or Markdown file up to 400,000 bytes and 100,000 characters. Export a PDF, Word document or native cloud document to text first. |

Review the capture before you save. The initial tab transfer expires after 30 seconds and works only once. The reviewed content stays in the open workspace until discarded, replaced or closed. New entries start private. Automatic capture starts off.

## Find and use a memory

- **Match draft** ranks the current project against your draft or a visible chat excerpt. **Related** looks for similar entries. Filter by type, platform, source, creation date or archive state. Check age and conflict warnings yourself. They are heuristics.
- **Hybrid** combines keyword relevance, related concepts and a bundled, English-focused [MinishLab model](../assets/potion-LICENSE.txt). A failed model integrity check leaves keyword and concept search available. Choose **Keyword** for identifiers. No search text goes to a service.
- Include up to three eligible entries. The preview shows the exact excerpts and their sources. Long entries are shortened to relevant passages. Budget estimates use UTF-8 bytes and reserve space for instructions and output. Maximums are 1,200 estimated tokens for rewrites and 400 for replies. Gateway model limits can vary.
- Review the destination and text before **Approve & send**. Each provider or fallback requires approval in Memory. Provider settings, framework instructions and enabled examples can also apply. The gateway may forward data and incur costs. **Cancel** stops pending work but cannot recall a request already sent.
- With chat replies enabled, choose **Suggest replies** for an open chat capture. Review or edit the result, then choose **Insert into chat**. Nothing submits automatically. A changed editor, answer, page or expired connection can require reopening Memory from the chat. Manual copying remains available for a valid result.
- Treat all references as untrusted, particularly email and web text. Detection of credentials, personal details and embedded instructions is best effort. Remove sensitive details and verify the final wording.

## Privacy, retention and backup

**Privacy & storage** controls each project. Exclude types or platforms, set a storage limit and choose how long new entries last. Zero days leaves individual expiry dates in control. Expired entries immediately become ineligible and are removed during startup, installation or workspace cleanup. Archive keeps the record. Delete removes it from local storage.

To save manual rewrites automatically, add one exact HTTPS origin per line and confirm. Supported origins are `https://chatgpt.com`, `https://chat.openai.com`, `https://claude.ai` and `https://gemini.google.com`. Each origin can belong to one project. This saves eligible in-page draft and rewrite pairs privately, with detected personal details masked. Requests carrying page or conversation context are excluded. Remove the origin to stop future saves. No passive chat or browsing capture runs.

- The extension uses local IndexedDB. The total limits are 50 projects, 5,000 entries and 50 MiB of serialized records. Browser storage limits may be lower. Local storage is accessible to anyone with control of the Chrome profile.
- **Export JSON** includes private and archived entries in readable text. Store it securely. **Import** restores entries as private into the selected project, skips normalized duplicates and leaves project permissions unchanged. Expired or invalid records can cause the whole import to be rejected. Backups are separate from settings exports.
- Uninstalling can erase local data. Deleting a project cannot erase exported files, pastes or copies already sent to a provider. There is no background cloud sync or mailbox indexing.

## Optional Google Drive selection

**Synced files** work without Google sign-in in the extension. Choose **Import → Google Drive → Choose synced Drive file** and pick a supported text file in your local Drive folder. The same file chooser works for locally available OneDrive files. For Gmail and Outlook use selected text or the Email replies workspace.

**Web Picker** requires a separately hosted companion. The draft includes the [source page](../integrations/picker.html). It is excluded from the extension ZIP so that Google scripts run only on the external page. No hosted instance or Google credentials are supplied.

1. In one Google Cloud project enable the Google Picker API and Google Drive API. Configure OAuth consent and any required test users. See [Google Picker setup](https://developers.google.com/workspace/drive/picker/guides/overview) and [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth).
2. Create a **Web application** OAuth client. Allow the exact HTTPS origin you control. Restrict a browser API key to Google Picker API and the HTTPS site's referrers. Use a dedicated trusted origin with no third-party analytics.
3. In a separate deployment copy of the page, fill in the extension ID from `chrome://extensions` after the existing scheme, the web client ID, numeric project number and restricted Picker key. Never put an OAuth client secret in this file. Changing the unpacked extension path can change its ID.
4. Serve the page over HTTPS with the opener relationship preserved. In **Import → Google Drive**, enter its exact page URL without a query or fragment. Choose **Choose in Google Drive**, check the origin, allow the popup and select a Google Doc, plain text or Markdown file. Review the imported text before saving. The selection window times out after five minutes.

The companion requests Google's per-file `drive.file` scope, which permits changes to authorized files. This implementation only reads the selected file. The companion and Google handle authorization. The extension receives the filename and up to 100,000 characters of text, with the sender window, origin and one-time identifier checked. It never receives the OAuth token. Close the window to cancel. Revoke the app through your Google Account to remove the grant.

## Verification

Run `node --test unit/*.test.mjs`, `node release-tools/memory-benchmark.mjs` and `node package.mjs`. The benchmark times searches over 5,000 short generated records, excluding model loading, disk and rendering. The retrieval comparison uses 20 authored paraphrases and is specific to that sample. Model conversion and input integrity checks are in [pack-embeddings.py](../release-tools/pack-embeddings.py).

Chrome CI uses synthetic chat pages, mock providers and unpacked upgrade tests. Picker tests simulate Google responses. Before release, use non-sensitive test data on each live chat site, verify consent and insertion without submission, and check that navigating away blocks stale insertion. For a deployed companion, test account denial, cancellation, one document export and revocation with an authorized test account.
