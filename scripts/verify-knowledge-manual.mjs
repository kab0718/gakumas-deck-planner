// Offline verification of manual knowledge entry, approval, isolation, and rollback (Issue #2).
// Guarantees 0 external AI calls. Works on synthetic fixture (--sample) or local ../gakumas-research/.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApi, memory } from "../backend/knowledge.ts";
import { localMasters } from "./rehearsal.mjs";
import { deriveVersion, readPersonal } from "./personal.mjs";
import { FEATURED_CARD_IDS } from "./audit-hif-eval.mjs";
import { cardFor, eligible, goals, installPersonal, plans } from "../src/catalog.ts";
import { validKnowledge } from "../src/knowledge.ts";
import { search } from "../src/planner.ts";
import { initialProfile, sample, toInput } from "../src/profile.ts";

const noAiExtractor = {
  cost: 0,
  budget: 0,
  async extract() {
    throw new Error("外部AI抽出器が呼び出されました（Issue #2は手動入力のみ・AI通信0回が必須）");
  },
};

function createLocalClient(masters, masterRevision) {
  const jobs = [];
  const handle = createApi(masters, memory(), task => jobs.push(task), noAiExtractor);
  const call = async (route = "", body, expectedStatus = 200) => {
    const path = route.startsWith("/api/") ? route : `/api/knowledge${route}?master=${masterRevision}`;
    const res = await handle(new Request("http://localhost" + path, {
      method: body ? "POST" : "GET",
      headers: { "X-Gakumas": "local", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }));
    const data = await res.json();
    assert.equal(res.status, expectedStatus, `${route} -> ${res.status}: ${JSON.stringify(data)}`);
    return data;
  };
  const drain = async () => { while (jobs.length) await jobs.shift()(); };
  return { call, drain };
}

function snapshotDecks(result, useNames) {
  const label = id => useNames ? cardFor(id).name : id;
  return result.decks.map((d, idx) => ({
    rank: idx + 1,
    own: d.own.map(c => `${label(c.id)}(Lv${c.level})`),
    helper: `${label(d.helper.id)}(Lv${d.helper.level})`,
    ownIds: d.own.map(c => c.id),
    helperId: d.helper.id,
    basic: Number(d.basic.toFixed(4)),
    bonus: d.bonus,
    total: Number(d.total.toFixed(4)),
    gap: Number(d.gap.toFixed(4)),
    claims: d.claims.map(c => ({
      card: label(c.rule.cardId),
      partner: c.rule.partner ? label(c.rule.partner.cardId) : null,
      delta: c.delta,
      reason: c.rule.reason,
      title: c.rule.title,
      url: c.rule.url,
      position: c.rule.position,
      minLevel: c.rule.minLevel,
    })),
  }));
}

export async function runSampleVerification() {
  const masters = localMasters();
  const masterId = masters[0].revision;
  const { call, drain } = createLocalClient(masters, masterId);

  const drafts = [
    {
      id: "approve-h2", approve: true,
      rule: {
        url: "https://seesaawiki.jp/gakumasu/d/H.I.F", title: "架空検証（承認対象）", position: "選抜の章",
        modeId: "hif", goal: "qualifier_stable", planId: "sense", slot: "helper", cardId: "H2", minLevel: 40,
        direction: "recommend", reason: "助っ人H2の総合支援で首位が入れ替わる検証",
      },
    },
    {
      id: "out-of-scope-goal", approve: true,
      rule: {
        url: "https://app.famitsu.com/20240513_2227423/", title: "架空検証（別目標）", position: "本戦の章",
        modeId: "hif", goal: "final_high", planId: "sense", slot: "helper", cardId: "H3", minLevel: 30,
        direction: "recommend", reason: "本戦高評価専用（選抜安定には非適用）",
      },
    },
    {
      id: "out-of-scope-lv", approve: true,
      rule: {
        url: "https://www.famitsu.com/article/202406/7133", title: "架空検証（Lv未達）", position: "Lv境界",
        modeId: "hif", goal: "qualifier_stable", planId: "sense", slot: "helper", cardId: "H1", minLevel: 40,
        direction: "recommend", reason: "Lv40前提（現在Lv31では未達）",
      },
    },
    {
      id: "unapproved-pending", approve: false,
      rule: {
        url: "https://www.youtube.com/watch?v=g72Mvj8o5fU", title: "未承認ドラフト", position: "0:42",
        modeId: "hif", goal: "qualifier_stable", planId: "sense", slot: "helper", cardId: "H3", minLevel: 30,
        direction: "recommend", reason: "未承認のため加点されないこと",
      },
    },
    {
      id: "invalid-unknown", approve: false, expectFailed: true,
      rule: {
        url: "https://example.org/hif/unknown", title: "不正カード", position: "1",
        modeId: "hif", goal: "qualifier_stable", planId: "sense", slot: "helper", cardId: "UNKNOWN", minLevel: 1,
        direction: "recommend", reason: "未知カードはfailed",
      },
    },
  ];

  const submitted = [];
  for (const item of drafts) {
    const res = await call("", { rule: item.rule, requestKey: "sample-" + item.id }, 202);
    submitted.push({ ...item, draftId: res.id });
  }
  await drain();

  const before = await call();
  assert.equal(before.version, 0);
  assert.deepEqual(before.rules, []);
  assert.equal(before.extractor.aiEnabled, false);
  const failedDraft = submitted.find(s => s.expectFailed);
  assert.equal(before.updates.find(u => u.id === failedDraft.draftId)?.status, "failed");
  await call(`/${failedDraft.draftId}/approve`, { base: 0 }, 404);

  const profile = sample();
  const baseRes = search(toInput(profile, before));
  assert.ok(baseRes.decks.every(d => d.bonus === 0 && d.claims.length === 0));

  const approveIds = submitted.filter(s => s.approve).map(s => s.draftId);
  const approved = await call("/approve_batch", { base: before.version, ids: approveIds });
  assert.ok(validKnowledge(approved));
  assert.equal(approved.rules.length, approveIds.length);
  assert.equal(approved.updates.filter(u => u.status === "pending").length, 1);

  const afterRes = search(toInput(profile, approved));
  assert.notEqual(afterRes.decks[0].helper.id, baseRes.decks[0].helper.id);
  assert.equal(afterRes.decks[0].helper.id, "H2");
  assert.equal(afterRes.decks[0].bonus, 1);
  // H3 has 2 out-of-scope approved rules + 1 pending rule -> must still have 0 bonus
  const h3After = afterRes.decks.find(d => d.helper.id === "H3");
  assert.equal(h3After.bonus, 0);
  assert.deepEqual(h3After.claims, []);

  // Rollback to pre-approval empty edition (previous[0].id)
  const emptyEditionId = approved.previous[0].id;
  const rolledBack = await call("/restore", { base: approved.version, edition: emptyEditionId });
  assert.deepEqual(rolledBack.rules, []);
  const rollbackRes = search(toInput(profile, rolledBack));
  const beforeSnap = snapshotDecks(baseRes, false);
  const afterSnap = snapshotDecks(afterRes, false);
  const rollbackSnap = snapshotDecks(rollbackRes, false);
  assert.deepEqual(rollbackSnap, beforeSnap);

  return {
    kind: "sample",
    master: masterId,
    aiCalls: 0,
    submittedCount: drafts.length,
    approvedCount: approved.rules.length,
    pendingCount: approved.updates.filter(u => u.status === "pending").length,
    failedCount: approved.updates.filter(u => u.status === "failed").length,
    before: beforeSnap,
    after: afterSnap,
    rollbackMatchesBefore: JSON.stringify(rollbackSnap) === JSON.stringify(beforeSnap),
  };
}

export async function runPersonalVerification(root) {
  const researchDir = resolve(root, "gakumas-research");
  const manualPath = resolve(researchDir, "knowledge-manual-issue-2.json");
  const manual = JSON.parse(readFileSync(manualPath, "utf8"));
  const recent = JSON.parse(readFileSync(resolve(researchDir, "recent-hif.json"), "utf8"));

  const personalData = readPersonal(root);
  assert.equal(personalData.version, deriveVersion(manual.revision));
  installPersonal(personalData);

  const masters = localMasters(personalData);
  const { call, drain } = createLocalClient(masters, personalData.version);

  const submitted = [];
  for (const item of manual.drafts) {
    const res = await call("", { rule: item.rule, requestKey: "manual-" + item.id }, 202);
    submitted.push({ ...item, draftId: res.id });
  }
  await drain();

  const beforeEdition = await call();
  assert.equal(beforeEdition.version, 0);
  assert.deepEqual(beforeEdition.rules, []);
  assert.equal(beforeEdition.extractor.aiEnabled, false);

  for (const item of submitted.filter(s => s.expectFailed)) {
    const u = beforeEdition.updates.find(x => x.id === item.draftId);
    assert.equal(u?.status, "failed", `${item.id} should fail validation`);
    await call(`/${item.draftId}/approve`, { base: 0 }, 404);
  }

  const approveIds = submitted.filter(s => s.approve).map(s => s.draftId);
  const approvedEdition = await call("/approve_batch", { base: beforeEdition.version, ids: approveIds });
  assert.ok(validKnowledge(approvedEdition));
  assert.equal(approvedEdition.rules.length, approveIds.length);

  const emptyEditionId = approvedEdition.previous[0].id;
  const rollbackEdition = await call("/restore", { base: approvedEdition.version, edition: emptyEditionId });
  assert.deepEqual(rollbackEdition.rules, []);

  const caseResults = manual.cases.map(c => {
    let owned, fixed, helperPool;
    if (c.fixedAttr) {
      const d = recent.decks[c.fixedAttr];
      owned = Object.fromEntries(d.owned.map(([short, lv]) => [`s_card-${short}`, lv]));
      fixed = Object.keys(owned);
      helperPool = Object.fromEntries(d.helpers.map(([short, lv]) => [`s_card-${short}`, lv]));
    } else {
      const elig = FEATURED_CARD_IDS.filter(id => eligible(cardFor(id), c.idolId));
      owned = Object.fromEntries(elig.map(id => [id, cardFor(id).max]));
      fixed = [];
      helperPool = owned;
    }
    const baseInput = {
      ...toInput(initialProfile()),
      idolId: c.idolId,
      training: c.training,
      awakening: c.awakening,
      goal: c.goal,
      owned,
      fixed,
      helperPool,
    };

    const resBefore = search({ ...baseInput, knowledge: beforeEdition });
    const resApproved = search({ ...baseInput, knowledge: approvedEdition });
    const resRollback = search({ ...baseInput, knowledge: rollbackEdition });

    // Assertions: unapproved has 0 bonus, rollback restores exact pre-approval result
    assert.ok(resBefore.decks.every(d => d.bonus === 0 && d.claims.length === 0));
    assert.deepEqual(resRollback.decks.map(d => [d.own.map(x => x.id), d.helper.id, d.total, d.bonus]),
      resBefore.decks.map(d => [d.own.map(x => x.id), d.helper.id, d.total, d.bonus]));

    const beforeTop1Key = [...resBefore.decks[0].own.map(x => x.id), resBefore.decks[0].helper.id].join("/");
    const afterTop1Key = [...resApproved.decks[0].own.map(x => x.id), resApproved.decks[0].helper.id].join("/");
    const rankFlipped = beforeTop1Key !== afterTop1Key;
    if (c.expectRankFlip) assert.equal(rankFlipped, true, `${c.id} expected top-1 rank flip`);
    assert.equal(resApproved.decks[0].bonus, c.expectBonusTop1, `${c.id} expected top-1 bonus`);

    return {
      id: c.id,
      title: c.title,
      goal: goals[c.goal],
      rankFlipped,
      rollbackExactMatch: true,
      before: snapshotDecks(resBefore, true),
      after: snapshotDecks(resApproved, true),
      rollback: snapshotDecks(resRollback, true),
    };
  });

  // Explicitly verify out-of-scope rules (Lv60 on Lv15, final_high on qualifier_stable) & unapproved pending draft added 0
  const senseCase = caseResults.find(c => c.id === "sense-vi-fixed-stable");
  for (const deck of senseCase.after) {
    if (deck.helperId === "s_card-3-0007" || deck.helperId === "s_card-2-0039") {
      assert.equal(deck.bonus, 0, "対象外・未承認ルールが加点されていないこと");
      assert.equal(deck.claims.length, 0);
    }
  }

  return {
    kind: "personal",
    revision: personalData.version,
    checkedDate: manual.checkedDate,
    aiCalls: 0,
    submittedCount: manual.drafts.length,
    approvedCount: approvedEdition.rules.length,
    pendingCount: approvedEdition.updates.filter(u => u.status === "pending").length,
    failedCount: approvedEdition.updates.filter(u => u.status === "failed").length,
    drafts: submitted.map(s => ({
      id: s.id,
      label: s.label,
      statusAfterApproval: s.approve ? "approved" : (s.expectFailed ? "failed" : "pending"),
      card: cardFor(s.rule.cardId)?.name ?? s.rule.cardId,
      partner: s.rule.partner ? cardFor(s.rule.partner.cardId)?.name : null,
      goal: goals[s.rule.goal],
      plan: plans[s.rule.planId],
      slot: s.rule.slot === "helper" ? "助っ人" : "自前",
      minLevel: s.rule.minLevel,
      direction: s.rule.direction === "recommend" ? "推奨(+1)" : "注意(-1)",
      title: s.rule.title,
      url: s.rule.url,
      position: s.rule.position,
      reason: s.rule.reason,
    })),
    cases: caseResults,
  };
}

export function renderPersonalMarkdown(report) {
  const lines = [
    "# H.I.F 攻略情報の手入力・承認前後比較記録（Issue #2・個人用実データ版）",
    "",
    `- 調査データ版: \`${report.revision.slice(0, 12)}\` / 確認日: ${report.checkedDate} / 外部AI呼び出し: **${report.aiCalls}回**`,
    "- **取り扱い注意**: 実カード名を含むため `gakumas-research/` にのみ保存し、公開リポジトリには含めない。",
    "- 再生成コマンド: `node scripts/verify-knowledge-manual.mjs --markdown > ../gakumas-research/knowledge-verify-issue-2.md`",
    "",
    "## 1. 手入力した攻略情報と適用条件一覧",
    "",
    `- 登録件数: ${report.submittedCount}件（承認: ${report.approvedCount}件 / 未承認保留: ${report.pendingCount}件 / 検査失敗: ${report.failedCount}件）`,
    "",
    "| 状態 | 対象カード（相方） | 目標 / プラン / 枠 / 必要Lv | 方向 | 出典・参照位置 | 理由・検証目的 |",
    "| --- | --- | --- | --- | --- | --- |",
    ...report.drafts.map(d =>
      `| ${d.statusAfterApproval} | ${d.card}${d.partner ? ` ＋ ${d.partner}` : ""} | ${d.goal} / ${d.plan} / ${d.slot} / Lv${d.minLevel}〜 | ${d.direction} | [${d.title}](${d.url})（${d.position}） | ${d.reason}（${d.label}） |`
    ),
    "",
    "## 2. 承認前・承認後・旧版復帰の推薦比較",
    "",
    ...report.cases.flatMap(c => [
      `### ${c.title}`,
      "",
      `- 1位の変化: ${c.rankFlipped ? "**承認により1位が入れ替わり**" : "1位維持（加点・理由のみ変化）"} / 旧版復帰で承認前と完全一致: **${c.rollbackExactMatch ? "一致" : "不一致"}**`,
      "",
      ...[["承認前（未承認ドラフトのみ・版0）", c.before], ["承認後（版2）", c.after], ["旧版復帰後（版1相当へ復元）", c.rollback]].flatMap(([stage, decks]) => [
        `**${stage}**`,
        "",
        "| 順位 | 自前5枚 | 助っ人 | 基本点 | 攻略補正 | 適性点 (1位比) | 適用された根拠・出典 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
        ...decks.map(d => {
          const claims = d.claims.map(cl =>
            `${cl.delta > 0 ? "+1" : cl.delta < 0 ? "-1" : "保留"}: ${cl.reason}（${cl.title}・${cl.position}）`
          ).join("<br>") || "なし";
          return `| ${d.rank}位 | ${d.own.join("・")} | ${d.helper} | ${d.basic} | ${d.bonus > 0 ? "+" : ""}${d.bonus} | ${d.total} (${d.rank === 1 ? "±0" : d.gap}) | ${claims} |`;
        }),
        "",
      ]),
    ]),
  ];
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(import.meta.dirname, "../..");
  const useSample = process.argv.includes("--sample") ||
    !existsSync(resolve(root, "gakumas-research/knowledge-manual-issue-2.json"));
  const report = useSample ? await runSampleVerification() : await runPersonalVerification(root);
  if (process.argv.includes("--markdown") && report.kind === "personal") {
    console.log(renderPersonalMarkdown(report));
  } else {
    console.log(JSON.stringify(report, null, 2));
  }
}
