import test from "node:test";
import assert from "node:assert/strict";
import {
  createDestructiveActionRunner,
  destructiveActionCopy,
  sameDestructiveAction,
} from "../src/knowledgeConfirm.ts";
import { createApi, fixture, memory } from "../backend/knowledge.ts";
import { localMasters } from "../scripts/rehearsal.mjs";

function setupApi() {
  const jobs = [];
  const handle = createApi(localMasters(), memory(), task => jobs.push(task), fixture);
  const requests = [];
  const call = async (route = "", body, expectedStatus = 200) => {
    const path = "/api/knowledge" + route + "?master=hif-test-1";
    requests.push({ route, method: body ? "POST" : "GET", body });
    const res = await handle(
      new Request("http://localhost" + path, {
        method: body ? "POST" : "GET",
        headers: { "X-Gakumas": "local", "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
    const data = await res.json();
    assert.equal(res.status, expectedStatus, route + " " + JSON.stringify(data).slice(0, 180));
    return data;
  };
  const drain = async () => {
    while (jobs.length) await jobs.shift()();
  };
  return { call, drain, requests };
}

test("破壊的操作（情報源削除・承認待ち/失敗の取り下げ・承認済み解除）の確認・キャンセル・1回送信・失敗後再操作", async () => {
  const { call, drain, requests } = setupApi();
  const runner = createDestructiveActionRunner();

  // Prepare 1 source, 1 approved rule, 1 pending draft, and 1 failed draft
  const afterSource = await call("/sources", {
    title: "H.I.F解説動画",
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    goal: "qualifier_stable",
  }, 201);
  const source = afterSource.sources[0];

  const baseRule = {
    title: "選抜おすすめメモ",
    url: "https://example.com/guide-1",
    position: "序盤",
    modeId: "hif",
    goal: "qualifier_stable",
    planId: "sense",
    cardId: "H1",
    minLevel: 30,
    slot: "helper",
    direction: "recommend",
    reason: "SP補正が高い",
  };
  const firstSubmitted = await call("", { requestKey: "confirm-req-1", rule: baseRule }, 202);
  await drain();
  let state = await call();
  const approved = await call("/" + firstSubmitted.id + "/approve", { base: state.version });
  assert.equal(approved.rules.length, 1);

  await call("", { requestKey: "confirm-req-2", rule: { ...baseRule, url: "https://example.com/guide-2", title: "承認待ちメモ" } }, 202);
  await call("", { requestKey: "confirm-req-3", rule: { ...baseRule, url: "https://example.com/guide-3", title: "失敗メモ", cardId: "UNKNOWN" } }, 202);
  await drain();
  state = await call();
  const pendingDraft = state.updates.find(u => u.status === "pending");
  const failedDraft = state.updates.find(u => u.status === "failed");
  assert.ok(pendingDraft);
  assert.ok(failedDraft);

  const countMutations = () => requests.filter(r => r.method === "POST").length;

  // 1. Source remove: cancel sends 0 POSTs and preserves source
  const sourceAction = { kind: "remove-source", sourceId: source.id, title: source.title };
  const beforeSourceCancel = countMutations();
  runner.request(sourceAction);
  assert.ok(sameDestructiveAction(runner.getState().pending, sourceAction));
  assert.match(destructiveActionCopy(sourceAction).heading, /H\.I\.F解説動画/);
  runner.cancel();
  assert.equal(runner.getState().pending, undefined);
  assert.equal(countMutations(), beforeSourceCancel);
  assert.equal((await call()).sources.length, 1);

  // Confirm source remove with transient failure -> shows error and stays retryable -> concurrent double-confirm sends once
  runner.request(sourceAction);
  const failedOk = await runner.confirm(async () => {
    throw Error("一時的な通信エラー");
  });
  assert.equal(failedOk, false);
  assert.match(runner.getState().error, /一時的な通信エラー/);
  assert.ok(sameDestructiveAction(runner.getState().pending, sourceAction));
  assert.equal((await call()).sources.length, 1);

  const beforeSourceConfirm = countMutations();
  const [ok1, ok2] = await Promise.all([
    runner.confirm(async action => {
      await new Promise(r => setTimeout(r, 10));
      await call(destructiveActionCopy(action).route, {});
    }),
    runner.confirm(async action => {
      await call(destructiveActionCopy(action).route, {});
    }),
  ]);
  assert.equal(ok1, true);
  assert.equal(ok2, false);
  assert.equal(countMutations() - beforeSourceConfirm, 1);
  assert.equal((await call()).sources.length, 0);

  // 2. Pending & failed draft dismiss: cancel sends 0 POSTs; confirm sends 1 POST for exact target
  for (const draft of [pendingDraft, failedDraft]) {
    const action = {
      kind: "dismiss-draft",
      draftId: draft.id,
      status: draft.status,
      title: draft.rule.title,
      cardName: draft.rule.cardId,
    };
    const beforeCancel = countMutations();
    runner.request(action);
    assert.match(destructiveActionCopy(action).heading, new RegExp(draft.rule.title));
    runner.cancel();
    assert.equal(countMutations(), beforeCancel);

    runner.request(action);
    const ok = await runner.confirm(async a => {
      await call(destructiveActionCopy(a).route, {});
    });
    assert.equal(ok, true);
    assert.equal(countMutations() - beforeCancel, 1);
  }
  assert.equal((await call()).updates.length, 0);

  // 3. Approved rule remove (local & cloud): cancel sends 0 POSTs; confirm removes rule once
  state = await call();
  const rule = state.rules[0];
  const ruleAction = { kind: "remove-rule", sourceId: rule.sourceId, title: rule.title, cardName: rule.cardId };
  const beforeRuleCancel = countMutations();
  runner.request(ruleAction);
  assert.match(destructiveActionCopy(ruleAction).heading, /選抜おすすめメモ/);
  runner.cancel();
  assert.equal(countMutations(), beforeRuleCancel);
  assert.equal((await call()).rules.length, 1);

  runner.request(ruleAction);
  const removedOk = await runner.confirm(async a => {
    await call(destructiveActionCopy(a).route, { base: state.version, sourceId: a.sourceId });
  });
  assert.equal(removedOk, true);
  assert.equal(countMutations() - beforeRuleCancel, 1);
  assert.equal((await call()).rules.length, 0);
});
