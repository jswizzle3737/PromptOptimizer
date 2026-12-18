/**
 * Firebase client for the web companion (Vite build, dist-web/).
 * Supports Google popup sign-in and email/password sign-in.
 */
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  reload,
  type User
} from 'firebase/auth';
import { app } from './firebase-app';
import { createEmailAuth, MIN_PASSWORD_LENGTH } from './email-auth';

export * from './firebase-app';
export { MIN_PASSWORD_LENGTH };

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const supportsGoogleSignIn = true;

export const {
  signUpWithEmail,
  signInWithEmail,
  sendPasswordReset,
  resendVerificationEmail,
  refreshEmailVerification
} = createEmailAuth(auth, {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  reload
});

export async function signInWithGoogle() {
  return signInWithPopup(auth, googleProvider);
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
