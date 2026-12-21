import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  initializeAuth,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  inMemoryPersistence,
  browserPopupRedirectResolver,
  setPersistence,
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
  type Auth,
  type User
} from 'firebase/auth';
import { createEmailAuth } from './email-auth';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  writeBatch,
  serverTimestamp
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

function createResilientAuth(): Auth {
  try {
    return initializeAuth(app, {
      persistence: [
        indexedDBLocalPersistence,
        browserLocalPersistence,
        browserSessionPersistence,
        inMemoryPersistence
      ],
      popupRedirectResolver: browserPopupRedirectResolver
    });
  } catch {
    return getAuth(app);
  }
}

// CRITICAL: Always pass firebaseConfig.firestoreDatabaseId explicitly (never default to '(default)')
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = createResilientAuth();
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export { firebaseConfig };

export type ConnectionState = 'checking' | 'connected' | 'offline';

let connectionState: ConnectionState = 'checking';
const connectionListeners = new Set<(state: ConnectionState) => void>();

export function getConnectionState(): ConnectionState {
  return connectionState;
}

export function onConnectionStateChange(listener: (state: ConnectionState) => void): () => void {
  connectionListeners.add(listener);
  listener(connectionState);
  return () => connectionListeners.delete(listener);
}

function setConnectionState(next: ConnectionState) {
  connectionState = next;
  for (const listener of connectionListeners) {
    try {
      listener(next);
    } catch (error) {
      console.error('Connection state listener error:', error);
    }
  }
}

/**
 * On-demand Firestore connectivity check.
 * Catches offline/network/unavailable errors accurately instead of masking them as connected.
 */
export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    setConnectionState('connected');
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      setConnectionState('offline');
      return false;
    }
    // Permission denied on /test/connection confirms live reachability to Firestore rules.
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
    if (code === 'permission-denied' || (error instanceof Error && /permission[-_ ]denied/i.test(error.message))) {
      setConnectionState('connected');
      return true;
    }
    setConnectionState('offline');
    return false;
  }
}

export async function signInWithGoogle() {
  if (typeof window !== 'undefined' && window.location?.protocol === 'chrome-extension:') {
    const extErr = new Error('auth/extension-popup-unsupported') as Error & { code?: string };
    extErr.code = 'auth/extension-popup-unsupported';
    throw extErr;
  }
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';
    const msg = error instanceof Error ? error.message : String(error ?? '');
    if (/auth\/web-storage-unsupported|auth\/operation-not-supported-in-this-environment/i.test(`${code} ${msg}`)) {
      await setPersistence(auth, inMemoryPersistence);
      return signInWithPopup(auth, googleProvider);
    }
    throw error;
  }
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

export const emailAuth = createEmailAuth(auth, {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  reload
});

export const {
  signUpWithEmail,
  signInWithEmail,
  sendPasswordReset,
  resendVerificationEmail,
  refreshEmailVerification
} = emailAuth;

export async function updateUserDisplayName(displayName: string): Promise<string> {
  const user = auth.currentUser;
  if (!user) throw new Error('auth/no-current-user');
  const name = String(displayName ?? '').trim().slice(0, 120);
  await updateProfile(user, { displayName: name });
  if (user.emailVerified) {
    try {
      const userRef = doc(db, 'users', user.uid);
      await updateDoc(userRef, { displayName: name, updatedAt: serverTimestamp() });
    } catch (err) {
      console.warn('Could not update Firestore user profile displayName:', err);
    }
  }
  return name;
}

export {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  writeBatch,
  serverTimestamp
};

