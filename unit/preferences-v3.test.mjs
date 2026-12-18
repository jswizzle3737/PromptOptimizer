import {test} from 'node:test';
import assert from 'node:assert/strict';
import {normalizePreferences,learnPatch,preferenceGuidance} from '../shared/preferences.js';
import {estimateRequest} from '../shared/estimate.js';
import {projectSignal,rankProjects,conflictDetails,reviewReminders} from '../shared/memory-search.js';

test('new installs start simple, returning users retain Advanced and invalid steps never run',()=>{
  assert.equal(normalizePreferences().uiMode,'simple');
  const result=normalizePreferences({onboardingComplete:true,activeProfile:'missing',
    favoriteActions:['legal','legal','other'],workflows:[{id:'test',name:'Example',steps:['grammar','bad']}]});
  assert.equal(result.uiMode,'advanced');
  assert.equal(result.activeProfile,'');
  assert.deepEqual(result.favoriteActions,['legal']);
  assert.deepEqual(result.workflows,[]);
});

test('learning is optional, bounded and cleared on opt-out',()=>{
  const signal={quickAction:'friendly',edited:true,delta:-20,original:'private'};
  assert.deepEqual(learnPatch({},signal),{});
  const prefs=normalizePreferences({learningEnabled:true});
  for(let i=0;i<1200;i++) Object.assign(prefs,learnPatch(prefs,signal));
  assert.ok(prefs.learnedStyle.accepted<=1000);
  assert.match(preferenceGuidance(prefs),/friendly/);
  assert.match(preferenceGuidance(prefs),/compact/);
  assert.ok(!JSON.stringify(prefs).includes('private'));
  assert.equal(normalizePreferences({...prefs,learningEnabled:false}).learnedStyle.accepted,0);
});

test('request estimates use both rates per million and multiply steps without provider calls',()=>{
  const payload={engine:'openai',inputTokens:1000,steps:3};
  assert.equal(estimateRequest(payload).cost,null);
  assert.equal(estimateRequest({...payload,engine:'offline'}).cost,0);
  const result=estimateRequest({...payload,rates:{openai:{input:2,output:6}}});
  assert.deepEqual([result.input,result.output,result.cost],[3000,2250,0.0195]);
});

const row={project:'A',id:'1',title:'Storage',type:'Decision',text:'Use 32 GB',updated:Date.now(),expires:0};
test('project suggestions omit blocked, expired, archived and private sources and return no body text',()=>{
  const project={id:'A',name:'Example',blocked:['Task']};
  const rows=[{private:true},{archived:true},{expires:1},{type:'Task'}].map(r=>({...row,...r}));
  const signal=projectSignal(project,rows);
  assert.equal(signal.docs.length,0);
  assert.deepEqual(rankProjects([signal],'storage'),[]);
  const [hint]=rankProjects([projectSignal(project,[row])],'storage');
  assert.equal(hint.name,'Example');
  assert.deepEqual(Object.keys(hint).sort(),['id','name','reason']);
});
test('review reminders flag changed numbers, age and expiry within the same project',()=>{
  const old={...row,id:'2',updated:Date.now()-200*86400000,text:'Use 64 GB',expires:Date.now()+3600000};
  assert.equal(conflictDetails(row,[old])[0].reason,'Different numbers');
  assert.deepEqual(conflictDetails(row,[{...old,project:'B'}]),[]);
  assert.equal(reviewReminders(old).length,2);
});
