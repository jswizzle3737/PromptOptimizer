/**
 * PromptOptimizer Cloud Sync Engine bound to the Chrome MV3 Firebase bundle (`shared/firebase-client.js`).
 * Web companion imports `shared/firebase-sync-core.js` directly to avoid initializing two Firebase SDK copies.
 */

import * as defaultClient from './firebase-client.js';
import {
  createFirebaseSync as createFirebaseSyncCore,
  OperationType,
  handleFirestoreError,
  formatFirebaseUserError,
  getFirebaseAuthHelp,
  extractPortablePatch
} from './firebase-sync-core.js';

export { OperationType, handleFirestoreError, formatFirebaseUserError, getFirebaseAuthHelp, extractPortablePatch };

export function createFirebaseSync(sdk = defaultClient) {
  return createFirebaseSyncCore(sdk);
}

export const firebaseSync = createFirebaseSyncCore(defaultClient);
