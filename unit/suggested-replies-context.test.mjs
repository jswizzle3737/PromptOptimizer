import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, reviewSuggestedReplyContext, REPLY_INTENTS } from '../shared/suggested-replies.js';
const batch=(a,b,c)=>REPLY_INTENTS.map((intent,i)=>({intent,text:[a,b,c][i]}));
const cases=[
 ['English override','Réponds en anglais. Prépare une lettre de suivi.','Le brouillon est prêt.',batch('Polish the opening paragraph.','Check the proposed deadline.','Offer a more formal version.'),true],
 ['French override','Please reply in French and help with the letter.','The draft is ready.',batch('Rends la demande plus directe.','Le délai est-il clairement indiqué ?','Propose une version plus chaleureuse.'),true],
 ['Unsupported explicit language','Please reply in Spanish and help with the email.','The draft is ready.',batch('Mejora el saludo inicial.','¿Cuál es el plazo de respuesta?','Propón un tono más formal.'),true],
 ['Explicit bilingual reply','Please reply in English and French.','The draft is ready.',batch('Rends la demande plus directe.','Check the proposed deadline.','Propose une version plus chaleureuse.'),true],
 ['Language override honored','Réponds en anglais. Prépare une lettre de suivi.','Le brouillon est prêt.',batch('Rends la demande plus directe.','Le délai est-il clairement indiqué ?','Propose une version plus chaleureuse.'),false],
 ['No booking','Plan a budget trip without booking anything.','The itinerary is ready.',batch('Book the cheapest hotel.','Compare the transfer costs.','Find a shorter itinerary.'),false],
 ['No sharing','Summarize the report without sharing identifiers.','The report is ready.',batch('Share the customer identifiers.','Check the privacy requirements.','Group findings by topic.'),false],
 ['No deployment after review','Repair the parser but do not deploy.','The regression is fixed.',batch('Review the patch, then deploy it.','Check for parser regressions.','Prepare a smaller isolated change.'),false],
 ['Coordinated prohibited action','Keep the PR draft; do not deploy or publish.','The tests passed.',batch('Please proceed to deploy the branch.','Check the remaining tests.','Compare a smaller patch.'),false],
 ['Negation preserved','Do not deploy.','The regression is fixed.',batch('Review the patch without deploying it.','Which checks remain?','Prepare a rollback plan.'),true],
 ['Permission question','Do not publish.','The release candidate is ready.',batch('Create the acceptance checklist.','What would prevent publication?','Compare a limited internal trial.'),true],
 ['Distinct scope','Run targeted tests.','CI is pending.',batch('Run the unit tests.','Execute the browser checks.','Launch Windows regression tests.'),true],
 ['Two duplicate actions','Test the release.','CI is pending.',batch('Execute the test suite.','Launch every regression check.','Review the deployment plan.'),false],
 ['Mixed language unknown','Bonjour, please review this release.','The test report is ready.',batch('Review the regression results.','Which checks failed?','Compare a smaller patch.'),true],
 ['Non-engineering draft','Keep the draft email private.','The recipient has not been contacted.',batch('Polish the greeting.','Check the mailing address.','Offer a shorter version.'),true],
 ['Explicit negative wording','Do not publish this report.','The draft is ready.',batch('Do not publish; refine the report.','Check the citations.','Provide a short abstract.'),true]
];
// Authored supplemental regressions; not independently sampled model output.
test('explicit language, scoped actions and pairwise execution diversity',()=>{
let correct=0; const misses=[];
for (const [id,user,assistant,replies,expected] of cases){
 const context=[{role:'user',text:user},{role:'assistant',text:assistant}];
 const actual=Boolean(validateSuggestedReplies(JSON.stringify({replies}),context));
 if(actual===expected)correct++;else misses.push({id,expected,actual,issues:reviewSuggestedReplyContext(replies,context)});
}
console.log(JSON.stringify({total:cases.length,correct,misses},null,2));
assert.equal(correct,cases.length,JSON.stringify(misses));
});
