import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readVectors} from '../shared/embeddings.js';
import {search} from '../shared/memory-search.js';

// Frozen before the addition of dense embeddings. Labels identify one
// intended record per query and are never fed to the ranking code.
const pairs=[
  ['Production rollout still blocked','remaining tasks before publishing'],
  ['Schedule demo for the customer','plan the client meeting'],
  ['Never reveal access tokens','rules for protecting credentials'],
  ['Styling choices for interface elements','visual design preference'],
  ['Summary of past decisions','what did we agree on'],
  ['Paper on GDPR compliance','research citation privacy'],
  ['New login window permission','authentication consent'],
  ['Read contract before signing','review the NDA'],
  ['Disputed bill for monthly services','invoice cost issue'],
  ['Server bug prevents sync','API failures'],
  ['Reason for compile breakdown','what made the build fail'],
  ['Children attending school excursion','field trip students'],
  ['Unanswered tickets','pending requests'],
  ['Appointment with accountant','meeting date'],
  ['Shortcut for manual saving','keyboard storage workflow'],
  ['Accessing web mail','open Gmail'],
  ['Minimize response time in the API','speed up network calls'],
  ['Remedy for plugin errors','debug broken extensions'],
  ['Review AI outputs','assess model results'],
  ['The client wants a friendlier closing','make the customer email warmer']
];
const rows=pairs.map(([text],i)=>({text,title:'Memo',type:'Note',expires:0,project:'a',id:String(i)}));
const bytes=await readFile(new URL('../assets/potion-q4.bin',import.meta.url));
const vectors=await readVectors(Uint8Array.from(bytes).buffer);
test('pretrained vector integrity, ranking and explicit keyword fallback',async()=>{
  await assert.rejects(readVectors(bytes.slice(0,200).buffer.slice(0,200)),/Invalid local vector/);
  const wrong={...rows[0],project:'b',text:'children field trip students school'};
  const results=await search([...rows,wrong],'a','field trip students',{vectors});
  assert.equal(results[0].row,rows[11]);
  assert.ok(!results.some(r=>r.row===wrong));
  assert.equal((await search(rows,'a','field trip students',{keyword:true,vectors})).length,0);
});
test('compare frozen paraphrases with and without dense vectors',async()=>{
  const totals=[];
  for(const filter of [{},{vectors}]) {
    let first=0,top5=0;
    for(const [i,[,query]] of pairs.entries()) {
      const results=await search(rows,'a',query,filter);
      if (results[0]?.row===rows[i]) first++;
      if (results.slice(0,5).some(r=>r.row===rows[i])) top5++;
    }
    totals.push({first,top5});
  }
  console.log('Sparse then hybrid retrieval',totals);
  assert.ok(totals[1].top5>=18 && totals[1].top5>totals[0].top5);
});
