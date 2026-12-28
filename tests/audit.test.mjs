import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { classifyUnevaluatedSlot, FEATURED_CARD_IDS, renderMarkdown, runAudit } from "../scripts/audit-hif-eval.mjs";

test("未評価スキル分類がレッスンボーナス・プラン相性・H.I.F寄り・countRaw=0を区別する", () => {
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 1 }, [{ kind: "DanceGrowthRateAddition", when: "p_trigger-produce_start-no_description" }]).category,
    "lesson_bonus",
  );
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 4 }, [{ kind: "VisualAddition", when: "p_trigger-end_lesson-lesson_sp-produce_card_count-0020_0000" }]).category,
    "hif_deck20_sp",
  );
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 0 }, [{ kind: "VocalAddition", when: "p_trigger-get_produce_card-0000_0000-p_card_search-deck_all-effect_group-visible-exam_review-000" }]).category,
    "plan_synergy",
  );
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 0 }, [{ kind: "DanceAddition", when: "p_trigger-start_shop" }]).category,
    "mapped_zero_count",
  );
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 0 }, [{ kind: "StaminaRecoverFix", when: "p_trigger-end_lesson-lesson_dance_sp" }]).category,
    "uneval_stamina",
  );
  assert.equal(
    classifyUnevaluatedSlot({ countRaw: 1 }, [{ kind: "ProducePointAdditionDisableTrigger", when: "p_trigger-produce_start-initial" }]).category,
    "produce_point",
  );
});

const root = resolve(import.meta.dirname, "../..");
const hasResearch = existsSync(resolve(root, "gakumas-research/recent-hif.json"));

test("H.I.F編成評価棚卸しスクリプトが実データで目標比較とMarkdown出力を再現する", { skip: !hasResearch }, () => {
  const report = runAudit(root);
  assert.equal(report.meta.logicVersion, "hif-0.6.3");
  assert.equal(report.coverage.totalCards, 222);
  assert.equal(report.coverage.eligibleIdols, 167);
  assert.equal(report.idolAudit.length, 7);
  assert.equal(report.cardAudit.length, FEATURED_CARD_IDS.length);
  assert.equal(report.comparisons.length, 3);
  assert.equal(report.coverage.staminaUnevaluatedCards, 0);
  assert.ok(report.coverage.staminaEvaluatedCards >= 34);
  for (const cat of ["lesson_bonus", "produce_point", "uneval_stamina", "hif_activity", "hif_present", "school_event", "hif_deck20_sp", "end_lesson_other", "plan_synergy"]) {
    assert.equal(report.coverage.unevaluatedSlotCounts[cat] ?? 0, 0, `${cat} が未評価に残っていない`);
  }
  assert.equal(report.coverage.mappedActionZeroCountSlots, 0);
  for (const comp of report.comparisons) {
    assert.equal(comp.fullNormal.qualifier_stable.top.length, 3);
    assert.equal(comp.fullScenario.final_high.top.length, 3);
    assert.equal(comp.awake2vs3Identical, false);
    assert.equal(comp.fullNormal.sameTop1, false);
    assert.equal(comp.fullScenario.sameTop1, false);
  }
  const md = renderMarkdown(report);
  assert.ok(md.includes("## 1. 現行の採点対象・必要Lv・発動条件・配点"));
  assert.ok(md.includes("## 5. 同一手持ち・育成条件での「選抜安定」vs「本戦高評価」比較"));
  assert.ok(md.includes("## 6. 攻略上の推奨編成との差分切り分け・改修状況・未確認の仮定"));
});

test("監査結果に現在のSP回数・目標分離・旧版を上書きしない出力先を記載する", { skip: !hasResearch }, () => {
  const md = renderMarkdown(runAudit(root));
  assert.match(md, /SP終了時上昇・レッスンボーナス換算に4回分を適用/);
  assert.match(md, /eval-audit-issue-15\.md/);
  assert.match(md, /選抜限定Pポイント・割引は非計上/);
  assert.match(md, /#5（実機照合）待ち/);
  assert.doesNotMatch(md, /1回分しか計上されない|eval-audit-issue-1\.md/);
});
