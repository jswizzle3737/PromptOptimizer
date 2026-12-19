/**
 * Firebase client for the Chrome MV3 extension pages, bundled to shared/firebase-client.js.
 *
 * Uses `firebase/auth/web-extension`, Firebase's build for browser extensions. It leaves out
 * the code that loads https://apis.google.com/js/api.js and reCAPTCHA at runtime, which
 * Manifest V3 forbids (remotely hosted code) and the extension CSP blocks. Popup and redirect
 * sign-in are not available in this build, so the extension signs in with email/password.
 */
import {
  getAuth,
  onAuthStateChanged,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  reload,
  type User
} from 'firebase/auth/web-extension';
import type { Auth } from 'firebase/auth';
import type { EmailAuthSdk } from './email-auth';
import { app } from './firebase-app';
import { createEmailAuth, MIN_PASSWORD_LENGTH } from './email-auth';

export * from './firebase-app';
export { MIN_PASSWORD_LENGTH };

export const auth = getAuth(app);
export const supportsGoogleSignIn = false;

export const {
  signUpWithEmail,
  signInWithEmail,
  sendPasswordReset,
  resendVerificationEmail,
  refreshEmailVerification
} = createEmailAuth(auth as unknown as Auth, {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  reload
} as unknown as EmailAuthSdk);

export async function signInWithGoogle(): Promise<never> {
  throw new Error('auth/operation-not-supported-in-extension');
}

export async function logOut() {
  return signOut(auth);
}

export function subscribeAuth(
  callback: (user: User | null) => void,
  onError?: (error: Error) => void
) {
  return onAuthStateChanged(auth, callback, onError);
}
