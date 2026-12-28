// Diagnostic for a fixed, local research snapshot. No downloading or app imports.
import {readFileSync as read} from 'node:fs'
import assert from 'node:assert/strict'
const config=JSON.parse(read(new URL('../../gakumas-research/recent-hif.json',import.meta.url),'utf8'))
const load=name=>{
  const data=JSON.parse(read(new URL('../../gakumas-research/'+name+'.json',import.meta.url),'utf8'))
  assert.equal(data.meta.revision,config.revision)
  assert.equal(data.meta.status,'research-only')
  return data
}
const {supports}=load('support'), {idols}=load('idol'), {skills}=load('effects')
const {stages,coefficients,excluded,lessons}=load('hif')
const cards=new Map(supports.map(c=>[c.id,c]))
assert.equal(cards.size,222)
assert.equal(new Set(idols.map(x=>x.id)).size,170)
assert.equal(idols.filter(x=>x.eligible).length,167)
assert.equal(lessons.length,48)
assert.equal(Object.keys(stages).length,149)
assert.equal(Object.keys(skills).length,958)
assert.deepEqual(excluded,['hkne'])
let thresholds=0,events=0
const seenSkills=new Set()
function checkSkill(k){
  assert.ok(skills[k]?.parts.length,k)
  for(const p of skills[k].parts){
    assert.ok(p.when && p.phase && p.kind)
    assert.ok(Number.isFinite(p.min)&&Number.isFinite(p.max))
  }
  seenSkills.add(k)
}
for(const c of supports){
  assert.deepEqual(c.cap,[0,1,2,3,4].map(i=>({R:20,SR:30,SSR:40}[c.rarity])+5*i))
  const seen=new Set()
  for(const [lv,slot,key] of c.rows){
    assert.ok(lv>=1&&lv<=c.cap[4]&&!seen.has(lv+'-'+slot),c.id)
    seen.add(lv+'-'+slot)
    checkSkill(key)
    thresholds++
  }
  for(const e of c.events){
    assert.ok(e.lv>=1&&e.lv<=c.cap[4]&&e.effects.length,c.id)
    events++
  }
}
assert.equal(thresholds,16887)
assert.equal(events,566)
for(const i of idols){
  assert.equal(i.eligible,!excluded.includes(i.character))
  for(const [steps,max] of [[i.training,i.trainingMax],[i.awakening,4]]){
    assert.deepEqual(steps.map(x=>x.rank),Array.from({length:max},(_,j)=>j+1))
    for(const step of steps) for(const [,key] of step.skills) checkSkill(key)
  }
  i.prima.forEach(checkSkill)
  if(!i.eligible){assert.equal(i.examGroup,null);continue}
  const seq=stages[i.examGroup]
  assert.deepEqual(seq.map(e=>e.phase),['selection','selection','selection','final','final'])
  for(const e of seq)assert.ok(e.voDaVi.every(v=>v>0)&&coefficients[e.curveId]?.length)
}
assert.equal(seenSkills.size,Object.keys(skills).length)
const types=['Vocal','Dance','Visual']
function active(rows,lv){
  const selected=new Map()
  for(const [min,slot,key] of [...rows].sort((a,b)=>a[0]-b[0])) if(min<=lv) selected.set(slot,key)
  return [...selected.values()].flatMap(key=>skills[key].parts)
}
function fromRank(steps,rank){
  return active(steps.flatMap(x=>x.skills.map(([slot,key])=>[x.rank,slot,key])),rank)
}
function sp(parts,type) {
  return parts.filter(p=>['LessonSpChangeRatePermilAddition','Lesson'+type+'SpChangeRatePermilAddition'].includes(p.kind)
    &&p.phase==='ProduceStart').reduce((s,p)=>s+p.min,0)
}
function cardMetrics([short,lv],type,plan){
  const c=cards.get('s_card-'+short)
  assert.ok(c&&[plan,'any'].includes(c.plan)&&lv>=1&&lv<=c.cap[4],short)
  const p=active(c.rows,lv)
  const gain=p.filter(x=>x.when==='p_trigger-end_lesson-lesson_'+type.toLowerCase()+'_sp'&&x.kind===type+'Addition').reduce((s,x)=>s+x.min,0)
  return {id:c.id,name:c.name,lv,sp:sp(p,type),gain}
}
assert.deepEqual([30,31].map(lv=>cardMetrics(['2-0000',lv],'Visual','sense').sp),[105,210])
const results=[]
for(const [id,day,person,title,plan,type,train6,awake1,growth] of config.profiles){
  const i=idols.find(x=>x.id===id)
  assert.deepEqual([i.person,i.title,i.plan,i.eligible],[person,title,plan,true])
  assert.deepEqual(i.awakening[2].delta,growth)
  const seq=stages[i.examGroup]
  for(const e of seq)assert.equal(types[e.voDaVi.indexOf(Math.max(...e.voDaVi))],type)
  const deck=config.decks[type]
  const owned=deck.owned.map(c=>cardMetrics(c,type,plan))
  const helpers=deck.helpers.map(c=>cardMetrics(c,type,plan))
  assert.equal(new Set([...owned,...helpers].map(c=>c.id)).size,8)
  for(const [training,awakening] of config.developments){
    const pSp=sp(fromRank(i.training,training),type)+sp(fromRank(i.awakening,awakening),type)
    assert.equal(pSp,(training===2?50:train6)+(awakening>=1?awake1:0))
    const growthPermil=i.growthPermil.map((v,j)=>v+i.awakening.filter(a=>a.rank<=awakening).reduce((s,a)=>s+a.delta[j],0))
    for(const [goal,[weightGain,weightSp]] of Object.entries(config.goals)){
      const ranking=helpers.map(c=>{
        const hand=[...owned,c]
        const spPermil=hand.reduce((s,x)=>s+x.sp,pSp)
        const gain=hand.reduce((s,x)=>s+x.gain,0)
        const diagnostic=weightGain*Math.min(gain/config.targets.postLesson,1)+weightSp*Math.min(spPermil/config.targets.spPermil,1)
        return {...c,spPermil,postLesson:gain,diagnostic}
      }).sort((a,b)=>b.diagnostic-a.diagnostic||(a.id<b.id?-1:1))
      results.push({id,day,person,title,plan,type,training,awakening,goal,pSp,growthPermil,owned,ranking})
    }
  }
}
assert.equal(results.length,56)
assert.ok(results.some((x,n)=>n%2===0&&x.ranking[0].id!==results[n+1].ranking[0].id))
if(process.argv.includes('--json'))console.log(JSON.stringify({revision:config.revision,kind:'two-metric-probe-only',results},null,2))
else console.log('Verified 222 cards, 16,887 level rows, 566 events, 170 idols, 167 H.I.F eligible, 745 exam settings and 56 two-metric cases.')
