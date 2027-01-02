import test from "node:test";
import assert from "node:assert/strict";
import {discoverVideos,videoKind} from "./videos.mjs";

const id="example1234", other="example5678", url="https://www.youtube.com/watch?v="+id;
const master={revision:"a".repeat(40),cards:{demo:{max:60,plan:"sense"}},idols:{}};
const env={YOUTUBE_RIGHTS_CONFIRMED:"1",YOUTUBE_MAX_CALLS:"3",YOUTUBE_API_KEY:"fake-key",YOUTUBE_ANALYSIS_IDS:id};
const video={id,status:{privacyStatus:"public",uploadStatus:"processed"},
  snippet:{title:"学マス H.I.F攻略",description:"引用しない説明欄",channelId:"demo-channel",liveBroadcastContent:"none"}};
const match={id:"demo",seconds:15,center:[0.4,0.5],context:"recommended",rental:false,level:40,limitBreak:2,score:.97,margin:.1};
const data={descriptionConsistent:true,restricted:false,restrictions:"",entity:"support",context:"recommended",
  goal:"qualifier_stable",planId:"sense",slot:"owned",minLevel:15,reason:"選抜でのSP率を補う",
  seconds:15,center:[.42,.5],authorPLv:80,minPLv:64,rentalPLv:61,unlockKind:"skill",unlockName:"夢色リップ"};

async function run(overrides={}) {
  const requests=[],calls=[];
  const options={env,master,current:async()=>true,matchesFor:async()=>[match],
    analyze:async input=>{calls.push(input);return data;},
    send:async (target,init)=>{
      requests.push({target:new URL(target),init});
      return Response.json({items:target.includes("/search?") ? [{id:{videoId:id}},{id:{videoId:other}}]:[video,{...video,id:other}]});
    },...overrides};
  return {out:await discoverVideos(options),requests,calls};
}

test("検索は関連度順と新着順、ID重複と未許可の動画を除外し、メタデータを残さない",async()=>{
  const {out,requests,calls}=await run();
  assert.deepEqual(requests.map(r=>r.target.searchParams.get("order")),["relevance","date",null]);
  assert.ok(requests.every(r=>r.init.headers["x-goog-api-key"]==="fake-key" && !r.target.href.includes("fake-key") && r.init.redirect==="error"));
  assert.equal(out.discovered,2);
  assert.equal(out.duplicates,2);
  assert.equal(out.usage.youtubeQuota,3);
  assert.equal(out.diagnostics.matched,1);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].parts,[{fileData:{fileUri:url}}]);
  assert.equal(out.items[0].rule.position,"0:15");
  assert.equal(out.items[0].rule.cardId,"demo");
  assert.equal(out.items[0].rule.targetMaster,master.revision);
  assert.equal(out.items[0].rule.rentalPLv,61);
  assert.doesNotMatch(JSON.stringify(out),/引用しない|demo-channel|fake-key/);
});

test("イベント・実践・対象外の分類と非公開・削除・許諾撤回による失効",async()=>{
  assert.equal(videoKind({title:"学マス HIF 実践"}),"practice");
  assert.equal(videoKind({title:"学マス H.I.F イベント限定 編成"}),"event");
  assert.equal(videoKind({title:"学マス 初の攻略"}),"other");
  for (const items of [[],[{...video,status:{...video.status,privacyStatus:"private"}}],
    [{...video,snippet:{...video.snippet,title:"学マス HIF 期間限定"}}]]) {
    const {out,calls}=await run({previous:{ids:[other]},send:async target=>Response.json({items:target.includes("/search?") ? [{id:{videoId:id}}]:items})});
    assert.deepEqual(out.removedUrls,["https://www.youtube.com/watch?v="+other,url]);
    assert.equal(calls.length,0);
  }
});

test("映像なし、時刻・位置・文脈・対象・PLvの不一致や概要欄との矛盾は保留",async()=>{
  const {calls,out}=await run({matchesFor:undefined});
  assert.equal(calls.length,0);
  assert.match(out.items[0].reason,/照合結果なし/);
  for (const patch of [{entity:"idol"},{entity:"skill"},{entity:"item"},{descriptionConsistent:false},{seconds:14},
    {center:[.56,.5]},{restricted:true},{context:"unowned"},{context:"alternative"},{slot:"helper"},{rentalPLv:65},
    {minLevel:41},{minLimitBreak:3}]) {
    const {out}=await run({analyze:async()=>({...data,...patch,cardId:"guessed-id"})});
    assert.ok(out.items[0].reason);
    assert.equal(out.items[0].rule,undefined);
  }
  const ambiguous=await run({matchesFor:async()=>[match,{...match,id:"other"}]});
  assert.equal(ambiguous.out.items[0].rule,undefined);
});

test("細部のみ7秒の再解析。全体の再送や範囲外の採用を防止",async()=>{
  const calls=[];
  const {out}=await run({analyze:async input=>calls.push(input)===1 ? {reviewAt:15}:data});
  assert.deepEqual(calls[1].parts[0].videoMetadata,{startOffset:"12s",endOffset:"19s",fps:4});
  assert.equal(out.analyzed,2);
  assert.equal(out.diagnostics.matched,1);
  const bad=await run({analyze:async input=>input.parts[0].videoMetadata ? data:{reviewAt:1}});
  assert.match(bad.out.items[0].reason,/区間外/);
});

test("無効設定・中断・割当超過・請求不明は自動再試行しない",async()=>{
  for (const options of [{env:{}},{env:{...env,YOUTUBE_MAX_CALLS:"1"}},{current:async()=>false}]) {
    const {out,requests}=await run(options);
    assert.equal(requests.length,0);
    assert.ok(out.errorKind);
  }
  for (const [status,kind] of [[429,"rate_limit"],[403,"quota_exceeded"],[503,"fetch_error"]]) {
    const {out}=await run({send:async()=>Response.json({error:{errors:[{reason:"quotaExceeded"}]}},{status})});
    assert.equal(out.usage.youtubeQuota,1);
    assert.equal(out.errorKind,kind);
    assert.deepEqual(out.removedUrls,[]);
  }
  const {out}=await run({analyze:async()=>{throw {errorKind:"billing_unknown"};}});
  assert.equal(out.analyzed,1);
  assert.equal(out.errorKind,"billing_unknown");
});

test("実践は推奨と区別し、僅差の画像と誤認したカード名では採用しない",async()=>{
  const {out}=await run({matchesFor:async()=>[{...match,context:"used"}],
    analyze:async()=>({...data,context:"used",cardId:"guessed",cardName:"推測名"})});
  assert.equal(out.items[0].kind,"practice");
  assert.equal(out.items[0].rule.cardId,"demo");
  assert.doesNotMatch(JSON.stringify(out),/guessed|推測名/);
  const uncertain=await run({matchesFor:async()=>[{...match,margin:.03}]});
  assert.equal(uncertain.calls.length,0);
});

test("検索順位から外れた許可済み動画も最新の概要欄で訂正を確認する",async()=>{
  const {out}=await run({previous:{ids:[id]},
    send:async target=>Response.json({items:target.includes("/search?") ? []:[video]}),
    analyze:async()=>({...data,descriptionConsistent:false})});
  assert.equal(out.discovered,0);
  assert.equal(out.analyzed,1);
  assert.deepEqual(out.removedUrls,[url]);
});

test("同じ秒の小数時刻を位置で区別し、隣接秒と同位置の複数候補は採用しない",async()=>{
  const frame={...match,seconds:15.875};
  const {out}=await run({matchesFor:async()=>[frame,{...match,seconds:15.2,center:[.8,.5]}]});
  assert.equal(out.items[0].rule.position,"0:15");
  assert.equal(out.items[0].evidence.seconds,15.875);
  for (const matches of [[{...match,seconds:14.999}],[{...match,seconds:16}],
    [frame,{...match,seconds:15.1,id:"other"}],[frame,{...match,seconds:15.6,id:null,reason:"僅差"}]]) {
    const held=await run({matchesFor:async()=>matches});
    assert.equal(held.out.items[0].rule,undefined);
  }
});

test("期間限定の動画・説明欄・解析根拠は汎用の推薦にしない",async()=>{
  for (const description of ["期間限定","補足".repeat(210)+"1月5日まで 有効","期間中までのみ適用"]) {
    assert.equal(videoKind({...video.snippet,description}),"event");
  }
  const {out}=await run({analyze:async()=>({...data,reason:"1月5日まで有効な補正"})});
  assert.deepEqual(out.removedUrls,[url]);
  assert.equal(out.items[0].rule,undefined);
  assert.match(out.items[0].reason,/期間限定/);
});
