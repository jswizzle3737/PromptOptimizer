import { REPLY_PORT, REPLY_HOSTS, byteLength, validateReplyContext, validateSuggestedReplies } from './suggested-replies.js';

// Live-host selectors are candidates; fail closed on ambiguous roots/editors.
const ADAPTERS = {
  'chatgpt.com': ['#prompt-textarea','main','[data-message-author-role="user"]','[data-message-author-role="assistant"]','button[data-testid="stop-button"]'],
  'chat.openai.com': ['#prompt-textarea','main','[data-message-author-role="user"]','[data-message-author-role="assistant"]','button[data-testid="stop-button"]'],
  'gemini.google.com': ['rich-textarea .ql-editor[contenteditable="true"]','chat-window','user-query','model-response','button[aria-label*="Stop response" i]'],
  'claude.ai': ['.ProseMirror[contenteditable="true"]','main','[data-testid="user-message"]','.font-claude-message','button[aria-label*="Stop" i]']
};
const intersects = (a,b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const viewport = () => ({left:0,top:0,right:innerWidth,bottom:innerHeight});
const visible = e => !!(e?.isConnected && e.getClientRects().length && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}));
const onScreen = e => visible(e) && intersects(e.getBoundingClientRect(),viewport());

export function createReplyAdapter(hostname) {
  const cfg = ADAPTERS[hostname];
  if (!cfg || !REPLY_HOSTS.includes(hostname)) return null;
  return {
    composer() {
      const list = [...document.querySelectorAll(cfg[0])].filter(e => onScreen(e) && (e.tagName==='TEXTAREA' || e.isContentEditable));
      return list.length === 1 ? list[0] : null;
    },
    turns() {
      const roots = [...document.querySelectorAll(cfg[1])].filter(visible);
      if (roots.length !== 1) return [];
      const selector = cfg[2]+','+cfg[3];
      const nodes = [...roots[0].querySelectorAll(selector)];
      if (nodes.length > 500) return [];
      return nodes.filter(e => !e.parentElement?.closest(selector) && e.matches(cfg[2]) !== e.matches(cfg[3]))
        .map(element=>({element,role:element.matches(cfg[2])?'user':'assistant'}));
    },
    streaming() { return [...document.querySelectorAll(cfg[4])].some(visible); }
  };
}

// Read only complete, rendered text nodes in the viewport and clipping ancestors.
// Never read innerText of an entire turn, which may include off-screen text.
function visibleText(element, remaining) {
  if (!onScreen(element)) return '';
  const walker = document.createTreeWalker(element,NodeFilter.SHOW_TEXT);
  let value='', node, scanned=0;
  while ((node=walker.nextNode()) && scanned++<1200) {
    const p=node.parentElement;
    if (!p || !visible(p) || p.closest('button,textarea,input,[contenteditable="true"],[aria-hidden="true"],script,style,nav,aside,[hidden]')) continue;
    const bounds=viewport();
    for(let a=p;a;a=a.parentElement) {
      const s=getComputedStyle(a), r=a.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/.test(s.overflowX)) { bounds.left=Math.max(bounds.left,r.left); bounds.right=Math.min(bounds.right,r.right); }
      if (/(auto|scroll|hidden|clip)/.test(s.overflowY)) { bounds.top=Math.max(bounds.top,r.top); bounds.bottom=Math.min(bounds.bottom,r.bottom); }
    }
    const range=document.createRange(); range.selectNodeContents(node);
    const rects=[...range.getClientRects()];
    if (!rects.length || !rects.every(r=>r.width>0 && r.height>0 && r.left>=bounds.left && r.right<=bounds.right &&
      r.top>=bounds.top && r.bottom<=bounds.bottom && p.contains(document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2)))) continue;
    const text=node.data.replace(/\s+/g,' ').trim();
    if (!text || byteLength(value+(value?' ':'')+text)>remaining) continue;
    value+=(value?' ':'')+text;
  }
  return value;
}

export function visibleReplySnapshot(adapter) {
  const turns=adapter.turns(), latest=turns.at(-1);
  if (latest?.role!=='assistant') return null;
  let remaining=4000;
  const context=[];
  for(const t of turns.slice(-6).reverse()) {
    const text=visibleText(t.element,remaining);
    if (!context.length && !text) return null;
    if (text) { context.unshift({role:t.role,text}); remaining-=byteLength(text); }
    if (remaining<=0) break;
  }
  if (!validateReplyContext(context)) return null;
  return {element:latest.element,context,signature:JSON.stringify(context)};
}

export function mountSuggestedReplies({root,readDraft,insert,canUse,notify}) {
  const adapter=createReplyAdapter(location.hostname);
  if (!adapter) return null;
  const dock=document.createElement('div');
  dock.className='pc-suggested-replies';
  dock.hidden=true;
  dock.setAttribute('role','group'); dock.setAttribute('aria-label','Suggested Replies');
  const toggle=document.createElement('button'), items=document.createElement('div'), status=document.createElement('span');
  toggle.type='button'; toggle.className='pc-sr-chip'; toggle.textContent='Replies';
  toggle.setAttribute('aria-pressed','false');
  items.className='pc-sr-items';
  status.className='pc-sr-status'; status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
  dock.append(toggle,items,status); root.append(dock);
  let port=null, enabled=false, route=location.href, geometry=null, timer=0, state='idle', pending=null,
    cache=null,lastTurn=null,stable=null,streaming=false,retryAt=0,collapsed=false;
  const announce=text=>{ status.textContent=text; toggle.title=text; };
  const valid=()=>canUse() && !document.hidden && document.hasFocus() && location.href===route &&
    geometry && adapter.composer()===geometry.target;
  function close(message='Suggested Replies off.') {
    const p=port; port=null; enabled=false;
    clearTimeout(timer); timer=0; pending=null; cache=null; stable=null; lastTurn=null; streaming=false;
    state='idle'; collapsed=false; retryAt=0; items.replaceChildren();
    toggle.textContent='Replies'; toggle.setAttribute('aria-pressed','false'); announce(message);
    try { p?.disconnect(); } catch {}
    place();
  }
  function button(text,action,disabled=false) {
    const b=document.createElement('button');
    b.type='button'; b.className='pc-sr-chip'; b.textContent=text; b.title=text;
    b.setAttribute('aria-label',text); b.disabled=disabled;
    b.addEventListener('click',e=>{ if(e.isTrusted) action(); });
    return b;
  }
  function cancel() {
    if (pending) { try {port?.postMessage({type:'cancel'});}catch{} }
    pending=null; stable=null;
  }
  function render() {
    items.replaceChildren();
    if (enabled && state==='loading') for(let i=0;i<3;i++) items.append(button('…',()=>{},true));
    if (enabled && state==='ready' && cache) for(const reply of cache.replies) items.append(button(reply.text,()=>{
      if (!valid() || adapter.streaming()) return;
      const current=visibleReplySnapshot(adapter);
      if (current?.element!==cache.element || current.signature!==cache.signature) { cache=null; state='empty'; render(); announce('Context changed. Retry.'); return; }
      const target=adapter.composer();
      if (target!==geometry.target || readDraft(target).trim()) { notify('Existing draft preserved. Clear it before inserting a reply.'); return; }
      if (insert(target,reply.text)) { announce('Reply inserted. Review and send manually.'); notify('Suggested reply inserted.'); }
      else notify('Insertion not confirmed. Check your composer.');
    }));
    if (enabled && ['error','empty','rate'].includes(state)) items.append(button(state==='rate'?'Cooldown / retry':'Retry',()=>{
      if(Date.now()<retryAt) { announce('Cooldown active. Retry later.'); return; }
      state='idle'; lastTurn=null; cache=null; stable=null; render();
    }));
    place();
  }
  function place() {
    if (!geometry || !canUse() || document.hidden || adapter.composer()!==geometry.target) { dock.hidden=true; return; }
    const {anchor,star,controls}=geometry;
    const blockers=[anchor,star,...controls,...adapter.turns().filter(t=>onScreen(t.element)).map(t=>t.element.getBoundingClientRect())];
    dock.hidden=false;
    for(const layout of ['full','compact']) {
      if(collapsed && layout==='full') continue;
      items.hidden=layout==='compact';
      const w=dock.offsetWidth,h=dock.offsetHeight;
      const candidates=[[anchor.right-w,anchor.top-h-8],[star.right+6,star.top],[star.left-w-6,star.top],
        [anchor.right+8,anchor.top],[anchor.left-w-8,anchor.top]];
      for(const [x,y] of candidates) {
        const r={left:x,top:y,right:x+w,bottom:y+h};
        if(x>=8 && y>=8 && r.right<=innerWidth-8 && r.bottom<=innerHeight-8 && !blockers.some(o=>intersects(r,o))) {
          dock.style.left=x+'px';dock.style.top=y+'px';return;
        }
      }
    }
    dock.hidden=true;
  }

  function tick() {
    timer=0;
    if(!enabled) return;
    if(!valid()) { close('Conversation changed or tab inactive. Enable again.'); return; }
    if(adapter.streaming()) {
      if(!streaming) {cancel();cache=null;lastTurn=null;state='idle';render();}
      streaming=true;
    } else {
      streaming=false;
      const current=visibleReplySnapshot(adapter);
      if(!current) {
        cancel();cache=null;
        if(state!=='empty'){state='empty';render();announce('No eligible visible response.');}
      } else if(cache && current.element===cache.element) {
        if(current.signature!==cache.signature) {state='empty';cache=null;render();announce('Visible context changed. Retry.');}
      } else if(!pending && current.element!==lastTurn && Date.now()>=retryAt) {
        if(!stable || stable.element!==current.element || stable.signature!==current.signature) stable={...current,since:performance.now()};
        else if(performance.now()-stable.since>=1500) {
          const id=crypto.randomUUID();
          pending={...current,id};lastTurn=current.element;cache=null;state='loading';render();
          try{port.postMessage({type:'generate',id,route,turns:current.context});}
          catch{close('Connection unavailable.');return;}
        }
      }
    }
    if(enabled) timer=setTimeout(tick,500);
  }

  toggle.addEventListener('click',e=>{
    if(!e.isTrusted) return;
    if(port) {close();return;}
    if(!geometry || !canUse() || document.hidden || adapter.composer()!==geometry.target) return;
    route=location.href;
    const p=chrome.runtime.connect({name:REPLY_PORT});port=p;
    announce('Checking OpenRouter settings…');
    p.onDisconnect.addListener(()=>{if(port===p)close('Connection closed. Enable again.');});
    p.onMessage.addListener(m=>{
      if(port!==p || !valid()) {close();return;}
      if(m.type==='unavailable'){close(m.code==='NO_KEY'?'Configure OpenRouter in extension Settings.':'Suggested Replies unavailable.');notify(status.textContent);return;}
      if(m.type==='ready'){
        if(!confirm('Suggested Replies sends up to six visible conversation turns to OpenRouter and '+m.model+'. API charges may apply. Enable for this conversation?')) {close();return;}
        if(!valid()){close();return;}
        p.postMessage({type:'approve',model:m.model,route});return;
      }
      if(m.type==='enabled' && !enabled) {
        enabled=true;toggle.textContent='Replies · Cloud';toggle.setAttribute('aria-pressed','true');
        announce('On: visible conversation excerpts leave this device.');render();tick();return;
      }
      if(m.type!=='result'||!pending||m.id!==pending.id) return;
      const prior=pending;pending=null;
      const current=visibleReplySnapshot(adapter);
      if(adapter.streaming() || current?.element!==prior.element || current.signature!==prior.signature){state='empty';render();announce('Conversation changed. Retry.');return;}
      const replies=m.code==='OK'?validateSuggestedReplies(JSON.stringify({replies:m.replies})):null;
      if(replies){cache={...prior,replies};state='ready';announce('Three replies ready.');}
      else{cache=null;state=m.code==='RATE_LIMIT'?'rate':['EMPTY','UNSAFE_OR_EMPTY'].includes(m.code)?'empty':'error';retryAt=Date.now()+Math.max(0,Number(m.retryMs)||0);announce(m.code==='RATE_LIMIT'?'Rate limited. Retry after cooldown.':'No valid replies. Retry or check Settings.');}
      render();
    });
    try{p.postMessage({type:'prepare'});}catch{close('Connection unavailable.');}
  });
  dock.addEventListener('keydown',e=>{if(e.key==='Escape'){collapsed=true;place();toggle.focus();}});
  document.addEventListener('visibilitychange',()=>{if(document.hidden && port)close('Tab inactive. Enable again.');});
  window.addEventListener('pagehide',()=>close());
  return {
    position(target,anchor,star,controls){
      if(location.href!==route && port) close('Conversation changed. Enable again.');
      geometry={target,anchor,star,controls};place();
    },
    hide(){geometry=null; if(port) close(); dock.hidden=true;}
  };
}
