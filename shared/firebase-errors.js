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
 * Extract normalized error code and plain message from a raw FirebaseError,
 * Error, string, or handleFirestoreError JSON payload.
 *
 * @param {unknown} error
 * @returns {{ code: string, message: string, combined: string }}
 */
function parseFirebaseError(error) {
  const code = typeof error === 'object' && error !== null && typeof error.code === 'string'
    ? error.code.trim()
    : '';
  const raw = error instanceof Error
    ? error.message
    : typeof error === 'object' && error !== null && typeof error.message === 'string'
      ? error.message
      : String(error ?? '');
  let message = raw;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === 'string') message = parsed.error;
  } catch { /* plain message */ }
  const combined = code ? `${code} ${message}` : message;
  return { code, message, combined };
}

function resolveHostname(config = {}) {
  if (typeof config?.hostname === 'string' && config.hostname.trim()) {
    return config.hostname.trim();
  }
  try {
    if (typeof globalThis !== 'undefined' && globalThis.location?.hostname) {
      return String(globalThis.location.hostname).trim();
    }
  } catch { /* ignore */ }
  return '';
}

/**
 * Return a safe external link (`<a target="_blank" rel="noopener noreferrer">`)
 * to help the user recover from domain, provider, or embedded-iframe sign-in blocks.
 *
 * @param {unknown} error
 * @param {{ projectId?: string, inIframe?: boolean, currentUrl?: string }} [config]
 * @returns {{ kind: 'firebase-console' | 'open-tab', label: string, href: string } | null}
 */
export function getFirebaseAuthHelp(error, config = {}) {
  const { combined } = parseFirebaseError(error);
  const projectId = typeof config?.projectId === 'string' ? config.projectId.trim() : '';

  if (/auth\/unauthorized-domain/i.test(combined) && projectId) {
    return {
      kind: 'firebase-console',
      label: 'Authorize domain',
      href: `https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/authentication/settings`
    };
  }
  if (/auth\/operation-not-allowed/i.test(combined) && projectId) {
    return {
      kind: 'firebase-console',
      label: 'Enable Google Auth',
      href: `https://console.firebase.google.com/project/${encodeURIComponent(projectId)}/authentication/providers`
    };
  }
  const isIframePopupIssue =
    /auth\/popup-blocked|auth\/internal-error|auth\/operation-not-supported-in-this-environment|auth\/web-storage-unsupported|auth\/popup-closed-by-user/i.test(combined);
  if (isIframePopupIssue && config?.inIframe && typeof config?.currentUrl === 'string' && /^https?:\/\//i.test(config.currentUrl)) {
    return {
      kind: 'open-tab',
      label: 'Open in new tab',
      href: config.currentUrl
    };
  }
  return null;
}

/**
 * Convert a raw or JSON-serialized Firestore/Auth error into a concise user-facing message.
 *
 * @param {unknown} error
 * @param {{ projectId?: string, firestoreDatabaseId?: string, hostname?: string, inIframe?: boolean, authProvider?: 'google' | 'password' }} [config]
 * @returns {string}
 */
export function formatFirebaseUserError(error, config = {}) {
  const { message, combined } = parseFirebaseError(error);

  if (/Free daily .* \(free tier database\)/i.test(message) && config.projectId && config.firestoreDatabaseId) {
    return `Daily Firestore free-tier quota exceeded. Upgrade or review usage at https://console.firebase.google.com/project/${config.projectId}/firestore/databases/${config.firestoreDatabaseId}/data?openUpgradeDialog=true`;
  }
  if (/Quota exceeded/i.test(message)) {
    return 'Firestore daily quota exceeded. Quotas reset at midnight Pacific time.';
  }
  // ── Email/password sign-in ──────────────────────────────────────────
  if (/PASSWORD_LOGIN_DISABLED/i.test(combined) ||
      (config.authProvider === 'password' && /auth\/operation-not-allowed/i.test(combined))) {
    return 'Email and password sign-in is turned off for this Firebase project. Enable it under Authentication → Sign-in method.';
  }
  if (/auth\/operation-not-supported-in-extension/i.test(combined)) {
    return 'Google sign-in is not available inside the extension. Use email and password instead.';
  }
  if (/auth\/email-not-verified/i.test(combined)) {
    return 'Verify your email address first. Open the link we sent you, then choose "I\'ve verified".';
  }
  if (/auth\/email-already-in-use/i.test(combined)) {
    return 'An account already exists for this email. Sign in instead, or reset your password.';
  }
  if (/auth\/invalid-credential|auth\/wrong-password|auth\/user-not-found|auth\/invalid-login-credentials|INVALID_LOGIN_CREDENTIALS/i.test(combined)) {
    return 'That email and password do not match an account.';
  }
  if (/auth\/invalid-email|auth\/missing-email/i.test(combined)) {
    return 'Enter a valid email address.';
  }
  if (/auth\/missing-password/i.test(combined)) {
    return 'Enter your password.';
  }
  if (/auth\/weak-password|auth\/password-does-not-meet-requirements/i.test(combined)) {
    return 'Use a password of at least 8 characters.';
  }
  if (/auth\/user-disabled/i.test(combined)) {
    return 'This account has been disabled.';
  }
  if (/auth\/too-many-requests/i.test(combined)) {
    return 'Too many attempts. Wait a few minutes and try again.';
  }
  if (/auth\/requires-recent-login/i.test(combined)) {
    return 'For security, sign out and sign back in, then try again.';
  }
  if (/auth\/no-current-user/i.test(combined)) {
    return 'Sign in first.';
  }
  if (/auth\/extension-popup-unsupported/i.test(combined)) {
    return 'Google Sign-In popups are blocked on Chrome extension pages (MV3 CSP). Sign in from the PromptOptimizer web workspace instead.';
  }
  if (/auth\/popup-closed-by-user/i.test(combined)) {
    return config?.inIframe
      ? 'Sign-in popup closed before finishing. Try opening the app in a new tab and signing in again.'
      : 'Sign-in popup was closed before completing authentication.';
  }
  if (/auth\/cancelled-popup-request/i.test(combined)) {
    return 'Another sign-in popup was already open. Please try again.';
  }
  if (/auth\/popup-blocked/i.test(combined)) {
    return config?.inIframe
      ? 'Sign-in popup was blocked inside this embedded view. Allow popups or open the app in a new tab.'
      : 'Sign-in popup was blocked by the browser. Allow popups and try again.';
  }
  if (/auth\/unauthorized-domain/i.test(combined)) {
    const host = resolveHostname(config);
    return host
      ? `Domain "${host}" is not authorized for Google Sign-In. Add it in Firebase Console → Authentication → Settings → Authorized domains.`
      : 'This origin is not authorized for Google Sign-In in Firebase Auth settings.';
  }
  if (/auth\/operation-not-allowed/i.test(combined)) {
    return 'Google Sign-In is disabled for this Firebase project. Enable Google in Firebase Authentication → Sign-in method.';
  }
  if (/auth\/configuration-not-found|auth\/invalid-api-key|auth\/app-not-authorized/i.test(combined)) {
    return 'Firebase Authentication configuration is invalid or incomplete for this project.';
  }
  if (/auth\/account-exists-with-different-credential/i.test(combined)) {
    return 'An account already exists with this email using a different sign-in provider.';
  }
  if (/auth\/too-many-requests/i.test(combined)) {
    return 'Too many sign-in attempts. Wait a minute and try again.';
  }
  if (/auth\/operation-not-supported-in-this-environment|auth\/web-storage-unsupported/i.test(combined)) {
    return 'Google Sign-In requires third-party cookies/storage or opening the app outside an embedded iframe.';
  }
  if (/auth\/network-request-failed/i.test(combined)) {
    return 'Network error while contacting Google Sign-In. Check your connection or ad blocker and try again.';
  }
  if (/auth\/internal-error/i.test(combined)) {
    return 'Google Sign-In could not initialize in this window. Try opening the app in a new tab.';
  }
  if (/the client is offline/i.test(message) || /unavailable/i.test(message)) {
    return 'Unable to reach Firebase right now. Check your network connection and try again.';
  }
  if (/Missing or insufficient permissions/i.test(message)) {
    return 'Permission denied by Firestore security rules. Make sure you are signed in with a verified email address.';
  }
  return message || 'Cloud sync operation failed.';
}
