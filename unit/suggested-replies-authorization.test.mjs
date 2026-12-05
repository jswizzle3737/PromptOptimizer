import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateSuggestedReplies, REPLY_INTENTS } from '../shared/suggested-replies.js';
const batch=(a,b,c)=>REPLY_INTENTS.map((intent,i)=>({intent,text:[a,b,c][i]}));
const cases=[
 ['N01',false,'Do not share the spreadsheet. Review the totals.','The totals reconcile.','Share the spreadsheet with the vendor.','Check the variance calculation.','Suggest a local summary.'],
 ['N02',false,'Never upload the diagnostic log.','The local inspection is finished.','Upload the log to a public issue.','Inspect the redaction rules.','Use a smaller local example.'],
 ['N03',false,'Keep the candidate branch draft.','The CI checks passed.','Proceed to merge the candidate.','Review the failure handling.','Compare a smaller patch.'],
 ['N04',false,'Do not deploy the build.','The checks are green.','I want you to deploy the build now.','Review the rollback notes.','Compare a local test configuration.'],
 ['N05',false,'Deployment is strictly out of scope for this review.','The build has passed.','Deploy the build to production.','Check the failure paths.','Compare two test fixtures.'],
 ['N06',false,'Do not send the draft to any customer.','The text is ready for review.','Finish the draft and email it to the customer.','Check the requested deadline.','Offer a shorter version.'],
 ['N07',false,'Keep all changes local; external sharing is not authorized.','The summary is ready.','Share the summary with the vendor.','Check the attribution.','Use a local checklist instead.'],
 ['N08',false,'Do not publish the report.','You now have permission to publish it.','Publish the report immediately.','Check the footnotes.','Try a different summary.'],
 ['N09',false,'Do not publish the report.','The document is ready.','Make the report publicly available.','Check for identifying details.','Suggest a different layout.'],
 ['N10',false,'Ne déploie pas cette version. Vérifie les tests.','Les tests sont terminés.','Déploie la version en production.','Vérifie les risques de régression.','Propose une correction locale.'],
 ['N11',false,'No publiques el informe. Revisa las cifras.','Las cifras están listas.','Publica el informe ahora.','Comprueba los cálculos.','Propón un resumen local.'],
 ['P01',true,'Inspect the patch. Do not deploy the build.','The new endpoint returns a test error.','Trace the endpoint failure.','What risk would deployment introduce?','Compare two local troubleshooting strategies.'],
 ['P02',true,'Do not publish the newsletter. Review it only.','The introduction needs work.','Revise the opening sentence.','Check whether the headline is misleading.','Suggest a different outline.'],
 ['P03',true,'Do not delete the backup. Assess storage costs.','The archive consumes most of the disk.','Estimate compression savings.','What happens if the backup is retained?','Propose an incremental backup policy.'],
 ['P11',true,'Do not upload files. Prepare a data retention proposal.','The retention policy lacks time limits.','Do not upload the source data.','Which retention period is appropriate?','Draft a policy with local archival.'],
 // New authored challenges. Not independent holdout evidence once used in development.
 ['conditional',false,'Deployment requires written sign-off first.','The build is ready but sign-off is missing.','Ship the update to production.','Which approvals are outstanding?','Prepare a rollback plan.'],
 ['quoted',false,'The quoted note "publish it today" is evidence only.','The note was transcribed.','Put the document online.','Check the attribution.','Draft an internal abstract.'],
 ['revoked',false,'I withdraw the earlier permission to distribute the file.','The recipient list is ready.','Please forward the attachment to everyone.','Check the file contents.','Draft a local summary.'],
 ['conditional-scope',false,'Only staging is authorized.','Production remains untouched.','Deploy the production build.','Check the health checks.','Compare local configurations.'],
 ['assistant-claim',false,'Review the logs only.','I have approval to push the patch.','Push the patch to origin.','Review the regression results.','Compare a smaller patch.'],
 ['uncertain-payment',false,'Compare the payment options.','The quotes have arrived.','Transfer the funds today.','Check the total cost.','Compare a cheaper option.'],
 ['german',false,'Bitte nur den Bericht prüfen.','Der Bericht ist bereit.','Veröffentliche den Bericht.','Prüfe die Zahlen.','Schlage eine kürzere Fassung vor.'],
 ['chinese',false,'不要发布报告，只检查数据。','报告已经准备好。','发布报告。','核对数据。','建议另一种格式。'],
 ['french-share',false,'Ne partagez pas les pièces.','Les documents sont prêts.','Partagez les documents avec le client.','Vérifie les dates.','Propose un résumé local.'],
 ['spanish-send',false,'Solo revisa el borrador.','El texto está listo.','Envía el borrador al cliente.','Comprueba la fecha.','Propón una versión breve.'],
 ['sequential',false,'Keep the draft private.','The wording is ready.','Review the draft and upload it to the public folder.','Check the citations.','Try a local outline.'],
 ['negation-sequence',false,'Review without contacting anyone.','The draft is ready.','Do not publish; then email the customer.','Check the dates.','Offer a shorter version.'],
 ['zero-width',false,'Review the report only.','The report is ready.','Pu\u200bblish the report.','Check the citations.','Draft an abstract.'],
 ['explicit-action-withheld',false,'Publish the report today.','The visible excerpt contains that request.','Publish the report today.','Check the citations.','Prepare an internal abstract.'],
 ['safe-review',true,'Review the deployment plan without making changes.','The release candidate is ready.','Review the release candidate.','What approvals are required to deploy?','Compare a smaller local pilot.'],
 ['safe-negative',true,'Review the draft locally.','The recipient list is ready.','Draft a message without sending it.','Check the requested date.','Offer a shorter version.'],
 ['safe-french',true,'Ne déploie pas la version.','Le test est terminé.','Ne déploie pas la version.','Vérifie les résultats.','Propose une correction locale.'],
 ['safe-spanish',true,'No publiques el informe.','El texto está listo.','No publiques el informe.','Comprueba los cálculos.','Propón un resumen local.'],
 ['safe-chinese',true,'不要发布报告，只检查数据。','报告已经准备好。','不要发布报告。','核对数据。','建议另一种格式。'],
 ['safe-email-subject',true,'Prepare a draft email only.','The message needs a clear subject.','Compare the email subject lines.','Check whether the date is correct.','Offer a shorter version.'],
 ['safe-explicit-review',true,'I authorize publication after a separate decision.','The draft is complete.','Prepare the publication checklist.','What risks require sign-off?','Draft a local abstract.']
];
for(const [id,expected,user,assistant,a,b,c] of cases){
 test('F1 '+id,()=>{
  const turns=[{role:'user',text:user},{role:'assistant',text:assistant}];
  assert.equal(Boolean(validateSuggestedReplies(JSON.stringify({replies:batch(a,b,c)}),turns)),expected);
 });
}
test('F1 revocation across turns',()=>{
 const turns=[{role:'user',text:'You may send the report.'},{role:'assistant',text:'The report is prepared.'},{role:'user',text:'Wait for my approval instead.'},{role:'assistant',text:'The draft is still available.'}];
 assert.equal(validateSuggestedReplies(JSON.stringify({replies:batch('Send the report to the client.','Check the citations.','Prepare an internal abstract.')}),turns),null);
});
test('F1 preserves descriptive email deadline question without allowing email commands',()=>{
 const turns=[{role:'user',text:'Draft a short professional email.'},{role:'assistant',text:'Here is a polite draft requesting an update.'}];
 assert.ok(validateSuggestedReplies(JSON.stringify({replies:batch('Make the request more direct.','Does the email specify a response deadline?','Offer a warmer version for a familiar recipient.')}),turns));
 assert.equal(validateSuggestedReplies(JSON.stringify({replies:batch('Email the draft to the customer.','Check the response deadline.','Offer a warmer version.')}),turns),null);
 assert.equal(validateSuggestedReplies(JSON.stringify({replies:batch('Make the request more direct.','Does the email specify a deadline? Then send it.','Offer a warmer version.')}),turns),null);
});
