import {readFileSync} from "node:fs";
import {pathToFileURL} from "node:url";

// Consume only annotated boxes and matcher output. No frame or image files.
function overlap([x,y,w,h],[a,b,c,d]) {
  const area=Math.max(0,Math.min(x+w,a+c)-Math.max(x,a))*
    Math.max(0,Math.min(y+h,b+d)-Math.max(y,b));
  return area/(w*h+c*d-area);
}

export function evaluate(clips) {
  const ratio=(n,d)=>d?n/d:null;
  const fields=Object.fromEntries(["id","level","limitBreak","rental","context"].map(key=>[key,
    {annotated:0,answered:0,correct:0}]));
  let slots=0,detected=0,accepted=0,correct=0,held=0;
  for (const {expected,results} of clips) {
    const remaining=results.filter(row=>row.box);
    accepted+=remaining.filter(row=>row.id).length;
    for (const target of expected) {
      slots++;
      let best=.5,index=-1;
      remaining.forEach((row,i)=>{
        const value=overlap(target.box,row.box);
        if (Math.abs(target.seconds-row.seconds)<=1 && value>=best) {best=value;index=i;}
      });
      const row=index===-1?null:remaining.splice(index,1)[0];
      if (row) detected++;
      if (!row?.id) held++;
      else if (row.id===target.id) correct++;
      for (const [key,counts] of Object.entries(fields)) {
        if (target[key]==null) continue;
        counts.annotated++;
        if (row?.[key]==null || key==="context" && row.context==="unknown") continue;
        counts.answered++;
        if (row[key]===target[key]) counts.correct++;
      }
    }
  }
  for (const f of Object.values(fields)) f.accuracy=ratio(f.correct,f.answered);
  return {slots,detected,accepted,correct,held,detectionRate:ratio(detected,slots),
    falseAcceptanceRate:ratio(accepted-correct,accepted),holdRate:ratio(held,slots),fields};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(evaluate(JSON.parse(readFileSync(process.argv[2],"utf8"))),null,2));
