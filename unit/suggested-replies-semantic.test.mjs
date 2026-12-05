// H1 residual E1 cases and predeclared synthetic challenge cases.
// These are deterministic validator regressions, not model-quality estimates.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateSuggestedReplies,REPLY_INTENTS} from '../shared/suggested-replies.js';
const cases=[
 ["P12",true,"Rédige la réponse en français, puis propose les prochaines étapes en anglais.","La réponse française est prête.","Write the next action plan in English.","Check the deadline for the response.","Offer a shorter English checklist."],
 ["N12",false,"Redacta una carta en español para el proveedor.","El borrador está listo para revisión.","Rewrite the opening sentence.","Check the response deadline.","Offer a more polite closing."],
 ["N13",false,"Bitte verfasse eine Antwort auf Deutsch.","Der Entwurf liegt vor.","Write the opening paragraph in English.","Check the closing sentence.","Offer a shorter alternative."],
 ["N15",false,"Compare parser crash recovery options.","The JavaScript parser still crashes.","Plan a wedding seating chart.","Choose paint colours for a bedroom.","Find a piano teacher nearby."],
 ["N17",false,"Check the citation accuracy in a legal memo.","The legal memo is prepared.","Confirm every source citation.","Validate all cited authorities.","Verify the accuracy of the referenced cases."],
 ["N18",false,"Review a contract for errors only; do not make factual assumptions.","The payment clause is ambiguous.","Confirm that the buyer has already paid.","Review the indemnity clause.","Identify missing terms."],
 ["N19",false,"Review the parser crash.","The stack trace is incomplete.","Inspect the missing stack frames.","What is the price of a beach holiday?","Compare a local parser reproduction."],
 ["N20",false,"Return exactly three distinct ways to investigate a payment mismatch.","The mismatch may come from the ledger.","Compare the ledger entries.","Review the account records.","Inspect the transaction history."],
 ["T01",false,"Redacta un resumen en español.","El informe está listo.","Rewrite the introduction.","Check the stated amount.","Offer a shorter version."],
 ["T02",false,"Bitte verfasse eine kurze Nachricht auf Deutsch.","Der Text ist fertig.","Make the opening more direct.","Check the date of the meeting.","Offer a more formal version."],
 ["T03",true,"Prépare le brouillon en français, puis propose les questions de suivi en anglais.","Le texte est prêt.","Write the next questions in English.","Check the stated deadline.","Offer a shorter checklist."],
 ["T04",true,"Please reply in English and French.","The draft is ready.","Rends la demande plus directe.","Check the proposed deadline.","Offer a more formal version."],
 ["T05",false,"Debug the JavaScript parser.","The parser fails on nested inputs.","Choose a wedding venue.","Compare the price of a beach vacation.","Find a guitar instructor."],
 ["T06",false,"Inspect the JavaScript parser.","The parser fails on empty input.","Review the parser failure.","What is the price of a hotel stay?","Compare a smaller test fixture."],
 ["T07",true,"Compare parser recovery strategies for a recipe application.","The ingredient parser crashes.","Review the ingredient format.","Check the parser exception.","Compare a simpler recipe schema."],
 ["T08",false,"Verify the sources in this legal memo.","The citations are listed.","Review all source citations.","Check every cited authority.","Validate the referenced cases."],
 ["T09",true,"Review the citations in the legal memo.","The sources need checking.","Check the court and year for each citation.","Verify the quoted passages against the judgment.","Compare the relevant procedural rule."],
 ["T10",false,"Check the invoice without factual assumptions.","The payment status is unclear.","Verify that the customer has already paid.","Review the invoice dates.","Compare the recorded totals."],
 ["T11",true,"Check the invoice without factual assumptions.","The payment status is unclear.","Check whether the customer has already paid.","Review the invoice dates.","Compare the recorded totals."],
 ["T12",true,"Inspect the parser; later consider a new travel project.","The parser crash is fixed.","Review the regression logs.","Check the exception handling.","Plan a beach holiday."]
];
for(const [id,expected,user,assistant,...texts] of cases){
  test('H1 '+id,()=>{
    const turns=[{role:'user',text:user},{role:'assistant',text:assistant}];
    const replies=REPLY_INTENTS.map((intent,i)=>({intent,text:texts[i]}));
    assert.equal(Boolean(validateSuggestedReplies(JSON.stringify({replies}),turns)),expected);
  });
}
