/**
 * PromptOptimizer In-Page Content Script
 *
 * Injects a floating quick-enhance star button and a Shadow DOM optimizer modal
 * into AI chat platforms (ChatGPT, Claude, Gemini, Perplexity, …).
 *
 * Styling comes from the shared design system (shared/theme.css, base.css,
 * components.css) so the in-page surface is visually identical to the popup and
 * the options console.
 */

(() => {
  if (window.__promptcraft_loaded) return;
  if (!document.body) return; // An early injection may be retried when a body exists.
  window.__promptcraft_loaded = true;

  const SHARED = chrome.runtime.getURL('shared/');
  const LOGO_URL = chrome.runtime.getURL('assets/logo.png');

  /* The service worker injects this script on demand (context menu, keyboard
     command) and messages it immediately, before the UI below has finished
     loading. Register the listener synchronously and queue the request. */
  let handleOpen = null;
  let initialization = Promise.resolve(false);
  let openGeneration = 0;
  let handleSiteDisabled = null;
  let siteAvailable = false;
  const origin = location.origin;
  const builtInSite = chrome.runtime.getManifest().content_scripts[0].matches.some(pattern => {
    const site = new URL(pattern);
    return site.protocol === location.protocol && site.hostname === location.hostname &&
      (!site.port || site.port === location.port);
  });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === 'OPTIMIZER_SITE_DISABLED' && message.origin === origin && !builtInSite) {
      openGeneration++;
      handleSiteDisabled?.();
      return;
    }
    if (message?.type !== 'OPEN_OPTIMIZER_MODAL') return;
    const generation = ++openGeneration;
    (async () => {
      let timer;
      try {
        const ready = await Promise.race([
          initialization,
          new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })
        ]);
        if (generation !== openGeneration) {
          sendResponse({ opened: false, superseded: true });
          return;
        }
        if (!ready || !handleOpen) {
          sendResponse({ opened: false });
          return;
        }
        await handleOpen(message.payload || {});
        sendResponse(generation === openGeneration
          ? { opened: isModalOpen }
          : { opened: false, superseded: true });
      } catch {
        sendResponse(generation === openGeneration
          ? { opened: false }
          : { opened: false, superseded: true });
      } finally {
        clearTimeout(timer);
      }
    })();
    return true;
  });

  const FALLBACK_FRAMEWORKS = [
    { id: 'smart-expand', name: 'Smart Expand', icon: '\u2728' },
    { id: 'rtf', name: 'RTF', icon: '\uD83D\uDCD0' },
    { id: 'create', name: 'CREATE', icon: '\uD83C\uDFD7\uFE0F' },
    { id: 'chain-of-thought', name: 'Reasoning', icon: '\uD83E\uDDE0' },
    { id: 'concise', name: 'Concise', icon: '\u26A1' },
    { id: 'expert-brief', name: 'Expert Brief', icon: '\uD83C\uDFAF' }
  ];

  /* Surface-specific layout only — all color comes from tokens. */
  const SURFACE_CSS = `
    .pc-modal[data-mode=simple] :is(.pc-modal__tabs,#pc-advanced-slot,#pc-variant-slot),
    .pc-modal[data-mode=advanced] [data-quick] {display:none}
    .pc-modal[data-mode=simple] .pc-modal__controls {grid-template-columns:minmax(0,1fr) minmax(142px,.75fr)}
    .pc-modal[data-mode=simple] #pc-engine-slot {grid-column:1/-2}
    #pc-review:has(.pc-result-tabs[hidden]) {display:none}
    #pc-review .pc-result-tabs__bar {display:flex;gap:6px}
    #pc-review .pc-result-tabs__item {font:inherit;font-size:12px;border:1px solid var(--border-subtle);border-radius:16px;padding:5px 10px;cursor:pointer}
    #pc-review .pc-result-tabs__item.is-active {color:var(--accent-fg);border-color:var(--accent-border);background:var(--bg-sunken)}
    #pc-choices {color:var(--text-secondary);font-size:var(--text-sm)}
    #pc-choices summary {color:var(--accent-fg);cursor:pointer}
    #pc-choices>div {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding-top:8px}
    #pc-choices label {min-width:0}
    #pc-choices label:nth-child(n+3) {grid-column:1/-1}
    #pc-choices :is(select,textarea) {width:100%;display:block;margin-top:4px}
    #pc-assist-row {flex-wrap:wrap}
    #pc-quick-menu {position:fixed;pointer-events:auto;z-index:2147483647;padding:6px;background:var(--bg-raised);
      box-shadow:var(--shadow-3);border-radius:12px;border:1px solid var(--accent-border);width:min(214px,94vw);
      max-height:min(440px,80vh);overflow:auto;color:var(--text-primary)}
    #pc-quick-menu strong {display:block;padding:8px;color:var(--text-secondary);font-size:12px}
    #pc-quick-menu button {display:block;border:none;padding:6px 10px;text-align:left;font:inherit;width:100%;
      background:none;color:inherit;cursor:pointer;border-radius:6px}
    #pc-quick-menu button:is(:hover,:focus-visible) {background:var(--bg-sunken);color:var(--accent-fg)}
    #pc-quick-menu [data-favorite]::after {content:'★';float:right;color:var(--accent-fg)}

    /* Isolates the widget from host-page typography. Shadow DOM blocks
       page selectors, but inherited properties still cascade from the host. */
    .pc-root {
      font-family: var(--font-sans);
      font-size: var(--text-base);
      line-height: var(--leading-normal);
      color: var(--text-primary);
      letter-spacing: var(--tracking-normal);
      -webkit-font-smoothing: antialiased;
    }
    .pc-root *, .pc-root *::before, .pc-root *::after { box-sizing: border-box; }

    .pc-quick-send-notice {
      position: fixed;
      inset: auto 12px 12px auto;
      width: min(380px, calc(100vw - 24px));
      pointer-events: auto;
    }

    .pc-suggested-replies { position: fixed; display: flex; align-items:center; gap:4px; z-index:2147483646; pointer-events:auto; max-width:calc(100vw - 16px); }
    .pc-suggested-replies[hidden], .pc-sr-items[hidden], .pc-sr-chip[hidden] { display:none !important; }
    .pc-suggested-replies.is-vertical, .pc-suggested-replies.is-vertical .pc-sr-items { flex-direction:column; align-items:stretch; }
    .pc-sr-pair {display:inline-flex;gap:2px;}
    .pc-sr-chip.pc-sr-refresh {padding:0 6px;}
    .pc-sr-items { display:flex; gap:4px; }
    .pc-sr-chip { font:inherit; font-size:var(--text-xs); height:28px; max-width:130px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:0 10px; color:var(--accent-fg); background:var(--bg-raised); border:1px solid var(--accent-border); border-radius:var(--radius-full); box-shadow:0 2px 8px rgba(0,0,0,0.18), 0 0 0 1px rgba(255,255,255,0.05); backdrop-filter:blur(12px); -webkit-backdrop-filter:blur(12px); cursor:pointer; transition:all var(--dur-fast) var(--ease-standard); }
    .pc-sr-chip:hover { background:var(--accent-soft); border-color:var(--accent); transform:translateY(-1px); }
    .pc-sr-chip[data-direction] { height:42px; border-radius:12px; text-align:left; max-width:136px; min-width:104px; font-size:12px; color:var(--text-primary, var(--accent-fg)); }
    .pc-sr-chip[data-direction]::before { content:attr(data-direction); display:block; color:var(--accent-fg); font-weight:650; font-size:11px; line-height:16px; }
    .pc-sr-pair, .pc-sr-items { align-items:center; }
    .pc-sr-chip.pc-sr-refresh { min-width:26px; height:30px; }
    .pc-sr-chip:focus-visible { outline:2px solid var(--border-focus); outline-offset:2px; }
    .pc-sr-chip[aria-pressed="true"] { background:var(--accent-soft); }
    .pc-sr-status { position:absolute; clip-path:inset(50%); width:1px; height:1px; overflow:hidden; }
    .pc-sr-consent[hidden] { display:none !important; }
    .pc-sr-consent { position:fixed; top:50%; left:50%; transform:translate(-50%,-50%); width:min(420px,calc(100vw - 32px)); max-height:calc(100vh - 32px); overflow:auto; padding:18px; pointer-events:auto; z-index:2147483647; background:var(--bg-raised,Canvas); color:var(--text-primary,CanvasText); border:1px solid var(--accent-border,GrayText); border-radius:14px; box-shadow:var(--shadow-3,0 12px 40px #0005); font:inherit; line-height:1.5; }
    .pc-sr-preview { display:grid; gap:8px; }
    .pc-sr-preview .pc-sr-chip[data-direction], .pc-sr-preview .pc-sr-continue {
      width:100%; max-width:none; min-width:0; height:auto; padding:9px 12px;
      white-space:normal; overflow-wrap:anywhere; text-align:left; font-size:14px; line-height:1.5;
    }
    .pc-sr-preview .pc-sr-chip:hover { border-color:var(--accent-fg); background:var(--accent-soft); }
    .pc-sr-preview .pc-sr-chip[data-direction]::before { margin-bottom:3px; font-size:12px; }
    .pc-sr-consent strong { font-size:var(--text-sm,14px); }
    .pc-sr-consent p { margin:10px 0 14px; font-size:var(--text-sm,14px); overflow-wrap:anywhere; }
    .pc-sr-consent-actions { display:flex; justify-content:flex-end; gap:8px; }
    .pc-sr-consent-actions button { min-width:76px; height:34px; }

    .pc-star-btn {
      position: fixed;
      pointer-events: auto;
      display: none;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      padding: 0;
      background: var(--bg-raised);
      color: var(--accent-fg);
      border: 1px solid var(--accent-border);
      border-radius: var(--radius-full);
      box-shadow: 0 3px 12px rgba(0, 0, 0, 0.22), 0 0 0 1px rgba(255, 255, 255, 0.06);
      backdrop-filter: blur(12px);
      -webkit-backdrop-filter: blur(12px);
      cursor: pointer;
      user-select: none;
      z-index: 2147483646;
      transition:
        background-color var(--dur-fast) var(--ease-standard),
        border-color var(--dur-fast) var(--ease-standard),
        color var(--dur-fast) var(--ease-standard),
        transform var(--dur-fast) var(--ease-standard),
        box-shadow var(--dur-fast) var(--ease-standard);
    }
    .pc-star-btn:hover {
      background: var(--accent-soft);
      border-color: var(--accent);
      transform: translateY(-1px) scale(1.05);
      box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow-accent);
    }
    .pc-star-btn:active { transform: translateY(0) scale(0.98); }
    .pc-star-btn:focus-visible {
      outline: 2px solid var(--border-focus);
      outline-offset: 2px;
    }
    .pc-star-btn.is-busy {
      background: var(--accent-soft);
      border-color: var(--accent);
      box-shadow: var(--shadow-accent);
    }
    .pc-star-btn.is-busy .pc-spinner {
      width: 15px;
      height: 15px;
    }
    .pc-star-btn.is-busy svg {
      animation: pc-star-pulse 1.1s var(--ease-standard) infinite;
    }
    .pc-star-btn.is-revert {
      background: var(--success-soft);
      border-color: var(--success);
      color: var(--success-fg);
    }
    .pc-star-btn.is-revert:hover {
      background: var(--success-soft);
      border-color: var(--success);
      color: var(--success-fg);
      box-shadow: var(--shadow-2);
    }
    @keyframes pc-star-pulse {
      0%, 100% { transform: scale(1) rotate(0deg); opacity: 1; }
      50% { transform: scale(0.84) rotate(22deg); opacity: 0.65; }
    }

    .pc-toast { z-index: 2147483647; }
    .pc-toast.has-action { pointer-events: auto; }
    .pc-toast__action {
      margin-left: var(--space-1);
      padding: 2px var(--space-2);
      border-radius: var(--radius-full);
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      color: var(--accent-fg);
      font-size: var(--text-xs);
      font-weight: var(--weight-semibold);
      cursor: pointer;
      transition: background-color var(--dur-fast) var(--ease-standard);
    }
    .pc-toast__action:hover { background: var(--accent-soft-hover); }

    .pc-backdrop {
      position: fixed;
      inset: 0;
      pointer-events: auto;
      display: none;
      align-items: center;
      justify-content: center;
      padding: var(--space-6);
      z-index: 2147483647;
      background: var(--bg-overlay);
    }
    .pc-backdrop.is-open { display: flex; }

    .pc-modal {
      display: flex;
      flex-direction: column;
      width: 640px;
      max-width: 100%;
      /* A definite height, so the output box can fill down to the footer instead
         of stopping at whatever height its text happens to need. */
      height: min(720px, calc(100vh - var(--space-10)));
      background: var(--bg-surface);
      border: 1px solid var(--border-default);
      border-radius: var(--radius-xl);
      box-shadow: var(--shadow-3);
      overflow: hidden;
      animation: pc-modal-in var(--dur-base) var(--ease-decelerate);
    }

    .pc-modal__header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-4);
      flex-shrink: 0;
      height: 52px;
      padding: 0 var(--space-4) 0 var(--space-5);
      border-bottom: 1px solid var(--border-subtle);
    }

    .pc-modal__brand { display: flex; align-items: center; gap: var(--space-3); }

    .pc-modal__logo {
      display: block;
      height: 26px;
      width: auto;
      filter: var(--logo-filter);
    }

    .pc-modal__title-row {
      display: flex;
      align-items: center;
      gap: var(--space-2);
    }

    .pc-modal__title {
      font-size: var(--text-md);
      font-weight: var(--weight-semibold);
      letter-spacing: var(--tracking-tight);
      color: var(--text-primary);
    }

    .pc-modal__subtitle {
      display: block;
      font-size: var(--text-xs);
      color: var(--text-tertiary);
      font-weight: var(--weight-normal);
    }

    .pc-modal__actions { display: flex; align-items: center; gap: var(--space-2); }
    .pc-modal__theme .pc-select__trigger { height: 28px; font-size: var(--text-xs); }
    .pc-modal__theme .pc-swatch { width: 14px; height: 14px; }

    .pc-modal__tabs {
      flex-shrink: 0;
      padding: var(--space-3) var(--space-5);
      background: var(--bg-canvas);
      border-bottom: 1px solid var(--border-subtle);
    }
    .pc-modal__tabs .pc-segmented { width: 100%; }

    .pc-modal__body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: var(--space-4);
      padding: var(--space-5);
    }

    .pc-modal__controls { display: flex; align-items: stretch; gap: var(--space-2); }
    .pc-modal__controls .pc-select { flex: 1; min-width: 0; }
    .pc-modal__controls .pc-btn { flex-shrink: 0; }

    /* Callout inner stack — components.css owns the frame itself. */
    .pc-callout__body {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--space-1);
      min-width: 0;
    }
    .pc-callout__text {
      font-size: var(--text-xs);
      color: var(--text-secondary);
      line-height: var(--leading-normal);
      overflow-wrap: anywhere;
    }

    /* The output box shows the whole result and runs down the modal; the body
       scrolls to reach the end of it. It used to stop at a fixed 240px. */
    .pc-modal__output { flex: 1 1 auto; }

    /* Holds the save sheet only; as contents it adds no gap while the sheet is closed. */
    #pc-save-slot { display: contents; }

    .pc-modal__outbox {
      flex: 1 0 auto;
      min-height: 140px;
      background: var(--bg-sunken);
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-md);
      padding: var(--space-3);
    }

    .pc-modal__outtext {
      font-size: var(--text-sm);
      line-height: var(--leading-relaxed);
      color: var(--text-primary);
      white-space: pre-wrap;
      word-break: break-word;
    }

    .pc-modal__footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--space-3);
      flex-shrink: 0;
      padding: var(--space-3) var(--space-5);
      border-top: 1px solid var(--border-subtle);
      background: var(--bg-canvas);
    }

    .pc-modal__status {
      display: flex; align-items: center; gap: var(--space-2);
      font-size: var(--text-xs); color: var(--text-secondary);
      min-width: 0;
    }

    .pc-modal__footer-actions { display: flex; align-items: center; gap: var(--space-2); }

    .pc-meter {
      font-family: var(--font-mono);
      font-size: var(--text-xs);
      color: var(--text-tertiary);
      font-variant-numeric: tabular-nums;
    }

    .pc-native-select {
      height: 34px;
      padding: 0 var(--space-3);
      background: var(--bg-sunken);
      border: 1px solid var(--border-default);
      border-radius: var(--radius-sm);
      color: var(--text-primary);
      font-size: var(--text-sm);
      appearance: none;
      -webkit-appearance: none;
      cursor: pointer;
    }

    .pc-backdrop { padding:12px; backdrop-filter:blur(3px); }
    .pc-modal { width:700px; height:min(784px,calc(100dvh - 32px)); }
    .pc-modal__header { height:60px; padding:0 20px; gap:8px; background:linear-gradient(100deg,var(--accent-soft),transparent 65%); }
    .pc-modal__brand,.pc-modal__title-row { min-width:0; }
    .pc-modal__title { font-size:16px; letter-spacing:-.025em; }
    .pc-modal__logo { width:40px; height:auto; }
    .pc-modal__subtitle { color:var(--text-secondary); font-size:12px; }
    .pc-modal__actions { gap:6px; }
    .pc-modal__actions .pc-icon-btn { min-height:34px; min-width:34px; }
    .pc-modal__tabs { padding:12px 20px 10px; }
    #pc-tabs { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:5px; border:0; padding:0; max-height:124px; overflow:auto; background:transparent; }
    #pc-tabs .pc-segmented__item { justify-content:flex-start; min-width:0; min-height:33px; border:1px solid transparent; padding-inline:10px; font-size:13px; color:var(--text-secondary); }
    #pc-tabs .pc-segmented__item span:last-child { overflow:hidden; text-overflow:ellipsis; }
    #pc-tabs .pc-segmented__item[aria-selected=true] { background:var(--accent-soft); color:var(--accent-fg); border-color:var(--accent-border); font-weight:650; }
    #pc-tabs .pc-segmented__item:focus-visible { outline-offset:-3px; }
    #pc-framework-note { font-size:12px; color:var(--text-secondary); line-height:1.45; padding:8px 2px 0; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; overflow-wrap:anywhere; }
    .pc-modal__body { gap:12px; padding:16px 20px; scroll-padding:12px; }
    .pc-modal__body > * { flex-shrink:0; min-width:0; }
    .pc-modal__body > :is(#pc-library-slot,#pc-actions-slot,#pc-advanced-slot,#pc-secret-slot,#pc-clarify-slot):empty,
    #pc-secret-slot:not(:has(> :not([hidden]))),#pc-clarify-slot:not(:has(> :not([hidden]))),#pc-library-slot:not(:has(> :not([hidden]))) { display:none; }
    #pc-raw-input,#pc-answer-preview,.pc-modal__outtext { font-size:14px; line-height:1.55; }
    #pc-raw-input { min-height:86px; max-height:35vh; padding:12px; }
    .pc-draft-recovery { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:8px; padding:8px 10px; border:1px solid var(--border); border-radius:var(--radius-md, 8px); background:var(--bg-subtle, transparent); font-size:12px; color:var(--text-secondary); }
    .pc-draft-recovery[hidden] { display:none; }
    .pc-draft-recovery__label { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .pc-draft-recovery__actions { display:flex; align-items:center; gap:6px; flex-shrink:0; }
    #pc-answer-slot label { display:flex; gap:8px; align-items:center; cursor:pointer; font-size:13px; color:var(--text-secondary); }
    #pc-answer-slot input { width:16px; height:16px; accent-color:var(--accent); margin:0; }
    #pc-answer-preview { margin-top:8px; }
    .pc-modal__controls { display:grid; grid-template-columns:minmax(0,1fr) minmax(96px,.5fr) minmax(146px,.65fr); gap:8px; }
    .pc-modal__controls > *,.pc-modal__controls .pc-select { min-width:0; width:100%; }
    .pc-modal__controls .pc-select__trigger,#pc-optimize-btn { min-height:38px; }
    .pc-modal__output { flex-shrink:0; }
    .pc-modal__output > .pc-field__row { flex-wrap:wrap; gap:6px; }
    #pc-quality-chip,#pc-engine-badge { white-space:normal; max-width:100%; height:auto; overflow-wrap:anywhere; line-height:1.4; }
    .pc-modal__outbox { padding:14px; min-height:112px; }
    .pc-modal__outbox .pc-empty { padding:10px; }
    .pc-modal__footer { padding:12px 20px; }
    .pc-modal__status { font-size:12px; }
    #pc-footer-status { overflow-wrap:anywhere; max-height:52px; overflow-y:auto; }
    .pc-modal__footer-actions .pc-btn { min-height:34px; }
    @media(max-width:620px) {
      .pc-modal__header,.pc-modal__tabs,.pc-modal__body,.pc-modal__footer { padding-inline:14px; }
      .pc-modal__tabs { padding-block:8px; }
      .pc-modal__logo,.pc-modal__subtitle { display:none; }
      .pc-modal__title-row { align-items:flex-start; flex-direction:column; gap:2px; }
      .pc-modal__title { font-size:14px; }
      #pc-target-badge { font-size:10px; }
      #pc-tabs { grid-template-columns:repeat(3,minmax(0,1fr)); }
      #pc-tabs .pc-segmented__item { font-size:12px; padding-inline:5px; gap:4px; }
      .pc-modal__footer { flex-wrap:wrap; gap:8px; }
      .pc-modal__footer-actions { width:100%; }
      .pc-modal__footer-actions .pc-btn { flex:1; padding-inline:6px; }
      .pc-modal__controls { grid-template-columns:minmax(0,1fr) minmax(92px,.6fr); }
      #pc-optimize-btn { grid-column:1/-1; }
      #pc-assist-row { flex-wrap:wrap; gap:6px; }
    }
    @media(max-height:615px),(max-width:365px) {
      #pc-tabs { display:flex; flex-wrap:nowrap; overflow-x:auto; }
      #pc-tabs .pc-segmented__item { flex:0 0 auto; }
      #pc-framework-note { -webkit-line-clamp:1; }
      .pc-modal__header { height:48px; }
      #pc-target-badge { display:none; }
    }
    @media(max-height:615px) {
      .pc-modal__body { padding-block:10px; gap:8px; }
      #pc-raw-input { min-height:66px; height:72px; padding:8px 10px; }
      #pc-framework-note { display:none; }
    }
    @media (prefers-reduced-motion: reduce) {
      .pc-modal { animation: none; }
      .pc-star-btn { transition:none; }
      .pc-star-btn:is(:hover,:active) { transform:none; }
      .pc-star-btn.is-busy svg,
      .pc-star-btn.is-busy .pc-spinner { animation: none; }
    }
  `;

  /* ------------------------------------------------------------------ */
  /* Bootstrap                                                           */
  /* ------------------------------------------------------------------ */

  const host = document.createElement('div');
  host.id = 'promptcraft-root-host';
  const shadow = host.attachShadow({ mode: 'open' });

  let currentTargetElement = null;
  let isModalOpen = false;
  let modalGeneration = 0;

  async function loadSharedCss() {
    const names = ['theme.css', 'base.css', 'components.css'];
    const parts = await Promise.all(
      names.map(n => fetch(SHARED + n).then(r => {
        if (!r.ok) throw new Error(`${n}: HTTP ${r.status}`);
        return r.text();
      }))
    );
    return parts.join('\n');
  }

  async function loadModules() {
    try {
      const [icons, select, themePicker, engines, saveSheet, library, runClient, assist, clarify, scorer, targetProfiles, pcoControls, preferences, estimate, draftRecovery] = await Promise.all([
        import(SHARED + 'icons.js'),
        import(SHARED + 'select.js'),
        import(SHARED + 'theme-picker.js'),
        import(SHARED + 'engines.js'),
        import(SHARED + 'save-sheet.js'),
        import(SHARED + 'library.js'),
        import(SHARED + 'run-client.js'),
        import(SHARED + 'assist.js'),
        import(SHARED + 'clarify.js'),
        import(SHARED + 'scorer.js'),
        import(SHARED + 'target-profiles.js'),
        import(SHARED + 'pco-controls.js'),
        import(SHARED + 'preferences.js'), import(SHARED + 'estimate.js'),
        import(SHARED + 'draft-recovery.js')
      ]);
      return { icons, select, themePicker, engines, saveSheet, library, runClient, assist, clarify, scorer, targetProfiles, pcoControls, preferences, estimate, draftRecovery };
    } catch (err) {
      console.warn('[PromptOptimizer] enhanced controls unavailable, falling back:', err);
      return null;
    }
  }

  initialization = init().then(() => true, () => {
    // Keep partially wired scripts from registering duplicate handlers. A page
    // reload starts clean; an explicit open request can use the toolbar popup.
    handleOpen = null;
    siteAvailable = false;
    isModalOpen = false;
    host.remove();
    console.warn('[PromptOptimizer] In-page startup failed. Reload the page or use the toolbar popup.');
    return false;
  });

  async function init() {
    let css = '';
    try {
      css = await loadSharedCss();
    } catch (err) {
      console.warn('[PromptOptimizer] could not load shared stylesheet:', err);
    }

    const styleEl = document.createElement('style');
    styleEl.textContent = css + '\n' + SURFACE_CSS;
    shadow.appendChild(styleEl);

    const root = document.createElement('div');
    root.className = 'pc-root';
    root.setAttribute('data-theme', 'dark');
    root.innerHTML = TEMPLATE;
    shadow.appendChild(root);

    const ds = await loadModules();
    // Old versions wrote these drafts into host-owned storage. Remove our legacy
    // keys without reading or migrating their potentially host-modified contents.
    try {
      const prefix = ds?.draftRecovery?.LEGACY_DRAFT_KEY_PREFIX;
      if (prefix) {
        const legacy = window.sessionStorage;
        const scopedPrefix = prefix + location.origin + '/';
        for (let i = legacy.length - 1; i >= 0; i--) {
          const key = legacy.key(i);
          if (key?.startsWith(scopedPrefix)) legacy.removeItem(key);
        }
      }
    } catch { /* host Web Storage may be unavailable */ }
    let suggestedReplies = null;
    const isReplyHost = [
      'chatgpt.com',
      'chat.openai.com',
      'gemini.google.com',
      'aistudio.google.com',
      'claude.ai',
      'perplexity.ai',
      'www.perplexity.ai',
      'chat.deepseek.com',
      'chat.mistral.ai',
      'grok.com',
      'copilot.microsoft.com',
      'poe.com'
    ].includes(location.hostname);
    if (builtInSite && window.top === window && isReplyHost) {
      try {
        const [suggestedRepliesCore, ui] = await Promise.all([
          import(SHARED + 'suggested-replies.js'),
          import(SHARED + 'suggested-replies-ui.js')
        ]);
        if (ds) ds.suggestedRepliesCore = suggestedRepliesCore;
        suggestedReplies = ui;
      } catch { /* optional feature fails closed */ }
    }
    await wire({ root, ds, suggestedReplies });
  }

  /* SPAs sometimes replace the whole body; put the host back if that happens. */
  function ensureHost() {
    if ((siteAvailable || isModalOpen) && !host.isConnected && document.body) document.body.appendChild(host);
  }

  const TEMPLATE = `
    <button type="button" class="pc-star-btn" id="pc-star-btn" data-state="idle"
            aria-label="Open PromptOptimizer" title="Open PromptOptimizer">
      <span data-icon="star" data-icon-size="15"></span>
    </button>

    <div id="pc-quick-menu" role="menu" aria-label="Rewrite actions" hidden></div>
    <div class="pc-backdrop" id="pc-backdrop">
      <div class="pc-modal" role="dialog" aria-modal="true" aria-labelledby="pc-modal-title">
        <header class="pc-modal__header">
          <div class="pc-modal__brand">
            <img class="pc-modal__logo" src="${LOGO_URL}" alt="">
            <div>
              <div class="pc-modal__title-row">
                <div class="pc-modal__title" id="pc-modal-title">PromptOptimizer</div>
                <span class="pc-badge pc-badge--accent pc-badge--mono" id="pc-target-badge" hidden></span>
              </div>
              <span class="pc-modal__subtitle">Prompt editor</span>
            </div>
          </div>
          <div class="pc-modal__actions">
            <button type="button" id="pc-layout" class="pc-linkbtn">Advanced</button>
            <button type="button" class="pc-icon-btn" id="pc-library-btn" aria-pressed="false"
                    title="Saved prompts" aria-label="Saved prompts">
              <span data-icon="bookmark"></span>
            </button>
            <div class="pc-modal__theme" id="pc-theme-slot"></div>
            <button type="button" class="pc-icon-btn" id="pc-close-btn" aria-label="Close">
              <span data-icon="close"></span>
            </button>
          </div>
        </header>

        <div class="pc-modal__tabs">
          <div class="pc-segmented" id="pc-tabs" role="tablist" aria-label="Optimizer framework"></div>
          <div id="pc-framework-note" aria-live="polite"></div>
        </div>

        <div class="pc-modal__body">
          <div id="pc-library-slot"></div>
          <div class="pc-field">
            <div class="pc-field__row">
              <label class="pc-label" for="pc-raw-input">Your draft</label>
              <span class="pc-meter" id="pc-char-count">0</span>
            </div>
            <textarea id="pc-raw-input" class="pc-textarea" rows="4"
              placeholder="Describe the task and what a good answer should include…"></textarea>
            <div id="pc-draft-recovery" class="pc-draft-recovery" role="status" aria-live="polite" hidden>
              <span id="pc-draft-recovery-label" class="pc-draft-recovery__label"></span>
              <div class="pc-draft-recovery__actions">
                <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" id="pc-draft-restore-btn">Restore</button>
                <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" id="pc-draft-dismiss-btn">Dismiss</button>
              </div>
            </div>
          </div>

          <div class="pc-assist-row" id="pc-assist-row">
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-quick="shorten">Shorten</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-quick="expand">Add detail</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" data-quick="grammar">Fix grammar</button>
            <label class="pc-switch pc-context-toggle" title="Adds this page's title, address and selected text to the request, so the rewrite can be specific to it">
              <input type="checkbox" id="pc-context-toggle">
              <span class="pc-switch__track"><span class="pc-switch__thumb"></span></span>
              <span class="pc-switch__label">Use page context</span>
            </label>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" id="pc-memory" title="Review this draft privately with project memory">Memory</button>
            <button type="button" class="pc-btn pc-btn--ghost pc-btn--sm" id="pc-ask-btn"
                    title="Answer up to three questions before the rewrite">
              <span data-icon="brain" data-icon-size="13"></span><span>Ask me first</span>
            </button>
          </div>
          <div id="pc-answer-slot" hidden>
            <label><input type="checkbox" id="pc-answer-toggle"> Include the last answer excerpt once</label>
            <button type="button" class="pc-linkbtn" id="pc-memory-chat">Review visible chat in Memory</button>
            <textarea id="pc-answer-preview" class="pc-textarea" rows="3" readonly hidden aria-label="Last answer excerpt to share"></textarea>
          </div>
          <div id="pc-secret-slot"></div>
          <div id="pc-clarify-slot"></div>

          <details id="pc-choices"><summary id="pc-summary">Profile, language & workflows</summary>
            <div>
              <label>Profile<select class="pc-input" id="pc-profile"></select></label>
              <label>Action<select class="pc-input" id="pc-task"></select></label>
              <label hidden>Workflow<select class="pc-input" id="pc-workflow"></select><small id="pc-steps"></small></label>
              <label hidden>Translate to<select class="pc-input" id="pc-language"></select></label>
              <label hidden>Instructions<textarea class="pc-textarea" rows="2" maxlength="1000" id="pc-instruction"></textarea></label>
            </div>
          </details>
          <div id="pc-advanced-slot"></div>
          <div id="pc-estimate"></div>
          <div class="pc-modal__controls">
            <div id="pc-engine-slot"></div>
            <div id="pc-variant-slot"></div>
            <button type="button" id="pc-optimize-btn" class="pc-btn pc-btn--primary pc-btn--md"
                    title="Optimize prompt (Ctrl+Enter)">
              <span data-icon="wand" data-icon-size="14"></span>
              <span>Optimize</span>
            </button>
          </div>

          <div class="pc-field pc-modal__output">
            <div class="pc-field__row">
              <span class="pc-label">Optimized prompt</span>
              <span class="pc-badge pc-badge--mono" id="pc-quality-chip" hidden></span>
              <span class="pc-badge pc-badge--accent pc-badge--mono" id="pc-engine-badge" hidden></span>
            </div>
            <div class="pc-callout pc-callout--warning" id="pc-degraded" hidden role="status">
              <span class="pc-callout__icon" data-icon="alert" data-icon-size="15"></span>
              <div class="pc-callout__body">
                <span class="pc-callout__title" id="pc-degraded-title">Offline template used</span>
                <span class="pc-callout__text" id="pc-degraded-reason"></span>
                <button type="button" class="pc-btn pc-btn--secondary pc-btn--sm" id="pc-degraded-settings-btn">
                  <span data-icon="settings" data-icon-size="13"></span><span>Open settings</span>
                </button>
              </div>
            </div>
            <div id="pc-review"></div>
            <div class="pc-modal__outbox">
              <div class="pc-empty" id="pc-placeholder">
                <span class="pc-empty__icon" data-icon="wand" data-icon-size="16"></span>
                <span class="pc-empty__title">Your rewrite will appear here</span>
                <span class="pc-empty__desc">Press Ctrl + Enter to optimize. Review before inserting.</span>
              </div>
              <div class="pc-loading-state" id="pc-loading-state" hidden role="status" aria-live="polite">
                <span class="pc-spinner"></span>
                <span id="pc-loading-label">Preparing optimization…</span>
              </div>
              <pre class="pc-modal__outtext" id="pc-result-text" hidden></pre>
            </div>
            <div class="pc-variants" id="pc-variant-chips" hidden></div>
            <div id="pc-actions-slot"></div>
            <div class="pc-chips" id="pc-tech-chips" hidden></div>
          </div>

          <div id="pc-save-slot"></div>
        </div>

        <footer class="pc-modal__footer">
          <span class="pc-modal__status">
            <span class="pc-status-dot pc-status-dot--success" id="pc-status-dot"></span>
            <span id="pc-footer-status">Ready</span>
          </span>
          <div class="pc-modal__footer-actions">
            <button type="button" id="pc-save-btn" class="pc-btn pc-btn--secondary pc-btn--sm">
              <span data-icon="bookmark" data-icon-size="13"></span><span>Save</span>
            </button>
            <button type="button" id="pc-copy-btn" class="pc-btn pc-btn--secondary pc-btn--sm">
              <span data-icon="copy" data-icon-size="13"></span><span>Copy</span>
            </button>
            <button type="button" id="pc-insert-btn" class="pc-btn pc-btn--primary pc-btn--sm">
              <span data-icon="insert" data-icon-size="13"></span><span>Insert</span>
            </button>
          </div>
        </footer>
      </div>
    </div>

    <div class="pc-toast" id="pc-toast" role="status" aria-live="polite"></div>
  `;

  /* ------------------------------------------------------------------ */
  /* Wiring                                                             */
  /* ------------------------------------------------------------------ */

  function wire({ root, ds, suggestedReplies }) {
    const $ = sel => root.querySelector(sel);

    const starBtn = $('#pc-star-btn');
    const backdrop = $('#pc-backdrop');
    const modal = $('.pc-modal');
    const targetBadge = $('#pc-target-badge');
    const closeBtn = $('#pc-close-btn');
    const tabsContainer = $('#pc-tabs');
    const themeSlot = $('#pc-theme-slot');
    const engineSlot = $('#pc-engine-slot');
    const rawInput = $('#pc-raw-input');
    const charCount = $('#pc-char-count');
    const draftRecoveryBar = $('#pc-draft-recovery');
    const draftRecoveryLabel = $('#pc-draft-recovery-label');
    const draftRestoreBtn = $('#pc-draft-restore-btn');
    const draftDismissBtn = $('#pc-draft-dismiss-btn');
    const optimizeBtn = $('#pc-optimize-btn');
    const resultText = $('#pc-result-text');
    const placeholder = $('#pc-placeholder');
    const loadingState = $('#pc-loading-state');
    const loadingLabel = $('#pc-loading-label');
    const engineBadge = $('#pc-engine-badge');
    const degradedNotice = $('#pc-degraded');
    const degradedTitle = $('#pc-degraded-title');
    const degradedReason = $('#pc-degraded-reason');
    const degradedSettingsBtn = $('#pc-degraded-settings-btn');
    const techChips = $('#pc-tech-chips');
    const qualityChip = $('#pc-quality-chip');
    const variantChips = $('#pc-variant-chips');
    const variantSlot = $('#pc-variant-slot');
    const footerStatus = $('#pc-footer-status');
    const statusDot = $('#pc-status-dot');
    const copyBtn = $('#pc-copy-btn');
    const insertBtn = $('#pc-insert-btn');
    const toastEl = $('#pc-toast');
    const saveBtn = $('#pc-save-btn');
    const saveSlot = $('#pc-save-slot');
    const libraryBtn = $('#pc-library-btn');
    const librarySlot = $('#pc-library-slot');
    const assistRow = $('#pc-assist-row');
    const contextToggle = $('#pc-context-toggle');
    const adapter = suggestedReplies?.createReplyAdapter(location.hostname);
    let transfer;
    function visibleChat() {
      const previous=backdrop.style.visibility;
      try {
        backdrop.style.visibility='hidden';
        if (!adapter || adapter.streaming()) return null;
        return suggestedReplies.visibleReplySnapshot(adapter);
      } catch { return null; }
      finally {backdrop.style.visibility=previous;}
    }
    async function openWorkspace(event,withChat) {
      if (!event.isTrusted || busy || !siteAvailable || !isModalOpen) return;
      const snap=withChat ? visibleChat() : null;
      if (withChat && !snap) return toast('Scroll to a completed answer and try again.','neutral');
      const target=adapter?.composer();
      const ticket=target ? crypto.randomUUID() : null;
      transfer={ticket,target,initial:target && getElementValue(target),route:location.href,snap,expires:Date.now()+1800000};
      const input={ticket,draft:rawInput.value,turns:snap?.context,
        text:withChat ? snap.context.map(t=>t.role+' · '+t.text).join('\n\n') : latest || rawInput.value,
        type:withChat?'Conversation':'Prompt'};
      try {
        const result=await chrome.runtime.sendMessage({type:'OPEN_MEMORY',input});
        if (!result?.success) throw Error();
      } catch {toast('Open Memory from the toolbar.','danger');}
    }
    $('#pc-memory').onclick=e=>openWorkspace(e,false);
    $('#pc-memory-chat').onclick=e=>openWorkspace(e,true);
    chrome.runtime.onMessage.addListener((m,sender,respond)=>{
      if (sender.id!==chrome.runtime.id || !['CHECK_CHAT','INSERT_MEMORY'].includes(m?.type)) return;
      const t=transfer;
      if (!t?.ticket || t.ticket!==m.ticket || !siteAvailable || busy || Date.now()>t.expires ||
          t.route!==location.href || t.target!==adapter?.composer() || !t.target.isConnected ||
          getElementValue(t.target)!==t.initial || (t.snap && !suggestedReplies.sameReplySnapshot(t.snap,visibleChat()))) {
        respond(false); return;
      }
      if (m.type==='CHECK_CHAT') {respond(true); return;}
      if (sender.url?.split('#')[0]!==chrome.runtime.getURL('options/memory.html') ||
          !document.hasFocus() || typeof m.text!=='string' || !m.text.trim() || (m.reply && t.initial.trim())) {respond(false);return;}
      transfer=null;
      if (isModalOpen) closeModal();
      const ok=getElementValue(t.target)===t.initial && insertTextIntoElement(t.target,m.text,{onlyIfEmpty:!!m.reply});
      if (ok) offerInsertionUndo(t.target,t.initial);
      respond(!!ok);
    });
    const answerToggle = $('#pc-answer-toggle');
    const answerPreview = $('#pc-answer-preview');
    $('#pc-answer-slot').hidden = !adapter;
    let attachedAnswer = null;
    function resetAnswer() {
      answerToggle.checked = false;
      answerPreview.hidden = true;
      answerPreview.value = '';
      attachedAnswer = null;
    }
    function readAnswer() {
      // Omit our own overlay from the synchronous visibility / hit test.
      const previous = backdrop.style.visibility;
      try {
        backdrop.style.visibility = 'hidden';
        return suggestedReplies?.visibleAnswer(adapter);
      } catch { return null; }
      finally { backdrop.style.visibility = previous; }
    }
    function answerCurrent() {
      return attachedAnswer && location.href === attachedAnswer.route &&
        suggestedReplies.sameReplySnapshot(attachedAnswer, readAnswer());
    }
    answerToggle.onchange = e => {
      if (!e.isTrusted || busy || !answerToggle.checked) return resetAnswer();
      attachedAnswer = readAnswer();
      if (!attachedAnswer) {
        resetAnswer();
        toast('Show a completed answer without credentials, then try again.', 'neutral');
        return;
      }
      answerPreview.value = attachedAnswer.signature;
      answerPreview.hidden = false;
    };
    const askBtn = $('#pc-ask-btn');
    const secretSlot = $('#pc-secret-slot');
    const clarifySlot = $('#pc-clarify-slot');
    const actionsSlot = $('#pc-actions-slot');

    /* Kept in sync with shared/select.js `escapeHtml`. This copy exists so the
       in-page surface still escapes correctly when the shared modules fail to
       load; everywhere the shared module is available, prefer that one. */
    const escapeHtml = s => String(s ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    const QUICK_MAX_CHARS = 8000;
    const QUICK_REPAIR_MAX_CHARS = 2000;
    const hasStructuredPromptTokens = s =>
      /(?:^|[\s(])@file:\S+/i.test(s) ||
      /(?:^|[\s(])@[A-Za-z][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_.-]+)*(?=$|[\s.,;:!?)\]])/.test(s) ||
      /(?:^|[\s(])\/[A-Za-z][A-Za-z0-9_:-]{0,31}(?=$|[\s.,;:!?)\]])/.test(s);

    let activeFramework = 'smart-expand';
    let latest = '';
    function setLatest(text) {
      latest = text;
      syncOutputButtons();
    }
    function syncOutputButtons() {
      copyBtn.disabled = saveBtn.disabled = busy || !latest?.trim();
      insertBtn.disabled = copyBtn.disabled || !editSession;
    }
    let busy = false;
    let quickRun = null;
    let quickRunSeq = 0;
    let isQuickWriting = false;
    let quickRepairCached = true;
    let quickEngineCached = null;
    const quickState = {
      mode: 'idle', // 'idle' | 'repairing' | 'enhancing' | 'repaired' | 'enhanced'
      target: null,
      originalBackup: null,
      lastWritten: null,
      hasAppliedStep1: false,
      routeKey: location.href
    };
    const isQuickBusy = () => quickState.mode === 'repairing' || quickState.mode === 'enhancing';
    /* What the result on screen came from, so a saved prompt records it. */
    let lastOriginal = '';
    let lastEngine = '';
    let lastFramework = '';
    /* The full result on screen (null for a saved prompt), and the run in flight. */
    let lastData = null;
    let currentRun = null;
    let clarifyRun = null;

    /* Off until settings have loaded, so a disabled widget never flashes. */
    let widgetEnabled = false;
    let returnFocusTo = null;
    let lastContextTarget = null;
    let editSession = null;
    let menuSession = null;

    const ENGINE_LABELS = ds?.engines?.ENGINE_LABELS || {};
    const DEFAULT_ENGINE = ds?.engines?.DEFAULT_ENGINE || 'freellmapi';

    const FALLBACK_PROFILES = [
      { id: 'claude', name: 'Claude', hosts: ['claude.ai'] },
      { id: 'openai', name: 'ChatGPT', hosts: ['chatgpt.com', 'chat.openai.com'] },
      { id: 'gemini', name: 'Gemini', hosts: ['gemini.google.com', 'aistudio.google.com'] },
      { id: 'perplexity', name: 'Perplexity', hosts: ['perplexity.ai'] },
      { id: 'deepseek', name: 'DeepSeek', hosts: ['chat.deepseek.com'] },
      { id: 'grok', name: 'Grok', hosts: ['grok.com'] },
      { id: 'copilot', name: 'Copilot', hosts: ['copilot.microsoft.com'] },
      { id: 'mistral', name: 'Mistral', hosts: ['chat.mistral.ai'] }
    ];

    let preferredTarget = '';
    function resolveSiteProfile() {
      const explicit = ds?.targetProfiles?.TARGET_PROFILES?.find(p => p.id === preferredTarget);
      if (explicit) return explicit;
      if (ds?.targetProfiles?.getTargetProfile) {
        return ds.targetProfiles.getTargetProfile(location.hostname);
      }
      const cleanHost = String(location.hostname || '').trim().toLowerCase().replace(/^www\./, '');
      return FALLBACK_PROFILES.find(p => p.hosts.some(h => cleanHost === h || cleanHost.endsWith('.' + h))) || null;
    }

    function refreshPlatformIdentity() {
      const profile = resolveSiteProfile();
      if (profile) {
        targetBadge.textContent = `For ${profile.name}`;
        targetBadge.title = preferredTarget ? 'Explicit target: ' + profile.name : `Recognized ${profile.name} (${location.hostname}) — enhancements are tailored for this AI`;
        targetBadge.hidden = false;
      } else {
        targetBadge.hidden = true;
        targetBadge.textContent = '';
        targetBadge.title = '';
      }
      if (!isQuickBusy() && quickState.mode === 'idle') {
        const label = 'Open PromptOptimizer · Shift-click to improve · Alt-click to fix typos';
        starBtn.title = label + ' · Right-click or press ↓ for actions';
        starBtn.setAttribute('aria-label', starBtn.title);
      }
      return profile;
    }

    /* Fields the floating star button and modal may attach to or read from.
       Anything that can hold a credential is excluded: the modal copies a
       field's value into a box that can be sent to a cloud engine. */
    const SENSITIVE_HINT = /(^|[^a-z])(pass(word|wd)?|otp|cvv|cvc|ccnum|ssn)([^a-z]|$)/i;
    const SENSITIVE_AUTOCOMPLETE = /(^|\s)(cc-[a-z-]+|current-password|new-password|one-time-code)(\s|$)/i;
    const FIELD_SELECTOR = 'textarea, input, [contenteditable]:not([contenteditable="false"])';

    function getDeepActiveElement() {
      let active = document.activeElement;
      while (active && active !== host && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      return active;
    }

    function getDeepEventTarget(e) {
      const path = typeof e?.composedPath === 'function' ? e.composedPath() : null;
      return (path && path.length > 0 ? path[0] : null) || e?.target || null;
    }

    function isEligibleField(el) {
      if (!el || el.nodeType !== 1 || el === host || host.contains(el) || el.getRootNode?.() === shadow) return false;
      if (el.disabled || el.readOnly) return false;

      const auto = el.getAttribute('autocomplete') || '';
      if (SENSITIVE_AUTOCOMPLETE.test(auto)) return false;
      if (SENSITIVE_HINT.test(`${el.name || ''} ${el.id || ''}`)) return false;

      if (el.tagName === 'TEXTAREA') return true;
      if (el.tagName === 'INPUT') return (el.getAttribute('type') || 'text').toLowerCase() === 'text';
      return el.isContentEditable === true;
    }

    /** The eligible field a node belongs to, or null. */
    function fieldFrom(node) {
      const el = node instanceof Element ? node.closest(FIELD_SELECTOR) : null;
      return isEligibleField(el) ? el : null;
    }

    /** A field of any kind, eligible or not — used to avoid guessing past a sensitive one. */
    function isFieldLike(el) {
      return el instanceof Element && el.matches(FIELD_SELECTOR);
    }

    /* Icons ------------------------------------------------------------ */
    if (ds?.icons) {
      ds.icons.hydrateIcons(root);
    } else {
      // No module: strip the placeholders so no raw text leaks into the UI.
      root.querySelectorAll('[data-icon]').forEach(el => el.remove());
      optimizeBtn.querySelector('span:last-child').textContent = 'Optimize';
      if (starBtn && !starBtn.querySelector('svg')) starBtn.textContent = '★';
    }

    const ICON = (name, size = 14) => (ds?.icons ? ds.icons.icon(name, { size }) : '');

    /* Toast ------------------------------------------------------------ */
    let toastTimer;
    function toast(msg, tone = 'neutral', { actionLabel = '', onAction = null, duration = 2400 } = {}) {
      const glyph = { success: 'check', danger: 'alert', neutral: 'info' }[tone] || 'info';
      toastEl.innerHTML = `${ICON(glyph, 13)}<span>${escapeHtml(msg)}</span>`;
      if (actionLabel && typeof onAction === 'function') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'pc-toast__action';
        btn.textContent = actionLabel;
        btn.addEventListener('mousedown', ev => ev.preventDefault());
        btn.addEventListener('click', ev => {
          ev.stopPropagation();
          clearTimeout(toastTimer);
          toastEl.classList.remove('is-visible', 'has-action');
          onAction();
        });
        toastEl.appendChild(btn);
        toastEl.classList.add('has-action');
      } else {
        toastEl.classList.remove('has-action');
      }
      toastEl.classList.add('is-visible');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.classList.remove('is-visible', 'has-action');
      }, duration);
    }

    function setStatus(text, tone = 'neutral') {
      footerStatus.textContent = text;
      statusDot.className = 'pc-status-dot' +
        (tone === 'success' ? ' pc-status-dot--success'
          : tone === 'warning' ? ' pc-status-dot--warning'
            : tone === 'danger' ? ' pc-status-dot--danger' : '');
    }

    /* Theme ------------------------------------------------------------ */
    let theme = 'dark';
    let themeMenu = null;

    /* The in-page surface has no :root to fall back on, so a stale or retired
       stored id must resolve to a real design before it reaches the DOM. The
       list of designs lives in theme-picker.js; if that module could not be
       loaded only dark and light are known here. */
    const normalizeTheme = id => ds?.themePicker
      ? ds.themePicker.migrateTheme(id)
      : (id === 'light' ? 'light' : 'dark');

    if (ds?.themePicker) {
      themeMenu = ds.themePicker.createThemeMenu({
        value: theme,
        onChange: async id => {
          theme = id;
          applyThemeTo(root, id);
          await saveTheme(id);
          toast(`${ds.themePicker.getTheme(id).name} design`, 'success');
        }
      });
      themeSlot.appendChild(themeMenu.element);
    } else {
      // No module available — a plain labelled button, so the control is still
      // reachable rather than rendering as an empty square.
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pc-btn pc-btn--secondary pc-btn--sm';
      const label = () => { btn.textContent = theme === 'dark' ? 'Light' : 'Dark'; };
      btn.addEventListener('click', async () => {
        theme = theme === 'dark' ? 'light' : 'dark';
        applyThemeTo(root, theme);
        label();
        await saveTheme(theme);
        toast('Theme applied', 'success');
      });
      themeSlot.appendChild(btn);
      label();
    }

    function applyThemeTo(el, id) {
      el.setAttribute('data-theme', normalizeTheme(id));
    }

    function setTheme(id) {
      theme = normalizeTheme(id);
      applyThemeTo(root, theme);
      if (themeMenu) themeMenu.setValue(theme, { silent: true });
    }

    /* Engine ----------------------------------------------------------- */
    let engineSelect = null;
    let nativeEngine = null;
    let engine = DEFAULT_ENGINE;

    /* The engine list comes from shared/engines.js. If the shared modules could
       not be loaded there is no list to offer, so the control is omitted and the
       engine chosen in Options is used as-is. */
    const engineList = ds?.engines?.engineOptions() || [];

    if (ds?.select && engineList.length) {
      engineSelect = ds.select.createSelect({
        options: engineList,
        value: engine,
        placement: 'up',
        label: 'Engine',
        /* Persisted through the service worker (SET_ENGINE), like the design:
           a page never writes settings directly. The engine picked here is the
           one the popup and every other page use. */
        onChange: v => {
          engine = v;refreshTools();
          Promise.resolve(chrome.runtime.sendMessage({ type: 'SET_ENGINE', payload: { engine: v } }))
            .catch(err => console.warn('[PromptOptimizer] could not persist the engine:', err));
        }
      });
      engineSlot.appendChild(engineSelect.element);
    } else if (engineList.length) {
      const sel = document.createElement('select');
      sel.className = 'pc-native-select';
      sel.style.width = '100%';
      sel.innerHTML = engineList
        .map(o => `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)} · ${escapeHtml(o.desc)}</option>`).join('');
      sel.addEventListener('change', () => {
        engine = sel.value;refreshTools();
        Promise.resolve(chrome.runtime.sendMessage({ type: 'SET_ENGINE', payload: { engine } }))
          .catch(err => console.warn('[PromptOptimizer] could not persist the engine:', err));
      });
      engineSlot.appendChild(sel);
      nativeEngine = sel;
    }

    function setEngine(v) {
      if (!v || (engineList.length && !engineList.some(o => o.value === v))) return;
      engine = v;
      if (engineSelect) engineSelect.setValue(v, { silent: true });
      if (nativeEngine) nativeEngine.value = v;
    }

    /* Variants ---------------------------------------------------------- */
    /* How many alternative rewrites each optimization produces. Persisted
       through the service worker (SET_VARIANTS), like the design: a page never
       writes settings directly. */
    let variantSelect = null;
    let variantCount = 1;
    let currentVariants = [];

    function setVariantCount(n) {
      variantCount = Math.max(1, Math.min(3, parseInt(n, 10) || 1));
      if (variantSelect) variantSelect.setValue(String(variantCount), { silent: true });
    }

    if (ds?.select) {
      variantSelect = ds.select.createSelect({
        options: [
          { value: '1', label: 'Single' },
          { value: '2', label: 'Two' },
          { value: '3', label: 'Three' }
        ],
        value: '1',
        placement: 'up',
        label: 'Rewrite variants',
        onChange: v => {
          variantCount = parseInt(v, 10) || 1;refreshTools();
          Promise.resolve(chrome.runtime.sendMessage({ type: 'SET_VARIANTS', payload: { count: variantCount } }))
            .catch(err => console.warn('[PromptOptimizer] could not persist variants:', err));
        }
      });
      variantSlot.appendChild(variantSelect.element);
    }

    const advanced = ds?.pcoControls?.createAdvancedControls({
      container: $('#pc-advanced-slot'), draft: rawInput,
      async onChange(patch) {
        try {
          const res = await chrome.runtime.sendMessage({ type: 'SET_OPTIMIZATION', payload: patch });
          if (!res?.success) throw new Error(res?.error || 'Save failed');
          applyAdvanced(res.settings);
        } catch (error) { console.warn('[PromptOptimizer] could not save optimization controls:', error); }
      }
    });
    function applyAdvanced(settings) {
      advanced?.update(settings);
      if (Object.hasOwn(settings, 'preferredTarget')) preferredTarget = settings.preferredTarget;
      refreshPlatformIdentity();
    }

    /* Storage helpers -------------------------------------------------- */
    async function readPageState(keys) {
      const res = await chrome.runtime.sendMessage({ type: 'READ_STATE', keys });
      if (!res?.success) throw new Error(res?.error || 'Could not read extension state.');
      return { promptcraft_settings: res.state.settings, promptcraft_frameworks: res.state.frameworks,
        promptcraft_sites: res.state.sites, promptcraft_library: res.state.library };
    }
    async function getSettings() {
      try {
        const stored = await readPageState(['settings']);
        return stored.promptcraft_settings || {};
      } catch {
        return {};
      }
    }

    async function getFrameworksList() {
      try {
        const stored = await readPageState(['frameworks']);
        if (Array.isArray(stored.promptcraft_frameworks) && stored.promptcraft_frameworks.length) {
          return stored.promptcraft_frameworks;
        }
      } catch {}
      return FALLBACK_FRAMEWORKS;
    }

    /* Only the design is written from a page. The service worker owns the write,
       so a page never rewrites the whole settings object (API keys included). */
    async function saveTheme(id) {
      try {
        await chrome.runtime.sendMessage({ type: 'SET_THEME', payload: { theme: id } });
      } catch (err) {
        console.warn('[PromptOptimizer] could not persist the design:', err);
      }
    }

    /* Frameworks ------------------------------------------------------- */
    async function renderFrameworkTabs(preloaded) {
      let frameworks = FALLBACK_FRAMEWORKS;
      let settings = {};
      if (preloaded) {
        if (Array.isArray(preloaded.frameworks) && preloaded.frameworks.length) {
          frameworks = preloaded.frameworks;
        }
        settings = preloaded.settings || {};
      } else {
        try {
          const stored = await readPageState(['frameworks', 'settings']);
          if (Array.isArray(stored.promptcraft_frameworks) && stored.promptcraft_frameworks.length) {
            frameworks = stored.promptcraft_frameworks;
          }
          settings = stored.promptcraft_settings || {};
        } catch {}
      }

      if (settings.autoFramework) frameworks = [{id:'auto', name:'Auto', icon:'🧭', tagline:'Automatically match the framework to your draft.'}, ...frameworks];
      if (!frameworks.some(f => f.id === activeFramework)) {
        activeFramework = settings.preferredFramework || frameworks[0]?.id || 'smart-expand';
      }
      if (!frameworks.some(f => f.id === activeFramework)) {
        activeFramework = frameworks[0]?.id;
      }

      tabsContainer.innerHTML = '';
      $('#pc-framework-note').textContent = '';
      frameworks.forEach(fw => {
        const selected = fw.id === activeFramework;
        const tab = document.createElement('button');
        tab.type = 'button';
        tab.className = 'pc-segmented__item';
        tab.setAttribute('role', 'tab');
        tab.dataset.framework = fw.id;
        tab.dataset.note = fw.tagline || fw.name;
        if (selected) $('#pc-framework-note').textContent = tab.dataset.note;
        tab.setAttribute('aria-selected', String(selected));
        tab.setAttribute('tabindex', selected ? '0' : '-1');
        tab.title = [ds?.icons?.isEmoji(fw.icon) ? fw.icon : '', fw.name, fw.tagline].filter(Boolean).join(' ');
        tab.innerHTML =
          `<span class="pc-segmented__icon">${ICON(fw.icon, 13)}</span>` +
          `<span>${escapeHtml(fw.name)}</span>`;
        tabsContainer.appendChild(tab);
      });
    }

    function selectFrameworkTab(id, { focus = false } = {}) {
      const tabs = [...tabsContainer.querySelectorAll('.pc-segmented__item')];
      const target = tabs.find(t => t.dataset.framework === id);
      if (!target) return;
      tabs.forEach(t => {
        const selected = t === target;
        t.setAttribute('aria-selected', String(selected));
        t.setAttribute('tabindex', selected ? '0' : '-1');
      });
      if (task.value) {task.value='';refreshTools()}
      activeFramework = id;
      $('#pc-framework-note').textContent = target.dataset.note;
      if (target.offsetParent) target.scrollIntoView({block:'nearest',inline:'nearest'});
      if (focus) target.focus();
      if (!busy && latest && lastFramework && activeFramework !== lastFramework) {
        setStatus(`Switched to ${target.lastElementChild.textContent.trim()} — click Optimize to rewrite`, 'neutral');
      }
    }

    tabsContainer.addEventListener('click', e => {
      const tab = e.target.closest('.pc-segmented__item');
      if (tab) selectFrameworkTab(tab.dataset.framework);
    });

    tabsContainer.addEventListener('keydown', e => {
      const tabs = [...tabsContainer.querySelectorAll('.pc-segmented__item')];
      if (!tabs.length) return;
      const idx = tabs.indexOf(shadow.activeElement);
      if (idx === -1) return;
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      if (nextIdx === -1) return;
      e.preventDefault();
      selectFrameworkTab(tabs[nextIdx].dataset.framework, { focus: true });
    });

    /* Open / close ----------------------------------------------------- */
    let insertCloseTimer = null;
    let waitTimer = null;

    function stopWaitTimer() {
      clearInterval(waitTimer);
      waitTimer = null;
      loadingState.hidden = true;
    }

    function startWaitTimer(label, tone = 'neutral') {
      stopWaitTimer();
      let sec = 0;
      loadingLabel.textContent = label;
      loadingState.hidden = false;
      waitTimer = setInterval(() => {
        sec += 1;
        const text = `${label} (${sec}s)`;
        loadingLabel.textContent = text;
        if (busy) setStatus(text, tone);
      }, 1000);
    }

    async function openModal(initialText = '', autoRun = false, { fromContextMenu = false, session, selected = false } = {}) {
      const generation = ++modalGeneration;
      // Capture where focus was before the modal takes it, to hand it back on close.
      const active = getDeepActiveElement();
      const protectedField = isFieldLike(active) && !isEligibleField(active);
      const target = protectedField ? null : session?.target ||
        (fromContextMenu && lastContextTarget?.isConnected ? lastContextTarget : null) ||
        fieldFrom(active) || (currentTargetElement?.isConnected ? currentTargetElement : null) || findChatInput();
      returnFocusTo = target || active;
      // Bind the operation to this editor and route before opening. A later focus
      // change must never redirect an in-flight rewrite to another chat.
      editSession = session || captureEdit(target, selected);
      if (selected && editSession?.selection?.text.trim() !== initialText.trim()) {
        // Article/page text may be optimized and copied, never substituted for
        // an unrelated non-empty draft or an unverifiable selection.
        if (editSession?.before || editSession?.selection) editSession = null;
      }
      if (target) currentTargetElement = target;
      insertBtn.innerHTML = ICON('insert',13) + '<span>' + (editSession?.selection ? 'Replace selection'
        : editSession?.before ? 'Replace draft' : 'Insert') + '</span>';
      insertBtn.title = editSession ? '' : 'No matching editor. Copy the rewrite instead.';
      syncOutputButtons();

      if (isQuickBusy()) {
        cancelQuickRun({ preserveRevert: Boolean(quickState.hasAppliedStep1) });
      }
      if (draftSaveTimer) {
        if (isModalOpen) flushPendingDraft();
        else cancelDraftSaveTimer();
      }
      draftScope = ds?.draftRecovery?.draftPage(location.href) || null;
      hideDraftRecovery();
      isModalOpen = true;
      ensureHost();
      backdrop.classList.add('is-open');
      hideFloatingControls();
      refreshPlatformIdentity();

      let stored = {};
      try {
        stored = await readPageState(['settings', 'frameworks']);
      } catch {}
      if (!isModalOpen || generation !== modalGeneration || guardDraftRoute()) return;
      const settings = stored.promptcraft_settings || {};
      closeQuickMenu();
      setTheme(settings.theme || 'dark');
      setEngine(settings.preferredEngine || DEFAULT_ENGINE);
      setVariantCount(settings.variantCount);
      applyAdvanced(settings);
      contextToggle.checked = Boolean(settings.includePageContext);
      await renderFrameworkTabs({ frameworks: stored.promptcraft_frameworks, settings });
      if (!isModalOpen || generation !== modalGeneration || guardDraftRoute()) return;

      const priorDraft = rawInput.value;
      if (initialText) {
        rawInput.value = initialText;
      } else {
        rawInput.value = editSession?.selection?.text || editSession?.before || '';
      }

      if (priorDraft !== rawInput.value) draftChanged({ persist: false });
      checkDraftRecovery();
      configureTools(settings);
      updateCharCount();
      rawInput.focus();
      if (autoRun && rawInput.value.trim()) runOptimization();
    }

    function closeModal({ insertedTarget = null, routeChanged = false } = {}) {
      modalGeneration++;
      clearTimeout(insertCloseTimer);
      insertCloseTimer = null;
      if (draftSaveTimer) {
        if (insertedTarget || routeChanged) cancelDraftSaveTimer();
        else flushPendingDraft();
      }
      hideDraftRecovery();
      stopWaitTimer();
      insertBtn.innerHTML = `${ICON('insert', 13)}<span>Insert</span>`;
      saveSheet?.close();
      libraryPicker?.close();
      clarifySheet?.close();
      currentRun?.cancel();
      clarifyRun?.cancel();
      secretNotice?.hide();
      resetAnswer();
      editSession = null;
      isModalOpen = false;
      // A hidden shadow-DOM textarea is still readable by the host page.
      // The save above has captured its text; retain only the private snapshot.
      rawInput.value = '';
      draftScope = null;
      updateCharCount();
      backdrop.classList.remove('is-open');
      const focusTarget = routeChanged ? null : ((insertedTarget?.isConnected && insertedTarget)
        || (returnFocusTo?.isConnected && returnFocusTo) || null);
      if (focusTarget) {
        focusTarget.focus?.({ preventScroll: true });
        if (insertedTarget && insertedTarget.isContentEditable) {
          try {
            const sel = window.getSelection();
            const endRange = document.createRange();
            endRange.selectNodeContents(insertedTarget);
            endRange.collapse(false);
            sel.removeAllRanges();
            sel.addRange(endRange);
          } catch {}
        }
      }
      returnFocusTo = null;
      if (!siteAvailable) host.remove();
      if ((widgetEnabled || repliesEnabled) && siteAvailable) {
        if (currentTargetElement?.isConnected && isEligibleField(currentTargetElement)) {
          positionStarBtn(currentTargetElement);
        } else {
          autoDetectAndPosition();
        }
      }
    }

    closeBtn.addEventListener('click', () => closeModal());
    backdrop.addEventListener('click', e => {
      if (e.target === backdrop) closeModal();
    });

    /* Keyboard inside the dialog: Escape closes, Tab stays within it. Handled on
       the dialog rather than the window so the page never sees these keys. */
    const FOCUSABLE = 'button:not([disabled]), textarea, input:not([disabled]), select:not([disabled]), [contenteditable="plaintext-only"], [tabindex]:not([tabindex="-1"])';
    backdrop.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeModal();
        return;
      }
      if (e.key !== 'Tab') return;

      const items = Array.from(modal.querySelectorAll(FOCUSABLE))
        .filter(el => !el.closest('[hidden]') && el.getClientRects().length > 0);
      if (!items.length) return;

      const first = items[0];
      const last = items[items.length - 1];
      const current = shadow.activeElement;
      if (e.shiftKey && (current === first || !modal.contains(current))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !modal.contains(current))) {
        e.preventDefault();
        first.focus();
      }
    });

    /* Typing in the modal must not trigger the host page's single-key hotkeys.
       Runs after the handlers above (bubble phase, on the shadow host). */
    ['keydown', 'keyup', 'keypress'].forEach(type => {
      host.addEventListener(type, e => e.stopPropagation());
    });

    let launch=null;
    async function openToolbar() {
      if (launch && launch.expires>Date.now()) return;
      closeQuickMenu();
      const ticket=launch={edit:captureEdit(currentTargetElement,true),expires:Date.now()+5000};
      try {
        const result=await chrome.runtime.sendMessage({type:'OPEN_TOOLBAR'});
        if (!result?.success) throw Error();
      } catch {
        if (launch===ticket) launch=null;
        toast('Toolbar unavailable. Open PromptOptimizer from Chrome.', 'danger');
      } finally {
        setTimeout(()=>{if(launch===ticket) launch=null},5000);
      }
    }
    starBtn.addEventListener('mousedown', e => e.preventDefault());
    starBtn.addEventListener('click', e => {
      e.stopPropagation();
      if (!e.shiftKey && !e.altKey && quickState.mode==='idle') return openToolbar();
      const session=captureEdit(currentTargetElement,true);
      if (session?.selection && !isQuickBusy()) {
        openModal(session.selection.text,false,{session,selected:true}).then(()=>{
          if(editSession!==session) return;
          task.value=e.altKey?'grammar':'improve';
          refreshTools();
          runOptimization();
        });
        return;
      }
      autoEnhanceChatInput({ altKey: Boolean(e.altKey) });
    });

    /* Requests from the service worker: the keyboard command and the context menu. */
    handleOpen = payload => {
      if (payload.fromShortcut) {
        // Selected text is optimized straight away; otherwise the focused field is read.
        const active = getDeepActiveElement();
        if (isFieldLike(active) && !isEligibleField(active)) return openModal();
        const selection = (readSelection(fieldFrom(active))?.text || window.getSelection()?.toString() || '').trim();
        return openModal(selection, Boolean(selection), { selected: Boolean(selection) });
      }
      const text = (payload.text || '').trim();
      return openModal(text, payload.autoRun && Boolean(text), {
        fromContextMenu: Boolean(payload.fromContextMenu), selected: Boolean(text)
      });
    };
    /* Optimize --------------------------------------------------------- */
    function updateCharCount() {
      charCount.textContent = String(rawInput.value.length);
    }
    syncOutputButtons();
    let draftSaveTimer = null;
    let pendingDraftText = null;
    let pendingRecovery = null;
    let draftSaveWarned = false;
    let draftScope = null;
    let recoveryGeneration = 0;
    function hideDraftRecovery() {
      recoveryGeneration++;
      pendingRecovery = null;
      draftRecoveryBar.hidden = true;
      draftRecoveryLabel.textContent = '';
    }
    function cancelDraftSaveTimer() {
      clearTimeout(draftSaveTimer);
      draftSaveTimer = null;
      pendingDraftText = null;
    }
    function flushPendingDraft() {
      const text = pendingDraftText;
      cancelDraftSaveTimer();
      if (text !== null) void persistDraftNow(text);
    }
    async function sendDraftMessage(type, text) {
      const page = draftScope;
      if (!page || ds?.draftRecovery?.draftPage(location.href) !== page) return { success: false, reason: 'route-changed' };
      try {
        return await chrome.runtime.sendMessage({ type, page, ...(type === 'DRAFT_SAVE' ? { text } : {}) });
      } catch {
        return { success: false, reason: 'storage-error' };
      }
    }
    async function persistDraftNow(text) {
      const res = await sendDraftMessage('DRAFT_SAVE', text);
      if (!res?.success && !draftSaveWarned) {
        draftSaveWarned = true;
        console.warn('[PromptOptimizer] private draft snapshot skipped:', res?.reason || 'unavailable');
      }
    }
    function scheduleDraftSave() {
      if (!isModalOpen || !ds?.draftRecovery) return;
      cancelDraftSaveTimer();
      // Capture the trusted edit now, not a host-modifiable DOM value later.
      pendingDraftText = rawInput.value;
      const delay = ds.draftRecovery.DRAFT_SAVE_DEBOUNCE_MS ?? 400;
      draftSaveTimer = setTimeout(flushPendingDraft, delay);
    }
    async function clearPersistedDraft() {
      cancelDraftSaveTimer();
      hideDraftRecovery();
      return sendDraftMessage('DRAFT_CLEAR');
    }
    async function checkDraftRecovery() {
      const dr = ds?.draftRecovery;
      hideDraftRecovery();
      if (!dr || !draftScope) return;
      const generation = recoveryGeneration;
      const revision = draftRevision;
      const page = draftScope;
      let res = await sendDraftMessage('DRAFT_LOAD');
      const stillCurrent = () => isModalOpen && generation === recoveryGeneration && revision === draftRevision &&
        draftScope === page && dr.draftPage(location.href) === page;
      // Chrome's live tab URL can briefly lag history.pushState. Retry only a
      // route mismatch, and only if this exact recovery offer is still current.
      for (let i = 0; res?.reason === 'route-changed' && i < 2 && stillCurrent(); i++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        if (!stillCurrent()) return;
        res = await sendDraftMessage('DRAFT_LOAD');
      }
      if (!stillCurrent()) return;
      const snap = res?.success ? res.snapshot : null;
      if (!dr.isFreshDraft(snap) || !dr.isRecoverableDraft(snap, rawInput.value)) return;
      pendingRecovery = snap;
      draftRecoveryLabel.textContent = `Unsaved draft from ${dr.formatDraftAge(snap.savedAt)}`;
      draftRecoveryBar.hidden = false;
    }
    draftRestoreBtn.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const dr = ds?.draftRecovery;
      if (!isModalOpen || draftRecoveryBar.hidden || !pendingRecovery || dr?.draftPage(location.href) !== draftScope) return hideDraftRecovery();
      if (!dr.isFreshDraft(pendingRecovery)) {
        hideDraftRecovery();
        void sendDraftMessage('DRAFT_LOAD'); // lazily purge the expired entry
        setStatus('Saved draft expired.', 'neutral');
        return;
      }
      const restored = pendingRecovery.text;
      hideDraftRecovery();
      rawInput.value = restored;
      draftChanged({ persist: false });
      void persistDraftNow(restored);
      setStatus('Draft restored.', 'neutral');
      rawInput.focus();
    });
    draftDismissBtn.addEventListener('click', async event => {
      if (!event.isTrusted) return;
      if (!isModalOpen || draftRecoveryBar.hidden || !pendingRecovery || ds?.draftRecovery?.draftPage(location.href) !== draftScope) return hideDraftRecovery();
      const generation = modalGeneration;
      const res = await clearPersistedDraft();
      if (isModalOpen && generation === modalGeneration) setStatus(res?.success ? 'Saved draft dismissed.' : 'Could not dismiss saved draft.', 'neutral');
    });

    let draftRevision = 0;
    function draftChanged({ persist = true } = {}) {
      draftRevision++;
      review?.clear();generated='';
      updateCharCount();
      if (persist) {
        if (pendingRecovery) hideDraftRecovery();
        scheduleDraftSave();
      }
      if (!busy && !latest && !lastData) return;
      (currentRun || clarifyRun)?.cancel();
      stopWaitTimer();
      setLatest('');
      lastOriginal = lastEngine = lastFramework = '';
      lastData = null;
      currentVariants = [];
      undoStack?.clear();
      editableCtrl?.setEditable(false);
      resultText.textContent = '';
      resultText.hidden = degradedNotice.hidden = engineBadge.hidden = qualityChip.hidden =
        variantChips.hidden = techChips.hidden = true;
      placeholder.hidden = false;
      saveSheet?.close();
      clarifySheet?.close();
      secretNotice?.hide();
      resultActions?.update({ visible:false });
      setStatus('Draft changed. Optimize again.', 'neutral');
    }
    rawInput.addEventListener('input', event => draftChanged({ persist: event.isTrusted }));
    function guardDraftRoute() {
      if (isModalOpen && draftScope && ds?.draftRecovery?.draftPage(location.href) !== draftScope) {
        closeModal({ routeChanged: true });
        return true;
      }
      return false;
    }

    /* While a request runs, Optimize becomes Cancel (streaming builds only). */
    function setBusy(next) {
      busy = next;
      const canCancel = Boolean(ds?.runClient);
      optimizeBtn.disabled = next && !canCancel;
      optimizeBtn.innerHTML = next
        ? (canCancel ? `${ICON('close', 14)}<span>Cancel</span>` : `<span class="pc-spinner"></span><span>Optimizing…</span>`)
        : `${ICON('wand', 14)}<span>Optimize</span>`;
      optimizeBtn.title = next && canCancel ? 'Stop this request' : 'Optimize prompt (Ctrl+Enter)';
      askBtn.disabled = next;
      refreshReview();refreshTools();
      for (const b of root.querySelectorAll('[data-quick]')) b.disabled=next;
      syncOutputButtons();
      editableCtrl?.setEditable(Boolean(latest && !next));
      resultActions?.update({ ...actionState(), busy: next });
    }

    degradedSettingsBtn.addEventListener('click', async () => {
      try {
        const res = await chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' });
        if (res && res.success === false) throw new Error(res.error || 'Could not open settings.');
      } catch {
        toast('Open the extension Options page to configure providers', 'neutral');
      }
    });

    /* Technique chips: what the optimizer added and why. textContent, not
       innerHTML — chip labels come from the result payload over messaging. */
    function renderTechChips(chips) {
      techChips.innerHTML = '';
      if (!Array.isArray(chips) || chips.length === 0) {
        techChips.hidden = true;
        return;
      }
      for (const chip of chips) {
        const el = document.createElement('span');
        el.className = 'pc-badge pc-badge--mono';
        el.textContent = String(chip?.label ?? '');
        if (chip?.detail) el.title = String(chip.detail);
        techChips.appendChild(el);
      }
      techChips.hidden = false;
    }

    /* Framework coverage chip: rule rubric before → after, optionally refined on-device.
       Advisory only — it never blocks or downgrades a result. */
    function renderQualityChip(score) {
      const after = score?.ruleScore ?? score?.after;
      if (typeof after !== 'number') {
        qualityChip.hidden = true;
        return;
      }
      const before = typeof score?.before === 'number' ? score.before : null;
      qualityChip.textContent = before != null ? `Framework coverage ${before}→${after}` : `Framework coverage ${after}/100`;
      const bits = ['Checks which framework elements are present', 'Use Ask me first to identify missing details'];
      if (Array.isArray(score.missed) && score.missed.length) {
        bits.push(`not shown: ${score.missed.map(t => t.label).join(', ')}`);
      }
      const intent = lastOriginal && latest ? ds?.scorer?.reviewPromptIntent(lastOriginal, latest) : null;
      if (intent) {
        bits.push(ds.scorer.intentReviewSummary(intent));
      }
      qualityChip.title = bits.join(' · ');
      qualityChip.className = 'pc-badge pc-badge--mono ' +
        (intent?.missingCount || intent?.conflictCount || intent?.limited ? 'pc-badge--warning' : after >= 80 ? 'pc-badge--success' : after >= 55 ? 'pc-badge--accent' : 'pc-badge--warning');
      qualityChip.hidden = false;
    }

    /* The "before" half of the quality chip; kept across variant switches and manual edits. */
    function scoreBefore() {
      const m = qualityChip.textContent.match(/Framework coverage (\d+)/);
      return m ? parseInt(m[1], 10) : null;
    }

    /* Undo history + inline editable result ------------------------------ */
    const undoStack = ds?.assist?.createUndoStack?.(25) || null;

    function currentSnapshot() {
      if (!latest) return null;
      return {
        text: latest,
        original: lastOriginal,
        engine: lastEngine,
        framework: lastFramework,
        data: lastData,
        variants: currentVariants.slice(),
        scoreBefore: scoreBefore()
      };
    }

    function pushUndoSnapshot(snap = currentSnapshot()) {
      if (snap && undoStack?.push(snap)) {
        resultActions?.update({ ...actionState(), busy });
      }
    }

    function restoreSnapshot(snap, { statusText = 'Reverted change' } = {}) {
      if (!snap) return;
      lastData = snap.data || null;
      setLatest(snap.text || '');
      lastOriginal = snap.original || '';
      lastEngine = snap.engine || '';
      lastFramework = snap.framework || activeFramework;
      currentVariants = Array.isArray(snap.variants) ? snap.variants.slice() : [];
      loadingState.hidden = true;
      resultText.textContent = latest;
      resultText.hidden = !latest;
      placeholder.hidden = Boolean(latest);
      degradedNotice.hidden = !(lastData?.degraded);
      if (lastEngine && lastData) {
        engineBadge.textContent = ENGINE_LABELS[lastEngine] || lastEngine;
        engineBadge.className = 'pc-badge pc-badge--mono ' +
          (lastData.degraded ? 'pc-badge--warning' : 'pc-badge--accent');
        if (lastData.fallbackReason) {
          const requested = ENGINE_LABELS[lastData.requestedEngine] || lastData.requestedEngine;
          const sameProvider = lastData.engine === lastData.requestedEngine;
          engineBadge.title = sameProvider && lastData.requestedModel
            ? `${requested} (${lastData.requestedModel}) failed: ${lastData.fallbackReason}`
            : `${requested} failed: ${lastData.fallbackReason}`;
        } else {
          engineBadge.title = lastData.model
            ? `${ENGINE_LABELS[lastEngine] || lastEngine} (${lastData.model})`
            : '';
        }
        engineBadge.hidden = false;
      } else {
        engineBadge.title = '';
        engineBadge.hidden = true;
      }
      renderVariantChips();
      renderTechChips(lastData?.techniques);
      if (lastData?.score) renderQualityChip(lastData.score);
      else if (latest && ds?.scorer) {
        const rule = ds.scorer.scorePrompt(latest, { traitIds: ds.scorer.contractTraitIds(lastFramework || activeFramework) });
        renderQualityChip({ before: snap.scoreBefore ?? null, after: rule.score, missed: rule.missed, method: 'rules' });
      } else {
        qualityChip.hidden = true;
      }
      editableCtrl?.setEditable(Boolean(latest && !busy));
      resultActions?.update({ ...actionState(), busy });
      refreshReview();
      if (statusText) setStatus(statusText, 'neutral');
    }

    const editableCtrl = ds?.assist?.bindEditableResult
      ? ds.assist.bindEditableResult({
        element: resultText,
        onSnapshot: () => pushUndoSnapshot(),
        onEdit: editedText => {
          setLatest(editedText);
          refreshReview(true);
          if (lastData) lastData = { ...lastData, optimized: editedText };
          if (ds?.scorer) {
            const rule = ds.scorer.scorePrompt(editedText, {
              traitIds: ds.scorer.contractTraitIds(lastFramework || activeFramework)
            });
            renderQualityChip({ before: scoreBefore(), after: rule.score, missed: rule.missed, method: 'rules' });
          }
          renderVariantChips();
          resultActions?.update({ ...actionState(), busy });
          setStatus('Edited', 'neutral');
        }
      })
      : null;

    /* Variant chips: ranked alternatives; clicking swaps the result on screen
       (and with it everything downstream: copy, save, insert). */
    function renderVariantChips() {
      variantChips.innerHTML = '';
      if (currentVariants.length < 2) {
        variantChips.hidden = true;
        return;
      }
      currentVariants.forEach((variant, index) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const active = variant.text === latest;
        btn.className = 'pc-badge pc-badge--mono pc-variant-chip' + (active ? ' pc-badge--accent' : '');
        btn.textContent = `${String.fromCharCode(65 + index)} · ${variant.label || `Variant ${index + 1}`} ${variant.score ?? '·'}`;
        btn.title = `Use this variant (framework coverage ${variant.score ?? 'n/a'}/100)`;
        btn.setAttribute('aria-pressed', String(active));
        btn.addEventListener('click', () => {
          if (variant.text === latest) return;
          pushUndoSnapshot();
          setLatest(variant.text);
          if (lastData) lastData = { ...lastData, optimized: latest };
          resultText.textContent = latest;
          generated=latest;accepted=false;refreshReview();
          renderVariantChips();
          renderQualityChip({ before: scoreBefore(), after: variant.score, method: 'rules' });
          resultActions?.update({ ...actionState(), busy });
        });
        variantChips.appendChild(btn);
      });
      variantChips.hidden = false;
    }

    /* Refine / Continue / Undo under the result. Only model output supports
       refinement; undo restores the previous snapshot whenever available. */
    function actionState() {
      const hasUndo = Boolean(undoStack?.canUndo());
      return {
        visible: Boolean(latest && (lastData || hasUndo)),
        truncated: Boolean(lastData?.truncated),
        canRefine: Boolean(latest && lastData && lastData.engine !== 'offline'),
        canUndo: hasUndo
      };
    }

    const resultActions = ds?.assist && ds?.runClient
      ? ds.assist.createResultActions({
        onRefine: kind => runRequest({ action: 'refine', kind, previous: latest, text: lastOriginal }),
        onCustomRefine: instruction => runRequest({
          action: 'refine', kind: 'custom', instruction, previous: latest, text: lastOriginal
        }),
        onContinue: () => runRequest(
          { action: 'refine', kind: 'continue', previous: latest, text: lastOriginal },
          { base: latest }
        ),
        onUndo: () => {
          const prev = undoStack?.pop();
          if (prev) restoreSnapshot(prev);
        }
      })
      : null;
    if (resultActions) actionsSlot.appendChild(resultActions.element);
    const task = $('#pc-task'), profileChoice = $('#pc-profile'), workflow = $('#pc-workflow');
    const language = $('#pc-language'), settingsPanel = $('#pc-choices'), modeButton = $('#pc-layout');
    const quickMenu = $('#pc-quick-menu');
    const choices = ds?.preferences?.QUICK_ACTIONS || [];
    const actionName = id => choices.find(a => a.id === id)?.label;
    const simple = () => modal.dataset.mode === 'simple';
    const toolPlan = () => ({
      engine, quickAction:task.value || (simple()?'improve':undefined),
      profileId:profileChoice.value, workflowId:workflow.value,
      instruction:task.value==='custom'?$('#pc-instruction').value:'',
      language:language.value, variantCount:simple()||task.value==='workflow'||(task.value&&engine==='offline')?1:variantCount
    });
    const estimate = ds?.estimate?.mountEstimate({
      container:$('#pc-estimate'),draft:rawInput,
      read:()=>({...toolPlan(),context:contextToggle.checked,conversation:!!attachedAnswer})
    });
    const review = ds?.pcoControls?.createResultTabs({
      container:$('#pc-review'),output:$('.pc-modal__outbox'),
      onRestore(text) {
        pushUndoSnapshot();
        resultText.textContent=text;
        resultText.dispatchEvent(new Event('input'));
        refreshReview();
      }
    });
    let generated='', accepted=false, workflows=[];
    function recordAcceptance() {
      if (!generated || accepted || !latest) return;
      accepted=true;
      chrome.runtime.sendMessage({type:'ACCEPT_REWRITE',quickAction:lastData?.quickAction,
        edited:latest!==generated,delta:Math.min(100,100*(latest.length/generated.length-1))}).catch(()=>{});
    }
    function refreshReview(editing=false) {
      review?.refresh(latest,lastOriginal,busy,lastData,editing);
    }
    function refreshTools() {
      language.parentElement.hidden=task.value!=='translate';
      workflow.parentElement.hidden=task.value!=='workflow';
      $('#pc-instruction').parentElement.hidden=task.value!=='custom';
      $('#pc-steps').textContent=task.value==='workflow'
        ? workflows.find(w=>w.id===workflow.value)?.steps.map(actionName).join(' → ')||'' : '';
      $('#pc-summary').textContent=[profileChoice.value && profileChoice.selectedOptions[0]?.text,actionName(task.value)]
        .filter(Boolean).join(' · ') || 'Profile, language & workflows';
      if (!busy) optimizeBtn.lastElementChild.textContent=actionName(task.value) || (simple()?'Improve':'Optimize');
      modeButton.textContent=simple()?'Advanced':'Simple';
      estimate?.refresh();
    }
    function configureTools(settings) {
      modal.dataset.mode=settings.uiMode || 'advanced';
      workflows=settings.workflows || [];
      task.replaceChildren(new Option('Default',''),...choices.filter(a=>a.id!=='workflow'||workflows.length).map(a=>new Option(a.label,a.id)));
      profileChoice.replaceChildren(new Option('No profile',''),...(settings.profiles||[]).map(p=>new Option(p.name,p.id)));
      profileChoice.value=settings.activeProfile||'';
      language.replaceChildren(...(ds?.preferences?.PROMPT_LANGUAGES||[]).slice(1).map(l=>new Option(l,l)));
      if (settings.outputLanguage && settings.outputLanguage!=='Auto') language.value=settings.outputLanguage;
      workflow.replaceChildren(...workflows.map(w=>new Option(w.name,w.id)));
      settingsPanel.open=false;
      $('#pc-instruction').value='';
      refreshTools();
    }
    modeButton.onclick=()=>{
      modal.dataset.mode=simple()?'advanced':'simple';
      task.value='';
      refreshTools();
      chrome.runtime.sendMessage({type:'SET_UI_MODE',uiMode:modal.dataset.mode}).catch(()=>toast('Layout changed for this session only','neutral'));
    };
    settingsPanel.onchange=refreshTools;
    for (const field of [contextToggle,answerToggle]) field.addEventListener('change',refreshTools);
    for (const b of root.querySelectorAll('[data-quick]')) b.onclick=()=>{
      if (busy) return;
      task.value=b.dataset.quick;
      refreshTools();
      runOptimization();
    };

    function closeQuickMenu() {
      quickMenu.hidden=true;
      starBtn.setAttribute('aria-expanded','false');
    }
    async function showQuickMenu(event) {
      if (!choices.length || isQuickBusy()) return;
      const session=captureEdit(currentTargetElement,true);
      if (!session) return;
      event.preventDefault();
      const bounds=starBtn.getBoundingClientRect();
      const state=await readPageState(['settings']).catch(()=>({}));
      if (!isCurrentEdit(session) || isModalOpen) return;
      const settings=state.promptcraft_settings||{};
      const favorites=settings.favoriteActions||[];
      const rank=a=>favorites.includes(a.id)?favorites.indexOf(a.id):choices.length;
      const buttons=[];
      const title=document.createElement('strong');
      title.textContent=session.selection?'Edit selection':'Edit draft';
      quickMenu.replaceChildren(title);
      for (const a of [...choices].sort((a,b)=>rank(a)-rank(b))) {
        if (a.id==='workflow' && !settings.workflows?.length) continue;
        const button=document.createElement('button');
        button.type='button';
        button.setAttribute('role','menuitem');
        button.textContent=a.label;
        if (favorites.includes(a.id)) button.dataset.favorite='true';
        button.onclick=async()=>{
          closeQuickMenu();
          if (!isCurrentEdit(session)) return toast('The draft changed. Open the menu again.','neutral');
          await openModal(session.selection?.text||session.before,false,{session});
          if (!isModalOpen || editSession!==session) return;
          task.value=a.id;
          refreshTools();
          if (['workflow','custom','translate'].includes(a.id)) {
            settingsPanel.open=true;
            ({workflow,custom:$('#pc-instruction'),translate:language})[a.id].focus();
          } else if (rawInput.value.trim()) runOptimization();
        };
        buttons.push(button);
        quickMenu.append(button);
      }

      const draftText = session.selection?.text || session.before || '';
      if (draftText.trim()) {
        const rubricBtn = document.createElement('button');
        rubricBtn.type = 'button';
        rubricBtn.setAttribute('role', 'menuitem');
        rubricBtn.textContent = '📊 Rubric & Fluff Check';
        rubricBtn.onclick = async () => {
          closeQuickMenu();
          if (!isCurrentEdit(session)) return toast('The draft changed. Open the menu again.', 'neutral');
          const rubric = ds?.scorer?.evaluateRubric ? ds.scorer.evaluateRubric(draftText) : null;
          if (rubric) {
            const fluffCount = rubric.fluffCount || 0;
            const fluffNote = fluffCount > 0 ? ` · ${fluffCount} filler phrase(s)` : ' · High efficiency';
            toast(
              `Rubric: ${rubric.overallScore}/100 (${rubric.rating}) · Clarity ${rubric.breakdown.clarity}% · Constraints ${rubric.breakdown.constraints}% · Density ${rubric.breakdown.efficiency}%${fluffNote}`,
              'neutral',
              {
                actionLabel: fluffCount > 0 ? 'Strip fluff' : 'Open in editor',
                onAction: async () => {
                  if (fluffCount > 0 && ds?.scorer?.stripFluff) {
                    const cleaned = ds.scorer.stripFluff(draftText);
                    if (applyEdit(session, cleaned)) {
                      toast('Conversational fluff stripped', 'neutral');
                    } else {
                      await openModal(cleaned, false, { session });
                    }
                  } else {
                    await openModal(draftText, false, { session });
                  }
                }
              }
            );
          }
        };
        buttons.push(rubricBtn);
        quickMenu.append(rubricBtn);
      }

      if (suggestedReplies) {
        const nextPromptBtn = document.createElement('button');
        nextPromptBtn.type = 'button';
        nextPromptBtn.setAttribute('role', 'menuitem');
        nextPromptBtn.textContent = '💡 Next Prompt from Chat';
        nextPromptBtn.onclick = async () => {
          closeQuickMenu();
          if (!isCurrentEdit(session)) return toast('Composer changed. Open the menu again.', 'neutral');
          const adapter = suggestedReplies.createReplyAdapter ? suggestedReplies.createReplyAdapter(location.hostname) : null;
          const snapshot = adapter ? (suggestedReplies.visibleReplySnapshot ? suggestedReplies.visibleReplySnapshot(adapter) : null) : null;
          const ctx = ds?.suggestedRepliesCore?.extractConversationContext
            ? ds.suggestedRepliesCore.extractConversationContext(snapshot?.context || [])
            : null;
          const prompt = ctx?.suggestedPrompts?.[0]?.text;
          if (prompt) {
            if (applyEdit(session, prompt)) {
              toast(`Inserted (${ctx?.suggestedPrompts?.[0]?.category || 'Follow-up'}): ${prompt}`, 'neutral');
            } else {
              await openModal(prompt, false, { session });
            }
          } else {
            toast('No eligible visible chat history found on this page.', 'neutral');
          }
        };
        buttons.push(nextPromptBtn);
        quickMenu.append(nextPromptBtn);
      }

      quickMenu.hidden=false;
      starBtn.setAttribute('aria-expanded','true');
      quickMenu.style.left=Math.max(8,Math.min(innerWidth-quickMenu.offsetWidth-8,bounds.right-quickMenu.offsetWidth))+'px';
      quickMenu.style.top=Math.max(8,Math.min(innerHeight-quickMenu.offsetHeight-8,bounds.top-quickMenu.offsetHeight-4))+'px';
      buttons[0]?.focus({preventScroll:true});
      quickMenu.onkeydown=e=>{
        if (e.key==='Escape') {closeQuickMenu();starBtn.focus();}
        if (e.key==='Tab') closeQuickMenu();
        if (['ArrowUp','ArrowDown','Home','End'].includes(e.key)) {
          e.preventDefault();
          const i=buttons.indexOf(e.target), n=buttons.length;
          buttons[e.key==='Home'?0:e.key==='End'?n-1:(i+n+(e.key==='ArrowDown'?1:-1))%n].focus();
        }
      };
    }
    starBtn.setAttribute('aria-haspopup','menu');
    starBtn.addEventListener('contextmenu',showQuickMenu);
    starBtn.addEventListener('keydown',e=>{
      if (e.key==='ArrowDown'||(e.shiftKey&&e.key==='F10')) showQuickMenu(e);
    });
    document.addEventListener('pointerdown',e=>{
      if (!quickMenu.hidden && !e.composedPath().includes(host)) closeQuickMenu();
    },true);
    root.addEventListener('pointerdown',e=>{if (!quickMenu.contains(e.target)) closeQuickMenu()});



    function applyResult(data, original) {
      stopWaitTimer();
      generated=data.optimized;accepted=false;
      requestAnimationFrame(()=>{if(isModalOpen) $('.pc-modal__output').scrollIntoView({block:'nearest'})});
      lastData = data;
      setLatest(data.optimized);
      lastOriginal = original;
      lastEngine = data.engine || '';
      lastFramework = data.framework || activeFramework;
      resultText.textContent = latest;
      resultText.hidden = false;
      placeholder.hidden = true;

      engineBadge.textContent = ENGINE_LABELS[data.engine] || data.engine || '';
      engineBadge.className = 'pc-badge pc-badge--mono ' +
        (data.degraded ? 'pc-badge--warning' : 'pc-badge--accent');
      engineBadge.hidden = !data.engine;
      renderQualityChip(data.score);
      currentVariants = Array.isArray(data.variants) ? data.variants : [];
      renderVariantChips();
      renderTechChips(data.techniques);

      /* A failed engine still yields a usable result, but it must not be
         presented as the engine the user chose. */
      if (data.degraded) {
        const requested = ENGINE_LABELS[data.requestedEngine] || data.requestedEngine || 'That engine';
        engineBadge.title = '';
        degradedTitle.textContent = `${requested} unavailable — offline template used`;
        degradedReason.textContent = data.degradedReason
          ? `${data.degradedReason} The output below is a local template, not a model response.`
          : 'The output below is a local template, not a model response.';
        degradedNotice.hidden = false;
        setStatus('Offline fallback', 'warning');
        toast('Fell back to the offline template', 'danger');
      } else if (data.fallbackReason) {
        /* Another configured provider or fallback model answered for the chosen one. */
        const requested = ENGINE_LABELS[data.requestedEngine] || data.requestedEngine;
        const used = ENGINE_LABELS[data.engine] || data.engine;
        const sameProvider = data.engine === data.requestedEngine;
        if (sameProvider) {
          engineBadge.title = data.requestedModel && data.model
            ? `${requested} (${data.requestedModel}) failed: ${data.fallbackReason}`
            : `${requested} failed: ${data.fallbackReason}`;
          setStatus(data.model ? `Used ${data.model}` : `Used ${used}`, 'warning');
          toast(
            data.model
              ? `${data.requestedModel || requested} failed, used ${data.model}`
              : `${requested} fallback used`,
            'neutral'
          );
        } else {
          engineBadge.title = `${requested} failed: ${data.fallbackReason}`;
          setStatus(`Used ${used}`, 'warning');
          toast(
            `${requested} unavailable, used ${used}${data.model ? ` (${data.model})` : ''}`,
            'neutral'
          );
        }
      } else if (data.truncated) {
        engineBadge.title = data.model ? `${ENGINE_LABELS[data.engine] || data.engine} (${data.model})` : '';
        setStatus('Cut off', 'warning');
        toast('The output was cut off. Press Continue to finish it.', 'neutral');
      } else {
        engineBadge.title = data.model ? `${ENGINE_LABELS[data.engine] || data.engine} (${data.model})` : '';
        setStatus('Done', 'success');
        toast(data.refinement ? 'Prompt refined' : 'Prompt optimized', 'success');
      }
      if (data.memoryWarning) toast(data.memoryWarning,'neutral');
      if (data.historyWarning) toast(data.historyWarning, 'neutral');
      editableCtrl?.setEditable(Boolean(latest && !busy));
      resultActions?.update(actionState());
    }

    /** Without the shared modules: one request, no streaming, no cancel. */
    async function sendOnce(payload) {
      const response = await chrome.runtime.sendMessage({ type: 'OPTIMIZE_PROMPT', payload });
      if (!response?.success) throw new Error(response?.error || 'Optimization failed.');
      return response.data;
    }

    /**
     * One request, streamed when the shared modules loaded. `base` is the text
     * a Continue appends to; it stays on screen while the remainder streams in.
     */
    async function runRequest(payload, { base = '' } = {}) {
      if (busy) return;
      const isOptimize = !payload.action || payload.action === 'optimize';
      const revision = draftRevision;
      const preRunSnapshot = currentSnapshot();
      setBusy(true);
      saveSheet?.close(); // the result it was about is being replaced
      clarifySheet?.close();
      secretNotice?.hide();
      const requestedVariants=payload.variantCount||1;
      const waitLabel = isOptimize && requestedVariants > 1
        ? `Generating ${requestedVariants} variants…`
        : (isOptimize ? 'Optimizing…' : 'Refining…');
      setStatus(waitLabel, 'neutral');
      degradedNotice.hidden = true;
      techChips.hidden = true;
      qualityChip.hidden = true;
      variantChips.hidden = true;
      resultActions?.update({ visible: false });
      if (isOptimize) {
        currentVariants = [];
        if (!base) {
          resultText.hidden = true;
          placeholder.hidden = true;
          startWaitTimer(waitLabel);
        }
      } else if (!base) {
        startWaitTimer(waitLabel);
      }

      let streamed = base;
      const paint = text => {
        stopWaitTimer();
        placeholder.hidden = true;
        resultText.hidden = false;
        resultText.textContent = text;
        resultText.classList.add('is-streaming');
      };
      if (base) paint(base);

      const full = { ...payload, review:estimate?.review, engine, frameworkId: activeFramework, host: location.hostname };
      try {
        let data;
        if (ds?.runClient) {
          currentRun = ds.runClient.startRun(full, {
            onApproval: reviewSend,
            onStart: (name, model) => {
              streamed = base;
              const label = ENGINE_LABELS[name] || name;
              const withModel = model ? `${label} (${model})` : label;
              const engineWait = isOptimize && requestedVariants > 1
                ? `${withModel} (${requestedVariants} variants)…`
                : `${withModel}…`;
              if (base) {
                setStatus(engineWait, 'neutral');
                paint(base);
              } else {
                setStatus(engineWait, 'neutral');
                startWaitTimer(engineWait);
              }
            },
            onToken: delta => {
              streamed += delta;
              paint(streamed);
            },
            onStatus: info => {
              if (!busy) return;
              if (info?.kind==='workflow') {setStatus('Step '+info.index+' of '+info.total+' · '+actionName(info.action),'neutral');return}
              const waitSec = info?.delayMs ? `${Math.max(1, Math.round(info.delayMs / 1000))}s` : '';
              const why = info?.status === 429 ? 'Rate limited (429)' : (info?.reason || 'Retrying');
              const msg = `${why}${waitSec ? `, retrying in ${waitSec}…` : ', retrying…'}`;
              setStatus(msg, 'warning');
              if (!streamed) startWaitTimer(msg, 'warning');
            }
          });
          data = await currentRun.promise;
        } else {
          data = await sendOnce(full);
        }

        if (!isModalOpen || revision !== draftRevision) return;
        if (!data) {
          stopWaitTimer();
          if (preRunSnapshot) {
            restoreSnapshot(preRunSnapshot, { statusText: 'Cancelled' });
          } else {
            resultText.hidden = true;
            placeholder.hidden = false;
            setStatus('Cancelled', 'neutral');
          }
          return;
        }
        if (preRunSnapshot) pushUndoSnapshot(preRunSnapshot);
        else if (isOptimize) pushUndoSnapshot({ text:payload.text, original:payload.text, framework:activeFramework });
        if (payload.kind === 'custom') resultActions?.clearCustomInput?.();
        applyResult(data, isOptimize ? payload.text : lastOriginal);
      } catch (err) {
        if (revision !== draftRevision) return;
        stopWaitTimer();
        if (isOptimize && !preRunSnapshot) {
          degradedNotice.hidden = true;
          resultText.hidden = true;
          placeholder.hidden = false;
          placeholder.innerHTML = `
            <span class="pc-empty__icon">${ICON('alert', 16)}</span>
            <span class="pc-empty__title">Optimization failed</span>
            <span class="pc-empty__desc">${escapeHtml(err.message)}</span>`;
        } else if (preRunSnapshot) {
          // A failed refinement leaves the result it was refining untouched.
          restoreSnapshot(preRunSnapshot, { statusText: '' });
        }
        setStatus('Failed', 'danger');
        toast(err.message, 'danger');
      } finally {
        stopWaitTimer();
        secretNotice?.hide();
        resultText.classList.remove('is-streaming');
        currentRun = null;
        setBusy(false);
        resultActions?.update(actionState());
      }
    }

    /** Title, address (no query string) and any selection other than the draft. */
    function pageContext(draft, enabled = contextToggle.checked) {
      if (!enabled) return '';
      const selection = window.getSelection().toString().trim();
      const lines = [`Page title: ${document.title}`, `URL: ${location.origin}${location.pathname}`];
      if (selection && selection !== draft.trim()) lines.push(`Selected text:\n${selection.slice(0, 2000)}`);
      return lines.join('\n');
    }

    async function runOptimization(event) {
      if (busy) { (currentRun || clarifyRun)?.cancel(); return; }
      const text = rawInput.value.trim();
      if (!text) {
        toast('Type a prompt first', 'danger');
        rawInput.focus();
        return;
      }
      if (attachedAnswer && (!answerCurrent() || engine === 'offline')) {
        resetAnswer();
        toast('Check the current answer and select a provider before attaching it.', 'neutral');
        return;
      }
      const conversation = attachedAnswer?.signature;
      answerToggle.disabled = true;
      try {
        await runRequest({ action: 'optimize', text, ...toolPlan(), context: pageContext(text), conversation,
          rememberApproved:Boolean(event?.isTrusted && adapter && !conversation) });
      } finally {
        resetAnswer();
        answerToggle.disabled = false;
      }
    }

    optimizeBtn.addEventListener('click', runOptimization);

    rawInput.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        runOptimization(e);
      }
    });

    function setStarVisual(mode, statusHint = '') {
      quickState.mode = mode;
      const busyNow = mode === 'repairing' || mode === 'enhancing';
      const revertNow = mode === 'repaired' || mode === 'enhanced';
      starBtn.dataset.state = mode;
      starBtn.classList.toggle('is-busy', busyNow);
      starBtn.classList.toggle('is-revert', revertNow);
      starBtn.setAttribute('aria-busy', String(busyNow));

      if (busyNow) {
        starBtn.innerHTML = '<span class="pc-spinner" aria-hidden="true"></span>';
        const msg = statusHint || (mode === 'repairing' ? 'Checking typos…' : 'Enhancing draft…');
        starBtn.title = `${msg} (click to cancel)`;
        starBtn.setAttribute('aria-label', `${msg} (click to cancel)`);
      } else if (revertNow) {
        starBtn.innerHTML = ICON('undo', 15) || '<span aria-hidden="true">↩</span>';
        const msg = statusHint || (mode === 'repaired'
          ? 'Typos repaired — click to revert'
          : 'Prompt enhanced — click to revert to original');
        starBtn.title = msg;
        starBtn.setAttribute('aria-label', msg);
      } else {
        starBtn.innerHTML = ICON('star', 15) || '<span aria-hidden="true">★</span>';
        refreshPlatformIdentity();
      }
    }

    function resetQuickState() {
      quickState.target = null;
      quickState.originalBackup = null;
      quickState.lastWritten = null;
      quickState.hasAppliedStep1 = false;
      quickState.routeKey = location.href;
      setStarVisual('idle');
    }

    function writeQuickText(el, text, options) {
      if (!el?.isConnected || !isEligibleField(el)) return false;
      isQuickWriting = true;
      try {
        return insertTextIntoElement(el, text, options);
      } finally {
        isQuickWriting = false;
      }
    }

    function revertQuickDraft() {
      if (quickState.originalBackup == null) return false;
      const undoTarget = quickState.target;
      const backup = quickState.originalBackup;
      const route = quickState.routeKey;
      if (!siteAvailable || isQuickBusy() || isModalOpen || !isCurrentEdit({target:undoTarget,route,before:quickState.lastWritten})) {
        resetQuickState();
        if (siteAvailable && route===location.href && isEligibleField(undoTarget) && undoTarget.isConnected) {
          toast('Your later edits were kept.', 'neutral', {
            actionLabel: 'Copy original', duration:10000,
            async onAction() {
              if (route!==location.href || !siteAvailable || !undoTarget.isConnected) return;
              try { await navigator.clipboard.writeText(backup); toast('Original copied.', 'success'); }
              catch { toast('Clipboard blocked. Your draft was left unchanged.', 'danger'); }
            }
          });
        }
        return false;
      }
      if (undoTarget && writeQuickText(undoTarget, backup)) {
        currentTargetElement = undoTarget;
        positionStarBtn(undoTarget);
        resetQuickState();
        toast('Restored original draft', 'neutral');
        return true;
      }
      toast('Could not restore original draft', 'danger');
      return false;
    }

    function cancelQuickRun({ preserveRevert = false } = {}) {
      quickRunSeq += 1;
      const activeRun = quickRun;
      quickRun = null;
      activeRun?.cancel?.();
      quickNotice?.hide();
      if (preserveRevert && quickState.hasAppliedStep1 && quickState.target?.isConnected && getElementValue(quickState.target).trim()) {
        setStarVisual('repaired', 'Typos repaired — click to revert');
      } else if (isQuickBusy()) {
        resetQuickState();
      }
    }

    async function runQuickWorker(payload, handlers) {
      if (ds?.runClient) {
        const target = quickState.target;
        const draft = target ? getElementValue(target) : '';
        const run = ds.runClient.startRun(payload, {
          ...handlers,
          async onApproval(details) {
            if (!target?.isConnected || getElementValue(target) !== draft) return false;
            const approved = await quickNotice?.ask(details);
            return approved && target.isConnected && getElementValue(target) === draft;
          }
        });
        quickRun = run;
        try { return await run.promise; }
        finally { if (quickRun === run) quickNotice?.hide(); }
      }
      return await sendOnce(payload);
    }

    function composerChangedByUser(el, expected) {
      return !siteAvailable || currentTargetElement!==el ||
        !isCurrentEdit({target:el,route:quickState.routeKey,before:expected});
    }

    async function copyQuickFallback(text) {
      try {
        await navigator.clipboard.writeText(text);
        toast('Could not update chat box. Rewrite copied.', 'neutral');
      } catch {
        toast('Insertion and copying failed. Use Alt+O to review and copy manually.', 'danger');
      }
    }

    function formatQuickRetry(info) {
      const waitSec = info?.delayMs ? `${Math.max(1, Math.round(info.delayMs / 1000))}s` : '';
      const why = info?.status === 429 ? 'Rate limited (429)' : (info?.reason || 'Retrying');
      return `${why}${waitSec ? `, retrying in ${waitSec}…` : ', retrying…'}`;
    }

    async function autoEnhanceChatInput({ altKey = false } = {}) {
      if (location.href !== quickState.routeKey) {
        cancelQuickRun({ preserveRevert: false });
        resetQuickState();
      }

      if (isQuickBusy()) {
        const keepRevert = Boolean(
          quickState.hasAppliedStep1 &&
          quickState.target?.isConnected &&
          getElementValue(quickState.target).trim()
        );
        cancelQuickRun({ preserveRevert: keepRevert });
        toast(keepRevert ? 'Enhancement cancelled — typo fixes kept' : 'Quick enhance cancelled', 'neutral');
        return;
      }

      if (quickState.mode === 'repaired' || quickState.mode === 'enhanced') {
        const activeTarget = quickState.target?.isConnected ? quickState.target : null;
        const switchedField = currentTargetElement && activeTarget && currentTargetElement !== activeTarget;
        const liveVal = activeTarget ? getElementValue(activeTarget) : '';
        if (!liveVal.trim() || switchedField) {
          resetQuickState();
        } else {
          revertQuickDraft();
          return;
        }
      }

      if (busy) return;

      const active = getDeepActiveElement();
      if (isFieldLike(active) && !isEligibleField(active)) {
        hideFloatingControls();
        return;
      }

      const target = (currentTargetElement?.isConnected && isEligibleField(currentTargetElement) && currentTargetElement)
        || fieldFrom(active)
        || findChatInput();
      if (!target) {
        toast('Open or focus a chat box first', 'danger');
        return;
      }

      const raw = getElementValue(target);
      const trimmed = raw.trim();
      if (!trimmed) {
        toast('Type a prompt in the chat box first', 'neutral');
        target.focus?.({ preventScroll: true });
        return;
      }

      if (trimmed.length > QUICK_MAX_CHARS) {
        toast(`Draft too long for quick enhance (${trimmed.length}/${QUICK_MAX_CHARS} chars) — use Optimize modal`, 'danger');
        return;
      }

      const profile = resolveSiteProfile();
      const targetHint = profile ? ` for ${profile.name}` : '';
      const seq = ++quickRunSeq;
      const snapshot0 = raw;

      quickState.target = target;
      quickState.originalBackup = raw;
      quickState.lastWritten = null;
      quickState.hasAppliedStep1 = false;
      quickState.routeKey = location.href;
      const likelyRepair = altKey || (
        quickRepairCached &&
        (quickEngineCached || DEFAULT_ENGINE) !== 'offline' &&
        trimmed.length <= QUICK_REPAIR_MAX_CHARS &&
        !hasStructuredPromptTokens(trimmed)
      );
      setStarVisual(likelyRepair ? 'repairing' : 'enhancing', likelyRepair ? 'Checking typos…' : `Enhancing draft${targetHint}…`);

      try {
        const [settings, frameworks] = await Promise.all([getSettings(), getFrameworksList()]);
        if (seq !== quickRunSeq) return;
        if (location.href !== quickState.routeKey) { resetQuickState(); return; }

        const preEngine = settings.preferredEngine || DEFAULT_ENGINE;
        quickEngineCached = preEngine;
        quickRepairCached = settings.quickRepairEnabled !== false;
        const preFramework = settings.autoFramework ? 'auto' : settings.preferredFramework && frameworks.some(f => f.id === settings.preferredFramework)
          ? settings.preferredFramework
          : (frameworks[0]?.id || 'smart-expand');

        let draftForEnhance = trimmed;
        let expected = snapshot0;

        if (altKey) {
          if (trimmed.length > QUICK_REPAIR_MAX_CHARS) {
            resetQuickState();
            toast(`Draft exceeds ${QUICK_REPAIR_MAX_CHARS} chars for typo repair`, 'neutral');
            return;
          }
          setStarVisual('repairing', 'Checking typos…');
          const rep = await runQuickWorker(
            { action: 'repair', text: trimmed, engine: preEngine, host: location.hostname },
            {
              onStart: (usedEngine, usedModel) => {
                if (seq !== quickRunSeq) return;
                const name = ENGINE_LABELS[usedEngine] || usedEngine;
                const via = usedModel ? `${name} (${usedModel})` : name;
                setStarVisual('repairing', `Checking typos via ${via}…`);
              },
              onStatus: info => {
                if (seq === quickRunSeq) setStarVisual('repairing', formatQuickRetry(info));
              }
            }
          );
          if (seq !== quickRunSeq) return;
          if (!rep || location.href !== quickState.routeKey) {
            resetQuickState();
            return;
          }
          if (rep.changed && rep.repaired) {
            const liveTarget = target;
            if (!liveTarget || composerChangedByUser(liveTarget, snapshot0)) {
              resetQuickState();
              toast('Draft changed while checking typos — skipped update', 'neutral');
              return;
            }
            if (writeQuickText(liveTarget, rep.repaired)) {
              quickState.target = liveTarget;
              quickState.lastWritten = getElementValue(liveTarget);
              quickState.hasAppliedStep1 = true;
              currentTargetElement = liveTarget;
              positionStarBtn(liveTarget);
              setStarVisual('repaired', 'Typos repaired — click to revert');
              toast('Typos repaired', 'success', {
                actionLabel: 'Undo',
                duration: 6000,
                onAction: revertQuickDraft
              });
            } else {
              resetQuickState();
              await copyQuickFallback(rep.repaired);
            }
          } else {
            resetQuickState();
            const reasonMsg = rep.skipped === 'structured_tokens'
              ? 'Skipped typo repair for @mention or /command prompt'
              : rep.skipped === 'error'
                ? 'Could not run typo repair right now'
                : 'No typos needed fixing';
            toast(reasonMsg, 'neutral');
          }
          return;
        }

        const shouldRepair = settings.quickRepairEnabled !== false &&
          preEngine !== 'offline' &&
          trimmed.length <= QUICK_REPAIR_MAX_CHARS &&
          !hasStructuredPromptTokens(trimmed);

        if (shouldRepair) {
          setStarVisual('repairing', 'Checking typos…');
          try {
            const rep = await runQuickWorker(
              { action: 'repair', text: trimmed, engine: preEngine, host: location.hostname },
              {
                onStart: (usedEngine, usedModel) => {
                  if (seq !== quickRunSeq) return;
                  const name = ENGINE_LABELS[usedEngine] || usedEngine;
                  const via = usedModel ? `${name} (${usedModel})` : name;
                  setStarVisual('repairing', `Checking typos via ${via}…`);
                },
                onStatus: info => {
                  if (seq === quickRunSeq) setStarVisual('repairing', formatQuickRetry(info));
                }
              }
            );
            if (seq !== quickRunSeq) return;
            if (!rep || location.href !== quickState.routeKey) {
              resetQuickState();
              return;
            }
            if (rep.changed && rep.repaired) {
              const step1Target = target;
              if (!step1Target || composerChangedByUser(step1Target, snapshot0)) {
                resetQuickState();
                toast('Draft changed while checking typos — cancelled', 'neutral');
                return;
              }
              if (writeQuickText(step1Target, rep.repaired)) {
                quickState.target = step1Target;
                expected = getElementValue(step1Target);
                quickState.lastWritten = expected;
                quickState.hasAppliedStep1 = true;
                draftForEnhance = rep.repaired;
                currentTargetElement = step1Target;
                positionStarBtn(step1Target);
              }
            }
          } catch {
            // Silent non-blocking fallback so Step 2 still runs unless cancelled or navigated away
            if (seq !== quickRunSeq) return;
            if (location.href !== quickState.routeKey) { resetQuickState(); return; }
          } finally {
            if (seq === quickRunSeq) quickRun = null;
          }
        }

        setStarVisual('enhancing', `Enhancing draft${targetHint}…`);
        const payload = {
          action: 'optimize',
          text: draftForEnhance,
          quickAction:settings.uiMode==='simple'?'improve':undefined,
          engine: preEngine,
          frameworkId: preFramework,
          variantCount: 1,
          context: pageContext(draftForEnhance, Boolean(settings.includePageContext)),
          host: location.hostname
        };

        const data = await runQuickWorker(payload, {
          onStart: (usedEngine, usedModel) => {
            if (seq !== quickRunSeq) return;
            const name = ENGINE_LABELS[usedEngine] || usedEngine;
            const via = usedModel ? `${name} (${usedModel})` : name;
            setStarVisual('enhancing', `Enhancing${targetHint} via ${via}…`);
          },
          onStatus: info => {
            if (seq === quickRunSeq) setStarVisual('enhancing', formatQuickRetry(info));
          }
        });

        if (seq !== quickRunSeq) return;
        if (location.href !== quickState.routeKey) {
          resetQuickState();
          return;
        }
        if (!data?.optimized) {
          if (quickState.hasAppliedStep1 && quickState.target?.isConnected && getElementValue(quickState.target).trim()) {
            setStarVisual('repaired', 'Typos repaired — click to revert');
          } else {
            resetQuickState();
          }
          return;
        }

        const writeTarget = target;
        if (composerChangedByUser(writeTarget, expected)) {
          resetQuickState();
          toast('Draft changed while enhancing — kept your edit', 'neutral');
          return;
        }

        if (data.optimized===raw && !quickState.hasAppliedStep1) {
          resetQuickState();
          toast(data.degraded ? 'Provider unavailable. Offline check left the draft unchanged.' : 'Draft unchanged.', 'neutral');
          return;
        }
        if (writeQuickText(writeTarget, data.optimized)) {
          quickState.target = writeTarget;
          quickState.lastWritten = getElementValue(writeTarget);
          currentTargetElement = writeTarget;
          positionStarBtn(writeTarget);
          setStarVisual('enhanced', 'Prompt enhanced — click to revert to original');

          const engineLabel = ENGINE_LABELS[data.engine] || data.engine || '';
          const msg = data.degraded
            ? (profile ? `Enhanced for ${profile.name} (offline fallback)` : 'Enhanced with offline fallback')
            : (profile
              ? `Enhanced for ${profile.name}${engineLabel ? ` · ${engineLabel}` : ''}`
              : `Prompt enhanced${engineLabel ? ` · ${engineLabel}` : ''}`);
          const intent = ds?.scorer?.reviewPromptIntent?.(quickState.originalBackup ?? draftForEnhance, data.optimized);
          const intentWarning = intent?.limited ? 'Intent scan partial; review before sending.'
            : intent?.conflictCount ? 'Potential conflicting instructions; review before sending.'
            : intent?.missingCount ? 'Potential omitted or changed requirements; review before sending.' : '';
          const notices = [msg, data.historyWarning, intentWarning].filter(Boolean).join('. ');
          toast(notices, data.degraded || data.historyWarning || intentWarning ? 'neutral' : 'success', {
            actionLabel: 'Undo',
            duration: 6000,
            onAction: revertQuickDraft
          });
        } else {
          if (quickState.hasAppliedStep1 && quickState.target?.isConnected && getElementValue(quickState.target).trim()) {
            setStarVisual('repaired', 'Typos repaired — click to revert');
          } else {
            resetQuickState();
          }
          await copyQuickFallback(data.optimized);
        }
      } catch (err) {
        if (seq === quickRunSeq) {
          if (quickState.hasAppliedStep1 && quickState.target?.isConnected && getElementValue(quickState.target).trim()) {
            setStarVisual('repaired', 'Typos repaired — click to revert');
          } else {
            resetQuickState();
          }
          toast(err?.message || 'Quick enhance failed', 'danger');
        }
      } finally {
        if (seq === quickRunSeq) {
          quickRun = null;
        }
      }
    }

    /* Send approval, Ask me first, page context ------------------------ */
    const noticeOptions = { labelForEngine: name => ENGINE_LABELS[name] };
    const secretNotice = ds?.assist.createSendNotice(noticeOptions);
    const quickNotice = ds?.assist.createSendNotice(noticeOptions);
    if (secretNotice) {
      secretSlot.appendChild(secretNotice.element);
      rawInput.addEventListener('input', () => secretNotice.hide());
    }
    if (quickNotice) {
      quickNotice.element.classList.add('pc-quick-send-notice');
      root.appendChild(quickNotice.element);
    }

    async function reviewSend(details) {
      stopWaitTimer();
      setStatus('Waiting for your approval', 'warning');
      const approved = await secretNotice?.ask(details);
      if (approved && details.conversation && !answerCurrent()) {
        toast('Answer changed. Reopen the panel to review it.', 'neutral');
        return false;
      }
      if (approved) setStatus('Sending request…', 'neutral');
      return approved;
    }

    const clarifySheet = ds?.assist && ds?.clarify && ds?.runClient
      ? ds.assist.createClarifySheet({
        idPrefix: 'pc-clarify',
        onSubmit: answers => {
          rawInput.value = ds.clarify.withAnswers(rawInput.value, answers);
          updateCharCount();
          runOptimization();
        },
        onCancel: () => rawInput.focus()
      })
      : null;

    if (clarifySheet) {
      clarifySlot.appendChild(clarifySheet.element);
      askBtn.addEventListener('click', async () => {
        const text = rawInput.value.trim();
        if (!text) {
          toast('Type a prompt first', 'danger');
          rawInput.focus();
          return;
        }
        if (busy || clarifyRun) return;
        setBusy(true);
        setStatus('Thinking of questions…', 'neutral');
        try {
          const revision = draftRevision;
          clarifyRun = ds.runClient.startRun({ action: 'clarify', text, engine, review:estimate?.review }, { onApproval: reviewSend });
          const res = await clarifyRun.promise;
          if (revision !== draftRevision) return;
          if (!isModalOpen) return;
          if (!res) { setStatus('Cancelled', 'neutral'); return; }
          clarifySheet.open(res.questions, res.engine === 'offline' ? 'Questions suggested on this device.' : '');
          setStatus('Ready', 'neutral');
        } catch (err) {
          setStatus('Failed', 'danger');
          toast(err.message, 'danger');
        } finally {
          secretNotice?.hide();
          clarifyRun = null;
          setBusy(false);
        }
      });
    } else {
      assistRow.remove();
    }

    /* Page context is opt-in and remembered; the worker owns the write. */
    contextToggle.addEventListener('change', () => {
      Promise.resolve(chrome.runtime.sendMessage({
        type: 'SET_PAGE_CONTEXT', payload: { enabled: contextToggle.checked }
      })).catch(err => console.warn('[PromptOptimizer] could not persist page context:', err));
    });

    /* Saved prompts ------------------------------------------------------ */
    /* A saved prompt, with its {{variables}} filled in, becomes the result on
       screen, ready to Insert into the chat box. */
    const libraryPicker = ds?.assist && ds?.library
      ? ds.assist.createLibraryPicker({
        idPrefix: 'pc-lib',
        getEntries: async () => (await readPageState(['library'])).promptcraft_library || [],
        onClose: () => libraryBtn.setAttribute('aria-pressed', 'false'),
        onUse: (text, entry) => {
          setLibraryOpen(false);
          pushUndoSnapshot();
          stopWaitTimer();
          lastData = null;
          setLatest(text);
          lastOriginal = entry.original || '';
          generated='';review?.clear();refreshReview();
          lastEngine = entry.engine || '';
          lastFramework = entry.framework || '';
          currentVariants = [];
          degradedNotice.hidden = true;
          engineBadge.hidden = true;
          qualityChip.hidden = true;
          variantChips.hidden = true;
          techChips.hidden = true;
          resultText.textContent = text;
          resultText.hidden = false;
          placeholder.hidden = true;
          editableCtrl?.setEditable(Boolean(latest && !busy));
          resultActions?.update(actionState());
          setStatus(`Loaded "${entry.title}"`, 'neutral');
          toast('Saved prompt ready to insert', 'success');
        }
      })
      : null;

    function setLibraryOpen(open) {
      if (!libraryPicker) return;
      if (!open) { libraryPicker.close(); return; }
      libraryPicker.open();
      libraryBtn.setAttribute('aria-pressed', 'true');
    }

    if (libraryPicker) {
      librarySlot.appendChild(libraryPicker.element);
      libraryBtn.addEventListener('click', () => setLibraryOpen(!libraryPicker.isOpen()));
    } else {
      libraryBtn.remove();
    }

    /* Save ------------------------------------------------------------- */
    /* Saving goes through the service worker: the content script holds no
       route to the library of its own. Without the shared modules there is no
       sheet to show, so the button is removed rather than left dead. */
    const saveSheet = ds?.saveSheet
      ? ds.saveSheet.createSaveSheet({
        idPrefix: 'pc-save',
        getSuggestions: async () => {
          const res = await chrome.runtime.sendMessage({ type: 'LIBRARY_LABELS' });
          return res?.success ? res.labels : [];
        },
        onSave: async ({ title, labels }) => {
          const res = await chrome.runtime.sendMessage({
            type: 'SAVE_PROMPT',
            payload: {
              title, labels, text: latest, original: lastOriginal, framework: lastFramework, engine: lastEngine
            }
          });
          if (!res?.success) throw new Error(res?.error || 'Could not save this prompt.');
          recordAcceptance();
          toast('Saved to library', 'success');
        }
      })
      : null;

    if (saveSheet) saveSlot.appendChild(saveSheet.element);
    else saveBtn.remove();

    saveBtn.addEventListener('click', () => {
      if (!latest) {
        toast('Nothing to save yet', 'danger');
        return;
      }
      if (saveSheet.isOpen()) {
        saveSheet.close();
        return;
      }
      saveSheet.open({ title: ds.library.deriveTitle(latest) });
    });

    /* Copy / insert ---------------------------------------------------- */
    copyBtn.addEventListener('click', async () => {
      if (!latest) {
        toast('Nothing to copy yet', 'danger');
        return;
      }
      try {
        await navigator.clipboard.writeText(latest);
      } catch {
        toast('Clipboard blocked. Select the rewrite and copy it manually.', 'danger');
        return;
      }
      copyBtn.innerHTML = `${ICON('check', 13)}<span>Copied</span>`;
      recordAcceptance();
      toast('Copied to clipboard', 'success');
      setTimeout(() => {
        copyBtn.innerHTML = `${ICON('copy', 13)}<span>Copy</span>`;
      }, 1800);
    });

    insertBtn.addEventListener('click', async () => {
      if (busy || !latest) {
        toast('Nothing to insert yet', 'danger');
        return;
      }
      const session = editSession;
      if (!isCurrentEdit(session)) {
        insertBtn.disabled = true;
        toast('The editor changed. Your draft is safe. Copy the rewrite instead.', 'neutral');
        return;
      }
      const {target, before:previous} = session;
      if (applyEdit(session, latest)) {
        void clearPersistedDraft().then(res => {
          if (!res?.success) toast('Inserted, but the saved draft could not be cleared.', 'danger');
        });
        recordAcceptance();
        currentTargetElement = target;
        editSession = null;
        insertBtn.disabled = true;
        insertBtn.innerHTML = `${ICON('check', 13)}<span>Inserted</span>`;
        offerInsertionUndo(target,previous);
        clearTimeout(insertCloseTimer);
        insertCloseTimer = setTimeout(() => {
          insertCloseTimer = null;
          closeModal({ insertedTarget: target });
        }, 350);
      } else {
        toast('Could not verify insertion. Check the draft or copy the rewrite.', 'danger');
      }
    });

    /* Element helpers -------------------------------------------------- */
    const BLOCK_TAGS = new Set([
      'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG',
      'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
      'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI',
      'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TR', 'UL'
    ]);
    const IGNORED_CONTENT_TAGS = new Set(['STYLE', 'SCRIPT', 'NOSCRIPT', 'TEMPLATE']);

    /* Reads rich contenteditable elements (Quill, ProseMirror, Lexical, plain
       div lines) without Chromium's innerText <p>-margin newline inflation. */
    function readBlockLines(container) {
      const childNodes = Array.from(container.childNodes);
      const hasBlockChildren = childNodes.some(n => n.nodeType === 1 && BLOCK_TAGS.has(n.tagName));
      const lines = [];
      let inlineBuf = '';
      let hasInline = false;
      let endedWithBr = false;

      const flushInline = () => {
        if (!hasInline) return;
        let line = inlineBuf;
        if (endedWithBr && line.endsWith('\n')) {
          line = line.slice(0, -1);
        }
        lines.push(line);
        inlineBuf = '';
        hasInline = false;
        endedWithBr = false;
      };

      const walkInline = node => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) {
            const val = child.nodeValue || '';
            if (hasBlockChildren && !hasInline && /^[ \t]*[\r\n]+[ \t\r\n]*$/.test(val)) {
              continue;
            }
            inlineBuf += val;
            hasInline = true;
            endedWithBr = false;
          } else if (child.nodeType === 1) {
            if (IGNORED_CONTENT_TAGS.has(child.tagName) || child.hasAttribute('hidden')) continue;
            if (child.tagName === 'BR') {
              inlineBuf += '\n';
              hasInline = true;
              endedWithBr = true;
            } else if (BLOCK_TAGS.has(child.tagName)) {
              flushInline();
              if (child.tagName === 'HR') {
                lines.push('');
              } else {
                const sub = readBlockLines(child);
                if (sub.length) {
                  lines.push(...sub);
                } else {
                  lines.push('');
                }
              }
            } else {
              walkInline(child);
            }
          }
        }
      };

      walkInline(container);
      flushInline();
      return lines;
    }

    function readContentEditableText(el) {
      if (!el) return '';
      const raw = readBlockLines(el).join('\n');
      return raw.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
    }

    function getElementValue(el) {
      if (!isEligibleField(el)) return '';
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value;
      if (el.isContentEditable) return readContentEditableText(el);
      return '';
    }

    const EMBEDDED_CONTENT = 'img,video,audio,[contenteditable="false"],[data-mention],[data-attachment]';
    function readSelection(target) {
      if (!isEligibleField(target)) return null;
      if (!target.isContentEditable) {
        const {selectionStart:start,selectionEnd:end} = target;
        const text = target.value.slice(start,end);
        return text.trim() ? {start,end,text} : null;
      }
      const sel = target.getRootNode()?.getSelection?.() || window.getSelection();
      if (!sel?.rangeCount || sel.isCollapsed) return null;
      const range = sel.getRangeAt(0);
      if (!target.contains(range.commonAncestorContainer)) return null;
      const text = sel.toString();
      if (!text.trim()) return null;
      // Preserve immutable boundaries. A live Range follows DOM replacements
      // and could silently move away from the user's original selection.
      const {startContainer,startOffset,endContainer,endOffset} = range;
      return {text,startContainer,startOffset,endContainer,endOffset,plain:range.toString()};
    }
    function captureEdit(target, selected = false) {
      if (!isEligibleField(target) || !isVisibleElement(target)) return null;
      return { target, route:location.href, before:getElementValue(target),
        selection:selected ? readSelection(target) : null };
    }
    function isCurrentEdit(session) {
      if (!session || session.route !== location.href) return false;
      const {target,before} = session;
      return isEligibleField(target) && isVisibleElement(target) &&
        !target.querySelector(EMBEDDED_CONTENT) && before === getElementValue(target);
    }
    function applyEdit(session,text) {
      if (!isCurrentEdit(session)) return false;
      const {target,selection,before} = session;
      if (!selection) return insertTextIntoElement(target,text);
      // Keep spaces at selection boundaries when replacing trimmed text.
      const replacement = selection.text.match(/^\s*/)[0] + text.trim() + selection.text.match(/\s*$/)[0];
      if (!target.isContentEditable) {
        const merged = before.slice(0,selection.start) + replacement + before.slice(selection.end);
        return insertTextIntoElement(target,merged);
      }
      try {
        target.focus({preventScroll:true});
        if (!isCurrentEdit(session)) return false;
        const range = document.createRange();
        range.setStart(selection.startContainer,selection.startOffset);
        range.setEnd(selection.endContainer,selection.endOffset);
        if (!target.contains(range.commonAncestorContainer) || range.collapsed || range.toString()!==selection.plain) return false;
        const sel = target.getRootNode()?.getSelection?.() || window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        if (!isCurrentEdit(session) || sel.toString()!==selection.text) return false;
        // Do not fall back to replacing the entire rich editor. Native editing
        // preserves inline marks around the selected text and editor history.
        const prefix = range.cloneRange(), suffix = range.cloneRange();
        prefix.setStart(target,0);
        prefix.setEnd(range.startContainer,range.startOffset);
        suffix.setStart(range.endContainer,range.endOffset);
        suffix.setEnd(target,target.childNodes.length);
        const expected = prefix.toString()+replacement+suffix.toString();
        const plain = s=>s.replace(/[\r\n]/g,'').replace(/\u00a0/g,' ');
        return document.execCommand('insertText',false,replacement) &&
          plain(target.textContent)===plain(expected);
      } catch { return false; }
    }

    function normalizeInsertedText(str) {
      if (ds?.targetProfiles?.normalizeEditableText) {
        return ds.targetProfiles.normalizeEditableText(str);
      }
      return String(str ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/\u00a0/g, ' ')
        .trim();
    }

    function textsMatchSemantically(actual, expected) {
      if (ds?.targetProfiles?.editableTextsMatch) {
        return ds.targetProfiles.editableTextsMatch(actual, expected);
      }
      const a = normalizeInsertedText(actual);
      const b = normalizeInsertedText(expected);
      if (a === b) return true;
      if (b.includes('\n') && !a.includes('\n')) return false;
      const canonical = s => s
        .split('\n')
        .map(line => line.replace(/[ \t]+/g, ' ').trim())
        .join('\n')
        .replace(/\n{2,}/g, '\n')
        .trim();
      return Boolean(b) && canonical(a) === canonical(b);
    }

    function syncQuillState(el, text) {
      if (!el?.classList?.contains('ql-editor')) return;
      const isBlank = !normalizeInsertedText(text);
      if (isBlank && el.children.length === 1 && el.firstElementChild?.tagName === 'P' &&
          !el.firstElementChild.textContent && !el.firstElementChild.querySelector('br')) {
        el.firstElementChild.appendChild(document.createElement('br'));
      }
      el.classList.toggle('ql-blank', isBlank);
    }

    function collapseSelectionToEnd(el, selection) {
      try {
        const endRange = document.createRange();
        const targetNode = el.lastElementChild?.tagName === 'P' ? el.lastElementChild : el;
        endRange.selectNodeContents(targetNode);
        endRange.collapse(false);
        selection.removeAllRanges();
        selection.addRange(endRange);
      } catch {}
    }

    function insertTextIntoElement(el, text, { onlyIfEmpty = false } = {}) {
      if (!isEligibleField(el) || !isVisibleElement(el) || el.querySelector(EMBEDDED_CONTENT)) return false;
      if (onlyIfEmpty) {
        const inserted = suggestedReplies?.insertEmptyReplyText(el,text,{
          readDraft:getElementValue,eligible:isEligibleField,matches:textsMatchSemantically
        });
        if (inserted) syncQuillState(el,text);
        return Boolean(inserted);
      }

      const previous = getElementValue(el);
      const route = location.href;
      try {
        el.focus({ preventScroll: true });
      } catch {
        el.focus();
      }
      if (!el.isConnected || !isEligibleField(el) || getElementValue(el)!==previous ||
          route!==location.href || el.querySelector(EMBEDDED_CONTENT)) return false;
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        if (el.tagName === 'INPUT' && /[\r\n]/.test(text)) return false;
        try {
          const proto = el.tagName === 'TEXTAREA'
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, text);
        } catch {}
        if (el.value !== text) el.value = text;
        el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return el.isConnected && route===location.href && el.value===text;
      }

      if (el.isContentEditable) {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);

        // 1. execCommand preserves ProseMirror / Lexical / Quill undo stacks when accepted cleanly.
        let ok = false;
        try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
        if (ok && textsMatchSemantically(getElementValue(el), text)) {
          syncQuillState(el, text);
          return true;
        }

        // 2. Synthetic plain-text paste handles rich editors that ignore execCommand.
        try {
          const dt = new DataTransfer();
          dt.setData('text/plain', text);
          const pasteEvt = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt
          });
          const pasteRange = document.createRange();
          pasteRange.selectNodeContents(el);
          selection.removeAllRanges();
          selection.addRange(pasteRange);
          el.dispatchEvent(pasteEvt);
          if (textsMatchSemantically(getElementValue(el), text)) {
            syncQuillState(el, text);
            return true;
          }
        } catch {}

        // 3. Direct DOM fallback (Trusted Types safe: builds <p> blots without innerHTML).
        try {
          const allowed = el.dispatchEvent(new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'insertReplacementText',
            data: text
          }));
          if (!allowed) return textsMatchSemantically(getElementValue(el), text);
        } catch {}
        if (!el.isConnected || !isEligibleField(el) || route!==location.href || el.querySelector(EMBEDDED_CONTENT)) return false;
        if (el.classList.contains('ql-editor') || el.classList.contains('ProseMirror')) {
          const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
          const frag = document.createDocumentFragment();
          for (const line of lines) {
            const p = document.createElement('p');
            if (line.length > 0) p.textContent = line;
            else p.appendChild(document.createElement('br'));
            frag.appendChild(p);
          }
          el.replaceChildren(frag);
          syncQuillState(el, text);
        } else {
          el.innerText = text;
        }
        el.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          composed: true,
          inputType: 'insertReplacementText',
          data: text
        }));
        el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        collapseSelectionToEnd(el, selection);
        return textsMatchSemantically(getElementValue(el),text);
      }

      return false;
    }

    /* Star button positioning ------------------------------------------ */
    const FALLBACK_INPUT_SELECTORS = [
      '#prompt-textarea',
      '[role="textbox"][contenteditable]:not([contenteditable="false"])',
      'div[contenteditable]:not([contenteditable="false"])',
      'textarea'
    ];
    const FALLBACK_COMPOSER_SELECTORS = [
      '[data-testid*="composer" i]',
      '[class*="composer" i]',
      '.input-area',
      '.text-input-field',
      'input-area-v2',
      'ms-prompt-input',
      '.prompt-input-wrapper',
      'fieldset',
      'form',
      '[data-testid*="chat-input" i]',
      'rich-textarea'
    ];

    function isVisibleElement(el) {
      if (!el || !el.isConnected) return false;
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) {
        return false;
      }
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    }

    function getParentAcrossShadow(node) {
      if (!node) return null;
      if (node.parentElement) return node.parentElement;
      const rootNode = node.getRootNode?.();
      return typeof ShadowRoot === 'function' && rootNode instanceof ShadowRoot ? rootNode.host : null;
    }

    function closestAcrossShadow(startEl, selector) {
      let cur = startEl;
      while (cur) {
        try {
          const hit = cur.closest(selector);
          if (hit) return hit;
        } catch {}
        const rootNode = cur.getRootNode?.();
        cur = typeof ShadowRoot === 'function' && rootNode instanceof ShadowRoot ? rootNode.host : null;
      }
      return null;
    }

    function findComposerAnchor(targetEl) {
      if (!targetEl || !targetEl.isConnected) return targetEl;
      const tRect = targetEl.getBoundingClientRect();
      if (tRect.width === 0 && tRect.height === 0) return targetEl;

      const isReasonableContainer = el => {
        if (!el || el === document.body || el === document.documentElement || el.tagName === 'MAIN') return false;
        const cs = getComputedStyle(el);
        if ((cs.overflowY === 'auto' || cs.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 40) {
          return false;
        }
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        if (r.height > Math.max(tRect.height + 200, 300)) return false;
        if (r.width > Math.max(tRect.width + 460, tRect.width * 2)) return false;
        return r.width >= tRect.width - 4 && r.height >= tRect.height - 4;
      };

      const anchorSelectors = ds?.targetProfiles?.COMPOSER_ANCHOR_SELECTORS || FALLBACK_COMPOSER_SELECTORS;
      for (const sel of anchorSelectors) {
        const matched = closestAcrossShadow(targetEl, sel);
        if (matched && matched !== targetEl && isReasonableContainer(matched)) {
          return matched;
        }
      }

      let best = targetEl;
      let cur = getParentAcrossShadow(targetEl);
      for (let depth = 0; cur && depth < 6; depth += 1, cur = getParentAcrossShadow(cur)) {
        if (cur === document.body || cur === document.documentElement || cur.tagName === 'MAIN') break;
        if (!isReasonableContainer(cur)) continue;
        const cs = getComputedStyle(cur);
        const hasChrome =
          parseFloat(cs.borderTopWidth) > 0 ||
          parseFloat(cs.borderRadius) >= 8 ||
          (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent');
        if (hasChrome) best = cur;
      }
      return best;
    }

    let targetResizeObserver = null;
    let targetLayoutObserver = null;
    let observedTarget = null;
    let observedAnchor = null;
    let positionRafId = 0;
    let lastStarRender = null;

    const showReplies = settings => suggestedReplies?.repliesAllowed(settings, location.hostname) === true;
    let repliesEnabled = false;
    let replyLocale = 'Auto';
    // The popup only learns whether a draft exists. Keep the target and
    // its snapshot inside this document, including on optional origins.
    let popupSession = null;
    function verifiedComposer() {
      if (!siteAvailable || !builtInSite || window.top!==window || isModalOpen || busy || isQuickBusy()) return null;
      const active = getDeepActiveElement();
      if (isFieldLike(active) && !isEligibleField(active)) return null;
      const profile = ds?.targetProfiles?.getTargetProfile(location.hostname);
      const selectors = ds?.targetProfiles?.getChatInputSelectors
        ? ds.targetProfiles.getChatInputSelectors(location.hostname)
        : (ds?.targetProfiles?.PLATFORM_INPUT_SELECTORS?.[profile?.id] || ['#prompt-textarea']);
      const choices = adapter ? [adapter.composer()] : [...document.querySelectorAll(selectors.join(','))];
      const visible = choices.filter(el=>isEligibleField(el) && isVisibleElement(el) && !el.querySelector(EMBEDDED_CONTENT));
      const target = visible.length===1 && visible[0];
      if (!target || (isFieldLike(active) && fieldFrom(active)!==target)) return null;
      const r = target.getBoundingClientRect();
      return r.top<innerHeight && r.bottom>0 && r.left<innerWidth && r.right>0 ? target : null;
    }
    chrome.runtime.onMessage.addListener((message,sender,respond)=>{
      if (!['PO_PROBE_INSERT','PO_INSERT'].includes(message?.type) || sender.id!==chrome.runtime.id ||
          sender.url?.split('#')[0]!==chrome.runtime.getURL('popup/popup.html')) return;
      const fail = error=>respond({ok:false,error});
      const edit=launch?.expires>Date.now() ? launch.edit : null;
      const target = verifiedComposer();
      if (message.type==='PO_PROBE_INSERT') {
        launch=null;
        if (edit && (!isCurrentEdit(edit) || (target && edit.target!==target))) {
          popupSession=null;
          return fail('Draft changed');
        }
        popupSession = null;
        if (!target) return edit ? respond({ok:false,draft:edit.selection?.text||edit.before}) :
          fail('Open a supported chat with a visible editor.');
        const token = crypto.randomUUID();
        popupSession = {...(edit||captureEdit(target)),token,expires:Date.now()+600000};
        respond({ok:true,token,hasDraft:Boolean(popupSession.before),selection:!!edit?.selection,
          ...(edit && {draft:edit.selection?.text||edit.before})});
        return;
      }
      const session = popupSession;
      popupSession = null;
      if (!session || session.token!==message.token || Date.now()>session.expires ||
          !target || target!==session.target || !isCurrentEdit(session)) {
        return fail('The editor changed. Reopen the popup or copy the rewrite.');
      }
      if (typeof message.text!=='string' || !message.text.trim() || !applyEdit(session,message.text)) {
        return fail('Could not verify insertion. Check the editor or copy the rewrite.');
      }
      resetQuickState();
      offerInsertionUndo(target,session.before);
      respond({ok:true});
    });
    document.addEventListener('input',event=>{
      if (popupSession && popupSession.target.contains(getDeepEventTarget(event))) popupSession=null;
    },true);
    window.addEventListener('pagehide',()=>{ popupSession=null; });
    function offerInsertionUndo(target, previous) {
      const inserted = getElementValue(target);
      const route = location.href;
      toast('Inserted. Review before sending.', 'success', {
        actionLabel:'Undo', duration:10000,
        onAction:() => {
          if (!siteAvailable || isQuickBusy() || route!==location.href || !target.isConnected ||
              !isEligibleField(target) || getElementValue(target)!==inserted ||
              target.querySelector(EMBEDDED_CONTENT)) {
            toast('Draft changed. Your edits were kept.');
            return;
          }
          if (writeQuickText(target,previous)) toast('Insertion undone.');
        }
      });
    }
    const replies = suggestedReplies?.mountSuggestedReplies({
      root, readDraft: getElementValue, locale:()=>replyLocale, onInserted:offerInsertionUndo,
      insert: (target, text) => {
        if (isQuickBusy() || !siteAvailable || isModalOpen || currentTargetElement !== target ||
            !isEligibleField(target) || !isVisibleElement(target) || getElementValue(target).trim()) return false;
        target.focus({ preventScroll: true });
        if (currentTargetElement !== target || !target.isConnected || getElementValue(target).trim()) return false;
        return writeQuickText(target,text,{onlyIfEmpty:true}) && textsMatchSemantically(getElementValue(target),text);
      },
      canUse: () => repliesEnabled && siteAvailable && !isModalOpen && !isQuickBusy(),
      notify: message => toast(message, 'neutral')
    });

    function hideFloatingControls() {
      replies?.hide();
      if (positionRafId) {
        cancelAnimationFrame(positionRafId);
        positionRafId = 0;
      }
      lastStarRender = null;
      starBtn.style.display = 'none';
    }

    const reposition = () => {
      if (currentTargetElement && !isModalOpen) positionStarBtn(currentTargetElement);
    };

    function observeTarget(targetEl, anchorEl) {
      const nextTarget = targetEl && targetEl.isConnected ? targetEl : null;
      const nextAnchor = anchorEl && anchorEl.isConnected && anchorEl !== nextTarget ? anchorEl : null;
      if (nextTarget === observedTarget && nextAnchor === observedAnchor) return;
      targetResizeObserver?.disconnect();
      targetLayoutObserver?.disconnect();
      observedTarget = nextTarget;
      observedAnchor = nextAnchor;
      if (!observedTarget) return;
      if (typeof ResizeObserver === 'function') {
        try {
          targetResizeObserver ??= new ResizeObserver(reposition);
          targetResizeObserver.observe(observedTarget);
          if (observedAnchor) targetResizeObserver.observe(observedAnchor);
        } catch {}
      }
      // A margin, transform or class change can move the composer without
      // changing its size or children (notably on Chrome 140). Observe only
      // the active composer ancestry, rather than every page attribute.
      if (typeof MutationObserver === 'function') {
        targetLayoutObserver ??= new MutationObserver(reposition);
        const options = { attributes: true, attributeFilter: ['style', 'class', 'hidden'] };
        for (let node = observedTarget; node; node = getParentAcrossShadow(node)) {
          if (node instanceof Element) targetLayoutObserver.observe(node, options);
        }
      }
    }

    function collectControlRects(scanRoot, visRect) {
      if (!scanRoot?.querySelectorAll) return [];
      const rects = [];
      let nodes;
      try {
        nodes = scanRoot.querySelectorAll('button, [role="button"], [type="submit"]');
      } catch {
        return rects;
      }
      for (const el of nodes) {
        if (!isVisibleElement(el) || el === host || host.contains(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        if (r.height > 96 || r.width > Math.max(visRect.width * 0.7, 240)) continue;
        rects.push(r);
      }
      return rects;
    }

    function rectOverlapsAny(left, top, size, controlRects, pad = 4) {
      return controlRects.some(r =>
        left < r.right + pad &&
        left + size + pad > r.left &&
        top < r.bottom + pad &&
        top + size + pad > r.top
      );
    }

    function positionStarBtn(targetEl) {
      if (!targetEl || isModalOpen) return;
      // Nothing shows while focus sits in a field we must not serve (a password
      // box, say) — including when a delayed re-scan fires with it focused.
      const active = getDeepActiveElement();
      if (!siteAvailable || (!widgetEnabled && !repliesEnabled) || !targetEl.isConnected || !isEligibleField(targetEl) || (isFieldLike(active) && !isEligibleField(active))) {
        hideFloatingControls();
        return;
      }
      const style = getComputedStyle(targetEl);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
        hideFloatingControls();
        return;
      }
      const rect = targetEl.getBoundingClientRect();
      if ((rect.width === 0 && rect.height === 0) ||
          rect.bottom <= 0 ||
          rect.top >= window.innerHeight ||
          rect.right <= 0 ||
          rect.left >= window.innerWidth) {
        hideFloatingControls();
        return;
      }

      const anchorEl = findComposerAnchor(targetEl);
      observeTarget(targetEl, anchorEl);
      const anchorRect = anchorEl && anchorEl !== targetEl && isVisibleElement(anchorEl)
        ? anchorEl.getBoundingClientRect()
        : null;
      const visRect = anchorRect &&
        anchorRect.bottom > 0 &&
        anchorRect.top < window.innerHeight &&
        anchorRect.right > 0 &&
        anchorRect.left < window.innerWidth
        ? anchorRect
        : rect;

      const starSize = 34;
      const clampX = x => Math.round(Math.max(8, Math.min(window.innerWidth - starSize - 8, x)));
      const clampY = y => Math.round(Math.max(8, Math.min(window.innerHeight - starSize - 8, y)));

      const centered = visRect.top + (visRect.height - starSize) / 2;
      const minTop = visRect.top + 4;
      const maxTop = Math.max(minTop, visRect.bottom - starSize - 4);
      const centeredTop = clampY(
        visRect.height <= starSize + 12 ? centered : Math.max(minTop, Math.min(maxTop, centered))
      );
      const insideTop = clampY(
        visRect.height >= 48 ? visRect.top + 8 : visRect.top + (visRect.height - starSize) / 2
      );

      const hasRoomRight = (window.innerWidth - visRect.right) >= starSize + 14;
      const fallbackLeft = hasRoomRight
        ? clampX(visRect.right + 10)
        : clampX(visRect.right - starSize - 8);
      const fallbackTop = hasRoomRight ? centeredTop : insideTop;

      const scanRoot = closestAcrossShadow(anchorEl || targetEl, 'input-area-v2, .input-area, ms-prompt-input, form, fieldset') ||
        anchorEl ||
        getParentAcrossShadow(targetEl);
      const controlRects = collectControlRects(scanRoot, visRect);

      const candidates = [];
      if (hasRoomRight) {
        const rightOutside = clampX(visRect.right + 10);
        candidates.push({ left: rightOutside, top: centeredTop });
        const blockingRight = controlRects.filter(r =>
          rightOutside < r.right + 4 && rightOutside + starSize + 4 > r.left &&
          centeredTop < r.bottom + 4 && centeredTop + starSize + 4 > r.top
        );
        if (blockingRight.length) {
          const clearedRight = Math.round(Math.max(...blockingRight.map(r => r.right)) + 10);
          if (clearedRight <= window.innerWidth - starSize - 8) {
            candidates.push({ left: clearedRight, top: centeredTop });
          }
        }
      }
      const insideRightLeft = clampX(visRect.right - starSize - 8);
      candidates.push({ left: insideRightLeft, top: insideTop });
      if (visRect.top >= starSize + 14) {
        candidates.push({
          left: clampX(visRect.right - starSize),
          top: clampY(visRect.top - starSize - 8)
        });
      }
      let shiftLeft = insideRightLeft;
      for (let i = 0; i < 4; i++) {
        const blocker = controlRects.find(r =>
          shiftLeft < r.right + 4 && shiftLeft + starSize + 4 > r.left &&
          insideTop < r.bottom + 4 && insideTop + starSize + 4 > r.top
        );
        if (!blocker) break;
        const nextLeft = Math.round(blocker.left - starSize - 8);
        if (nextLeft < visRect.left + 8 || nextLeft >= shiftLeft) break;
        shiftLeft = clampX(nextLeft);
        candidates.push({ left: shiftLeft, top: insideTop });
      }

      const chosen = candidates.find(c => !rectOverlapsAny(c.left, c.top, starSize, controlRects)) ||
        { left: fallbackLeft, top: fallbackTop };

      if (repliesEnabled) replies?.position(targetEl, visRect, {left:chosen.left,top:chosen.top,right:chosen.left+starSize,bottom:chosen.top+starSize}, controlRects);
      if (!widgetEnabled) return;
      if (
        lastStarRender &&
        lastStarRender.target === targetEl &&
        lastStarRender.top === chosen.top &&
        lastStarRender.left === chosen.left &&
        lastStarRender.display === 'flex' &&
        starBtn.style.display === 'flex'
      ) {
        return;
      }

      if (positionRafId) cancelAnimationFrame(positionRafId);
      positionRafId = requestAnimationFrame(() => {
        positionRafId = 0;
        const activeNow = getDeepActiveElement();
        if (isModalOpen || !siteAvailable || !widgetEnabled || !targetEl.isConnected || (isFieldLike(activeNow) && !isEligibleField(activeNow))) {
          return;
        }
        starBtn.style.top = `${chosen.top}px`;
        starBtn.style.left = `${chosen.left}px`;
        starBtn.style.display = 'flex';
        lastStarRender = { target: targetEl, top: chosen.top, left: chosen.left, display: 'flex' };
      });
    }

    function getOpenShadowRoots() {
      const roots = [];
      try {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
        let node;
        while ((node = walker.nextNode())) {
          if (node !== host && node.shadowRoot) roots.push(node.shadowRoot);
        }
      } catch {}
      return roots;
    }

    function findMatchingInputInRoot(rootNode, selectors) {
      for (const selector of selectors) {
        let matches = [];
        try {
          matches = rootNode.querySelectorAll(selector);
        } catch {
          continue;
        }
        for (const el of matches) {
          if (isEligibleField(el) && isVisibleElement(el)) return el;
        }
      }
      return null;
    }

    /** The field the user most plausibly means: the focused one, else the first visible chat-like box. */
    function findChatInput() {
      const focused = fieldFrom(getDeepActiveElement());
      if (focused) return focused;
      const profile = resolveSiteProfile();
      const selectors = ds?.targetProfiles?.getChatInputSelectors
        ? ds.targetProfiles.getChatInputSelectors(profile)
        : FALLBACK_INPUT_SELECTORS;
      const lightMatch = findMatchingInputInRoot(document, selectors);
      if (lightMatch) return lightMatch;
      for (const sr of getOpenShadowRoots()) {
        const shadowMatch = findMatchingInputInRoot(sr, selectors);
        if (shadowMatch) return shadowMatch;
      }
      return null;
    }

    function autoDetectAndPosition() {
      if (!siteAvailable) return;
      const input = findChatInput();
      if (input) {
        currentTargetElement = input;
        positionStarBtn(input);
      } else {
        hideFloatingControls();
      }
    }

    function syncQuickResetWatchers() {
      if (location.href !== quickState.routeKey) {
        cancelQuickRun({ preserveRevert: false });
        if (quickState.mode !== 'idle') resetQuickState();
        else quickState.routeKey = location.href;
        return;
      }
      if (!isQuickBusy() && quickState.mode !== 'idle') {
        if (!quickState.target?.isConnected || !getElementValue(quickState.target).trim()) {
          resetQuickState();
        }
      }
    }

    function scheduleQuickSubmitResetCheck() {
      if (isQuickBusy() || quickState.mode === 'idle') return;
      const check = () => syncQuickResetWatchers();
      setTimeout(check, 80);
      setTimeout(check, 260);
    }

    /* Pages mutate constantly. Re-scan at most every 250 ms to discover new
       composers or keep the star aligned when SPAs shift layout. */
    let scanTimer = 0;
    function scheduleScan() {
      if ((!siteAvailable && !isModalOpen) || scanTimer) return;
      scanTimer = setTimeout(() => {
        scanTimer = 0;
        if (!siteAvailable && !isModalOpen) return;
        guardDraftRoute();
        ensureHost();
        syncQuickResetWatchers();
        if (!currentTargetElement?.isConnected || !isEligibleField(currentTargetElement) || !isVisibleElement(currentTargetElement)) {
          autoDetectAndPosition();
          return;
        }
        if ((widgetEnabled || repliesEnabled) && !isModalOpen) {
          const active = getDeepActiveElement();
          const activeInsideCurrent = active === currentTargetElement ||
            (active instanceof Node && currentTargetElement.contains(active));
          if (!activeInsideCurrent) {
            const preferred = findChatInput();
            if (preferred && preferred !== currentTargetElement) {
              currentTargetElement = preferred;
            }
          }
          positionStarBtn(currentTargetElement);
        }
      }, 250);
    }

    const pageObserver = new MutationObserver(scheduleScan);

    function setSiteAvailable(enabled) {
      if (origin === 'https://mail.google.com') enabled = false;
      popupSession = null;
      siteAvailable = enabled;
      if (enabled) {
        ensureHost();
        pageObserver.observe(document.documentElement, { childList: true, subtree: true });
        if (widgetEnabled || repliesEnabled) autoDetectAndPosition();
      } else {
        pageObserver.disconnect();
        observeTarget(null, null);
        clearTimeout(scanTimer);
        scanTimer = 0;
        cancelQuickRun();
        resetQuickState();
        if (isModalOpen) closeModal();
        hideFloatingControls();
        host.remove();
      }
    }
    handleSiteDisabled = () => setSiteAvailable(false);

    document.addEventListener('input', e => {
      if (isQuickWriting || isQuickBusy() || quickState.mode === 'idle') return;
      const evtTarget = getDeepEventTarget(e);
      const t = quickState.target;
      if (t && (evtTarget === t || (evtTarget instanceof Element && t.contains(evtTarget)))) {
        if (!getElementValue(t).trim()) resetQuickState();
      }
    }, true);

    // Only an explicit chord invokes a command. Ordinary spaces, Enter,
    // pasted text and untrusted keyboard events never start work.
    document.addEventListener('keydown', async e => {
      if (!e.isTrusted || e.isComposing || e.repeat || e.code !== 'Space' || !e.ctrlKey ||
          e.metaKey || e.altKey || e.shiftKey || !siteAvailable || isModalOpen || isQuickBusy()) return;
      const target = fieldFrom(getDeepEventTarget(e));
      if (!target || !isVisibleElement(target) || (adapter && adapter.composer() !== target)) return;
      const match = getElementValue(target).trim().match(/^\/(improve|shorten|review|reply|continue)(?:\s+([\s\S]+))?$/);
      if (!match) return;
      const [,command,body] = match;
      const chat = ['reply','continue'].includes(command);
      if (chat ? (!adapter || !repliesEnabled || body) : (!body || !widgetEnabled)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (chat) {
        if (!replies?.command(e,target,'/'+command)) toast('Wait for the answer, then use Replies in the composer.', 'neutral');
        return;
      }
      currentTargetElement = target;
      await openModal(body);
      if (!isModalOpen || rawInput.value !== body) return;
      if (command==='review') modal.dataset.mode='advanced';
      task.value=command==='review'?'':command;
      refreshTools();
      const framework = {shorten:'concise',review:'expert-brief'}[command];
      if (framework) {
        if (!tabsContainer.querySelector('[data-framework="' + framework + '"]')) {
          toast('This framework was removed. Choose another tab.', 'neutral');
          return;
        }
        selectFrameworkTab(framework);
        if (command==='shorten') {task.value=command;refreshTools()}
      }
      setStatus('Review your draft and click Optimize.', 'neutral');
    }, true);

    document.addEventListener('keydown', e => {
      if (e.isComposing || e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      if (!isQuickBusy() && quickState.mode !== 'idle') {
        const evtTarget = getDeepEventTarget(e);
        const active = getDeepActiveElement();
        const t = quickState.target;
        if (t && (evtTarget === t || active === t || (evtTarget instanceof Element && t.contains(evtTarget)))) {
          scheduleQuickSubmitResetCheck();
        }
      }
    }, true);

    document.addEventListener('focusin', e => {
      if (!siteAvailable) return;
      syncQuickResetWatchers();
      const evtTarget = getDeepEventTarget(e);
      const el = fieldFrom(evtTarget);
      if (el) {
        if (!isQuickBusy() && quickState.target && el !== quickState.target) resetQuickState();
        currentTargetElement = el;
        positionStarBtn(el);
      } else if (isFieldLike(evtTarget)) {
        // Focus moved into a field we do not serve (a password box): floating
        // controls must not stay pointing at the previous one.
        hideFloatingControls();
      }
    }, true);

    document.addEventListener('click', e => {
      if (!siteAvailable) return;
      const evtTarget = getDeepEventTarget(e);
      if (evtTarget instanceof Element && !host.contains(evtTarget) && !isQuickBusy() && quickState.mode !== 'idle') {
        if (evtTarget.closest('button, [role="button"], [type="submit"]')) {
          scheduleQuickSubmitResetCheck();
        }
      }
      const el = fieldFrom(evtTarget);
      if (el) {
        if (!isQuickBusy() && quickState.target && el !== quickState.target) resetQuickState();
        currentTargetElement = el;
        positionStarBtn(el);
      }
    }, true);

    /* Remember which field a right-click landed on, so the context menu can open
       the modal on it even when nothing is selected. */
    document.addEventListener('contextmenu', e => {
      lastContextTarget = fieldFrom(getDeepEventTarget(e));
    }, true);

    document.addEventListener('transitionend', e => {
      const evtTarget = getDeepEventTarget(e);
      if (evtTarget instanceof Element && host.contains(evtTarget)) return;
      reposition();
    }, true);

    window.addEventListener('scroll', reposition, { capture: true, passive: true });
    window.addEventListener('resize', reposition, { passive: true });
    window.addEventListener('popstate', syncQuickResetWatchers);
    window.addEventListener('popstate', guardDraftRoute);
    window.addEventListener('pageshow', guardDraftRoute);
    window.navigation?.addEventListener('currententrychange', guardDraftRoute);
    window.addEventListener('hashchange', syncQuickResetWatchers);

    chrome.runtime.onMessage.addListener(message => {
      if (message?.type !== 'STATE_CHANGED') return;
      const changes = message.changes || {};
      if (!builtInSite && changes.promptcraft_sites) {
        const { oldValue = [], newValue = [] } = changes.promptcraft_sites;
        if (oldValue.includes(origin) !== newValue.includes(origin)) setSiteAvailable(newValue.includes(origin));
      }
      if (changes.promptcraft_frameworks || changes.promptcraft_settings) renderFrameworkTabs();

      const next = changes.promptcraft_settings?.newValue;
      if (next) applyAdvanced(next);
      if (next?.theme) setTheme(next.theme);
      if (next?.preferredEngine) {
        setEngine(next.preferredEngine);
        quickEngineCached = next.preferredEngine;
      }
      if (next && 'quickRepairEnabled' in next) {
        quickRepairCached = next.quickRepairEnabled !== false;
      }
      if (next?.replyLocale) replyLocale = next.replyLocale;
      if (next?.variantCount != null) setVariantCount(next.variantCount);
      if (typeof next?.includePageContext === 'boolean') contextToggle.checked = next.includePageContext;
      if (next && (showReplies(next) !== repliesEnabled ||
          (next.enableFloatingWidget !== false) !== widgetEnabled)) {
        repliesEnabled = showReplies(next);
        widgetEnabled = next.enableFloatingWidget !== false;
        if (!repliesEnabled) replies?.hide();
        if (!widgetEnabled) {
          cancelQuickRun({ preserveRevert: false });
          resetQuickState();
          lastStarRender = null;
          starBtn.style.display = 'none';
        }
        if (siteAvailable && (widgetEnabled || repliesEnabled)) autoDetectAndPosition();
        else { observeTarget(null, null); hideFloatingControls(); }
      }
    });

    /* Initial state ----------------------------------------------------- */
    return (async () => {
      let stored = {};
      try {
        stored = await readPageState(['settings', 'frameworks', 'sites']);
      } catch {}
      const settings = stored.promptcraft_settings || {};
      replyLocale = settings.replyLocale || 'Auto';
      repliesEnabled = showReplies(settings);
      widgetEnabled = settings.enableFloatingWidget !== false;
      quickRepairCached = settings.quickRepairEnabled !== false;
      quickEngineCached = settings.preferredEngine || DEFAULT_ENGINE;
      setTheme(settings.theme || 'dark');
      setEngine(quickEngineCached);
      setVariantCount(settings.variantCount);
      applyAdvanced(settings);
      contextToggle.checked = Boolean(settings.includePageContext);
      if (settings.autoFramework) activeFramework = 'auto';
      else if (settings.preferredFramework) activeFramework = settings.preferredFramework;
      refreshPlatformIdentity();
      if (builtInSite || (stored.promptcraft_sites || []).includes(origin)) setSiteAvailable(true);
      await renderFrameworkTabs({ frameworks: stored.promptcraft_frameworks, settings });
      if (siteAvailable && (widgetEnabled || repliesEnabled)) {
        setTimeout(autoDetectAndPosition, 800);
        setTimeout(autoDetectAndPosition, 2000);
      }
    })();
  }
})();
