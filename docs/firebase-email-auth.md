# Firebase email and password sign-in

Cloud Sync uses Firebase Authentication (email and password) and Cloud Firestore in project `prompt-e0dc6` (set as the default in `.firebaserc`). The extension and the web workspace both use the project's `(default)` Firestore database.

## One-time setup (Firebase CLI)

Run these from the repo root on a computer signed in to the Google account that owns the project.

```bash
npx -y firebase-tools@latest login

# 1. Register the web app (skip if Project settings → Your apps already lists one)
npx -y firebase-tools@latest apps:create WEB "PromptOptimizer"

# 2. Print its config and copy appId, apiKey, messagingSenderId (and measurementId if any)
#    into firebase-applet-config.json. projectId, authDomain, storageBucket and
#    firestoreDatabaseId are already filled in.
npx -y firebase-tools@latest apps:sdkconfig WEB

# 3. Create the (default) Firestore database if the project has none
#    (or Firebase console → Firestore Database → Create database).
npx -y firebase-tools@latest firestore:databases:list

# 4. Turn on Email/Password sign-in and deploy the owner-only rules.
#    firebase.json enables emailPassword under "auth" and points "firestore" at firestore.rules.
npx -y firebase-tools@latest deploy --only auth,firestore
```

The values in `firebase-applet-config.json` are public client identifiers, not secrets. Never commit a service-account key.

## Build

The extension loads the prebuilt bundle `shared/firebase-client.js`. Rebuild after changing the config or anything under `src/`:

```bash
npm install
npm run build   # fails if firebase-applet-config.json is missing web app values
npm test
```

`scripts/build-firebase-bundle.mjs` also fails if the extension bundle contains remote Google script loaders (`apis.google.com/js/api.js`, reCAPTCHA), which Manifest V3 forbids.

## How it works

- `src/firebase-app.ts`: shared app and Firestore (database from `firestoreDatabaseId`).
- `src/email-auth.ts`: sign up (sets display name, sends verification email), sign in, password reset, resend verification, refresh verification (reloads the user and forces a new ID token so the rules see `email_verified`).
- `src/firebase-extension.ts`: extension entry using `firebase/auth/web-extension`. Google sign-in is not offered here.
- `src/firebase.ts`: web workspace entry, email and password plus Google popup.
- `shared/firebase-sync-core.js`: refuses to sync for an unverified user (`auth/email-not-verified`) instead of hitting a permission error.
- `firestore.rules`: each user reads and writes only `users/{uid}/…`, and only with a verified email.
