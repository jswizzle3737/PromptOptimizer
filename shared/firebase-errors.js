/**
 * Structured Firestore error handler for PromptOptimizer Firebase integration.
 * Formats permission and operation failures into the canonical FirestoreErrorInfo JSON payload.
 */

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write'
});

/**
 * Capture structured diagnostic metadata and throw a JSON-encoded Error.
 * Always use this helper in every Firestore try/catch block and listener error callback.
 *
 * @param {unknown} error
 * @param {string} operationType
 * @param {string | null} path
 * @param {{ currentUser?: any } | null} [auth]
 * @returns {never}
 */
export function handleFirestoreError(error, operationType, path, auth = null) {
  const user = auth?.currentUser ?? null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: user?.uid ?? null,
      email: user?.email ?? null,
      emailVerified: user?.emailVerified ?? null,
      isAnonymous: user?.isAnonymous ?? null,
      tenantId: user?.tenantId ?? null,
      providerInfo: Array.isArray(user?.providerData)
        ? user.providerData.map(provider => ({
            providerId: provider.providerId ?? null,
            email: provider.email ?? null
          }))
        : []
    },
    operationType,
    path
  };
  const serialized = JSON.stringify(errInfo);
  console.error('Firestore Error: ', serialized);
  throw new Error(serialized);
}

/**
 * Convert a raw or JSON-serialized Firestore/Auth error into a concise user-facing message.
 *
 * @param {unknown} error
 * @param {{ projectId?: string, firestoreDatabaseId?: string }} [config]
 * @returns {string}
 */
export function formatFirebaseUserError(error, config = {}) {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  let message = raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === 'string') message = parsed.error;
  } catch { /* plain message */ }

  if (/Free daily .* \(free tier database\)/i.test(message) && config.projectId && config.firestoreDatabaseId) {
    return `Daily Firestore free-tier quota exceeded. Upgrade or review usage at https://console.firebase.google.com/project/${config.projectId}/firestore/databases/${config.firestoreDatabaseId}/data?openUpgradeDialog=true`;
  }
  if (/Quota exceeded/i.test(message)) {
    return 'Firestore daily quota exceeded. Quotas reset at midnight Pacific time.';
  }
  // ── Email/password sign-in ──────────────────────────────────────────
  if (/auth\/operation-not-allowed|PASSWORD_LOGIN_DISABLED/i.test(message)) {
    return 'Email and password sign-in is turned off for this Firebase project. Enable it under Authentication → Sign-in method.';
  }
  if (/auth\/operation-not-supported-in-extension/i.test(message)) {
    return 'Google sign-in is not available inside the extension. Use email and password instead.';
  }
  if (/auth\/email-not-verified/i.test(message)) {
    return 'Confirm your email address first. Open the link we sent you, then choose "I\'ve verified".';
  }
  if (/auth\/email-already-in-use/i.test(message)) {
    return 'An account already exists for this email. Sign in instead, or reset your password.';
  }
  if (/auth\/invalid-credential|auth\/wrong-password|auth\/user-not-found|auth\/invalid-login-credentials|INVALID_LOGIN_CREDENTIALS/i.test(message)) {
    return 'That email and password do not match an account.';
  }
  if (/auth\/invalid-email|auth\/missing-email/i.test(message)) {
    return 'Enter a valid email address.';
  }
  if (/auth\/missing-password/i.test(message)) {
    return 'Enter your password.';
  }
  if (/auth\/weak-password|auth\/password-does-not-meet-requirements/i.test(message)) {
    return 'Use a password of at least 8 characters.';
  }
  if (/auth\/user-disabled/i.test(message)) {
    return 'This account has been disabled.';
  }
  if (/auth\/too-many-requests/i.test(message)) {
    return 'Too many attempts. Wait a few minutes and try again.';
  }
  if (/auth\/requires-recent-login/i.test(message)) {
    return 'For security, sign out and sign back in, then try again.';
  }
  if (/auth\/no-current-user/i.test(message)) {
    return 'Sign in first.';
  }
  if (/auth\/popup-closed-by-user/i.test(message)) {
    return 'Sign-in popup was closed before completing authentication.';
  }
  if (/auth\/cancelled-popup-request/i.test(message)) {
    return 'Another sign-in popup was already open. Please try again.';
  }
  if (/auth\/popup-blocked/i.test(message)) {
    return 'Sign-in popup was blocked by the browser. Allow popups and try again.';
  }
  if (/auth\/unauthorized-domain/i.test(message)) {
    return 'This origin is not authorized for Google Sign-In in Firebase Auth settings.';
  }
  if (/auth\/operation-not-supported-in-this-environment|auth\/web-storage-unsupported/i.test(message)) {
    return 'Google Sign-In requires third-party cookies/storage or opening the app outside an embedded iframe.';
  }
  if (/auth\/network-request-failed/i.test(message)) {
    return 'Network error while contacting Firebase Authentication. Check your connection or ad blocker and try again.';
  }
  if (/auth\/internal-error/i.test(message)) {
    return 'Google Sign-In could not initialize in this window. Try opening the app in a new tab.';
  }
  if (/the client is offline/i.test(message) || /unavailable/i.test(message)) {
    return 'Unable to reach Firebase right now. Check your network connection and try again.';
  }
  if (/Missing or insufficient permissions/i.test(message)) {
    return 'Permission denied by Firestore security rules. Make sure you are signed in and your email address is verified.';
  }
  return message || 'Cloud sync operation failed.';
}
