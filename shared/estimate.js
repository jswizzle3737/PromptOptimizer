import { ENGINE_LABELS } from './engines.js';
import { validRate } from './preferences.js';

// UTF-8 length is a rough proxy, not a tokenizer. The output is a planning allowance.
export const estimateTokens = s => Math.ceil(new TextEncoder().encode(String(s ?? '')).length / 3);
const tokens = estimateTokens;
export function compareTokenCounts(beforeText, afterText) {
  const before = estimateTokens(beforeText);
  const after = estimateTokens(afterText);
  const delta = after - before;
  return { before, after, delta, percent: before ? Math.round((delta * 100) / before) : null };
}
export function estimateRequest({engine,systemPrompt='',userMessage='',rates={},inputTokens,steps=1,variants=1}) {
  if (engine==='offline') return {input:0,output:0,cost:0,label:'On this device · No provider charge'};
  const perCall=inputTokens ?? tokens(systemPrompt)+tokens(userMessage)+10;
  const input=perCall*steps;
  const output=Math.max(128,Math.min(2048,Math.ceil(perCall*0.75)*variants))*steps;
  const rate=rates[engine];
  const cost=validRate(rate?.input) && validRate(rate?.output)?(rate.input*input+rate.output*output)/1e6:null;
  const price=cost===null?'Rate unknown':cost>0 && cost<0.0001?'Under $0.0001':'$'+cost.toFixed(4);
  return {input,output,cost,label:'≈'+input+' tokens in + '+output+' out · '+price};
}

export function mountEstimate({container,draft,read}) {
  const row=document.createElement('div');
  row.className='po-estimate';
  const caption=document.createElement('span'), label=document.createElement('label'), box=document.createElement('input');
  box.type='checkbox';
  label.append(box,' Review before sending');
  row.append(caption,label);container.append(row);
  let timer,seq=0;
  function refresh(){
    clearTimeout(timer);
    const id=++seq;
    const data=read();
    const offline=data.engine==='offline';
    label.hidden=offline;
    const scope=[data.context && 'page context',data.conversation && 'chat excerpt',data.profileId && 'profile'].filter(Boolean);
    const prefix=(ENGINE_LABELS[data.engine]||'Provider')+' · '+['draft',...scope].join(' + ');
    caption.textContent=offline?'Offline':prefix;
    if (offline || !draft.value.trim()) return;
    timer=setTimeout(async()=>{
      try{
        const r=await chrome.runtime.sendMessage({type:'REQUEST_ESTIMATE',engine:data.engine,
          profileId:data.profileId,workflowId:data.quickAction==='workflow'?data.workflowId:null,
          variants:data.variantCount,draftTokens:tokens(draft.value)});
        if (id===seq && r?.success) caption.textContent=prefix+' · '+r.label;
      }catch{/* A closed tab has no live estimate. */}
    },160);
  }
  draft.addEventListener('input',refresh);
  refresh();
  return {refresh,get review(){return box.checked},destroy(){clearTimeout(timer);seq++;draft.removeEventListener('input',refresh);row.remove()}};
}
