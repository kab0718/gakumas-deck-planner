import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {matchCards,decodeImage,labelReader,matchReader} from "./card-match.mjs";

function raster(width,height,seed=0) {
  const data=Buffer.alloc(width*height*3);
  if (seed) for (let i=0;i<width*height;i++) {
    const x=(i%width)/width,y=Math.floor(i/width)/height;
    data.fill(Math.round(120+50*Math.sin(18*x+seed*y)+50*Math.cos(seed*x-15*y)),3*i,3*i+3);
  }
  return {width,height,data};
}
function draw(frame,image,x,y) {
  for (let i=0;i<image.height;i++) image.data.copy(frame.data,3*((y+i)*frame.width+x),
    i*image.width*3,(i+1)*image.width*3);
}
const art=raster(48,48,5),second=raster(48,48,20);
const cards=["a","b"].map(id=>({id,caps:[40,45,50,55,60],max:60}));
function input({portrait=false,other=second}={}) {
  const frames=[11,11.5].map(seconds=>{
    const frame=portrait?raster(90,180):raster(180,100);
    draw(frame,art,20,20);
    return {...frame,seconds};
  });
  return {frames,cards,allowed:true,reader:{ids:()=>["a","b","idol"],read:id=>id==="a"?art:other},decode:r=>r};
}

test("private reader and permitted frames required, decode errors fail closed",async()=>{
  const options=input();
  assert.equal(matchReader({},"revision",{}),undefined);
  for (const patch of [{allowed:"true"},{frames:[]},{frames:[{}]},{reader:null},
    {decode:()=>{throw Error("private error");}},{cards:[cards[0]]}]) {
    const [row]=await matchCards({...options,...patch});
    assert.equal(row.id,null);
    assert.ok(row.reason && !row.reason.includes("private"));
  }
  for (const format of ["webp","jpeg"]) {
    const bytes=await sharp(art.data,{raw:{width:48,height:48,channels:3}}).toFormat(format).toBuffer();
    assert.equal((await decodeImage({bytes})).data.length,48*48*3);
  }
});

test("finds two slots, vertical and slide layouts, ignores bottom captions",async()=>{
  for (const portrait of [false,true]) {
    const options=input({portrait});
    for (const frame of options.frames) {
      draw(frame,second,portrait?20:100,portrait?100:20);
      draw(frame,raster(48,7),20,61);
    }
    const rows=await matchCards(options);
    assert.deepEqual(rows.filter(r=>r.id).map(r=>r.id).sort(),["a","b"]);
    const row=rows.find(r=>r.id==="a");
    assert.equal(row.seconds,11);
    assert.ok(row.score>=.95 && row.margin>=.05);
    assert.ok(Math.abs(row.center[0]-44/options.frames[0].width)<.04);
    assert.equal(row.context,"unknown");
  }
});

test("ties, unknown artwork, inconsistent or repeated timestamps cannot confirm ID",async()=>{
  const options=input();
  for (const opts of [input({other:art}),{...options,frames:[options.frames[0],options.frames[0]]},
    {...options,frames:options.frames.map(f=>({...f,...raster(180,100)}))}]) {
    assert.ok((await matchCards(opts)).every(row=>!row.id && row.reason));
  }
  draw(options.frames[1],second,20,20);
  assert.ok((await matchCards(options)).every(r=>!r.id));
});

test("recognizes independent templates and never infers limit break from Lv",async()=>{
  const options=input(),glyph=raster(24,24,9);
  for (const frame of options.frames) draw(frame,glyph,20,68);
  const readLabels=labelReader([{field:"level",value:55,region:[0,1,.5,.5],image:glyph}]);
  const [row]=await matchCards({...options,readLabels});
  assert.equal(row.level,55);
  assert.equal(row.limitBreak,null);
  assert.equal(row.rental,null);
  for (const context of ["used","recommended","alternative","unowned","forbidden"]) {
    const [result]=await matchCards({...options,readLabels:frame=>({
      context,level:45,limitBreak:0,rental:frame.seconds===11,
    })});
    assert.equal(result.context,context);
    assert.equal(result.level,null);
    assert.equal(result.limitBreak,null);
    assert.equal(result.rental,null);
  }
});

test("holdout accounting includes extra detections, misses, unknown cards and zero denominators",async()=>{
  const {evaluate}=await import("../scripts/evaluate-card-match.mjs");
  const target={id:"a",seconds:11,box:[20,20,48,48],level:55,rental:false};
  const stats=evaluate([{expected:[target,{...target,id:null,seconds:17},{...target,seconds:23}],
    results:[target,{...target,seconds:17},{...target,seconds:99}]}]);
  assert.equal(stats.detectionRate,2/3);
  assert.equal(stats.falseAcceptanceRate,2/3);
  assert.equal(stats.holdRate,1/3);
  assert.equal(stats.fields.rental.answered,2);
  assert.equal(stats.fields.limitBreak.accuracy,null);
});
