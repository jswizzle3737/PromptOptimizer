/**
 * Shared Firebase app + Firestore wiring for both builds:
 *   - src/firebase.ts            → web companion (Vite)
 *   - src/firebase-extension.ts  → Chrome MV3 bundle (shared/firebase-client.js)
 * Auth lives in each entry, because the extension must use `firebase/auth/web-extension`
 * (no remotely hosted code) while the web companion keeps the full `firebase/auth` build.
 */
import { initializeApp, getApps, getApp } from 'firebase/app';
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

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

// Always pass firebaseConfig.firestoreDatabaseId explicitly so the extension and the web companion use the same database.
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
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
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
      setConnectionState('offline');
      return false;
    }
    // Permission denied on /test/connection confirms live reachability to Firestore rules.
    const code = (error as { code?: string })?.code;
    if (code === 'permission-denied' || (error instanceof Error && /permission[-_ ]denied/i.test(error.message))) {
      setConnectionState('connected');
      return true;
    }
    setConnectionState('offline');
    return false;
  }
}

if (typeof window !== 'undefined') {
  void testConnection().catch(() => {
    setConnectionState('offline');
  });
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
