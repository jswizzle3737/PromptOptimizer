/**
 * Email/password Firebase Authentication helpers, shared by the web companion and the
 * Chrome extension. Each entry passes in its own Auth instance and SDK functions so the
 * extension can use `firebase/auth/web-extension` without pulling in the popup/iframe code.
 *
 * Firestore rules require `request.auth.token.email_verified == true`, so new accounts get a
 * verification email and cloud sync stays locked until the address is confirmed.
 */
import type { Auth, User, UserCredential, ActionCodeSettings } from 'firebase/auth';

export interface EmailAuthSdk {
  createUserWithEmailAndPassword(auth: Auth, email: string, password: string): Promise<UserCredential>;
  signInWithEmailAndPassword(auth: Auth, email: string, password: string): Promise<UserCredential>;
  sendPasswordResetEmail(auth: Auth, email: string, settings?: ActionCodeSettings): Promise<void>;
  sendEmailVerification(user: User, settings?: ActionCodeSettings | null): Promise<void>;
  updateProfile(user: User, profile: { displayName?: string | null; photoURL?: string | null }): Promise<void>;
  reload(user: User): Promise<void>;
}

/** Firebase enforces 6 characters; keep the client a little stricter. */
export const MIN_PASSWORD_LENGTH = 8;
const DISPLAY_NAME_MAX = 120;

function normalizeEmail(email: string): string {
  const value = String(email ?? '').trim();
  if (!value) throw new Error('auth/missing-email');
  return value;
}

function checkPassword(password: string): string {
  const value = String(password ?? '');
  if (!value) throw new Error('auth/missing-password');
  if (value.length < MIN_PASSWORD_LENGTH) throw new Error('auth/weak-password');
  return value;
}

export function createEmailAuth(auth: Auth, sdk: EmailAuthSdk) {
  async function signUpWithEmail(email: string, password: string, displayName = ''): Promise<UserCredential> {
    const cred = await sdk.createUserWithEmailAndPassword(auth, normalizeEmail(email), checkPassword(password));
    const name = String(displayName ?? '').trim().slice(0, DISPLAY_NAME_MAX);
    if (name) {
      try {
        await sdk.updateProfile(cred.user, { displayName: name });
      } catch (error) {
        console.warn('Could not save display name:', error);
      }
    }
    await sdk.sendEmailVerification(cred.user);
    return cred;
  }

  async function signInWithEmail(email: string, password: string): Promise<UserCredential> {
    const value = String(password ?? '');
    if (!value) throw new Error('auth/missing-password');
    return sdk.signInWithEmailAndPassword(auth, normalizeEmail(email), value);
  }

  async function sendPasswordReset(email: string): Promise<void> {
    return sdk.sendPasswordResetEmail(auth, normalizeEmail(email));
  }

  async function resendVerificationEmail(): Promise<void> {
    const user = auth.currentUser;
    if (!user) throw new Error('auth/no-current-user');
    if (user.emailVerified) return;
    return sdk.sendEmailVerification(user);
  }

  /**
   * Reload the user after they click the link in the verification email, and force a fresh
   * ID token so Firestore sees `email_verified: true` without signing out and back in.
   */
  async function refreshEmailVerification(): Promise<boolean> {
    const user = auth.currentUser;
    if (!user) return false;
    await sdk.reload(user);
    if (user.emailVerified) await user.getIdToken(true);
    return user.emailVerified;
  }

  return {
    signUpWithEmail,
    signInWithEmail,
    sendPasswordReset,
    resendVerificationEmail,
    refreshEmailVerification
  };
}
