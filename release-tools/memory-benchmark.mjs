// Synthetic search timing only. Excludes disk, model loading, rendering and browser startup.
import { readFile } from 'node:fs/promises';
import { search } from '../shared/memory-search.js';
import { readVectors } from '../shared/embeddings.js';
import { LIMITS } from '../shared/memory.js';

const model=await readFile(new URL('../assets/potion-q4.bin',import.meta.url));
const vectors=await readVectors(Uint8Array.from(model).buffer);
const examples=[
  'Investigate Chromium extension integration failures after a restart.',
  'Call the client about outstanding invoices and confirm the billing contact.',
  'Revisit the design for exporting a project and restoring a backup.',
  'Summarize the meeting notes and assign an owner to each remaining task.'
];
const queries=['browser adapter crash','customer payments','restore saved data','who is responsible'];
for (const [mode,filter] of [['Hybrid',{vectors}],['Keyword',{keyword:true}]]) {
  const rows=Array.from({length:LIMITS.items},(_,i)=>({
    project:'demo',id:String(i),title:'Update '+i,text:examples[i%examples.length]+' Record '+i,
    type:'Note',source:'',platform:'',expires:0,updated:i
  }));
  const times=[];
  for(let i=0;i<12;i++) {
    const start=performance.now();
    await search(rows,'demo',queries[i%queries.length],filter);
    times.push(performance.now()-start);
  }
  const cold=times.shift();
  times.sort((a,b)=>a-b);
  console.log(mode,rows.length,'records, cold',cold.toFixed(1),'ms, warm median',times[5].toFixed(1),'ms');
}
