# PromptOptimizer Firestore Security Specification (Phase 0)

## 1. Data Invariants & Relationship Mapping

Master Source of Truth: `/users/{userId}`

1. **Zero-Trust Default Deny**: Every document path not explicitly matched is denied for both read and write (`match /{document=**} { allow read, write: if false; }`).
2. **Strict Owner Isolation & PII Protection**: `/users/{userId}` holds user PII (`email`, `displayName`, `photoURL`). Only the verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`) may `get`, `create`, `update`, or `delete` their own profile. `allow list` on `/users` is strictly forbidden (`if false`).
3. **Master Gate Relational Sync**: Every subcollection document under `/users/{userId}` (`preferences`, `prompts`, `frameworks`, `history`) requires that the parent `/users/$(userId)` document exists (`exists(/databases/$(database)/documents/users/$(userId))`), that `request.auth.uid == userId`, that `incoming().uid == request.auth.uid`, and on `allow list` that `resource.data.uid == request.auth.uid`.
4. **No Credentials in Cloud Storage**: `UserPreferences` enforces strict `hasAll` / `hasOnly` key allowlists so API keys (`openaiApiKey`, `geminiApiKey`, `anthropicApiKey`, `openrouterApiKey`, `freellmapiApiKey`) or arbitrary shadow fields are always rejected at the database boundary.
5. **Immutable Identity & Temporal Integrity**: `uid` and `createdAt` are immutable after creation. `createdAt` on create and `updatedAt` on create/update must strictly equal `request.time`.
6. **Path ID & Volumetric Hardening**: All document IDs (`userId`, `prefId`, `promptId`, `frameworkId`, `entryId`) must satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars) on single-document operations (`get`, `create`, `update`, `delete`), and every string/list field enforces strict `.size()` caps matching `firebase-blueprint.json`.
7. **History Immutability**: `HistoryEntry` documents are append-only/deletable (`allow update: if false`), preventing silent retroactive tampering.

## 2. The "Dirty Dozen" Adversarial Payloads

All 12 payloads below MUST result in `PERMISSION_DENIED`:

1. **Identity Spoofing (Cross-User Prompt Write)** — Authenticated user `user_attacker` attempts to create `/users/user_victim/prompts/prompt_1` with `uid: "user_victim"`.
   ```json
   {
     "op": "create",
     "path": "/users/user_victim/prompts/prompt_1",
     "auth": { "uid": "user_attacker", "token": { "email_verified": true } },
     "data": { "uid": "user_victim", "title": "Hijacked", "text": "Steal", "original": "", "labels": [], "framework": "rtf", "engine": "offline", "clientCreatedAt": 1700000000000, "clientUpdatedAt": 1700000000000, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
2. **Mismatched Payload UID (Own Path Spoof)** — Authenticated user `user_a` attempts to create `/users/user_a/prompts/prompt_2` with `uid: "user_b"`.
   ```json
   {
     "op": "create",
     "path": "/users/user_a/prompts/prompt_2",
     "auth": { "uid": "user_a", "token": { "email_verified": true } },
     "data": { "uid": "user_b", "title": "Spoofed UID", "text": "Body", "original": "", "labels": [], "framework": "rtf", "engine": "offline", "clientCreatedAt": 1700000000000, "clientUpdatedAt": 1700000000000, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
3. **Unverified Email Write Bypass** — User with `email_verified: false` attempts to create their profile `/users/user_unverified`.
   ```json
   {
     "op": "create",
     "path": "/users/user_unverified",
     "auth": { "uid": "user_unverified", "token": { "email": "spoof@example.com", "email_verified": false } },
     "data": { "uid": "user_unverified", "email": "spoof@example.com", "displayName": "Unverified", "photoURL": "", "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
4. **Shadow Field Injection (API Key Leak / Privilege Escalation)** — Owner attempts to inject `openaiApiKey` or `isAdmin: true` into `/users/user_a/preferences/portable`.
   ```json
   {
     "op": "create",
     "path": "/users/user_a/preferences/portable",
     "auth": { "uid": "user_a", "token": { "email_verified": true } },
     "data": { "uid": "user_a", "uiMode": "simple", "theme": "dark", "modeId": "general", "optimizationIntensity": "balanced", "outputLanguage": "Auto", "preferredFramework": "smart-expand", "variantCount": 1, "maxHistoryItems": 20, "recordHistory": true, "enableFloatingWidget": true, "quickRepairEnabled": true, "suggestedRepliesEnabled": true, "showDiffView": true, "autoFramework": false, "replyLocale": "Auto", "emailLocale": "Auto", "replyTone": "Friendly", "replyLength": "Medium", "favoriteActions": ["shorten"], "openaiApiKey": "sk-secret", "isAdmin": true, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
5. **PII Cross-User Read** — Authenticated user `user_attacker` attempts `get` on `/users/user_victim`.
   ```json
   {
     "op": "get",
     "path": "/users/user_victim",
     "auth": { "uid": "user_attacker", "token": { "email_verified": true } }
   }
   ```
6. **Blanket User List Scraping** — Authenticated user `user_attacker` attempts `list` on `/users`.
   ```json
   {
     "op": "list",
     "path": "/users",
     "auth": { "uid": "user_attacker", "token": { "email_verified": true } }
   }
   ```
7. **Orphaned Subcollection Write (Master Gate Violation)** — User `user_orphan` (whose `/users/user_orphan` document does not exist) attempts to create `/users/user_orphan/prompts/p1`.
   ```json
   {
     "op": "create",
     "path": "/users/user_orphan/prompts/p1",
     "auth": { "uid": "user_orphan", "token": { "email_verified": true } },
     "parentExists": false,
     "data": { "uid": "user_orphan", "title": "Orphan", "text": "No parent", "original": "", "labels": [], "framework": "rtf", "engine": "offline", "clientCreatedAt": 1700000000000, "clientUpdatedAt": 1700000000000, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
8. **ID Poisoning Attack** — Owner attempts to create `/users/user_a/prompts/bad id with spaces and $pecial!` or a 200-char ID.
   ```json
   {
     "op": "create",
     "path": "/users/user_a/prompts/bad$id with spaces",
     "auth": { "uid": "user_a", "token": { "email_verified": true } },
     "data": { "uid": "user_a", "title": "Poison", "text": "Body", "original": "", "labels": [], "framework": "rtf", "engine": "offline", "clientCreatedAt": 1700000000000, "clientUpdatedAt": 1700000000000, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
9. **Volumetric Resource Exhaustion (Oversized Title / Array)** — Owner attempts to create a `SavedPrompt` with a 200-char `title` (>120) or 15 `labels` (>10).
   ```json
   {
     "op": "create",
     "path": "/users/user_a/prompts/prompt_huge",
     "auth": { "uid": "user_a", "token": { "email_verified": true } },
     "data": { "uid": "user_a", "title": "A_121_CHARS...", "text": "Valid", "original": "", "labels": ["1","2","3","4","5","6","7","8","9","10","11"], "framework": "rtf", "engine": "offline", "clientCreatedAt": 1700000000000, "clientUpdatedAt": 1700000000000, "createdAt": "SERVER_TIME", "updatedAt": "SERVER_TIME" }
   }
   ```
10. **Immortal Field Tampering (Backdating `createdAt`)** — Owner attempts to update `/users/user_a/prompts/prompt_1` while modifying `createdAt`.
    ```json
    {
      "op": "update",
      "path": "/users/user_a/prompts/prompt_1",
      "auth": { "uid": "user_a", "token": { "email_verified": true } },
      "data": { "createdAt": "FAKE_PAST_TIME", "title": "Updated", "updatedAt": "SERVER_TIME" }
    }
    ```
11. **Value Poisoning on Update (Invalid Type in Allowed Key)** — Owner attempts to update `/users/user_a/frameworks/fw_1` setting `name: 12345` (number instead of string) or `systemPrompt` > 8000 chars.
    ```json
    {
      "op": "update",
      "path": "/users/user_a/frameworks/fw_1",
      "auth": { "uid": "user_a", "token": { "email_verified": true } },
      "data": { "name": 12345, "updatedAt": "SERVER_TIME" }
    }
    ```
12. **Client-Forged Timestamp & Immutable History Mutation** — Owner attempts to create a `HistoryEntry` with a client-forged `createdAt` != `request.time`, or attempts to `update` an existing `HistoryEntry`.
    ```json
    {
      "op": "update",
      "path": "/users/user_a/history/hist_1",
      "auth": { "uid": "user_a", "token": { "email_verified": true } },
      "data": { "optimized": "Tampered history" }
    }
    ```
