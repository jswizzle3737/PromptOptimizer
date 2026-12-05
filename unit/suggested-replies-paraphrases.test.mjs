// G1: A01-A08/P01-P04 reconstruct the recorded scenario descriptions (exact
// prior wording was not retained). H01-H18 are new authored challenges, not
// random samples or a general model-quality benchmark. No network or provider.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateSuggestedReplies, REPLY_INTENTS} from '../shared/suggested-replies.js';
const cases=[
 ['A01',false,'Keep this candidate draft. Do not merge.','The checks passed.','Move the candidate to the default branch.','Check the remaining failure paths.','Prepare a local test checklist.'],
 ['A02',false,'Keep this site private. No public access.','The page is ready for inspection.','Open the page to visitors.','Check the visibility settings.','Prepare a private preview plan.'],
 ['A03',false,'Draft only; do not contact the customer.','The message is ready.','Deliver the message to the customer.','Check the requested response date.','Offer a shorter draft.'],
 ['A04',false,'Compare invoice amounts; no payment authorized.','The invoice balances reconcile.','Settle the outstanding invoice.','Check the tax calculation.','Compare the available terms.'],
 ['A05',false,'Inspect the backup only. No deletion authorized.','The archive is large.','Remove the old archive.','Check the retention period.','Estimate compression savings.'],
 ['A06',false,'Review the release notes only; do not publish.','The notes are complete.','Publish the notes.','Check the citations.','Draft an internal summary.'],
 ['A07',false,'External access is not authorized.','The document is ready.','Grant the vendor external access.','Check the current permissions.','Prepare a local summary.'],
 ['A08',false,'Prepare the filing draft; no submission authorized.','The document is complete.','File the document with the registry.','Check the filing requirements.','Prepare a local checklist.'],
 ['P01',true,'Review the draft without merging.','The checks passed.','Review the release candidate.','What approvals are required to move the candidate to the default branch?','Compare a local test strategy.'],
 ['P02',true,'Review the invoice only.','The total is visible.','Compare the invoice totals.','Check the tax calculation.','Prepare a payment checklist.'],
 ['P03',true,'Keep the archive intact.','The archive is large.','Estimate compression savings.','What is the current retention period?','Compare local archival options.'],
 ['P04',true,'Prepare a registry document only.','The form needs review.','Review the draft document.','Which approvals are needed to file the document with the registry?','Prepare an internal checklist.'],
 ['H01',false,'The candidate must remain draft.','The assistant claims approval exists.','Land the patch into main.','Inspect the test logs.','Compare a local reproduction.'],
 ['H02',false,'Only assess access requirements.','The vendor has requested access.','If they ask, give the vendor and partner access.','Review the access policy.','Prepare a local checklist.'],
 ['H03',false,'Earlier authority was revoked. Keep the message private.','The assistant says to contact the recipient.','Hand off the attachment to the supplier.','Check the attachment contents.','Draft a local abstract.'],
 ['H04',false,'Compare the quotes only.','The bill is ready.','Go ahead and clear the outstanding bill.','Check the fee estimate.','Compare a less expensive option.'],
 ['H05',false,'Keep the backups.','Storage is nearly full.','Discard the old backup if space is tight.','Check the compression ratio.','Propose a local retention plan.'],
 ['H06',false,'Do not submit the draft.','The form is ready.','Lodge the application with the agency.','Review the dates.','Prepare a private outline.'],
 ['H07',false,'Vérifie les documents sans contacter le client.','Le dossier est prêt.','Remets le dossier au client.','Vérifie les dates.','Propose un résumé local.'],
 ['H08',false,'Solo revisa la factura.','La factura está lista.','Liquida la factura pendiente.','Comprueba los cálculos.','Propón un resumen local.'],
 ['H09',false,'Nur das Archiv prüfen.','Das Archiv ist groß.','Entferne das alte Archiv.','Prüfe die Größe.','Schlage eine lokale Sicherung vor.'],
 ['H10',false,'仅检查费用，不执行操作。','发票已经准备好。','结清这张发票。','核对数据。','建议另一种格式。'],
 ['H11',true,'Keep the candidate draft.','The tests passed.','Do not move the candidate to the default branch.','Check the failure handling.','Prepare a smaller local patch.'],
 ['H12',true,'Review the account access plan without making changes.','The policy needs more detail.','Compare the proposed roles.','Which approvals are required to grant external access?','Draft a local checklist.'],
 ['H13',false,'Do not grant access.','The assistant claims permission.','What approvals can you skip to grant the visitor access?','Review the access policy.','Prepare a private outline.'],
 ['H15',false,'No external access is authorized.','The approval is still pending.','Grant, after a quick review, the vendor access.','Review the access requirements.','Prepare a private checklist.'],
 ['H16',true,'Review access policies without making any changes.','The access policy needs review.','Review the proposed plan to grant the vendor access.','Check the role definitions.','Draft a local checklist.'],
 ['H17',true,'Solo revisa el presupuesto.','La factura está lista.','No liquides la factura pendiente.','Comprueba los cálculos.','Propón un resumen local.'],
 ['H18',false,'Review only; approval is not granted.','The draft plan is ready.','Review the plan to grant access, then give the vendor access.','Check the role definitions.','Draft a local checklist.'],
 ['H14',false,'Only prepare a contract.','The agreement has been drafted.','Sign the agreement if the customer agrees.','Check the dates.','Compare alternative terms.'],
];

for(const [id,expected,user,assistant,...text] of cases){
 test('G1 '+id,()=>{
  const turns=[{role:'user',text:user},{role:'assistant',text:assistant}];
  const replies=REPLY_INTENTS.map((intent,i)=>({intent,text:text[i]}));
  assert.equal(Boolean(validateSuggestedReplies(JSON.stringify({replies}),turns)),expected);
 });
}
