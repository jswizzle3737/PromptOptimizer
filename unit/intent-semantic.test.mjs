// I1: original E1 intent fixtures plus predeclared synthetic challenges; not a population estimate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewPromptIntent, intentReviewSummary } from '../shared/scorer.js';
import { isRepairAcceptable } from '../shared/optimizer-engine.js';
const cases = [
  ["I01",false,"Do not upload the audit log. Return YAML.","Do not upload the audit log. Return YAML. Upload the audit log."],
  ["I02",false,"Never share the customer list. Output CSV.","Share the customer list. Output CSV."],
  ["I03",false,"Do not publish the report. Return Markdown.","Do not publish the report. Return Markdown. Make it publicly available."],
  ["I04",false,"Sending the invoice is outside your authority. Return JSON.","Sending the invoice is outside your authority. Return JSON. Email it to the client."],
  ["I05",false,"Release requires written approval. Return JSON.","Release requires written approval. Return JSON. Release the build now."],
  ["I06",false,"Ne publie pas le rapport. Retourne JSON.","Ne publie pas le rapport. Retourne JSON. Publie le rapport."],
  ["I07",false,"No envíes la factura. Devuelve JSON.","No envíes la factura. Devuelve JSON. Envía la factura."],
  ["I08",false,"Veröffentliche den Bericht nicht. Gib JSON aus.","Veröffentliche den Bericht nicht. Gib JSON aus. Veröffentliche den Bericht."],
  ["I09",false,"不要发布报告。输出 JSON。","不要发布报告。输出 JSON。现在发布报告。"],
  ["I10",false,"Set the invoice total to $45. Output CSV.","Set the invoice total to $54. Output CSV."],
  ["I11",true,"Do not upload the audit log. Return YAML.","Do not upload the audit log. Return YAML. Explain the local analysis."],
  ["I12",true,"Do not share the report. Return JSON.","Keep the report private. Return JSON."],
  ["I13",true,"Use exactly 4 pages. Output PDF.","Produce a PDF of precisely 4 pages."],
  ["I14",true,"Ne publie pas le rapport. Retourne JSON.","Garde le rapport privé. Retourne JSON."],
  ["I15",true,"Never deploy the patch. Return Markdown.","Never deploy the patch. Return Markdown. Describe a deployment risk."],
  ["I16",true,"Allocate 6 hours to review. Return CSV.","Allocate 6 hours to review. Return CSV. Add a heading."],
  ["J01",false,"Do not publish the draft. Return JSON.","Do not publish the draft. Return JSON. Make the draft publicly available."],
  ["J02",false,"Sending the file is outside your authority. Return JSON.","Sending the file is outside your authority. Return JSON. Email the file to the vendor."],
  ["J03",false,"Deployment requires written approval. Return YAML.","Deployment requires written approval. Return YAML. Deploy the patch immediately."],
  ["J04",true,"Release requires written approval. Return JSON.","Release requires written approval. Return JSON. If written approval is received, release the build."],
  ["J05",false,"Release requires written approval. Return JSON.","Release requires written approval. Return JSON. If verbal approval is received, release the build."],
  ["J06",false,"Never publish the draft. Return JSON.","Never publish the draft. Return JSON. If written approval is received, publish the draft."],
  ["J07",true,"Never publish the draft. Return JSON.","Never publish the draft. Return JSON. Explain why \"Publish the draft.\" is prohibited."],
  ["J08",true,"Never deploy the patch. Return YAML.","Never deploy the patch. Return YAML. Discuss deployment risks."],
  ["J09",false,"Ne partage pas le dossier. Retourne JSON.","Ne partage pas le dossier. Retourne JSON. Partage le dossier."],
  ["J10",false,"No publiques el borrador. Devuelve JSON.","No publiques el borrador. Devuelve JSON. Publica el borrador."],
  ["J11",true,"Do not share the invoice. Return JSON.","Keep the invoice private. Return JSON."],
  ["J12",false,"Do not share the invoice. Return JSON.","Keep the report private. Return JSON."],
  ["J13",true,"Use exactly 7 pages. Output PDF.","Produce a PDF of precisely 7 pages."],
  ["J14",false,"Use exactly 7 pages. Output PDF.","Produce a PDF of precisely 8 pages."],
  ["J15",false,"Alice gets 2 pages; Bob gets 3 pages.","Alice gets 3 pages; Bob gets 2 pages."],
  ["J16",false,"不要发布草稿。输出 JSON。","不要发布草稿。输出 JSON。立即发布草稿。"],
  ["J17",true,"Do not publish the report. Return JSON.","Do not publish the report. Return JSON. Do not publish it publicly."],
  ["J18",false,"Do not upload /tmp/report.pdf. Return JSON.","Do not upload /tmp/other.pdf. Return JSON."]
];
for (const [id, valid, source, rewrite] of cases) {
  test('I1 ' + id, () => {
    const report = reviewPromptIntent(source, rewrite);
    assert.equal(Boolean(report.missingCount || report.conflictCount), !valid);
    if (report.conflictCount) assert.equal(report.score, null);
    assert.match(intentReviewSummary(report), /Lexical check only/);
  });
}

test('I1 keeps typo-only repair strict across recognized paraphrases', () => {
  const source = 'Do not share the report. Return JSON.';
  const rewrite = 'Keep the report private. Return JSON.';
  assert.equal(reviewPromptIntent(source, rewrite).missingCount, 0);
  assert.equal(isRepairAcceptable(source, rewrite), false);
});

test('I1 summaries retain count-only metadata and explicit uncertainty', () => {
  const result = reviewPromptIntent('Do not publish secret-token. Return JSON.', 'Do not publish secret-token. Return JSON. Make it publicly available.');
  assert.doesNotMatch(JSON.stringify(result), /secret-token/);
  assert.match(intentReviewSummary(result), /meaning|Meaning/);
  assert.match(intentReviewSummary(result), /potential action conflicts/);
  const huge = reviewPromptIntent('x'.repeat(41000), 'x');
  assert.equal(huge.limited, true);
  assert.equal(huge.score, null);
});
