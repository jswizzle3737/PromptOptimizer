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
  if (message === 'auth/email-not-verified') {
    return 'Verify your email address before syncing, then sign in again.';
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
    return 'Network error while contacting Google Sign-In. Check your connection or ad blocker and try again.';
  }
  if (/auth\/internal-error/i.test(message)) {
    return 'Google Sign-In could not initialize in this window. Try opening the app in a new tab.';
  }
  if (/the client is offline/i.test(message) || /unavailable/i.test(message)) {
    return 'Unable to reach Firebase right now. Check your network connection and try again.';
  }
  if (/Missing or insufficient permissions/i.test(message)) {
    return 'Permission denied by Firestore security rules. Make sure you are signed in with a verified Google account.';
  }
  return message || 'Cloud sync operation failed.';
}
