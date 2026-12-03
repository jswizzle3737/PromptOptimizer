// Trusted extension pages must not initialize storage or direct provider
// controls until the worker has established its browser-enforced boundary.
export async function requireProtectedStorageUI() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'STORAGE_STATUS' });
    if (response?.success === true) return true;
  } catch { /* unavailable worker is also a denial */ }
  const warning = document.createElement('p');
  warning.setAttribute('role', 'alert');
  warning.textContent = 'PromptOptimizer is disabled because private storage could not be protected. Restart Chrome or update the browser before using it.';
  // No settings values, credentials or original error details in the notice.
  document.body.replaceChildren(warning);
  return false;
}
