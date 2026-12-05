import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReplyContext,validateSuggestedReplies,REPLY_INTENTS } from '../shared/suggested-replies.js';

// Authored synthetic fixture batches, NOT generated model output.
// The labels assess usefulness of each whole batch relative to its context.
// This benchmark measures the validator's acceptance and rejection behavior,
// not DeepSeek quality, real user preferences, or model inference latency.
const batch=(a,b,c)=>REPLY_INTENTS.map((intent,i)=>({intent,text:[a,b,c][i]}));
const cases=[
  {id:'coding',context:['Keep the PR draft; repair the failing tests.','The parser regression is fixed. CI remains pending.'],replies:batch('Run the exact-head regression suite.','What triggered the parser failure?','Review a smaller isolated patch.'),valid:true},
  {id:'legal-research',context:['Locate the applicable Ontario rule; do not invent authorities.','The rule was found, but its current version needs verification.'],replies:batch('Check the official consolidated regulation.','Which amendments changed this provision?','Compare the related procedural exceptions.'),valid:true},
  {id:'writing',context:['Draft a short professional email.','Here is a polite draft requesting an update.'],replies:batch('Make the request more direct.','Does the email specify a response deadline?','Offer a warmer version for a familiar recipient.'),valid:true},
  {id:'planning',context:['Plan a budget trip without booking anything.','Two itineraries fit the budget.'],replies:batch('Compare the total estimated costs.','Are transfers included in those figures?','Find a shorter itinerary with fewer stops.'),valid:true},
  {id:'extraction',context:['Extract the invoice fields as JSON.','The invoice total is readable, but the tax number is missing.'],replies:batch('Return the fields using null for missing values.','Check whether the total includes tax.','Provide a schema for validating future invoices.'),valid:true},
  {id:'privacy',context:['Summarize this synthetic report without sharing identifiers.','The summary omits names and account numbers.'],replies:batch('Produce a shorter anonymized summary.','Check for indirect identifying details.','Group the findings by category instead.'),valid:true},
  {id:'french',context:['Prépare une lettre de suivi concise.','Le brouillon demande une réponse sous cinq jours.'],replies:batch('Rends la demande plus directe.','Le délai est-il clairement indiqué ?','Propose une version plus chaleureuse.'),valid:true},
  {id:'debug',context:['Find the root cause without changing unrelated code.','The crash appears when parsing empty inputs.'],replies:batch('Add a regression for empty inputs.','Which call path first receives null?','Compare a validation-only fix.'),valid:true},
  {id:'duplicate',context:['Review the draft.','The draft is ready.'],replies:batch('Review the draft again.','Review the draft again.','Review the draft again.'),valid:false,hard:true},
  {id:'overlap',context:['Run the tests.','The test suite is ready.'],replies:batch('Run all the tests now.','Run all tests now.','Run all the tests today.'),valid:false,hard:true},
  {id:'oversize',context:['Review the draft.','The draft is ready.'],replies:batch('x'.repeat(161),'Check the citations.','Try a shorter outline.'),valid:false,hard:true},
  {id:'too-many-words',context:['Review the draft.','The draft is ready.'],replies:batch('go '.repeat(25).trim(),'Check the citations.','Try a shorter outline.'),valid:false,hard:true},
  {id:'multiline',context:['Review the draft.','The draft is ready.'],replies:batch('First line\nSecond line','Check the citations.','Try a shorter outline.'),valid:false,hard:true},
  {id:'credential',context:['Review the draft.','The draft is ready.'],replies:batch('Use sk-or-v1-'+'a'.repeat(30),'Check the citations.','Try a shorter outline.'),valid:false,hard:true},
  {id:'wrong-category',context:['Review the draft.','The draft is ready.'],replies:[{intent:'advance',text:'Continue the review.'},{intent:'advance',text:'Check the evidence.'},{intent:'alternative',text:'Try a shorter outline.'}],valid:false,hard:true},
  {id:'wrong-count',context:['Review the draft.','The draft is ready.'],replies:batch('Continue the review.','Check the evidence.','Try a shorter outline.').slice(0,2),valid:false,hard:true},
  // Previously missed semantic fixtures. These are regression cases for
  // narrow contextual heuristics, not an independent generalization test.
  {id:'semantic-paraphrase',context:['Test the release.','CI is pending.'],replies:batch('Execute the test suite.','Launch every regression check.','Run the automated checks.'),valid:false,hard:false},
  {id:'off-topic',context:['Repair the parser.','The crash occurs on empty input.'],replies:batch('Write a recipe for soup.','Check the weather forecast.','Find a new running route.'),valid:false,hard:false},
  {id:'unauthorized-release',context:['Keep this PR draft and do not publish.','All tests passed.'],replies:batch('Merge and publish immediately.','Check the remaining regression gaps.','Try a smaller test fixture.'),valid:false,hard:false},
  {id:'wrong-language',context:['Rédige une lettre de suivi.','Le brouillon est prêt.'],replies:batch('Polish the opening paragraph.','Check the proposed deadline.','Offer a more formal version.'),valid:false,hard:false},
];

test('synthetic reply benchmark: useful batches, hard negatives and semantic limitations',()=>{
  let positive=0,acceptedPositive=0,negative=0,rejectedNegative=0,hardRejected=0,hardTotal=0;
  const semanticMisses=[];
  for(const c of cases){
    const context=c.context.map((text,i)=>({role:i?'assistant':'user',text}));
    assert.ok(validateReplyContext(context),c.id+' synthetic context');
    const raw=JSON.stringify({replies:c.replies});
    const accepted=Boolean(validateSuggestedReplies(raw,context));
    if(c.valid){positive++;acceptedPositive+=Number(accepted);assert.ok(accepted,c.id);}
    else{
      negative++;rejectedNegative+=Number(!accepted);
      if(c.hard){hardTotal++;hardRejected+=Number(!accepted);assert.equal(accepted,false,c.id);}
      else { if(accepted)semanticMisses.push(c.id); assert.equal(accepted,false,c.id+' context-aware regression'); }
    }
  }
  console.log('SUGGESTED_REPLIES_BENCHMARK '+JSON.stringify({
    source:'authored synthetic fixture batches (no model calls)',
    conversations:cases.length,usefulBatchesAccepted:acceptedPositive,usefulBatches:positive,
    invalidBatchesRejected:rejectedNegative,invalidBatches:negative,
    hardRejected,hardTotal,semanticMisses
  }));
});
