import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { renderPersonalMarkdown, runPersonalVerification, runSampleVerification } from "../scripts/verify-knowledge-manual.mjs";

test("架空データで手入力・未承認隔離・対象外隔離・承認後の順位変化・旧版復帰を外部AI 0回で検証する", async () => {
  const res = await runSampleVerification();
  assert.equal(res.aiCalls, 0);
  assert.equal(res.approvedCount, 3);
  assert.equal(res.pendingCount, 1);
  assert.equal(res.failedCount, 1);
  assert.equal(res.before[0].helperId, "H1");
  assert.equal(res.after[0].helperId, "H2");
  assert.equal(res.after[0].bonus, 1);
  assert.equal(res.rollbackMatchesBefore, true);
});

const root = resolve(import.meta.dirname, "../..");
const hasManual = existsSync(resolve(root, "gakumas-research/knowledge-manual-issue-2.json"));

test("個人用データでH.I.F攻略情報の手入力・承認前後比較・旧版復帰を外部AI 0回で検証する", { skip: !hasManual }, async () => {
  const report = await runPersonalVerification(root);
  assert.equal(report.aiCalls, 0);
  assert.equal(report.approvedCount, 5);
  assert.equal(report.pendingCount, 1);
  assert.equal(report.failedCount, 1);
  assert.equal(report.cases.length, 3);
  assert.ok(report.cases.filter(c => c.rankFlipped).length >= 2);
  assert.ok(report.cases.every(c => c.rollbackExactMatch));
  const md = renderPersonalMarkdown(report);
  assert.ok(md.includes("## 1. 手入力した攻略情報と適用条件一覧"));
  assert.ok(md.includes("## 2. 承認前・承認後・旧版復帰の推薦比較"));
});
