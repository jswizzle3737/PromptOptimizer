// Extension pages and worker only. Never include this module in web_accessible_resources.
import { redactCredentials } from './secrets.js';

export const TYPES = ['Note','Instruction','Preference','Decision','Task','Requirement','Workflow','Prompt','Answer','Conversation','Research','Document','Email'];
export const LIMITS = { items:5000, projects:50, bytes:50*1024*1024, text:100000 };
const utf8 = new TextEncoder();
export const bytes = value => utf8.encode(JSON.stringify(value)).length;
export const active = (row, now=Date.now()) => row.expires === 0 || row.expires > now;
export const fold = text => text.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();

export function assertSafe(value, settings) {
  const text = String(value);
  if (redactCredentials(text)!==text ||
    Object.entries(settings).some(([name,key]) => name.endsWith('ApiKey') && typeof key==='string' && key.trim() && text.includes(key.trim())))
    throw Error('Remove possible credentials before continuing.');
}

export function sourceOrigin(url) {
  try {
    const u = new URL(url);
    if (['http:','https:'].includes(u.protocol) && !u.username && !u.password) return u.origin;
  } catch {}
  return '';
}
function clean(value, max, required=false) {
  if (typeof value!=='string' || value.length>max || /[\0\u202a-\u202e\u2066-\u2069]/u.test(value) || (required && !value.trim()))
    throw Error('Check empty fields, length and unsupported control characters.');
  return value.trim();
}

export function normalizeRecord(input, settings, now=Date.now()) {
  if (!TYPES.includes(input?.type)) throw Error('Unknown memory type.');
  const expires = input.expires ?? 0;
  if (!Number.isSafeInteger(expires) || expires<0 || expires>8640000000000000 || (expires && expires<=now))
    throw Error('Choose an expiration date in the future.');
  const row = {
    title:clean(input.title,140,true), text:clean(input.text,LIMITS.text,true),
    source:clean(input.source ?? '',240), platform:clean(input.platform ?? '',80),
    type:input.type, expires, private:input.private!==false, archived:input.archived===true,
    created:Number.isSafeInteger(input.created) && input.created>0 && input.created<=now ? input.created : now,
    updated:now
  };
  for (const key of ['text','title','platform','source']) assertSafe(row[key],settings);
  if (/^https?:/i.test(row.source)) {
    const origin=sourceOrigin(row.source);
    if (!origin) throw Error('Invalid source URL.');
    row.source=origin+new URL(row.source).pathname;
  }
  return row;
}

// Backups keep expiry dates. Drop entries that expired after export instead of failing the whole import.
export const unexpired = (entries, now=Date.now()) => entries.filter(r => !(Number.isSafeInteger(r?.expires) && r.expires>0 && r.expires<=now));

export function checkCapacity(projects, delta, countDelta, limit) {
  if (!Number.isSafeInteger(limit) || limit<1 || limit>50) throw Error('Choose a limit between 1 and 50 MiB.');
  const total = projects.reduce((sum,p)=>sum+p.bytes,0);
  const totalCount = projects.reduce((sum,p)=>sum+p.count,0);
  if (total+delta>LIMITS.bytes || (countDelta>0 && totalCount+countDelta>LIMITS.items)) throw Error('Memory limit reached. Export and remove unused entries.');
}

let opening;
function database() {
  if (!opening) opening = new Promise((resolve,reject)=>{
    const request = indexedDB.open('promptoptimizer-memory',1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('projects',{keyPath:'id'});
      const rows = db.createObjectStore('memories',{keyPath:'id'});
      rows.createIndex('project','project');
      rows.createIndex('expires','expires');
    };
    request.onsuccess = () => {
      const db=request.result;
      db.onversionchange=()=>{ db.close(); opening=null; };
      resolve(db);
    };
    request.onerror=()=>{opening=null;reject(Error('Local memory storage unavailable.'));};
  });
  return opening;
}
const get = request => new Promise((resolve,reject)=>{
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
});

// Transactions serialize between tabs. Never await a network operation inside one.
async function transaction(write, fn) {
  const db=await database();
  const tx=db.transaction(['projects','memories'],write?'readwrite':'readonly');
  const complete=new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(Error('Storage unavailable or full. No changes saved.'));
  });
  try {
    const result=await fn(tx.objectStore('projects'),tx.objectStore('memories'));
    await complete;
    return result;
  } catch (error) {
    try {tx.abort();} catch {}
    await complete.catch(()=>{});
    if (error instanceof DOMException) throw Error('Storage unavailable or full. No changes saved.');
    throw error;
  }
}
const instance=crypto.randomUUID();
function notify(id) {
  const channel=new BroadcastChannel('po-memory-changed');
  channel.postMessage({id,instance});
  channel.close();
}
export function observeMemory(fn) {
  const channel=new BroadcastChannel('po-memory-changed');
  channel.onmessage=e=>{if(e.data?.instance!==instance) fn(e.data.id);};
  return ()=>channel.close();
}

export const listProjects = () => transaction(false, p=>get(p.getAll()));
export async function newProject(name,settings) {
  name=clean(name,70,true);
  assertSafe(name,settings);
  const project={id:crypto.randomUUID(),name,revision:1,bytes:0,count:0,limit:50,days:0,auto:[],blocked:[]};
  await transaction(true,async p=>{
    const all=await get(p.getAll());
    if (all.length>=LIMITS.projects || all.some(x=>fold(x.name)===fold(name))) throw Error('Choose a unique project name. Maximum 50 projects.');
    p.add(project);
  });
  notify(project.id);
  return project;
}
export function snapshot(id) {
  return transaction(false,async(p,m)=>{
    const project=await get(p.get(id));
    if (!project) throw Error('Project unavailable.');
    return {project,rows:(await get(m.index('project').getAll(id))).filter(r=>active(r))};
  });
}
function checkProject(p, expected) {
  if (!p || p.id!==expected.id || p.revision!==expected.revision) throw Error('Project changed. Refresh and review the selection again.');
}
export function allowed(p,row) {
  return row.project===p.id && active(row) && !row.archived && !row.private &&
    !p.blocked.includes(row.type) && !p.blocked.includes(row.platform);
}

// Resolve IDs again at each use. No body supplied by the caller is trusted.
export function selectedRecords(expected,ids) {
  if (!Array.isArray(ids) || ids.length>3 || new Set(ids).size!==ids.length) throw Error('Choose up to three different sources.');
  return transaction(false,async(p,m)=>{
    const project=await get(p.get(expected.id));
    checkProject(project,expected);
    const rows=[];
    for (const id of ids) {
      const row=await get(m.get(id));
      if (!row || !allowed(project,row)) throw Error('A selected memory is no longer available.');
      rows.push(row);
    }
    return rows;
  });
}

export async function changeProject(expected, change, settings) {
  const result=await transaction(true,async(p,m)=>{
    const projects=await get(p.getAll());
    const project=projects.find(x=>x.id===expected.id);
    checkProject(project,expected);
    const rows=await get(m.index('project').getAll(project.id));
    const now=Date.now();
    let added=0, skipped=0;
    if (change.forget) {
      for (const row of rows) m.delete(row.id);
      p.delete(project.id);
      return {deleted:true};
    }
    if (change.policy) {
      const {days,limit,blocked,auto}=change.policy;
      if (!Number.isInteger(days) || days<0 || days>3650 || !Array.isArray(blocked) ||
          !Array.isArray(auto) || auto.length>20 || auto.some(x=>sourceOrigin(x)!==x || !x.startsWith('https://')))
        throw Error('Invalid project permissions.');
      if (projects.some(p=>p.id!==project.id && p.auto.some(origin=>auto.includes(origin))))
        throw Error('An origin can auto-save to only one project. Remove it from the previous project first.');
      Object.assign(project,{days,limit,blocked:blocked.map(x=>clean(x,80,true)),auto:[...new Set(auto)]});
    }
    if (change.entries && (!Array.isArray(change.entries) || change.entries.length>LIMITS.items)) throw Error('Too many records.');
    const kept=rows.filter(r=>active(r,now) && r.id!==change.remove && r.id!==change.edit);
    const before=project.bytes;
    if (change.edit && !rows.some(r=>r.id===change.edit && active(r,now))) throw Error('Entry unavailable.');
    if (change.edit && change.entries?.length!==1) throw Error('Edit one memory at a time.');
    for (const r of rows) if (!active(r,now) || r.id===change.remove || r.id===change.edit) m.delete(r.id);
    const seen=new Set(kept.map(r=>fold(r.text)));
    for (const input of change.entries || []) {
      const row=normalizeRecord(input,settings,now);
      const key=fold(row.text);
      if (seen.has(key)) {
        if (change.edit) throw Error('This content is already saved.');
        skipped++;
        continue;
      }
      seen.add(key);
      if (project.days) row.expires=Math.min(row.expires || Infinity, now+project.days*86400000);
      row.project=project.id;
      row.id=change.edit || crypto.randomUUID();
      kept.push(row);
      m.put(row);
      added++;
    }
    const size=kept.reduce((n,row)=>n+bytes(row),0);
    checkCapacity(projects,size-before,kept.length-project.count,project.limit);
    if (size>project.limit*1024*1024) throw Error('Project storage limit reached. Increase the limit or delete entries.');
    Object.assign(project,{bytes:size,count:kept.length,revision:project.revision+1});
    p.put(project);
    return {project,added,skipped};
  });
  notify(expected.id);
  return result;
}

export async function purgeExpired() {
  const changed=await transaction(true,async(p,m)=>{
    const gone=await get(m.index('expires').getAll(IDBKeyRange.bound(1,Date.now())));
    const ids=new Set(gone.map(row=>row.project));
    for (const row of gone) m.delete(row.id);
    for (const id of ids) {
      const project=await get(p.get(id));
      if (!project) continue;
      for (const row of gone) if (row.project===id) {
        project.count--;
        project.bytes-=bytes(row);
      }
      project.revision++;
      p.put(project);
    }
    return ids;
  });
  changed.forEach(notify);
}
