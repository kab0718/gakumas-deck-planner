import test from "node:test";
import assert from "node:assert/strict";
import {refreshMonitor} from "../src/knowledgeRefresh.ts";
import {suggestionSrcDoc,validSearchSuggestion} from "../src/groundingSuggestion.ts";
import {createProfileCommitter} from "../src/profileCommit.ts";
import {sample} from "../src/profile.ts";

function client(t) {
  const master="a".repeat(40);
  const server={master,version:0};
  const requests=[],states=[],keys=[];
  let saves=0,fail=false,offline=false,appliedVersion;
  const send=async(url,options)=>{
    assert.equal(url,"/api/knowledge/refresh?master="+master);
    requests.push(options.method);
    if (options.method==="POST") {
      const key=JSON.parse(options.body).requestKey;
      assert.ok(key);
      keys.push(key);
      if (offline) throw Error("offline");
      server.last={id:5,status:"queued"};
    } else if (offline) throw Error("offline");
    return Response.json(server);
  };
  function boot() {
    const watcher=refreshMonitor(master,async()=>{
      if (fail) throw Error("offline or disk full");
      saves++;
      appliedVersion=server.version;
    },state=>states.push(state),send,()=>appliedVersion);
    t.after(()=>watcher.close());
    return watcher;
  }
  return {boot,server,requests,states,keys,get saves(){return saves;},
    setFail(value){fail=value;},setOffline(value){offline=value;},
    setApplied(value){appliedVersion=value;}};
}

test("startup and status reads never submit, and disabled refresh cannot start",async t=>{
  const c=client(t);
  c.server.disabled="予算不足";
  const watcher=c.boot();
  await watcher.check();
  await watcher.check();
  await watcher.start();
  assert.deepEqual(c.requests,["GET","GET"]);
  assert.equal(c.states.at(-1).disabled,"予算不足");
});

test("a single explicit refresh survives restart and retries delivery only after failed storage",async t=>{
  const c=client(t);
  const first=c.boot();
  await first.check();
  await Promise.all([first.start(),first.start()]);
  assert.equal(c.states.at(-1).last.status,"queued");
  first.close();
  c.server.last.status="running";
  const next=c.boot();
  await next.check();
  await next.start();
  assert.equal(c.states.at(-1).last.status,"running");
  c.server.version=4;
  c.server.last={id:5,status:"completed",edition:4,adopted:2};
  c.setFail(true);
  await next.check();
  assert.match(c.states.at(-1).warning,/端末未反映/);
  assert.equal(c.saves,0);
  await next.start();
  c.setOffline(true);
  await next.check();
  assert.match(c.states.at(-1).warning,/端末未反映/);
  c.setOffline(false);
  c.setFail(false);
  await next.check();
  assert.equal(c.states.at(-1).warning,undefined);
  assert.equal(c.saves,1);
  assert.deepEqual(c.requests,["GET","POST","GET","GET","GET","GET"]);
});

test("network failure during POST reuses requestKey after recovery without auto-submitting",async t=>{
  const c=client(t);
  const watcher=c.boot();
  await watcher.check();
  c.setOffline(true);
  await watcher.start();
  assert.match(c.states.at(-1).warning,/更新状況を確認できません/);
  await watcher.start();
  assert.equal(c.keys.length,1);
  c.setOffline(false);
  await watcher.check();
  assert.equal(c.states.at(-1).warning,undefined);
  await watcher.start();
  assert.equal(c.keys.length,2);
  assert.equal(c.keys[0],c.keys[1]);
  assert.equal(c.states.at(-1).last.status,"queued");
  assert.deepEqual(c.requests,["GET","POST","GET","POST"]);
});

test("already-applied edition skips applyCurrent and never emits false undelivered warning",async t=>{
  const c=client(t);
  c.server.version=4;
  c.server.last={id:5,status:"completed",edition:4,adopted:2};
  c.setApplied(4);
  c.setFail(true);
  const watcher=c.boot();
  await watcher.check();
  await watcher.check();
  assert.equal(c.saves,0);
  assert.equal(c.states.at(-1).warning,undefined);
  assert.ok(c.states.every(s=>!s.saving));
  c.server.version=5;
  c.setFail(false);
  await watcher.check();
  assert.equal(c.saves,1);
});

test("concurrent sync and edition commits preserve both synced inventory and knowledgeKey in either order",async()=>{
  for (const syncFirst of [true,false]) {
    let latest={...sample(),knowledgeKey:"k1"};
    let stored={profile:latest,sync:undefined};
    const committer=createProfileCommitter({
      getLatest:()=>latest,
      setLatest:next=>{latest=next;},
      persist:async(profile,sync)=>{
        await new Promise(resolve=>setTimeout(resolve,5));
        stored={profile,sync:sync===null ? undefined : sync ?? stored.sync};
      },
    });
    const before=latest;
    const synced={...before,owned:{...before.owned,H1:{level:40,limitBreak:4}}};
    const snapshot={"card:H1":{version:1,value:{level:40,limitBreak:4}}};
    const ops=syncFirst
      ? [committer.sync(before,synced,snapshot),committer.edition(before,"k4",false)]
      : [committer.edition(before,"k4",false),committer.sync(before,synced,snapshot)];
    await Promise.all(ops);
    assert.equal(latest.knowledgeKey,"k4");
    assert.deepEqual(latest.owned.H1,{level:40,limitBreak:4});
    assert.equal(stored.profile,latest);
    assert.deepEqual(stored.sync,snapshot);
  }
});

test("user edit during edition persist keeps storage aligned and blocks stale sync",async()=>{
  let latest={...sample(),knowledgeKey:"k1"};
  let stored={profile:latest,sync:undefined};
  let entered, release;
  const started=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  let first=true;
  const committer=createProfileCommitter({
    getLatest:()=>latest,
    setLatest:next=>{latest=next;},
    persist:async(profile,sync)=>{
      if (first) { first=false; entered(); await gate; }
      stored={profile,sync:sync===null ? undefined : sync ?? stored.sync};
    },
  });
  const before=latest;
  const editionTask=committer.edition(before,"k4",false);
  await started;
  const edited={...before,owned:{...before.owned,H2:{level:35}}};
  const {profile:mergedEdit,committed:editTask}=committer.edit(edited);
  const staleSync=committer.sync(before,{...before,owned:{...before.owned,H1:{level:20}}},{"card:H1":{version:1,value:{level:20}}});
  release();
  await assert.rejects(editionTask,/入力が変わりました/);
  assert.equal(await editTask,true);
  await assert.rejects(staleSync,/入力が変わりました/);
  assert.equal(mergedEdit,latest);
  assert.equal(stored.profile,mergedEdit);
  assert.deepEqual(latest.owned.H2,{level:35});
  assert.equal(latest.knowledgeKey,"k1");
  assert.equal(stored.sync,undefined);
});

test("edit preserves reference identity across latest, storage, backup restore, and persist failure",async()=>{
  let latest={...sample(),knowledgeKey:"k4"};
  let stored={profile:latest,sync:{"card:H1":{version:1,value:{level:20}}}};
  let failPersist=false;
  const committer=createProfileCommitter({
    getLatest:()=>latest,
    setLatest:next=>{latest=next;},
    persist:async(profile,sync)=>{
      if (failPersist) throw Error("quota exceeded");
      stored={profile,sync:sync===null ? undefined : sync ?? stored.sync};
    },
  });
  // Stale closure edit (older knowledgeKey k1) preserves latest knowledgeKey k4 with one shared reference.
  const staleEdit={...sample(),knowledgeKey:"k1",owned:{H1:{level:30}}};
  const {profile:first,committed:firstDone}=committer.edit(staleEdit);
  assert.equal(await firstDone,true);
  assert.equal(first,latest);
  assert.equal(stored.profile,first);
  assert.equal(first.knowledgeKey,"k4");

  // Backup restore using the exact React profile reference returned by edit succeeds and clears sync.
  const backup={...sample(),owned:{H2:{level:40}}};
  const {updated}=await committer.edition(first,undefined,true,backup,true);
  assert.equal(updated,latest);
  assert.equal(stored.profile,updated);
  assert.equal(updated.knowledgeKey,"k4");
  assert.equal(stored.sync,undefined);

  // Failed persist keeps latest === returned profile so error UI is not swallowed.
  failPersist=true;
  const {profile:failed,committed:failDone}=committer.edit({...updated,owned:{H2:{level:45}}});
  await assert.rejects(failDone,/quota exceeded/);
  assert.equal(latest,failed);
});

test("validSearchSuggestion accepts unmodified Google Search Suggestions HTML and rejects XSS or malformed payloads",()=>{
  const validHtml=`<style>
.container{display:flex;align-items:center}
@media (prefers-color-scheme:dark){.container{color:#fff}}
.chip{display:inline-block;border-radius:16px}
</style>
<div class="container">
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><clipPath id="c0"><rect width="24" height="24"/></clipPath></defs><g clip-path="url(#c0)"><path d="M12 2L2 22h20z"/></g></svg>
  <a class="chip" href="https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ1234567890&option=1">学マス H.I.F 攻略</a>
</div>`;
  assert.equal(validSearchSuggestion(validHtml),true);
  const wrapped=suggestionSrcDoc(validHtml);
  assert.ok(wrapped.includes('<base target="_blank">'));
  assert.ok(wrapped.includes(validHtml));
  for (const bad of [
    "",
    "   ",
    null,
    undefined,
    123,
    "<div>no link</div>",
    '<script>alert(1)</script><a href="https://www.google.com/search?q=1">q</a>',
    '<div onclick="alert(1)"><a href="https://www.google.com/search?q=1">q</a></div>',
    '<svg onload="alert(1)"><a href="https://www.google.com/search?q=1">q</a></svg>',
    '<a href="javascript:alert(1)">q</a>',
    '<a href="java&#x73;cript:alert(1)">q</a>',
    '<a href="http://example.com">q</a>',
    '<iframe srcdoc="<script>alert(1)</script>"></iframe><a href="https://www.google.com/search?q=1">q</a>',
    '<base href="https://evil.example"><a href="https://www.google.com/search?q=1">q</a>',
    '<meta http-equiv="refresh" content="0;url=https://evil.example"><a href="https://www.google.com/search?q=1">q</a>',
    '<style>@import url(https://evil.example/x.css);</style><a href="https://www.google.com/search?q=1">q</a>',
    '<style>.x{background:expression(alert(1))}</style><a href="https://www.google.com/search?q=1">q</a>',
    '<div style="background:url(https://evil.example/leak)"><a href="https://www.google.com/search?q=1">q</a></div>',
    '<style>.unclosed{}<a href="https://www.google.com/search?q=1">q</a>',
    '<!-- comment --><a href="https://www.google.com/search?q=1">q</a>',
    '<title><!--</title><meta http-equiv="refresh" content="0;url=https://evil.example"><script>alert(1)</script>--></title><a href="https://www.google.com/search?q=1">q</a>',
    '<style/><!--</style><meta http-equiv="refresh" content="0;url=https://evil.example"><script>alert(1)</script>--><a href="https://www.google.com/search?q=1">q</a>',
    '<style/><div><a href="https://www.google.com/search?q=1">q</a></div>',
    '<title>x</title><a href="https://www.google.com/search?q=1">q</a>',
    '<style>.a{}</style\u00a0>@import url(/x.css);</style><a href="https://www.google.com/search?q=1">q</a>',
    '<svg><style>&#x40;import url(/x.css);</style></svg><a href="https://www.google.com/search?q=1">q</a>',
    '<div style="background:&#x75;rl(/x)"><a href="https://www.google.com/search?q=1">q</a></div>',
    '<div style="background:\\75rl(/x)"><a href="https://www.google.com/search?q=1">q</a></div>',
    '<a href="https://www.google.com/search?q=1">'+"x".repeat(70000)+"</a>",
  ]) {
    assert.equal(validSearchSuggestion(bad),false,"should reject: "+String(bad).slice(0,60));
  }
});
