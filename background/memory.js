import { assertSafe, selectedRecords, sourceOrigin, listProjects, changeProject } from '../shared/memory.js';
import { pack, contextLimit } from '../shared/memory-search.js';
import { privateHistoryText } from '../shared/secrets.js';
import { allowedReplySender, validateReplyContext } from '../shared/suggested-replies.js';

// One-shot transfer, bounded lifetime, never in a URL, storage or a content-script relay.
const pending=new Map();
export const workspace=sender=>sender?.id===chrome.runtime.id && sender.frameId===0 &&
  sender.url?.split('#')[0]===chrome.runtime.getURL('options/memory.html') && Number.isInteger(sender.tab?.id);

export async function launch(input={},sender=null) {
  const id=crypto.randomUUID();
  const origin=sourceOrigin(sender?.url);
  const chat=sender && allowedReplySender(sender,chrome.runtime.id) && sender.documentId && !sender.tab.incognito;
  const turns=chat && validateReplyContext(input.turns);
  const data={
    draft:String(input.draft||'').slice(0,20000),
    text:String(input.text||'').slice(0,100000),
    title:String(input.title||'').slice(0,140),
    source:origin || sourceOrigin(input.source),
    platform:origin ? new URL(origin).hostname : '',
    type:input.type, turns:turns || undefined,
    chat:chat && input.ticket ? {tab:sender.tab.id,document:sender.documentId,url:sender.url,ticket:input.ticket}:null
  };
  if (pending.size>=16) pending.delete(pending.keys().next().value);
  const entry={data,expires:Date.now()+30000};
  pending.set(id,entry);
  try {
    const tab=await chrome.tabs.create({url:chrome.runtime.getURL('options/memory.html#'+id)});
    entry.tab=tab.id;
  } catch (e) { pending.delete(id); throw e; }
  setTimeout(()=>pending.delete(id),30000);
}
export function consume(id,sender) {
  const entry=pending.get(id);
  if (!workspace(sender) || entry?.tab!==sender.tab.id || entry.expires<=Date.now()) throw Error('Capture expired. Open Memory from the source again.');
  pending.delete(id);
  return entry.data;
}

export async function capturePage(tab,selection) {
  if (!tab?.id || tab.incognito || !sourceOrigin(tab.url)) return launch();
  let text=selection;
  if (!text) {
    try {
      const [page]=await chrome.scripting.executeScript({target:{tabId:tab.id},func:()=>{
        const selected=getSelection()?.toString().trim();
        if (selected) return [location.href,selected.slice(0,100000)];
        const root=document.querySelector('article,main,[role="main"]') || document.body;
        const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
        const parts=[];
        let length=0, scanned=0;
        while (walker.nextNode() && length<100000 && ++scanned<25000) {
          const node=walker.currentNode,p=node.parentElement;
          if (!p || p.closest('form,nav,button,header,footer,input,textarea,select,script,style,[contenteditable],[hidden],[aria-hidden="true"],[inert]') ||
            !p.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) || !p.getClientRects().length) continue;
          const value=node.nodeValue.trim();
          if (value) { parts.push(value); length+=value.length+1; }
        }
        return [location.href,parts.join('\n').slice(0,100000)];
      }});
      if (page.result[0]===tab.url) text=page.result[1];
    } catch { /* Restricted pages open an empty workspace. */ }
  }
  return launch({text,title:tab.title,type:'Research'}, {url:tab.url});
}

export async function checkReferences(memory,draft,engine,settings,reply=false) {
  if (!memory || !Array.isArray(memory.ids) || memory.ids.length>3) throw Error('Invalid memory request.');
  assertSafe(draft,settings);
  const rows=memory.project ? await selectedRecords(memory.project,memory.ids) : [];
  if (rows.length!==memory.ids.length) throw Error('Choose a project first.');
  const {serialized}=pack(rows,draft,contextLimit(engine,draft,reply));
  if (serialized!==memory.preview) throw Error('Review context again before use.');
  assertSafe(serialized,settings);
  return serialized;
}
export async function checkChat(chat) {
  if (!chat || !Number.isInteger(chat.tab) || !chat.document || !chat.ticket) return false;
  try {
    const tab=await chrome.tabs.get(chat.tab);
    if (tab.incognito || (tab.url && tab.url!==chat.url) || !allowedReplySender({frameId:0,tab,url:chat.url,id:chrome.runtime.id},chrome.runtime.id)) return false;
    return (await chrome.tabs.sendMessage(tab.id,{type:'CHECK_CHAT',ticket:chat.ticket},{documentId:chat.document}))===true;
  } catch {return false;}
}

// Only explicit in-page rewrites on a user-approved HTTPS origin. Never passive DOM capture.
export async function autoSave(sender,original,optimized,settings) {
  if (!globalThis.indexedDB || sender?.frameId!==0 || sender.tab?.incognito || sender.url!==sender.tab?.url) return;
  const origin=sourceOrigin(sender.url);
  if (!origin.startsWith('https://')) return;
  const candidates=(await listProjects()).filter(p=>p.auto.includes(origin));
  if (candidates.length!==1) return;
  const tab=await chrome.tabs.get(sender.tab.id);
  if (tab.url!==sender.url || !tab.active) return;
  const raw=original+'\n\nRewrite\n'+optimized;
  assertSafe(raw,settings);
  const text=privateHistoryText(raw);
  await changeProject(candidates[0],{entries:[{title:text.slice(0,70),type:'Prompt',text,source:origin,platform:new URL(origin).hostname,private:true}]},settings);
}
