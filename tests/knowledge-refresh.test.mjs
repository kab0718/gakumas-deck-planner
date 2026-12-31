import test from "node:test";
import assert from "node:assert/strict";
import {refreshMonitor} from "../src/knowledgeRefresh.ts";

function client(t) {
  const master="a".repeat(40);
  const server={master,version:0};
  const requests=[],states=[],keys=[];
  let saves=0,fail=false,offline=false;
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
    },state=>states.push(state),send);
    t.after(()=>watcher.close());
    return watcher;
  }
  return {boot,server,requests,states,keys,get saves(){return saves;},
    setFail(value){fail=value;},setOffline(value){offline=value;}};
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
