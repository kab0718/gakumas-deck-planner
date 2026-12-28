// Offline reference for synthetic fixtures only. Do not use as the app's optimizer.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = name => JSON.parse(readFileSync(new URL('../fixtures/' + name, import.meta.url), 'utf8'))
const f = read('hif-v1.json')
const k = read('knowledge-v1.json')
const cards = new Map(f.cards.map(c => [c.id,c]))
assert.equal(cards.size, f.cards.length)
assert.equal(f.kind,'synthetic')
for(const weights of Object.values(f.weights)) assert.equal(weights.reduce((a,b)=>a+b),100)
for(const c of f.cards) for(const [lv,,v] of c.changes) {
  assert.ok(lv>=1 && lv<=c.caps.at(-1))
  assert.equal(v.length, f.targets.length)
  assert.ok(v.every(Number.isFinite))
}
function active(changes,level) {
  const slots = new Map()
  for (const [min,slot,values] of [...changes].sort((a,b)=>a[0]-b[0])) {
    if (min<=level) slots.set(slot,values)
  }
  return [...slots.values()]
}
function score(input,own,h) {
  const effects = [...active(f.idol.training,input.training), ...active(f.idol.awakening,input.awakening)]
  for (const id of own) effects.push(...active(cards.get(id).changes,input.owned[id]))
  effects.push(...active(cards.get(h).changes,input.helperPool[h]))
  return f.targets.reduce((sum,cap,i)=>{
    const amount = effects.reduce((n,v)=>n+v[i],0)
    return sum+f.weights[input.goal][i]*Math.min(amount,cap)/cap
  },0)
}
function* choose(ids,n) {
  if (n===0) { yield []; return }
  for (let i=0;i<=ids.length-n;i++) {
    for(const rest of choose(ids.slice(i+1),n-1)) yield [ids[i],...rest]
  }
}
const valid = (lv,max)=> Number.isInteger(lv) && lv>=0 && lv<=max
function run(x) {
  if (!valid(x.training,f.idol.trainingMax)||!valid(x.awakening,f.idol.awakeningMax)) return 'INVALID_STAGE'
  for(const [id,lv] of [...Object.entries(x.owned),...Object.entries(x.helperPool)]) {
    if(!cards.has(id)||!valid(lv,cards.get(id).caps.at(-1))||!lv) return 'INVALID_LEVEL'
  }
  const allowed = id => ['any',f.idol.plan].includes(cards.get(id).plan)
  if(x.fixed.some(id=>x.excludeOwned.includes(id))) return 'FIXED_EXCLUDED'
  if(x.helperId && !allowed(x.helperId)) return 'PLAN_MISMATCH'
  if(x.fixed.includes(x.helperId)) return 'DUPLICATE_CARD'
  const pool=Object.keys(x.owned).filter(id=>allowed(id)&&!x.excludeOwned.includes(id)&&!x.fixed.includes(id))
  if(pool.length+x.fixed.length<5) return 'INSUFFICIENT_OWNED'
  const results=[]
  for(const additional of choose(pool,5-x.fixed.length)){
    const own=[...x.fixed,...additional].sort()
    for(const id of Object.keys(x.helperPool)){
      if((x.helperId && x.helperId!==id)||!allowed(id)||own.includes(id)||x.excludeHelpers.includes(id)) continue
      results.push([own.join(''),id,score(x,own,id)])
    }
  }
  const compare=(a,b)=>a===b?0:a<b?-1:1
  return results.length?results.sort((a,b)=>b[2]-a[2]||compare(a[0],b[0])||compare(a[1],b[1])):'NO_HELPER'
}
for(const c of f.cases){
  const x={...f.input,...c.set}
  const out=run(x)
  if(c.error) assert.equal(out,c.error,c.id)
  else if(c.best){
    assert.equal(out.length,c.validDecks)
    assert.deepEqual(out[0],c.best,c.id)
  } else {
    assert.ok(Array.isArray(out),c.id)
    assert.deepEqual(out.slice(0,3).map(row=>row.slice(1)),c.top,c.id)
  }
}
const x=f.input
const [own,helper,raw]=run(x)[0]
const claims=new Map()
for(const item of k.updates) {
  const rule={...k.defaults,...item}
  if(rule.status!=='approved'||rule.modeId!==x.mode||rule.goal!==x.goal||rule.planId!==f.idol.plan||
     rule.slot!=='helper'||rule.cardId!==helper||rule.minLevel>x.helperPool[helper]) continue
  if(!claims.has(rule.claimId)) claims.set(rule.claimId,new Set())
  claims.get(rule.claimId).add(rule.direction)
}
const accepted=[...claims].filter(([,s])=>s.size===1)
assert.deepEqual(accepted.map(([id])=>id),k.expected.acceptedClaims)
const bonus=Math.max(-5,Math.min(5,accepted.reduce((n,[,s])=>n+(s.has('recommend')?1:-1),0)))
assert.equal(bonus,k.expected.bonus)
assert.equal(raw+bonus,k.expected.correctedFirst)
assert.equal(raw,k.expected.afterRollback)
console.log(f.cases.length+' synthetic cases OK. '+k.updates.length+' evidence rows checked. Best sample: '+own+' + '+helper+' = '+raw+'.')
