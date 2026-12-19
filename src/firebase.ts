import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User
} from 'firebase/auth';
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

// CRITICAL: Always pass firebaseConfig.firestoreDatabaseId explicitly (never default to '(default)')
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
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
 * Startup Firestore connectivity check required by Firebase integration guidelines.
 * Catches 'the client is offline' configuration errors early.
 */
export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    setConnectionState('connected');
    return true;
  } catch (error) {
    const code = (error as { code?: string })?.code ?? '';
    const message = error instanceof Error ? error.message : String(error);
    if (code === 'permission-denied') {
      // Permission denied on /test/connection confirms live reachability to Firestore rules.
      setConnectionState('connected');
      return true;
    }
    if (message.includes('the client is offline') || code === 'unavailable') {
      console.error('Please check your Firebase configuration.');
      setConnectionState('offline');
      return false;
    }
    console.error('Firestore connectivity check failed:', error);
    setConnectionState('offline');
    return false;
  }
}

if (typeof window !== 'undefined') {
  void testConnection().catch(() => {
    setConnectionState('offline');
  });
}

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
