export { repliesAllowed } from './suggested-replies.js';
import { recoverReplies, REPLY_INTENTS, replyDirection, REPLY_PORT, REPLY_HOSTS, REPLY_INTENT_LABELS, continuationText, byteLength, validateReplyContext, validateSuggestedReplies, extractConversationContext, generateContextualSuggestions } from './suggested-replies.js';

// Live-host selectors are candidates; fail closed on ambiguous roots/editors.
const PERPLEXITY_ADAPTER = [
  '#ask-input[contenteditable]:not([contenteditable="false"]),#ask-input,textarea[placeholder*="Ask" i],textarea[placeholder*="Follow" i]',
  'main,[role="main"]',
  '[data-testid*="user" i],h1[class*="query" i],[class*="QueryText" i]',
  '[data-testid*="answer" i],.prose,[class*="Answer" i] .markdown',
  'button[aria-label*="Stop" i],button[data-testid*="stop" i]'
];
const ADAPTERS = {
  'chatgpt.com': ['#prompt-textarea,textarea[data-id="root"]','main','[data-message-author-role="user"]','[data-message-author-role="assistant"]','button[data-testid="stop-button"]'],
  'chat.openai.com': ['#prompt-textarea,textarea[data-id="root"]','main','[data-message-author-role="user"]','[data-message-author-role="assistant"]','button[data-testid="stop-button"]'],
  'gemini.google.com': ['rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]),div.ql-editor.textarea[contenteditable]:not([contenteditable="false"]),textarea[aria-label*="Enter a prompt" i]','chat-window,main','user-query','model-response','button[aria-label*="Stop response" i],button[aria-label*="Stop" i]'],
  'aistudio.google.com': ['ms-autosize-textarea textarea,textarea[aria-label*="Type something" i],textarea[aria-label*="Enter a prompt" i]','ms-chat-session,main','ms-chat-turn[data-turn-role="User"],[data-turn-role="User"]','ms-chat-turn[data-turn-role="Model"],[data-turn-role="Model"]','button[aria-label*="Stop" i]'],
  'claude.ai': ['.ProseMirror[contenteditable]:not([contenteditable="false"]),[data-testid="chat-input"][contenteditable]:not([contenteditable="false"])','main','[data-testid="user-message"]','.font-claude-message,.font-claude-response,[data-is-streaming]','button[aria-label*="Stop" i]'],
  'perplexity.ai': PERPLEXITY_ADAPTER,
  'www.perplexity.ai': PERPLEXITY_ADAPTER,
  'chat.deepseek.com': ['textarea#chat-input,textarea[placeholder*="DeepSeek" i],textarea[placeholder*="Message" i]','main,[role="main"],#root','.ds-message[data-role="user"],[class*="user-message" i],[data-um-id]','.ds-markdown,.ds-message[data-role="assistant"]','button[aria-label*="Stop" i],[class*="stop-btn" i]'],
  'chat.mistral.ai': ['div.ProseMirror[contenteditable]:not([contenteditable="false"]),textarea[placeholder*="Mistral" i],textarea[placeholder*="Ask" i]','main,[role="main"]','[data-message-author-role="user"],[data-testid*="user-message" i]','[data-message-author-role="assistant"],[data-testid*="assistant-message" i]','button[aria-label*="Stop" i],button[data-testid*="stop" i]'],
  'grok.com': ['div.ProseMirror[contenteditable]:not([contenteditable="false"]),textarea[aria-label*="Grok" i],textarea[placeholder*="Ask" i],textarea[placeholder*="What" i]','main,[role="main"]','[data-testid*="user-message" i],[data-message-author="user"],.message-bubble.items-end','[data-testid*="assistant-message" i],[data-message-author="assistant"],.response-content-markdown','button[aria-label*="Stop" i]'],
  'copilot.microsoft.com': ['#userInput,textarea[placeholder*="Copilot" i],textarea[placeholder*="Message" i]','main,[role="main"]','[data-content="user-message"],[data-testid="user-message"]','[data-content="ai-message"],[data-testid="ai-message"]','button[aria-label*="Stop" i]'],
  'poe.com': ['textarea[class*="GrowingTextArea" i],textarea[placeholder*="Talk to" i],textarea[placeholder*="Start a new chat" i]','main,[role="main"]','[class*="Message_humanMessageBubble" i],[data-author="human"]','[class*="Message_botMessageBubble" i],[data-author="bot"]','button[aria-label*="Stop" i],button[class*="StopButton" i]']
};
const intersects = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const viewport = () => ({left:0,top:0,right:innerWidth,bottom:innerHeight});
const visible = e => !!(e?.isConnected && !e.closest('[hidden],[aria-hidden="true"],inert,[inert]') && e.getClientRects().length && typeof e.checkVisibility === 'function' && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
const onScreen = e => visible(e) && intersects(e.getBoundingClientRect(),viewport());

export function createReplyAdapter(hostname) {
  const cfg = ADAPTERS[hostname];
  if (!cfg || !REPLY_HOSTS.includes(hostname)) return null;
  return {
    composer() {
      const list = [...document.querySelectorAll(cfg[0])].filter(e => onScreen(e) && (e.tagName==='TEXTAREA' || e.isContentEditable));
      return list.length === 1 ? list[0] : null;
    },
    threadRoot() {
      const roots = [...document.querySelectorAll(cfg[1])].filter(visible);
      if (roots.length === 1) return roots[0];
      // Multiple main landmarks are common. Resolve only a unique root with
      // host-specific turn markers; never fall back to document/body.
      const selector=cfg[2]+','+cfg[3];
      const candidates=roots.filter(root=>root.querySelector(selector));
      return candidates.length===1 ? candidates[0] : null;
    },
    turns() {
      const root = this.threadRoot();
      if (!root) return [];
      const selector = cfg[2]+','+cfg[3];
      const nodes = [...root.querySelectorAll(selector)];
      if (nodes.length > 500) return [];
      if (nodes.some(e => e.matches(cfg[2]) && e.matches(cfg[3]))) return [];
      return nodes.filter(e => !e.parentElement?.closest(selector) && !e.closest('nav,aside,[aria-hidden="true"],[hidden]') && e.matches(cfg[2]) !== e.matches(cfg[3]))
        .map(element=>({element,role:element.matches(cfg[2])?'user':'assistant'}));
    },
    streaming() { return [...document.querySelectorAll(cfg[4])].some(visible); },
    relevant(records) {
      const selector = cfg[2]+','+cfg[3];
      const hasTurn = n => n?.nodeType === 1 && (n.matches(selector) || n.querySelector(selector));
      return records.some(r => {
        const el = r.target?.nodeType === 1 ? r.target : r.target?.parentElement;
        return Boolean(el?.closest(selector) || (r.type === 'childList' &&
          [...r.addedNodes, ...r.removedNodes].some(hasTurn)));
      });
    }
  };
}

// Sample both edges as well as the middle; a partially covered text range is
// not eligible. Hit testing is conservative, not pixel-perfect occlusion proof.
function visibleRangeSamples(parent,r) {
  const dx=Math.min(1,r.width/4),dy=Math.min(1,r.height/4);
  const xs=[r.left+dx,(r.left+r.right)/2,r.right-dx];
  const ys=[r.top+dy,(r.top+r.bottom)/2,r.bottom-dy];
  return xs.every(x=>ys.every(y=>parent.contains(document.elementFromPoint(x,y))));
}

// Read complete visible text nodes, or individually verified complete words
// from a partly clipped node. Never transmit an off-screen or clipped word.
// A fixed range-check budget and tail limit prevent pathological scans.
function visibleText(element, remaining) {
  if (!onScreen(element)) return '';
  const walker = document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
  let value='', node, scanned=0, wordBudget=600;
  while ((node=walker.nextNode()) && scanned++<1200) {
    const p=node.parentElement;
    if (!p || !visible(p) || p.closest('button,[role="button"],textarea,input,[contenteditable="true"],[aria-hidden="true"],script,style,nav,aside,[hidden],svg,figure,[data-testid*="attachment" i],a[download]')) continue;
    const bounds=viewport();
    for(let a=p;a;a=a.parentElement) {
      const s=getComputedStyle(a), r=a.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) { bounds.left=Math.max(bounds.left,r.left); bounds.right=Math.min(bounds.right,r.right); }
      if (/(auto|scroll|hidden|clip)/.test(s.overflowY)) { bounds.top=Math.max(bounds.top,r.top); bounds.bottom=Math.min(bounds.bottom,r.bottom); }
    }
    const range=document.createRange(); range.selectNodeContents(node);
    const rects=[...range.getClientRects()];
    const fullyVisible=r=>r.width>0 && r.height>0 && r.left>=bounds.left && r.right<=bounds.right &&
      r.top>=bounds.top && r.bottom<=bounds.bottom && visibleRangeSamples(p,r);
    if(!rects.length)continue;
    const append=text=>{
      const clean=text.replace(/\s+/g,' ').trim();
      if(clean&&byteLength(value+(value?' ':'')+clean)<=remaining)value+=(value?' ':'')+clean;
    };
    if(rects.every(fullyVisible)&&byteLength(node.data)<=remaining){append(node.data);continue;}
    // For a partly visible paragraph, consider only whole words whose own
    // rendered ranges pass the same clipping and occlusion checks.
    if(!wordBudget||!rects.some(r=>intersects(r,bounds)))continue;
    const offset=Math.max(0,node.length-16000);
    const tail=node.data.slice(offset);
    const words=[...tail.matchAll(/\S+/g)].slice(-wordBudget);
    for(const word of words){
      if(wordBudget--<=0)break;
      if(offset>0&&word.index===0)continue; // may begin mid-word
      if(byteLength(word[0])>remaining)continue;
      range.setStart(node,offset+word.index);
      range.setEnd(node,offset+word.index+word[0].length);
      const pieces=[...range.getClientRects()];
      if(pieces.length&&pieces.every(fullyVisible))append(range.toString());
    }
  }
  return value;
}

export function visibleAnswer(adapter) {
  if (!adapter || adapter.streaming()) return null;
  const latest = adapter.turns().at(-1);
  if (latest?.role !== 'assistant') return null;
  const text = visibleText(latest.element, 4000);
  if (!validateReplyContext([{role:'assistant',text}])) return null;
  return { element:latest.element, signature:text, route:location.href };
}

// Rank only text that passed the visibility checks. Preserve sentence order.
export function relevantExcerpt(text, budget) {
  if (byteLength(text)<=budget) return text;
  const parts=text.split(/(?<=[.!?])\s+/);
  const scored=parts.map((piece,i)=>({piece,i,rank:
    /\b(?:must|never|avoid|do not|only|agreed|decided|pending|remaining|blocked|next|deadline|required)\b|\?/i.test(piece) ? 3 :
    i===parts.length-1 ? 2 : i===0 ? 1 : 0}));
  const keep=[];
  for (const p of scored.sort((a,b)=>b.rank-a.rank||b.i-a.i)) {
    const size=byteLength(p.piece)+(keep.length?1:0);
    if (size<=budget) {keep.push(p);budget-=size;}
  }
  if (keep.length) return keep.sort((a,b)=>a.i-b.i).map(p=>p.piece).join(' ');
  const words=text.split(/\s+/), tail=[];
  for (const word of words.reverse()) {
    const size=byteLength(word)+(tail.length?1:0);
    if(size>budget) break;
    tail.unshift(word);budget-=size;
  }
  return tail.join(' ');
}

export function visibleReplySnapshot(adapter) {
  const turns=adapter.turns(), latest=turns.at(-1);
  if (latest?.role!=='assistant') return null;
  let remaining=4000;
  const context=[];
  for(const t of turns.slice(-6).reverse()) {
    // Reserve space for the user's goal when a long answer would crowd it out.
    const budget = !context.length && turns.length>1 ? 2600 :
      context.length===1 && turns.length>2 ? Math.max(1,remaining-400) : remaining;
    const visible = visibleText(t.element,4000);
    if (visible && !validateReplyContext([{role:'assistant',text:visible}])) return null;
    const text=relevantExcerpt(visible,budget);
    if (!context.length && !text) return null;
    if (text) { context.unshift({role:t.role,text}); remaining-=byteLength(text); }
    if (remaining<=0) break;
  }
  if (!validateReplyContext(context)) return null;
  return {element:latest.element,context,signature:JSON.stringify(context)};
}

// Snapshot equality is deliberately identity + visible slice. Scrolling may
// hide an existing batch but cannot authorize a new request by itself.
export function sameReplySnapshot(a,b) {
  return Boolean(a && b && a.element === b.element && a.signature === b.signature);
}
export function chooseReplyDockPosition({anchor,star,width,height,bounds,blockers,preferred,clear=()=>true}) {
  if(width<=0||height<=0)return null;
  const candidates=[[anchor.right-width,anchor.top-height-8],[star.right+6,star.top],[star.left-width-6,star.top],
    [anchor.right+8,anchor.top],[anchor.left-width-8,anchor.top],[star.left,star.top-height-8],[star.left,star.bottom+8]];
  if(preferred)candidates.unshift(preferred);
  for(const [left,top] of candidates) {
    const r={left,top,right:left+width,bottom:top+height};
    if(r.left>=bounds.left+8 && r.top>=bounds.top+8 && r.right<=bounds.right-8 && r.bottom<=bounds.bottom-8 &&
        !blockers.some(o=>intersects(r,o)) && clear(r)) return r;
  }
  return null;
}

// Rich-text attachments and mentions can be drafts even without visible text.
export function isEmptyReplyComposer(target, readDraft) {
  return Boolean(target?.isConnected && !target.disabled && !target.readOnly &&
    target.getAttribute('aria-disabled') !== 'true' && target.getAttribute('aria-readonly') !== 'true' &&
    !String(readDraft(target) ?? '').trim() &&
    !target.querySelector('img,video,audio,[contenteditable="false"],[data-mention],[data-attachment]'));
}
export function insertReplyIntoEmptyComposer(adapter, expected, text, readDraft, insert) {
  const target = adapter.composer();
  return target === expected && isEmptyReplyComposer(target, readDraft) && Boolean(insert(target, text));
}

// A suggestion is optional: respect editor vetoes rather than forcing a DOM
// replacement. Never switch targets, emulate Enter, or attempt a second write.
export function insertEmptyReplyText(target, text, {readDraft, eligible, matches, command}) {
  const writable = () => eligible(target) && isEmptyReplyComposer(target, el => {
    const draft = readDraft(el);
    if (!command) return draft;
    return ['/reply','/continue'].includes(command) && String(draft || '').trim() === command ? '' : 'changed';
  });
  if (!writable()) return false;
  try {
    target.focus({preventScroll:true});
    const doc = target.ownerDocument;
    if (!writable() || doc.activeElement !== target) return false;
    const native = target.tagName === 'TEXTAREA' || target.tagName === 'INPUT';
    if (!native && !target.isContentEditable) return false;
    const intent = new InputEvent('beforeinput', {
      bubbles:true, composed:true, cancelable:true, inputType:'insertText', data:text
    });
    if (!target.dispatchEvent(intent) || !writable() || doc.activeElement !== target) return false;
    if (native) {
      const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
      if (!setter) return false;
      setter.call(target,text);
      target.dispatchEvent(new InputEvent('input',{bubbles:true,composed:true,inputType:'insertText',data:text}));
    } else {
      const selection = doc.getSelection(), range = doc.createRange();
      range.selectNodeContents(target);
      selection.removeAllRanges(); selection.addRange(range);
      if (!writable() || doc.activeElement !== target) return false;
      doc.execCommand('insertText',false,text);
    }
    return Boolean(target.isConnected && matches(readDraft(target),text));
  } catch { return false; }
}

export function mountSuggestedReplies({root,readDraft,insert,canUse,notify,locale=()=>'Auto',onInserted}, {
  adapter=createReplyAdapter(location.hostname),
  connect=()=>chrome.runtime.connect({name:REPLY_PORT})
}={}) {
  if(!adapter)return null;
  const dock=document.createElement('div');dock.className='pc-suggested-replies';dock.hidden=true;
  dock.setAttribute('role','group');dock.setAttribute('aria-label','Suggested Replies');
  const toggle=document.createElement('button'), items=document.createElement('div'), status=document.createElement('span');
  toggle.type='button';toggle.className='pc-sr-chip';toggle.textContent='Replies';
  toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label','Enable Suggested Replies');
  items.className='pc-sr-items';items.setAttribute('role','group');items.setAttribute('aria-label','Suggested replies');
  status.className='pc-sr-status';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  const expand=document.createElement('button');expand.type='button';expand.className='pc-sr-chip';expand.textContent='4';
  items.id='pc-suggested-reply-items';
  expand.hidden=true;expand.setAttribute('aria-label','Expand suggested replies');expand.setAttribute('aria-controls',items.id);expand.setAttribute('aria-expanded','false');
  const localContinue = button('Continue', () => {
    const target = geometry?.target;
    if (!target || !canUse() || dock.hidden || document.hidden || !document.hasFocus() ||
        !consentPanel.hidden || adapter.composer() !== target || !isEmptyReplyComposer(target,readDraft)) return;
    if (adapter.streaming()) { problem('Wait for the response to finish.'); return; }
    const snapshot = snapshotNow();
    const text = continuationText(snapshot?.context || [],locale());
    if (pending || timer) { cancel(); lastAttempt=null; state=cache?'ready':'idle'; render(); }
    if (!insertReplyIntoEmptyComposer(adapter,target,text,readDraft,insert)) problem('Could not insert. Check your draft.');
    else if(onInserted) onInserted(target,''); else notify?.('Continuation inserted. Review and send manually.');
  });
  localContinue.classList.add('pc-sr-local');
  localContinue.title='Insert a continuation locally, without a model request';

  const localContextAction = button('Next prompt', () => {
    const target = geometry?.target;
    if (!target || !canUse() || dock.hidden || document.hidden || !document.hasFocus() ||
        !consentPanel.hidden || adapter.composer() !== target || !isEmptyReplyComposer(target,readDraft)) return;
    if (adapter.streaming()) { problem('Wait for the response to finish.'); return; }
    const snapshot = snapshotNow();
    const ctx = extractConversationContext(snapshot?.context || []);
    const promptObj = ctx.suggestedPrompts?.[0];
    const text = promptObj?.text || continuationText(snapshot?.context || [], locale());
    if (pending || timer) { cancel(); lastAttempt=null; state=cache?'ready':'idle'; render(); }
    if (!insertReplyIntoEmptyComposer(adapter, target, text, readDraft, insert)) problem('Could not insert. Check your draft.');
    else if(onInserted) onInserted(target, ''); else notify?.(`Suggested (${promptObj?.category || 'Next step'}): ${text}`);
  });
  localContextAction.classList.add('pc-sr-local', 'pc-sr-smart-context');
  localContextAction.title='Insert a context-aware next prompt based on the chat history';

  dock.append(toggle,expand,items,localContextAction,localContinue,status);root.append(dock);
  // User-opened, non-modal extension-owned disclosure. Native confirm() can
  // be suppressed by browsers/hosts, and the old mock bypassed that path.
  const consentPanel=document.createElement('section');
  consentPanel.className='pc-sr-consent';consentPanel.hidden=true;
  consentPanel.setAttribute('role','dialog');
  consentPanel.setAttribute('aria-labelledby','pc-sr-consent-title');
  consentPanel.setAttribute('aria-describedby','pc-sr-consent-description');
  const consentTitle=document.createElement('strong');
  consentTitle.id='pc-sr-consent-title';consentTitle.textContent='Enable Suggested Replies?';
  const disclosure=document.createElement('p');disclosure.id='pc-sr-consent-description';
  const consentActions=document.createElement('div');consentActions.className='pc-sr-consent-actions';
  const allow=document.createElement('button'), decline=document.createElement('button');
  allow.type=decline.type='button';allow.className=decline.className='pc-sr-chip';
  allow.classList.add('pc-sr-allow');decline.classList.add('pc-sr-decline');
  allow.textContent='Allow';decline.textContent='Cancel';
  consentActions.append(decline,allow);consentPanel.append(consentTitle,disclosure,consentActions);
  root.append(consentPanel);
  let port=null,enabled=false,route=location.href,geometry=null,threadAtConsent=null,composerAtConsent=null,
    timer=0,requestTimer=0,handshake=0,surfaceTimer=0,threadObserver=null,surfaceObserver=null,
    state='idle',pending=null,cache=null,lastAttempt=null,stable=null,streaming=false,retryAt=0,collapsed=false,
    renderedState=null,renderedBatch=null,renderedEnabled=false,threadTimer=0,consentModel='';
  // The preview is explicit and keyboard accessible. Its buttons use the same
  // insertion guard as compact chips, including a fresh context comparison.
  const preview = document.createElement('section');
  preview.className='pc-sr-consent pc-sr-preview';
  preview.hidden=true;
  preview.id='pc-sr-preview';
  preview.setAttribute('role','dialog');
  preview.setAttribute('aria-label','Review suggestions');
  root.append(preview);
  const view = button('Preview', () => showPreview());
  view.classList.add('pc-sr-view');
  view.setAttribute('aria-controls',preview.id);
  view.setAttribute('aria-expanded','false');
  view.title='Read complete replies. Use arrow keys to choose and Enter to insert.';
  view.hidden=true;
  dock.append(view);
  function snapshotNow() {
    const wasOpen = !preview.hidden;
    // Prevent this extension's own overlay from changing the visibility test.
    if (wasOpen) preview.style.pointerEvents='none';
    try { return visibleReplySnapshot(adapter); }
    finally { if (wasOpen) preview.style.pointerEvents=''; }
  }
  function closePreview(restore=false) {
    preview.hidden=true;
    preview.replaceChildren();
    view.setAttribute('aria-expanded','false');
    if (restore) (view.hidden ? toggle : view).focus({preventScroll:true});
  }
  function showPreview(index=0) {
    if (!enabled || !cache || state!=='ready' || !valid() || adapter.streaming() ||
        !sameReplySnapshot(cache,snapshotNow())) return;
    const heading=document.createElement('strong');
    heading.textContent='Choose a draft';
    const hint=document.createElement('span');
    hint.textContent='↑ ↓ to choose · Enter to insert · Esc to close';
    preview.replaceChildren(heading,hint);
    const choices=[...items.querySelectorAll('[data-direction],.pc-sr-continue')];
    for (const original of choices) {
      const copy=button(original.textContent,()=>{
        closePreview();
        insertFromPreview?.(original.textContent);
      });
      copy.setAttribute('aria-label', original.getAttribute('aria-label'));
      if(original.dataset.direction)copy.dataset.direction=original.dataset.direction;
      else copy.classList.add('pc-sr-continue');
      preview.append(copy);
    }
    preview.append(button('Close',()=>closePreview(true)));
    preview.hidden=false;
    view.setAttribute('aria-expanded','true');
    preview.querySelectorAll('button')[index]?.focus({preventScroll:true});
  }
  function moveChoice(event, container) {
    const options=[...container.querySelectorAll('[data-direction],.pc-sr-continue')];
    const index=options.indexOf(event.target);
    if (index<0) return;
    if (container===items && event.key===' ' && event.shiftKey) {
      event.preventDefault();showPreview(index);return;
    }
    const change={ArrowDown:1, ArrowRight:1, ArrowUp:-1, ArrowLeft:-1}[event.key];
    if (!change) return;
    event.preventDefault(); event.stopPropagation();
    options[(index+change+options.length)%options.length].focus();
  }
  preview.addEventListener('keydown',e=>{
    if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePreview(true);}
    else moveChoice(e,preview);
  });
  items.addEventListener('keydown',e=>moveChoice(e,items));
  let insertFromPreview=null;
  let requestLimit=32000;
  let destination='OpenRouter', preferred=null, drag=null, moved=false;
  toggle.style.touchAction='none';
  toggle.addEventListener('pointerdown',e=>{
    if(e.button!==0 || !e.isTrusted)return;
    moved=false;
    drag={x:e.clientX,y:e.clientY,left:dock.offsetLeft,top:dock.offsetTop};
    toggle.setPointerCapture(e.pointerId);
  });
  toggle.addEventListener('pointermove',e=>{
    if(!drag)return;
    const dx=e.clientX-drag.x, dy=e.clientY-drag.y;
    if(!moved && Math.hypot(dx,dy)<5)return;
    moved=true;
    preferred=[drag.left+dx,drag.top+dy];
    dock.style.left=preferred[0]+'px';dock.style.top=preferred[1]+'px';
  });
  toggle.addEventListener('lostpointercapture',()=>{drag=null;if(moved)place();});
  const announce=text=>{status.textContent=text;toggle.title=(enabled?'Visible chat excerpts go to '+destination+'. ':'')+text;};
  const problem=text=>{announce(text);notify?.(text);};
  const valid=()=>canUse()&&!document.hidden&&document.hasFocus()&&location.href===route&&geometry&&
    adapter.composer()===geometry.target&&geometry.target===composerAtConsent&&adapter.threadRoot()===threadAtConsent;

  function close(message='Suggested Replies off.') {
    closePreview();view.hidden=true;insertFromPreview=null;
    const p=port;port=null;enabled=false;consentModel='';consentPanel.hidden=true;
    for(const id of [timer,requestTimer,handshake,surfaceTimer,threadTimer])clearTimeout(id);
    timer=requestTimer=handshake=surfaceTimer=threadTimer=0;
    threadObserver?.disconnect();surfaceObserver?.disconnect();threadObserver=surfaceObserver=null;
    pending=null;cache=null;stable=null;lastAttempt=null;streaming=false;threadAtConsent=composerAtConsent=null;
    state='idle';collapsed=false;retryAt=0;
    renderedState=null;renderedBatch=null;renderedEnabled=false;items.replaceChildren();
    toggle.textContent='Replies';toggle.setAttribute('aria-pressed','false');toggle.setAttribute('aria-label','Enable Suggested Replies');
    announce(message);try{p?.disconnect();}catch{}place();
  }
  function button(text,action,disabled=false) {
    const b=document.createElement('button');b.type='button';b.className='pc-sr-chip';b.textContent=text;b.title=text;
    b.setAttribute('aria-label',text);b.disabled=disabled;
    b.addEventListener('click',e=>{if(e.isTrusted)action();});return b;
  }
  function cancel() {
    clearTimeout(timer);clearTimeout(requestTimer);timer=requestTimer=0;stable=null;
    if(pending){pending=null;try{port?.postMessage({type:'cancel'});}catch{}}
  }
  function render() {
    const batch=cache;
    if(renderedEnabled===enabled && renderedState===state && renderedBatch===batch){place();return;}
    const focus=items.getRootNode().activeElement;
    const hadItemFocus=items.contains(focus);
    closePreview();
    renderedEnabled=enabled;renderedState=state;renderedBatch=batch;
    items.replaceChildren();
    if(enabled&&state==='loading')for(let i=0;i<3;i++)items.append(button('…',()=>{},true));
    insertFromPreview=text=>insertChoice(text,true);
    function insertChoice(text,fromPreview=false) {
      if(!valid()||dock.hidden||(!fromPreview&&items.hidden)||adapter.streaming()||cache!==batch||state!=='ready')return;
      if(!sameReplySnapshot(batch,snapshotNow())){state='empty';render();announce('Context changed. Retry.');return;}
      const target=adapter.composer();
      if(target!==geometry.target||!isEmptyReplyComposer(target,readDraft)){
        notify('Existing draft preserved. Clear it before inserting a reply.');return;
      }
      if(insertReplyIntoEmptyComposer(adapter,target,text,readDraft,insert)){announce('Reply inserted. Review and send manually.');if(onInserted) onInserted(target,''); else notify('Suggested reply inserted.');}
      else notify('Insertion not confirmed. Check your composer.');
    }
    if(enabled&&state==='ready'&&batch)for(const intent of REPLY_INTENTS){
      const reply=batch.replies.find(r=>r.intent===intent);
      const refresh=button(reply?'↻':'Retry '+REPLY_INTENT_LABELS[intent],()=>{
        if(!valid() || cache!==batch || pending || !sameReplySnapshot(batch,snapshotNow()))return;
        if(Date.now()<retryAt){notify('Try again in '+Math.ceil((retryAt-Date.now())/1000)+' seconds.');return;}
        const id=crypto.randomUUID();
        pending={...batch,id,replace:intent};
        state='loading';render();
        requestTimer=setTimeout(()=>{
          if(pending?.id===id){cancel();state='ready';render();problem('Timed out. Original suggestions kept.');}
        },requestLimit);
        try{port.postMessage({type:'generate',id,route,turns:batch.context,regenerate:intent});}
        catch{close('Connection unavailable.');}
      });
      if (!reply) { items.append(refresh); continue; }
      const choice=button(reply.text,()=>insertChoice(reply.text));
      const label=reply.intent==='advance' ? replyDirection(batch.context).label : REPLY_INTENT_LABELS[reply.intent]||reply.intent;
      choice.dataset.direction=label;
      choice.title=label+': '+reply.text;
      choice.setAttribute('aria-label',choice.title);
      refresh.title='Regenerate this '+label.toLowerCase()+' suggestion';
      refresh.setAttribute('aria-label','Regenerate '+label.toLowerCase()+' suggestion');
      refresh.classList.add('pc-sr-refresh');
      const pair=document.createElement('span');pair.className='pc-sr-pair';
      pair.append(choice,refresh);items.append(pair);
    }
    if(enabled&&state==='ready'&&batch){
      const text=continuationText(batch.context,locale());
      const plain=button(text,()=>insertChoice(text));
      plain.classList.add('pc-sr-continue');
      plain.title='Insert a simple continuation without another model request';
      items.append(plain);
    }
    if(enabled&&['error','empty','rate'].includes(state))items.append(button(state==='rate'?'Cooldown / retry':'Retry',()=>{
      if(Date.now()<retryAt){announce('Cooldown active. Retry later.');return;}
      cancel();state='idle';lastAttempt=null;cache=null;render();consider();
    }));
    expand.textContent=String(items.querySelectorAll('button:not(.pc-sr-refresh)').length);
    place();
    if(hadItemFocus&&!dock.hidden)toggle.focus({preventScroll:true});
  }
  function place() {
    if(!geometry||!canUse()||document.hidden||adapter.composer()!==geometry.target||
        !isEmptyReplyComposer(geometry.target,readDraft)){closePreview();dock.hidden=true;return;}
    const {anchor,star,controls}=geometry;
    const focused=items.getRootNode().activeElement;
    const hadItemFocus=items.contains(focused);
    const blockers=[anchor,star,...controls,...adapter.turns().filter(t=>onScreen(t.element)).map(t=>t.element.getBoundingClientRect())];
    dock.hidden=false;dock.style.visibility='hidden';
    const clear=r=>[[r.left+2,r.top+2],[r.right-2,r.top+2],[(r.left+r.right)/2,(r.top+r.bottom)/2],
      [r.left+2,r.bottom-2],[r.right-2,r.bottom-2]].every(([x,y])=>
      !document.elementFromPoint(x,y)?.closest('button,a,input,textarea,[role="button"],[contenteditable="true"],nav,aside'));
    for(const layout of ['full','vertical','compact']){
      if(collapsed&&layout!=='compact')continue;
      dock.classList.toggle('is-vertical',layout==='vertical');items.hidden=layout==='compact';
      view.hidden = !(enabled && state==='ready' && cache && !items.hidden);
      localContinue.hidden = !items.hidden && Boolean(items.querySelector('.pc-sr-continue'));
      localContextAction.hidden = !items.hidden && Boolean(items.querySelector('[data-direction]'));
      expand.hidden=!(enabled&&items.hidden&&items.childElementCount);
      expand.setAttribute('aria-expanded',String(!items.hidden));
      const r=chooseReplyDockPosition({anchor,star,width:dock.offsetWidth,height:dock.offsetHeight,bounds:viewport(),blockers,preferred,clear});
      if(r && dock.scrollWidth <= dock.offsetWidth + 1){
        dock.style.left=r.left+'px';dock.style.top=r.top+'px';dock.style.visibility='visible';
        if(hadItemFocus&&items.hidden&&!expand.hidden)expand.focus({preventScroll:true});
        return;
      }
    }
    closePreview();dock.hidden=true;dock.style.visibility='visible';
  }

  function consider() {
    if(!enabled || !isEmptyReplyComposer(geometry?.target,readDraft))return;
    if(!valid()){close('Conversation changed or tab inactive. Enable again.');return;}
    if(adapter.streaming()){
      if(!streaming){cancel();cache=null;lastAttempt=null;state='idle';render();}
      streaming=true;return;
    }
    streaming=false;
    const current=snapshotNow();
    if(!current){
      cancel();cache=null;state='empty';render();
      announce('No eligible visible response. Scroll to the latest reply and select Retry. Sensitive text is excluded.');
      return;
    }
    if(sameReplySnapshot(pending,current))return;
    if(pending){cancel();state='idle';}
    if(sameReplySnapshot(cache,current)){state='ready';render();return;}
    if(cache){cache=null;state='idle';}
    // A changed answer during cooldown, or a restored answer after cancellation,
    // needs a manual way forward. Never repeat a request merely on scroll.
    if(Date.now()<retryAt){
      state='rate';render();announce('Cooldown active. Retry in '+Math.ceil((retryAt-Date.now())/1000)+' seconds.');return;
    }
    if(sameReplySnapshot(lastAttempt,current)){
      if(state==='idle')state='empty';
      render();return;
    }
    if(sameReplySnapshot(stable,current)&&timer)return;
    clearTimeout(timer);stable=current;
    timer=setTimeout(()=>{
      timer=0;
      if(!enabled||!valid()){if(port)close('Conversation changed or tab inactive.');return;}
      if(adapter.streaming()){consider();return;}
      const next=snapshotNow();
      if(!sameReplySnapshot(stable,next)){stable=null;state='empty';render();announce('Visible context changed. Retry.');return;}
      place();if(dock.hidden){stable=null;state='empty';render();return;}
      const id=crypto.randomUUID();pending={...next,id};lastAttempt=next;stable=null;cache=null;
      state='loading';render();
      requestTimer=setTimeout(()=>{
        if(pending?.id!==id)return;
        cancel();state='error';render();announce('Request timed out. Retry.');
      },requestLimit);
      try{port.postMessage({type:'generate',id,route,turns:next.context});}
      catch{close('Connection unavailable.');}
    },1500);
  }
  function syncSurface() {
    if(!port)return;
    if(!valid()){close('Conversation changed or tab inactive. Enable again.');return;}
    if(enabled&&adapter.streaming()!==streaming)consider();
  }
  function observe() {
    threadObserver=new MutationObserver(records=>{
      if(!adapter.relevant(records)||threadTimer)return;
      threadTimer=setTimeout(()=>{threadTimer=0;consider();},100);
    });
    threadObserver.observe(threadAtConsent,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','aria-hidden','aria-busy']});
    // A stop control can be outside the conversation root. Watch only
    // structure/indicator attributes there; no text extraction in this watcher.
    surfaceObserver=new MutationObserver(()=>{
      if(surfaceTimer)return;
      surfaceTimer=setTimeout(()=>{surfaceTimer=0;syncSurface();},100);
    });
    surfaceObserver.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['aria-label','aria-busy','data-testid','hidden','disabled']});
  }
  document.addEventListener('input',e=>{
    if(!geometry || !(e.target===geometry.target || geometry.target.contains(e.target)))return;
    if(!isEmptyReplyComposer(geometry.target,readDraft)){
      closePreview();
      if(!consentPanel.hidden)close();
      if(pending || timer){cancel();lastAttempt=null;state=cache?'ready':'idle';render();}
      dock.hidden=true;
    }else{place();if(enabled)consider();}
  },true);
  toggle.addEventListener('click',e=>{
    if(moved && e.detail){moved=false;return;}
    if(!e.isTrusted)return;
    if(port){close();return;}
    beginConsent();
  });
  function beginConsent() {
    if(!geometry||!canUse()||document.hidden||!document.hasFocus()||adapter.composer()!==geometry.target){
      problem('Suggested Replies cannot identify the active composer. Refresh the chat and try again.');return;
    }
    const thread=adapter.threadRoot();
    if(!thread){problem('Suggested Replies cannot identify a unique conversation on this page. Open a chat and retry.');return;}
    route=location.href;threadAtConsent=thread;composerAtConsent=geometry.target;
    let p;try{p=connect();}catch{close('Extension unavailable.');problem('Extension unavailable. Reload it in chrome://extensions and refresh the chat.');return;}
    port=p;toggle.textContent='Connecting…';announce('Checking reply settings…');
    handshake=setTimeout(()=>{close('Connection timed out.');problem('Suggested Replies could not connect. Reload the extension and retry.');},10000);
    p.onDisconnect.addListener(()=>{if(port===p){close('Connection closed. Enable again.');problem('Suggested Replies disconnected. Enable again after checking extension Settings.');}});
    p.onMessage.addListener(m=>{
      if(port!==p)return;
      if(!valid()){close();return;}
      if(m.type==='unavailable'){
        const msg={NO_KEY:'Save the selected reply provider’s API key in Settings.',SETTINGS:'Check your reply model, key and writing example in Settings.',STORAGE_BLOCKED:'Protected extension storage is unavailable. Reload the extension.'}[m.code]||'Suggested Replies unavailable.';
        close(msg);problem(msg);return;
      }
      if(m.type==='ready'){
        if(enabled||consentModel||typeof m.model!=='string'||!m.model)return;
        clearTimeout(handshake);
        requestLimit = ([15000,30000,60000,90000].includes(m.timeoutMs) ? m.timeoutMs : 30000) + 2000;
        consentModel=m.model;
        const providerNames = {
          freellmapi: 'FreeLLMAPI',
          openrouter: 'OpenRouter',
          anthropic: 'Anthropic Claude',
          openai: 'OpenAI',
          gemini: 'Google Gemini'
        };
        const recipientNames = {
          freellmapi: 'FreeLLMAPI at 127.0.0.1:31415, which may forward requests upstream',
          openrouter: 'OpenRouter and its model provider',
          anthropic: 'Anthropic (api.anthropic.com)',
          openai: 'OpenAI (api.openai.com)',
          gemini: 'Google Gemini (generativelanguage.googleapis.com)'
        };
        destination=providerNames[m.provider] || 'OpenRouter';
        const recipient=recipientNames[m.provider] || recipientNames.openrouter;
        disclosure.textContent='Allow up to six visible turns (4,000 bytes)'+(m.hasExample?' and your saved writing example':'')+
          ' to go to '+recipient+'? Model: '+m.model+'. Charges may apply. Only this conversation is enabled.';
        consentPanel.hidden=false;
        decline.focus({preventScroll:true});
        handshake=setTimeout(()=>{close('Consent expired.');problem('Consent expired. Select Replies again.');},90000);
        return;
      }
      if(m.type==='enabled'&&!enabled){
        clearTimeout(handshake);consentPanel.hidden=true;consentModel='';enabled=true;toggle.textContent=destination==='FreeLLMAPI'?'Replies · Local':'Replies · '+(destination==='Anthropic Claude'?'Claude':destination==='Google Gemini'?'Gemini':destination);toggle.setAttribute('aria-pressed','true');
        toggle.setAttribute('aria-label','Disable Suggested Replies');
        announce('Visible excerpts may be forwarded to a model provider.');render();observe();consider();return;
      }
      if(m.type!=='result'||!pending||m.id!==pending.id)return;
      clearTimeout(requestTimer);requestTimer=0;
      const prior=pending;pending=null;
      if(adapter.streaming()||!sameReplySnapshot(prior,snapshotNow())){state='empty';render();announce('Conversation changed. Retry.');return;}
      if(m.code==='SETTINGS_CHANGED'){close('Provider settings changed. Enable again.');return;}
      const replies=m.code==='PARTIAL'&&!prior.replace ? recoverReplies(JSON.stringify({replies:m.replies}),prior.context,locale()) : m.code==='OK'?validateSuggestedReplies(JSON.stringify({replies:m.replies}),prior.context,prior.replace,locale()):null;
      if(prior.replace){
        const replacement=replies?.find(r=>r.intent===prior.replace);
        const updated=[...prior.replies.filter(r=>r.intent!==prior.replace),replacement];
        const raw=JSON.stringify({replies:updated});
        const validSet=replacement && (updated.length===3 ? validateSuggestedReplies(raw,prior.context,undefined,locale()) : recoverReplies(raw,prior.context,locale()));
        if(validSet && validSet.length===updated.length && prior.replies.find(r=>r.intent===prior.replace)?.text!==replacement.text){
          cache={element:prior.element,signature:prior.signature,context:prior.context,replies:validSet};
          announce('Suggestion updated.');
        }else{
          retryAt=Date.now()+Math.max(0,Number(m.retryMs)||0);
          problem(m.code==='TIMEOUT'?'Timed out. Originals kept. Increase the timeout in Suggested replies.':
            m.code==='CONNECTION'?'Cannot connect to '+destination+'. Originals kept. Retry when connected.':m.code==='RATE_LIMIT'?'Cooldown active. Try again in '+Math.ceil(m.retryMs/1000)+' seconds.':'No new safe suggestion. Original kept.');
        }
        state='ready';render();return;
      }
      if(replies){cache={...prior,replies};state='ready';announce(replies.length===3?'Three suggestions and a simple continuation ready.':'Valid choices kept. Retry missing choices after the cooldown.');}
      else{cache=null;state=m.code==='RATE_LIMIT'?'rate':['EMPTY','UNSAFE_OR_EMPTY'].includes(m.code)?'empty':'error';
        retryAt=Date.now()+Math.max(0,Number(m.retryMs)||0);
        const msg={TIMEOUT:'Reply request timed out. Retry or increase the timeout in Settings.',CONNECTION:destination==='FreeLLMAPI'?'Cannot connect. Check FreeLLMAPI at 127.0.0.1:31415 and retry.':'Cannot reach '+destination+'. Check your connection and retry.',RATE_LIMIT:'Rate limited. Retry after cooldown.',PROVIDER_AUTH:'Provider rejected the key. Check Settings.',PROVIDER_CREDIT:'Provider reports insufficient credits. Choose a free model or check your account.',PROVIDER_MODEL:destination==='FreeLLMAPI'?'Model unavailable. Test your fast model in Settings → Guidelines or choose Auto in API keys & models.':'The configured reply model is unavailable. Check Settings.',PROVIDER_ERROR:'Provider returned an error. Retry or check Settings.',UNSAFE_OR_EMPTY:'No eligible visible text or possible credential. Scroll to the latest reply and retry.',EMPTY:'The model did not return three valid distinct replies. Retry or choose another model.',CANCELLED:'Request cancelled. Retry when ready.'}[m.code]||'Generation unavailable. Retry or check Settings.';
        problem(msg);}
      render();
    });
    try{p.postMessage({type:'prepare'});}catch{close('Connection unavailable.');}
  }
  allow.addEventListener('click',e=>{
    if(!e.isTrusted||consentPanel.hidden||!port||!consentModel)return;
    if(!valid()){close('Conversation changed.');problem('Conversation changed. Enable again.');return;}
    const model=consentModel;
    consentPanel.hidden=true;
    clearTimeout(handshake);
    handshake=setTimeout(()=>{close('Connection timed out.');problem('Approval was not acknowledged. Enable again.');},10000);
    try{port.postMessage({type:'approve',model,route,approved:true});}catch{close('Connection unavailable.');problem('Connection unavailable. Enable again.');}
  });
  decline.addEventListener('click',e=>{if(e.isTrusted){close('Consent declined.');toggle.focus({preventScroll:true});}});
  consentPanel.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();close('Consent declined.');toggle.focus({preventScroll:true});}});
  expand.addEventListener('click',e=>{
    if(!e.isTrusted)return;
    collapsed=false;place();
    if(!dock.hidden&&!items.hidden){items.querySelector('button:not(:disabled)')?.focus({preventScroll:true});}
    else if(cache && state==='ready')showPreview();
    else announce('Not enough unobstructed space. Resize the window or scroll to clear space.');
  });
  dock.addEventListener('keydown',e=>{if(e.key==='Escape'){collapsed=true;place();toggle.focus();}});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&port)close('Tab inactive. Enable again.');});
  window.addEventListener('pagehide',()=>close());
  window.addEventListener('blur',()=>{if(port)close('Window inactive. Enable again.');});
  window.addEventListener('popstate',syncSurface);window.addEventListener('hashchange',syncSurface);
  return {
    command(event,target,command) {
      if (!event.isTrusted || !canUse() || geometry?.target !== target || adapter.composer() !== target ||
          !document.hasFocus() || document.hidden || !consentPanel.hidden || adapter.streaming()) return false;
      const text = command === '/continue' ? continuationText(snapshotNow()?.context || [],locale()) : '';
      if (!insertEmptyReplyText(target,text,{readDraft,command,
          eligible:el=>adapter.composer()===el && canUse(), matches:(a,b)=>a.trim()===b})) return false;
      if (command === '/continue') { if(onInserted) onInserted(target,command); else notify('Continuation inserted. Review and send manually.'); return true; }
      place();
      if (!port) beginConsent();
      else if (enabled && cache && sameReplySnapshot(cache,snapshotNow())) showPreview();
      else if (enabled) { lastAttempt=null; consider(); }
      return true;
    },
    position(target,anchor,star,controls){
      geometry={target,anchor,star,controls};
      if(port&&!valid()){close('Conversation changed. Enable again.');return;}
      place();
      if(!enabled)return;
      if(adapter.streaming()!==streaming){consider();return;}
      // Reposition on scrolling without producing a new generation.
      if(pending&&(dock.hidden||!sameReplySnapshot(pending,snapshotNow()))){
        cancel();state='empty';render();announce('Visible context changed. Retry.');return;
      }
      if(cache && !pending){
        const next=sameReplySnapshot(cache,snapshotNow())?'ready':'empty';
        if(state!==next){
          state=next;render();
          if(next==='empty')announce('Visible context changed. Retry or return to the previous view.');
        }
      }
    },
    hide(){geometry=null;if(port)close();dock.hidden=true;}
  };
}
