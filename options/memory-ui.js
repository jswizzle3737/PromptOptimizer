import { requireProtectedStorageUI } from '../shared/storage-guard.js';
import { applyTheme, watchTheme } from '../shared/theme-picker.js';
import { getSettings, getHistory } from '../shared/storage.js';
import { getFrameworks } from '../shared/frameworks.js';
import { getLibrary } from '../shared/library.js';
import { ENGINES } from '../shared/engines.js';
import { startRun } from '../shared/run-client.js';
import { maskSensitive } from '../shared/secrets.js';
import { TYPES, active, unexpired, allowed, assertSafe, changeProject, listProjects, newProject, observeMemory, purgeExpired, selectedRecords, snapshot } from '../shared/memory.js';
import { MATCH_PROJECTS_KEY, matchingEnabled, projectHints, clearProjectHints, conflictDetails, reviewReminders, search, pack, contextLimit } from '../shared/memory-search.js';
import { REPLY_INTENT_LABELS, REPLY_HOSTS, continuationText } from '../shared/suggested-replies.js';
import { loadVectors } from '../shared/embeddings.js';
import { chooseDriveFile } from './picker.js';

if (window.top!==window || !(await requireProtectedStorageUI())) throw Error('Private storage unavailable.');
const $=id=>document.getElementById(id);
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const btn=(text,action)=>Object.assign(node('button',text),{type:'button',onclick:guard(action),className:'link'});
const option=(label,value)=>new Option(label,value);
const notice=text=>$('notice').textContent=text;
const status=text=>$('feedback').textContent=text;
const mib=n=>n<1048576 ? (n/1024).toFixed(1)+' KiB' : (n/1048576).toFixed(2)+' MiB';
const dateLabel=timestamp=>new Date(timestamp).toISOString().slice(0,10);
const iso=ts=>new Date(ts-new Date(ts).getTimezoneOffset()*60000).toISOString().slice(0,10);
function date(s,end=false) {
  if (!s) return 0;
  const d=new Date(s+'T00:00:00');
  if (end) d.setDate(d.getDate()+1);
  return d.getTime();
}
function fail(error) {
  const dialog=document.querySelector('dialog[open]');
  const text=error?.message || 'Could not complete the action.';
  if (!dialog) {notice(text); status(text);return;}
  dialog.querySelector('[role=alert]')?.remove();
  const alert=node('p',text);
  alert.role='alert';
  dialog.append(alert);
  alert.scrollIntoView({block:'nearest'});
}
function guard(action) {
  return async event=>{
    try {await action(event);}
    catch(error) {if (error.name!=='AbortError') fail(error);}
  };
}
for (const el of document.querySelectorAll('[data-close]')) el.onclick=()=>el.closest('dialog').close();
for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close',()=>dialog.querySelector('[role=alert]')?.remove());
const settings=await getSettings();
applyTheme(document.documentElement,settings.theme);
watchTheme(id=>applyTheme(document.documentElement,id));
$('engine').replaceChildren(...ENGINES.map(e=>option(e.label,e.value)));
$('engine').value=settings.preferredEngine;
$('profile').replaceChildren(option('No profile',''),...settings.profiles.map(p=>option(p.name,p.id)));
$('profile').value=settings.activeProfile;
$('matchProjects').checked=await matchingEnabled();
$('matchProjects').disabled=!!chrome.extension?.inIncognitoContext;
$('matchProjects').onchange=guard(async()=>{
  const enabled=$('matchProjects').checked;
  if (!enabled) clearProjectHints();
  try { await chrome.storage.local.set({[MATCH_PROJECTS_KEY]:enabled}); }
  finally { $('matchProjects').checked=await matchingEnabled();refresh(); }
});
$('framework').replaceChildren(option('Auto','auto'),...(await getFrameworks()).map(f=>option(f.icon+' '+f.name,f.id)));
$('kind').replaceChildren(...TYPES.map(t=>option(t,t)));
$('type').append(option('All types',''),...TYPES.map(t=>option(t,t)));
document.querySelector('main').hidden=false;

let project=null,rows=[],capture={},current=null,operation=0,loading=0,queryRun,editing,shown=15,resultIsReply=false;
const picks=new Map();
let vectors;
let importVersion=0, exportVersion=0, driveController=null, targetProjectId='', pendingConsent=null;
function invalidateImports() {
  importVersion++;
  driveController?.abort();
  driveController=null;
}
function importCurrent(expected,version) {
  return !!expected && project===expected && version===importVersion && $('imports').open;
}
const selected=()=>[...picks.values()];
function invalidate(message='') {
  operation++;
  exportVersion++;
  current?.cancel();
  pendingConsent?.(false);
  current=null;
  $('cancel').hidden=true;
  $('run').disabled=$('replies').disabled=false;
  $('response').hidden=true;
  $('output').value='';
  $('choices').replaceChildren();
  if ($('approve').open) $('approve').close();
  status(message);
}
function route(mode) {
  const isReply=mode==='reply';
  const draft=isReply ? JSON.stringify(capture.turns) : $('draft').value.trim();
  const engine=isReply ? settings.replyProvider : $('engine').value;
  const budget=contextLimit(engine,draft,isReply);
  const context=pack(selected(),draft,budget);
  const memory={project:project && {id:project.id,revision:project.revision},ids:[...picks.keys()],preview:context.serialized};
  return {draft,budget,context,memory,isReply};
}
function preview() {
  const profile=settings.profiles.find(p=>p.id===$('profile').value);
  $('profileInfo').hidden=!profile;
  $('instructions').textContent=profile?.instructions||'';
  $('privacy').textContent=$('engine').value==='offline'?'This rewrite stays on this device.':
    'Review the draft'+(profile?', profile instructions':'')+' and any selected references before sending.';
  const area=$('preview');
  area.replaceChildren();
  const text=$('draft').value.trim();
  $('guidance').textContent=!text ? 'Start a draft to find related memories.' :
    text.split(/\s+/).length<6 ? 'Consider naming the desired result and any limits.' :
    /\b(it|this|that|above|previous)\b/i.test(text)?'Check that references to earlier work have enough context.':'';
  let plan;
  try { plan=route(); }
  catch(e) {
    area.append(node('p',e.message),btn('Clear selection',()=>{picks.clear();changed();}));
    $('budget').textContent='Over budget';return;
  }
  $('budget').textContent='~'+plan.context.tokens+' / '+plan.budget+' tokens';
  if (!picks.size) area.append(node('span',project?'Check a memory to include it. Nothing selected.':'No saved context in Temporary mode.'));
  plan.context.items.forEach((item,i)=>{
    const row=selected()[i];
    const card=node('article','');
    card.append(node('strong',item.ref+' · '+item.title),node('small',[row.source || row.platform,item.type,item.date].filter(Boolean).join(' · ')),
      node('p',item.text),btn('Remove',()=>{picks.delete(row.id);changed();}));
    area.append(card);
  });
}
function changed() {
  invalidate();
  preview();
  refresh();
}
function filters() {
  return {type:$('type').value,platform:$('platform').value,source:$('source').value,from:date($('from').value),
    until:date($('through').value,true),keyword:$('match').value==='Keyword',archive:$('archive').checked};
}
function clearFilters() {
  for (const k of ['type','platform','source','from','through','search']) $(k).value='';
  $('match').selectedIndex=0;
  $('archive').checked=false;
  shown=15;
}
function renderMatch({row,reason}) {
  const card=node('article',''),label=node('label',''),line=node('div','');
  line.className='row';
  const include=node('input','');
  include.type='checkbox';
  include.checked=picks.has(row.id);
  include.disabled=!allowed(project,row);
  include.onchange=()=>{
    if (include.checked && picks.size===3) {include.checked=false;status('Choose up to three memories.');return;}
    if (include.checked) picks.set(row.id,row);
    else picks.delete(row.id);
    changed();
  };
  label.append(include,node('strong',row.title));
  line.append(label,btn('Edit',()=>edit(row)));
  const info=[row.type,row.platform || row.source,dateLabel(row.updated),reason];
  if (include.disabled) info.push(row.private?'Private':row.archived?'Archived':'Excluded');
  info.push(...reviewReminders(row));
  if (row.expires) info.push('Expires '+dateLabel(row.expires-1));
  for (const note of conflictDetails(row,rows)) info.push('Check '+note.title+' · '+note.reason);
  const snippet=node('p',row.text.slice(0,300));
  card.append(line,node('small',info.filter(Boolean).join(' · ')),snippet);
  const controls=node('div',''); controls.className='row';
  controls.append(btn('Related',()=>{clearFilters();$('search').value=(row.title+' '+row.text).slice(0,200);refresh();}));
  if (row.type==='Task' || row.type==='Decision') controls.append(btn(row.archived?'Restore':'Archive',()=>save({edit:row.id,entries:[{...row,archived:!row.archived}]})));
  card.append(controls);
  return card;
}
let hintTimer;
function suggestContext(signal, matches=[]) {
  clearTimeout(hintTimer);
  const panel=$('recommendations'), list=$('matches');
  panel.hidden=true;
  list.replaceChildren();
  if (project) {
    const candidates=matches.filter(({row})=>allowed(project,row) && !picks.has(row.id)).slice(0,3);
    $('suggestionTitle').textContent='Related references · Select to include';
    for (const {row,reason} of candidates) {
      list.append(btn(row.title+' · '+reason,()=>{
        if (signal.aborted || !project || !allowed(project,row)) return;
        if (picks.size>=3) throw Error('Remove one of the three references first.');
        picks.set(row.id,row);
        changed();
      }));
    }
    panel.hidden=!candidates.length;
  } else if ($('matchProjects').checked) {
    hintTimer=setTimeout(guard(async()=>{
      if (signal.aborted) return;
      const hints=await projectHints({...capture,draft:$('draft').value},signal);
      if (signal.aborted || project) return;
      $('suggestionTitle').textContent='Possible projects · Open to review';
      for (const hint of hints) list.append(btn(hint.name+' · '+hint.reason,()=>{
        if (!signal.aborted && !project) return load(hint.id,true);
      }));
      panel.hidden=!hints.length;
    }),300);
  }
}
async function refresh() {
  queryRun?.abort();
  $('recommendations').hidden=true;
  queryRun=new AbortController();
  const signal=queryRun.signal;
  const q=$('search').value.trim();
  const draft=$('draft').value.trim() || capture.turns?.at(-1)?.text || '';
  const suggest=!q && !!draft && !$('archive').checked;
  try {
    const options={...filters(),vectors};
    const matches=await search(rows,project?.id,q || (suggest?draft:''),{...options,suggest},signal);
    if (signal.aborted) return;
    suggestContext(signal,suggest?matches:[]);
    // Preserve access to the rest of the project when suggestions are scarce.
    if (suggest) {
      const found=new Set(matches.map(x=>x.row.id));
      matches.push(...(await search(rows,project?.id,'',options,signal)).filter(x=>!found.has(x.row.id)));
    }
    if (signal.aborted) return;
    $('count').textContent=(q?'Results':suggest?'Best matches first':'Recent')+' · '+matches.length;
    $('more').hidden=matches.length<=shown;
    $('results').replaceChildren(...matches.slice(0,shown).map(renderMatch));
    if (!matches.length) $('results').append(node('p',!project?'Choose or create a project to use saved memories.':rows.length?'No matches. Try fewer filters.':'Save a note, decision or project instruction to get started.'));
  } catch (e) {if (!signal.aborted) fail(e);}
}
async function load(id='',switching=false) {
  const version=++loading;
  targetProjectId=id;
  invalidate();
  invalidateImports();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  queryRun?.abort();
  if (switching && project && project.id!==id) {
    $('draft').value='';
    discardCapture();
  }
  picks.clear();
  rows=[]; project=null;
  $('recommendations').hidden=true;
  $('results').replaceChildren(); $('preview').replaceChildren();
  let all=await listProjects(), state=null;
  if (id && all.some(p=>p.id===id)) {
    try { state=await snapshot(id); }
    catch (error) {
      all=await listProjects();
      if (all.some(p=>p.id===id)) throw error;
    }
  }
  if (version!==loading) return;
  if (id && !state) {
    $('draft').value='';
    discardCapture();
  }
  project=state?.project || null;
  targetProjectId=project?.id || '';
  rows=state?.rows || [];
  $('project').replaceChildren(option('Temporary',''),...all.map(p=>option(p.name,p.id)));
  $('project').value=project?.id || '';
  $('platform').replaceChildren(option('All platforms',''),...[...new Set(rows.map(r=>r.platform).filter(Boolean))].map(t=>option(t,t)));
  $('space').textContent=mib(all.reduce((n,p)=>n+p.bytes,0))+' / 50 MiB';
  $('intro').textContent=project?'Search stays on this device. Review the destination before sending.':'No saved memories, auto-capture, history or draft recovery in this workspace.';
  $('mode').textContent=project?'Local project':'Temporary';
  for (const key of ['policy','import','add','saveDraft','saveResult','remember','answer']) $(key).disabled=!project;
  clearFilters();
  preview();
  await refresh();
}
async function save(change) {
  const p=project;
  if (!p) throw Error('Choose a project first.');
  if (saving) return;
  saving=true;
  let outcome;
  try { outcome=await changeProject(p,change,await getSettings()); }
  finally {saving=false;}
  if (project!==p) return;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  notice(outcome.deleted?'Project deleted.':outcome.skipped ? outcome.added+' saved · '+outcome.skipped+' duplicates skipped.':'Saved on this device.');
  await load(outcome.deleted?'':p.id,outcome.deleted);
}
$('project').onchange=guard(async()=>{
  if (project && ($('draft').value || $('output').value || capture.text) && !confirm('Switch projects and clear this draft, capture and result?')) {
    $('project').value=project.id; return;
  }
  await load($('project').value,true);
  notice('');
});
$('create').onclick=guard(async()=>{
  const name=prompt('New project name');
  if (!name?.trim()) return;
  if (project && !confirm('Switch to the new project and clear this workspace draft?')) return;
  const created=await newProject(name,await getSettings());
  await load(created.id,true);
  notice('Project created. New memories are private by default.');
});
$('more').onclick=()=>{shown+=15;refresh();};
$('reset').onclick=$('suggest').onclick=()=>{clearFilters();refresh();};
for (const id of ['search','type','platform','source','from','through','match','archive']) $(id).oninput=()=>{shown=15;refresh();};
for (const id of ['draft','engine','framework','profile']) $(id).oninput=changed;

function edit(row={}) {
  if (!project) throw Error('Choose a project to save this item.');
  editing=row.id ? row : null;
  $('editTitle').textContent=(editing?'Edit in ':'Save to ')+project.name;
  $('body').value=row.text || '';
  $('name').value=row.title || row.text?.trim().split('\n')[0].slice(0,70) || '';
  $('kind').value=TYPES.includes(row.type)?row.type:'Note';
  $('site').value=row.platform || '';
  $('attribution').value=row.source || '';
  $('private').checked=row.private!==false;
  $('archived').checked=!!row.archived;
  $('expires').value=row.expires ? iso(row.expires-1) : '';
  $('remove').hidden=!editing;
  $('body').oninput();
  $('editor').showModal();
}
$('body').oninput=()=>{
  const value=$('body').value;
  $('sensitive').textContent=maskSensitive(value).changed?'Possible sensitive information. Remove personal details before saving. Known credentials are blocked.':
    'Keep sensitive details out of titles and sources. Local data is readable in this browser profile.';
};
$('add').onclick=()=>edit();
$('edit').onsubmit=guard(async e=>{
  e.preventDefault();
  await save({edit:editing?.id,entries:[{title:$('name').value,text:$('body').value,type:$('kind').value,
    source:$('attribution').value,platform:$('site').value,expires:date($('expires').value,true),
    private:$('private').checked,archived:$('archived').checked,created:editing?.created}]});
});
$('editor').onclose=()=>{editing=null;$('edit').reset();};
$('remove').onclick=guard(async()=>{if (editing && confirm('Permanently delete this entry?')) await save({remove:editing.id});});
$('saveDraft').onclick=()=>edit({type:'Prompt',text:$('draft').value});
$('saveResult').onclick=()=>edit({type:resultIsReply?'Answer':'Prompt',text:$('output').value});
$('permissions').addEventListener('close',()=>{if (!$('permissions').open) exportVersion++;});
$('policy').onclick=()=>{
  exportVersion++;
  $('usage').textContent=project.name+' · '+rows.length+' entries · '+mib(project.bytes)+' / '+project.limit+' MiB';
  $('meter').value=project.bytes/(project.limit*1048576);
  $('limit').value=project.limit;
  $('days').value=project.days;
  $('auto').value=project.auto.join('\n');
  $('blocked').replaceChildren(...new Set([...TYPES,...rows.map(r=>r.platform).filter(Boolean),...project.blocked]));
  for (const text of [...$('blocked').childNodes]) {
    const label=node('label',''),box=node('input','');
    box.type='checkbox';box.value=text.textContent;box.checked=project.blocked.includes(box.value);
    label.append(box,text);$('blocked').append(label);
  }
  $('permissions').showModal();
};
$('prefs').onsubmit=guard(async e=>{
  e.preventDefault();
  const auto=$('auto').value.split('\n').map(x=>x.trim()).filter(Boolean);
  if (auto.some(url=>!REPLY_HOSTS.some(host=>url==='https://'+host))) throw Error('Use an exact ChatGPT, Gemini or Claude HTTPS origin.');
  if (auto.some(url=>!project.auto.includes(url)) && !confirm('Automatically save eligible prompt pairs from these origins in this project?')) return;
  await save({policy:{auto,limit:Number($('limit').value),days:Number($('days').value),
    blocked:[...$('blocked').querySelectorAll(':checked')].map(x=>x.value)}});
});
$('forget').onclick=guard(async()=>{if (confirm('Permanently delete '+project.name+' and all its memories?')) await save({forget:true});});
$('export').onclick=guard(async()=>{
  const expected=project, version=++exportVersion;
  const current=()=>!!expected && project===expected && version===exportVersion && $('permissions').open;
  if (!current() || !confirm('Export all entries, including private ones, as readable JSON? Store the file securely.')) return;
  const settings=await getSettings();
  if (!current()) return;
  const state=await snapshot(expected.id);
  if (!current()) return;
  if (state.project.id!==expected.id || state.project.revision!==expected.revision) throw Error('Project changed. Review again.');
  const data={format:'PromptOptimizer.memory.1',name:expected.name,entries:state.rows.map(({id,project,...entry})=>entry)};
  const serialized=JSON.stringify(data);
  assertSafe(serialized,settings);
  const anchor=node('a','');
  anchor.href=URL.createObjectURL(new Blob([serialized],{type:'application/json'}));
  anchor.download='project-memory.json';anchor.click();
  setTimeout(()=>URL.revokeObjectURL(anchor.href),10000);
});

function discardCapture() {
  capture={};
  $('capture').textContent='';
  $('inbox').hidden=$('replies').hidden=$('insert').hidden=true;
}
$('dismiss').onclick=()=>{discardCapture();changed();};
$('remember').onclick=()=>edit(capture);
$('answer').onclick=()=>edit({...capture,type:'Answer',text:capture.turns.at(-1).text});
$('use').onclick=()=>{
  if (capture.text.length>20000) return notice('This capture exceeds 20,000 characters. Save an excerpt instead.');
  $('draft').value=capture.text;
  changed();
};
$('import').onclick=()=>{
  invalidateImports();
  $('existing').value='';
  $('existingList').replaceChildren();
  $('file').value='';
  $('imports').showModal();
};
$('imports').onclose=()=>{if (!$('imports').open) {invalidateImports();$('existingList').replaceChildren();$('file').value='';synced=false;}};
$('existing').onchange=guard(async()=>{
  invalidateImports();
  const expected=project, version=importVersion;
  const source=$('existing').value;
  $('existingList').replaceChildren();
  if (!source) return;
  const items=source==='history'?await getHistory():await getLibrary();
  if (source!==$('existing').value || !importCurrent(expected,version)) return;
  if (!items.length) $('existingList').textContent='No entries yet.';
  for (const r of items) {
    const text=r.text || [r.original,r.optimized].filter(Boolean).join('\n\n');
    $('existingList').append(btn(r.title || text.slice(0,85),()=>{
      if (!importCurrent(expected,version)) return;
      $('imports').close();
      edit({title:r.title,type:'Prompt',text,source,platform:r.engine});
    }));
  }
});
function reviewFile(name,text,platform) {
  if (!text.trim() || text.length>100000 || text.includes('\0')) throw Error('Choose a text document of up to 100,000 characters.');
  $('imports').close();
  edit({type:'Document',text,title:name.slice(0,140),source:name.slice(0,240),platform});
}
let synced=false;
$('synced').onclick=()=>{synced=true;$('file').click();};
$('file').oncancel=()=>{synced=false;};
$('file').onchange=guard(async()=>{
  const file=$('file').files[0];
  const platform=synced?'Google Drive':'Local file';
  synced=false;
  invalidateImports();
  const expected=project, version=importVersion;
  if (!file || !importCurrent(expected,version)) return;
  const backup=/\.json$/i.test(file.name);
  if (!/\.(txt|md|markdown|json)$/i.test(file.name) || file.size>(backup?52*1048576:400000)) throw Error('Choose a supported document or a project backup.');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
  if (!importCurrent(expected,version)) return;
  if (!backup) return reviewFile(file.name,text,platform);
  const data=JSON.parse(text);
  if (data?.format!=='PromptOptimizer.memory.1' || !Array.isArray(data.entries) || data.entries.length>5000) throw Error('Invalid memory backup.');
  const entries=unexpired(data.entries), expired=data.entries.length-entries.length;
  if (!entries.length) throw Error('Every entry in this backup has expired. Nothing to import.');
  if (confirm('Import '+entries.length+' entries as private into '+project.name+'?'+(expired?' '+expired+' expired entries will be skipped.':'')+' Existing entries stay unchanged.')) {
    await save({entries:entries.map(r=>({...r,private:true}))});
  }
});
$('drive').onclick=guard(async()=>{
  invalidateImports();
  const expected=project, version=importVersion;
  if (!importCurrent(expected,version)) return;
  const controller=new AbortController();
  driveController=controller;
  try {
    const result=await chooseDriveFile($('picker').value,$('imports'),controller.signal);
    if (result && importCurrent(expected,version)) reviewFile(result.name,result.text,'Google Drive');
  } finally {if (driveController===controller) driveController=null;}
});

function approve(destination,plan,extra='') {
  pendingConsent?.(false);
  $('destination').textContent=destination+' May use a paid provider. Includes your configured instructions. Excerpts may contain personal information.';
  const outgoing=$('outgoing');
  outgoing.replaceChildren();
  const section=(label,body)=>{
    const card=node('article','');
    card.append(node('strong',label),node('p',body));
    outgoing.append(card);
  };
  if (plan.isReply) {
    for (const turn of JSON.parse(plan.draft)) section(turn.role==='user'?'You':'Assistant',turn.text);
  } else section('Draft',plan.draft);
  if (extra) section('Request details',extra);
  for (const item of plan.context.items) section([item.ref,item.type,item.title,item.date].join(' · '),item.text);
  outgoing.scrollTop=0;
  const dialog=$('approve');
  const version=operation;
  dialog.returnValue='';
  return new Promise(resolve=>{
    const finish=approved=>{
      if (pendingConsent!==finish) return;
      pendingConsent=null;
      dialog.onclose=null;
      $('outgoing').textContent='';
      if (dialog.open) dialog.close();
      resolve(approved===true && version===operation);
    };
    pendingConsent=finish;
    dialog.onclose=()=>{if (!dialog.open) finish(false);};
    $('send').onclick=e=>{if (e.isTrusted) finish(true);};
    $('decline').onclick=()=>finish(false);
    dialog.showModal();
    $('decline').focus();
  });
}
function replyRun(plan,version) {
  const port=chrome.runtime.connect({name:'memory-replies'});
  let done=false, model;
  const id=crypto.randomUUID(),url=capture.chat.url;
  let resolve,reject;
  const promise=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
  function close(value,error) {
    if (done) return;
    done=true;
    port.disconnect();
    if (error) reject(Error(error));
    else resolve(value);
  }
  port.onDisconnect.addListener(()=>close(null,'Conversation changed or unavailable. Reopen Memory from the chat.'));
  port.onMessage.addListener(async m=>{
    if (done || version!==operation) return;
    if (m.type==='ready') {
      model=m.model;
      const approved=await approve('Send the visible conversation and selected references to '+m.provider+' · '+model+'?',plan,
        m.hasExample?'Includes your reply example.':'');
      if (!approved || done || version!==operation) return close(null);
      port.postMessage({type:'approve',approved:true,model,route:url});
    } else if (m.type==='enabled') port.postMessage({type:'generate',route:url,id,turns:capture.turns});
    else if (m.type==='result' && m.id===id && m.replies?.length) close({replies:m.replies,engine:model});
    else if (m.code) close(null,m.code==='RATE_LIMIT'?'Wait for the reply cooldown.':'Reply unavailable. Check the conversation and provider settings. ('+m.code+')');
  });
  port.postMessage({type:'prepare',chat:capture.chat,turns:capture.turns,memory:plan.memory});
  return {promise,cancel:()=>close(null)};
}
async function run(reply) {
  invalidate();
  const version=operation;
  const plan=route(reply?'reply':'prompt');
  if (!plan.draft) throw Error('Enter a draft first.');
  if (reply && !capture.chat) throw Error('Review a visible chat first.');
  if (project) await selectedRecords(project,plan.memory.ids);
  if (version!==operation) return;
  const handle=reply?replyRun(plan,version):startRun({
    action:'optimize',text:plan.draft,memory:plan.memory,profileId:$('profile').value,review:true,frameworkId:$('framework').value,engine:$('engine').value
  },{onApproval:details=>version===operation && approve((details.fallback?'Fallback · ':'')+'Send to '+details.engine+' · '+details.model+' ('+details.origin+')?',plan,[details.estimate,details.preview].filter(Boolean).join('\n'))});
  current=handle;
  $('cancel').hidden=false;
  $('run').disabled=$('replies').disabled=true;
  status('Preparing…');
  try {
    const data=await handle.promise;
    if (version!==operation) return;
    if (!data) return status('Cancelled or context changed.');
    if (project) await selectedRecords(project,plan.memory.ids);
    if (version!==operation) return;
    resultIsReply=reply;
    $('response').hidden=false;
    $('insert').hidden=!capture.chat;
    $('used').textContent=data.engine+' · '+picks.size+' references';
    $('output').value=reply?data.replies[0].text:data.optimized;
    if (reply) {
      for (const r of [...data.replies,{intent:'continue',text:continuationText(capture.turns)}]) {
        $('choices').append(btn((REPLY_INTENT_LABELS[r.intent] || 'Continue')+' · '+r.text,()=>{$('output').value=r.text;}));
      }
    }
    status(data.degraded?'Provider unavailable. Review the offline draft.':'Ready to edit. No history saved.');
    $('response').scrollIntoView({block:'nearest'});
  } finally {
    if (version===operation) {
      current=null;
      $('cancel').hidden=true;
      $('run').disabled=$('replies').disabled=false;
    }
  }
}
$('run').onclick=guard(()=>run(false));
$('replies').onclick=guard(()=>run(true));
$('cancel').onclick=()=>invalidate('Cancelled.');
$('copy').onclick=guard(async()=>{
  if (project) await selectedRecords(project,[...picks.keys()]);
  await navigator.clipboard.writeText($('output').value);
  status('Copied.');
});
$('insert').onclick=guard(async()=>{
  const chat=capture.chat;
  if (!chat || !confirm('Insert this edited result into '+new URL(chat.url).hostname+'? The site can read inserted text. Nothing will be submitted.')) return;
  const version=operation;
  if (project) await selectedRecords(project,[...picks.keys()]);
  if (version!==operation) return;
  const tab=await chrome.tabs.get(chat.tab);
  if (tab.url && tab.url!==chat.url) throw Error('The destination changed. Copy the result manually.');
  await chrome.tabs.update(tab.id,{active:true});
  if (version!==operation) return;
  const ok=await chrome.tabs.sendMessage(tab.id,{type:'INSERT_MEMORY',ticket:chat.ticket,text:$('output').value,reply:resultIsReply},{documentId:chat.document});
  if (!ok) {status('Chat or editor changed. Copy the result manually.');return;}
  $('insert').hidden=true;
  status('Inserted. Review in the chat before sending.');
});
const stop=observeMemory(async id=>{
  if (project?.id!==id && targetProjectId!==id) return;
  await load(id);
  notice('Project changed in another window. Review your context again.');
});
let saving=false;
window.addEventListener('pagehide',()=>{stop();invalidateImports();invalidate();queryRun?.abort();});
window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
try {
  await purgeExpired();
  await load();
  loadVectors().then(rank=>{
    vectors=rank;
    $('match').options[0].textContent='Hybrid · local vectors';
    refresh();
  }).catch(()=>{
    $('match').options[0].textContent='Keywords + concepts';
    notice('Offline embeddings unavailable. Keyword and concept search remain available.');
  });
  if (location.hash) {
    const res=await chrome.runtime.sendMessage({type:'TAKE_MEMORY',id:location.hash.slice(1)});
    if (!res.success) throw Error('Capture expired. Reopen Memory from the original page.');
    capture=res.data;
    $('draft').value=capture.draft || '';
    $('capture').textContent=capture.text;
    $('inbox').hidden=!capture.text;
    $('answer').hidden=$('replies').hidden=!capture.turns;
    changed();
  }
  setInterval(()=>{
    if (rows.some(r=>!active(r))) {
      invalidate('A memory expired. Review the remaining context.');
      purgeExpired().catch(fail);
    }
  },10000);
  // Sweep all projects, even when the selected workspace has no expiring entries.
  setInterval(()=>purgeExpired().catch(fail),60000);
} catch(e) {fail(e);}
