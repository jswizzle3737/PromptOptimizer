import { MODES, DEFAULT_MODE, recommendMode, getMode } from './modes.js';
import { evaluateRewrite, intentReviewSummary } from './scorer.js';
import { INTENSITIES, DEFAULT_INTENSITY } from './intensity.js';
import { TARGET_PROFILES } from './target-profiles.js';

// Native selects preserve keyboard navigation and avoid custom menu clipping.
const fields = [
  ['modeId', 'Mode', DEFAULT_MODE, MODES.map(m => [m.id, m.name, m.description])],
  ['preferredTarget', 'Target', '', [['', 'Auto (current site)'], ...TARGET_PROFILES.map(p => [p.id, p.name])]],
  ['optimizationIntensity', 'Intensity', DEFAULT_INTENSITY, INTENSITIES.map(i => [i.value, i.label, i.description])]
];

export function createAdvancedControls({ container, value = {}, onChange, draft }) {
  const wrapper = document.createElement('details');
  wrapper.className = 'pc-advanced';
  wrapper.style.marginBlock = '8px';
  const title = document.createElement('summary');
  title.textContent = 'Optimization controls';
  title.className = 'pc-label';
  wrapper.append(title);
  const selects = {};
  for (const [key, label, fallback, choices] of fields) {
    const row = document.createElement('label');
    row.style.display = 'grid';
    row.style.gridTemplateColumns = 'minmax(65px, 1fr) minmax(0, 2fr)';
    row.style.alignItems = 'center';
    row.style.gap = '8px';
    row.style.marginBlock = '6px';
    const name = document.createElement('span');
    name.textContent = label;
    name.className = 'pc-label';
    const select = document.createElement('select');
    select.className = 'pc-input';
    select.style.width = '100%';
    select.style.minWidth = '0';
    select.style.color = 'var(--text-primary)';
    select.dataset.optimizationField = key;
    for (const [id, text, description] of choices) {
      const option = new Option(text, id);
      if (description) option.title = description;
      select.add(option);
    }
    const setValue = v => { select.value = choices.some(c => c[0] === v) ? v : fallback; };
    setValue(value[key]);
    select.addEventListener('change', () => onChange?.({ [key]: select.value }));
    row.append(name, select);
    wrapper.append(row);
    selects[key] = { getValue: () => select.value, setValue };
  }
  const hint = document.createElement('small');
  function refreshHint() {
    const base = 'Mode guides AI and offline templates. Intensity guides AI rewrites. Target shapes the prompt, not the provider.';
    const text = draft?.value?.trim();
    hint.textContent = base + (text ? ' Suggested mode: ' + getMode(recommendMode(text)).name + '. Select Auto to use it, or choose a mode manually.' : '');
  }
  draft?.addEventListener('input', refreshHint);
  wrapper.addEventListener('toggle', refreshHint);
  refreshHint();
  wrapper.append(hint);
  container.append(wrapper);
  return { selects, update(next) {
    for (const key of Object.keys(selects)) if (Object.hasOwn(next, key)) selects[key].setValue(next[key]);
  }, destroy() { draft?.removeEventListener('input', refreshHint); wrapper.remove(); } };
}


/** A bounded line diff. Large inputs use common prefix/suffix plus a coarse
 * changed block rather than allocating a quadratic table without a limit. */
export function diffLines(a = '', b = '') {
  const A = String(a).split(/\r?\n/), B = String(b).split(/\r?\n/);
  const out = [];
  const push = (type, text) => {
    if (out.length && out.at(-1).type === type) out.at(-1).text += '\n' + text;
    else out.push({ type, text });
  };
  let start = 0, endA = A.length, endB = B.length;
  while (start < endA && start < endB && A[start] === B[start]) {
    push('equal', A[start++]);
  }
  while (endA > start && endB > start && A[endA-1] === B[endB-1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if ((n + 1) * (m + 1) <= 250000) {
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[start+i] === B[start+j] ? 1 + dp[i+1][j+1] : Math.max(dp[i+1][j], dp[i][j+1]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[start+i] === B[start+j]) { push('equal', A[start+i++]); j++; }
      else if (i < n && (j === m || dp[i+1][j] >= dp[i][j+1])) push('del', A[start+i++]);
      else push('add', B[start+j++]);
    }
  } else {
    if (n) push('del', A.slice(start, endA).join('\n'));
    if (m) push('add', B.slice(start, endB).join('\n'));
  }
  for (let i = endA; i < A.length; i++) push('equal', A[i]);
  return out;
}

export function diffWords(before,after) {
  const split=s=>s.match(/[\p{L}\p{N}\p{M}]+|\s+|[^\s]/gu)||[];
  const parts=[],changes=[];
  let offset=0;
  function push(a,b) {
    const changed=a!==b;
    let prev=parts.at(-1);
    if (!prev || prev.changed!==changed) {
      prev={before:'',after:'',offset,changed};
      parts.push(prev);
      if (changed) changes.push(prev);
    }
    prev.before+=a;prev.after+=b;offset+=b.length;
  }
  const coarse=before.length+after.length>60000;
  const a=coarse?[]:split(before), b=coarse?[]:split(after);
  if (coarse || (a.length+1)*(b.length+1)>400000) {
    push(before,after);return {coarse:true,parts,changes};
  }
  const dp=Array.from({length:a.length+1},()=>new Uint32Array(b.length+1));
  for(let i=a.length-1;i>=0;i--) for(let j=b.length-1;j>=0;j--)
    dp[i][j]=a[i]===b[j]?dp[i+1][j+1]+1:Math.max(dp[i+1][j],dp[i][j+1]);
  let i=0,j=0;
  while(i<a.length || j<b.length) {
    if(i<a.length && a[i]===b[j]) push(a[i++],b[j++]);
    else if(i<a.length && (j>=b.length || dp[i+1][j]>=dp[i][j+1])) push(a[i++],'');
    else push('',b[j++]);
  }
  return {coarse:false,parts,changes};
}

export function restoreChange(text,{before,after,offset}) {
  if(offset>text.length || text.slice(offset,offset+after.length)!==after) return null;
  return text.slice(0,offset)+before+text.slice(offset+after.length);
}

export function createDraftVersions(limit=12) {
  let list=[],typing=false;
  return {
    record(source,text,editing=false) {
      if(!source || !text) return;
      if (list[0]!==source) {list=[source];typing=false}
      if (text===source) {typing=false;return}
      if (text!==list.at(-1)) {
        if (typing && editing && list.length>1) list.pop();
        const existing=list.indexOf(text,1); if(existing>0)list.splice(existing,1);
        list.push(text);
        if(list.length>limit+1) list.splice(1,1);
      }
      typing=editing;
    },
    list:()=>list.slice(),
    clear(){list=[];typing=false}
  };
}

export function createResultTabs({container,output,onRestore}) {
  const elem=(tag,text='')=>Object.assign(document.createElement(tag),{textContent:text});
  const root=elem('div'),bar=elem('div'),pane=elem('div'),info=elem('div');
  const history=createDraftVersions();
  let latest='',source='',data={},tab='optimized';
  root.hidden=true;root.className='pc-result-tabs';
  bar.className='pc-result-tabs__bar';
  bar.setAttribute('role','group');bar.setAttribute('aria-label','Result view');
  pane.className='pc-result-tab';info.className='po-review-summary';
  const action=(label,handler)=>{
    const b=elem('button',label);b.type='button';b.className='pc-linkbtn';b.onclick=handler;return b;
  };
  function restore(text){
    if(text==null || !text.trim())return;
    tab='optimized';onRestore?.(text);showTab(tab);
  }
  for(const [id,label] of [['optimized','Optimized'],['compare','Compare'],['versions','Versions']]) {
    const b=action(label,()=>showTab(id));b.dataset.tab=id;b.className='pc-result-tabs__item';bar.append(b);
  }
  function showTab(id) {
    tab=id; pane.replaceChildren();
    for(const b of bar.children){
      b.classList.toggle('is-active',b.dataset.tab===id);
      b.setAttribute('aria-pressed',String(b.dataset.tab===id));
    }
    pane.hidden=id==='optimized';output.hidden=!pane.hidden;
    if(pane.hidden)return;
    if(id==='versions'){
      const list=history.list();
      list.forEach((text,i)=>{
        const row=elem('details'), title=i?'Version '+i:'Original';
        row.append(elem('summary',title+(text===latest?' · Current':'')+' — '+text.slice(0,44)),elem('pre',text));
        if(text!==latest)row.append(action('Restore '+title.toLowerCase(),()=>restore(text)));
        pane.prepend(row);
      });
      return;
    }
    const stats=evaluateRewrite(source,latest);
    const target=data.target?.name || data.target || 'General';
    pane.append(elem('p',[data.engine,target,data.modeId,data.intensity].filter(Boolean).join(' · ')),
      elem('p','Wording checks · Vague phrases '+stats.ambiguity.before+' → '+stats.ambiguity.after+' · New assumption cues '+stats.assumptions.added),
      elem('p',intentReviewSummary(stats.intent)));
    const {parts,changes,coarse}=diffWords(source,latest);
    pane.append(elem('p',!changes.length?'No changes from your draft':coarse?'Large draft · Compare full blocks':'Removed words are struck through. Choose ↶ to undo a change.'));
    const body=elem('div');body.className='po-word-diff';
    let n=0;
    for (const part of parts) {
      if(!part.changed)body.append(document.createTextNode(part.before));
      else {
        if(part.before)body.append(elem('del',part.before));
        if(part.after)body.append(elem('ins',part.after));
        const undo=action('↶',()=>restore(restoreChange(latest,part)));
        undo.title='Restore change '+(++n);undo.setAttribute('aria-label',undo.title);
        body.append(undo);
      }
    }
    pane.append(body);
  }
  root.append(info,bar,pane);container.append(root);
  return {showTab,clear(){history.clear();tab='optimized';pane.replaceChildren();root.hidden=true;output.hidden=false},
    refresh(text,original,busy=false,meta={},editing=false){
      latest=text||'';source=original||'';data=meta||{};
      root.hidden=!latest || !source || busy;
      if(root.hidden){showTab('optimized');return}
      history.record(source,latest,editing);
      const {length,intent}=evaluateRewrite(source,latest);
      info.textContent=[latest===source?'Unchanged':length.before+' → '+length.after+' words'+(length.percent!=null?' ('+(length.percent>0?'+':'')+length.percent+'%)':''),
        intent.conflictCount && 'Check conflicting instructions',intent.missingCount && 'Check missing details',
        data.profileWarning,data.workflowSteps?.join(' → ')].filter(Boolean).join(' · ');
      showTab(tab);
    }};
}
