# Firebase email and password sign-in

Cloud Sync uses Firebase Authentication (email and password) and Firestore in project `hjhkh-00b2cd`. The web app is already registered there; its config is in `firebase-applet-config.json` (these values are public client identifiers, not secrets).

## One-time console setup

1. Firebase console → **Authentication → Sign-in method** → enable **Email/Password**. Until this is on, sign-in fails with `auth/operation-not-allowed`.
2. Optional: **Authentication → Templates** to edit the verification and password-reset emails.
3. Firestore rules are unchanged. They already require a verified email (`request.auth.token.email_verified == true`) and restrict every document to its owner. Deploy them only if the live rules differ:
   `firebase deploy --only firestore:rules --project hjhkh-00b2cd`

## Build

The extension has no build step at runtime. It loads the prebuilt bundle `shared/firebase-client.js`, which must be regenerated after changing anything under `src/`:

```bash
npm install
npm run build          # bundles src/firebase-extension.ts → shared/firebase-client.js, then builds the web workspace into dist-web/
npm test
```

`scripts/build-firebase-bundle.mjs` fails the build if the extension bundle contains remote Google script loaders (`apis.google.com/js/api.js`, reCAPTCHA), which Manifest V3 forbids.

## How it works

- `src/firebase-app.ts`: shared app and Firestore (named database from `firestoreDatabaseId`).
- `src/email-auth.ts`: sign up (sets display name, sends verification email), sign in, password reset, resend verification, refresh verification (reloads the user and forces a new ID token so the rules see `email_verified`).
- `src/firebase-extension.ts`: extension entry using `firebase/auth/web-extension`. Google sign-in is not offered here.
- `src/firebase.ts`: web workspace entry, email and password plus Google popup.
- `shared/firebase-sync-core.js`: refuses to sync for an unverified user (`auth/email-not-verified`) instead of hitting a permission error.
- UI: `options/options.html` + `options/cloud-sync-ui.js` (extension), `index.html` + `src/main.ts` (web workspace).
