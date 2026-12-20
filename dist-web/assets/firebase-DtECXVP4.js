import { G as GoogleAuthProvider, g as getFirestore, s as signOut, a as signInWithPopup, b as setPersistence, o as onAuthStateChanged, c as getDocFromServer, Y as Ye, i as initializeAuth, d as browserPopupRedirectResolver, e as indexedDBLocalPersistence, f as browserLocalPersistence, h as browserSessionPersistence, j as inMemoryPersistence, k as getAuth, l as getApps, m as getApp, n as initializeApp } from "./firebase-vendor-L5yH_O0R.js";
import { p, q, r, t, u, v, w, x, y, z, A } from "./firebase-vendor-L5yH_O0R.js";
const projectId = "prompt-e0dc6";
const appId = "1:450956306300:web:afc47ecde087cc576666f9";
const apiKey = "AIzaSyBvFfQd7lS57kIr4oZNn3JHnZ1Shl3Z358";
const authDomain = "prompt-e0dc6.firebaseapp.com";
const firestoreDatabaseId = "ai-studio-promptoptimizer-7b5ca39e-dae5-4d56-857a-49ceb1c3df47";
const storageBucket = "prompt-e0dc6.firebasestorage.app";
const messagingSenderId = "450956306300";
const measurementId = "";
const oAuthClientId = "450956306300-d2rhtarehbikpn0bgae1qt0471u7qa6o.apps.googleusercontent.com";
const recaptchaSiteKey = "";
const firebaseConfig = {
  projectId,
  appId,
  apiKey,
  authDomain,
  firestoreDatabaseId,
  storageBucket,
  messagingSenderId,
  measurementId,
  oAuthClientId,
  recaptchaSiteKey
};
const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
function createResilientAuth() {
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
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const auth = createResilientAuth();
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });
let connectionState = "checking";
const connectionListeners = /* @__PURE__ */ new Set();
function getConnectionState() {
  return connectionState;
}
function onConnectionStateChange(listener) {
  connectionListeners.add(listener);
  listener(connectionState);
  return () => connectionListeners.delete(listener);
}
function setConnectionState(next) {
  connectionState = next;
  for (const listener of connectionListeners) {
    try {
      listener(next);
    } catch (error) {
      console.error("Connection state listener error:", error);
    }
  }
}
async function testConnection() {
  try {
    await getDocFromServer(Ye(db, "test", "connection"));
    setConnectionState("connected");
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
      setConnectionState("offline");
      return false;
    }
    setConnectionState("connected");
    return true;
  }
}
if (typeof window !== "undefined") {
  void testConnection().catch(() => {
    setConnectionState("offline");
  });
}
async function signInWithGoogle() {
  var _a;
  if (typeof window !== "undefined" && ((_a = window.location) == null ? void 0 : _a.protocol) === "chrome-extension:") {
    const extErr = new Error("auth/extension-popup-unsupported");
    extErr.code = "auth/extension-popup-unsupported";
    throw extErr;
  }
  try {
    return await signInWithPopup(auth, googleProvider);
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code || "") : "";
    const msg = error instanceof Error ? error.message : String(error ?? "");
    if (/auth\/web-storage-unsupported|auth\/operation-not-supported-in-this-environment/i.test(`${code} ${msg}`)) {
      await setPersistence(auth, inMemoryPersistence);
      return signInWithPopup(auth, googleProvider);
    }
    throw error;
  }
}
async function logOut() {
  return signOut(auth);
}
function subscribeAuth(callback, onError) {
  return onAuthStateChanged(auth, callback, onError);
}
export {
  auth,
  p as collection,
  db,
  q as deleteDoc,
  Ye as doc,
  firebaseConfig,
  getConnectionState,
  r as getDoc,
  getDocFromServer,
  t as getDocs,
  googleProvider,
  u as limit,
  logOut,
  onConnectionStateChange,
  v as query,
  w as serverTimestamp,
  x as setDoc,
  signInWithGoogle,
  subscribeAuth,
  testConnection,
  y as updateDoc,
  z as where,
  A as writeBatch
};
