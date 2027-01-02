import sharp from "sharp";
import {imageReader} from "./images.mjs";

const unknown={context:"unknown",level:null,limitBreak:null,rental:null};
const hold=reason=>[{...unknown,id:null,seconds:null,box:null,center:null,score:null,margin:null,reason}];

export function matchReader(auth,revision,env=process.env) {
  return imageReader(auth,env.PRIVATE_IMAGE_BUCKET,revision,"match",env.MATCH_MANIFEST_SHA256);
}

export async function decodeImage({bytes}) {
  const {data,info:{width,height}}=await sharp(bytes,{limitInputPixels:4096*4096})
    .removeAlpha().toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  return {width,height,data};
}

function valid({width,height,data}) {
  return Number.isInteger(width) && Number.isInteger(height) && width>=16 && height>=16 &&
    width*height<=4096*4096 && data instanceof Uint8Array && data.length===width*height*3;
}

// Summed areas allow constant-time cell averages at any scan scale.
// Suppress saturated red annotations, without removing ordinary skin tones.
function integral({width,height,data}) {
  const stride=width+1, sums=new Float64Array(stride*(height+1));
  for (let y=1,p=0;y<=height;y++) {
    let row=0;
    for (let x=1;x<=width;x++,p+=3) {
      const r=data[p],g=data[p+1],b=data[p+2];
      row+=r>205 && g<55 && b<55 ? 128 : .299*r+.587*g+.114*b;
      sums[y*stride+x]=row+sums[(y-1)*stride+x];
    }
  }
  return {width,height,sums,stride};
}

// Ignore the outer frame and lower caption strip. Normalize for brightness and contrast.
function signature({sums,stride},[x,y,w,h],size,art=true) {
  const vector=new Float64Array(size*size);
  const edge=(i,length)=>Math.round(length*(art ? .1+.7*i/size : i/size));
  let mean=0,energy=0;
  for (let i=0,k=0;i<size;i++) {
    const top=(y+edge(i,h))*stride,bottom=(y+edge(i+1,h))*stride;
    for (let j=0;j<size;j++) {
      const left=x+edge(j,w),right=x+edge(j+1,w);
      const v=(sums[bottom+right]-sums[bottom+left]-sums[top+right]+sums[top+left])*
        stride/((right-left)*(bottom-top));
      vector[k++]=v;
      mean+=v;
      energy+=v*v;
    }
  }
  mean/=vector.length;
  const norm=Math.sqrt(energy-vector.length*mean*mean);
  if (!(norm>=size*5)) return;
  for (let i=0;i<vector.length;i++) vector[i]=(vector[i]-mean)/norm;
  return vector;
}

function similarity(a,b) {
  let sum=0;
  for (let i=0;i<a.length;i++) sum+=a[i]*b[i];
  return Math.min(1,sum);
}

function overlaps([x,y,w,h],[a,b,c,d]) {
  const area=Math.max(0,Math.min(x+w,a+c)-Math.max(x,a))*
    Math.max(0,Math.min(y+h,b+d)-Math.max(y,b));
  return area/(w*h+c*d-area)>.48;
}

function distinct(found,limit) {
  const kept=[];
  for (const row of found.sort((a,b)=>b.score-a.score)) {
    if (!kept.some(item=>overlaps(item.box,row.box))) kept.push(row);
    if (kept.length===limit) break;
  }
  return kept;
}

function locate(image,refs) {
  const {width,height}=image, hits=[];
  const ratios=new Set(refs.map(ref=>ref.ratio));
  // Scan the entire screen. Neither orientation nor a fixed grid is assumed.
  for (const ratio of ratios) {
    const group=refs.filter(ref=>ref.ratio===ratio);
    for (let w=24;w<=width;w+=Math.max(2,Math.round(w/9))) {
      const h=Math.round(w*ratio);
      if (h>height) break;
      if (h<16) continue;
      const step=Math.max(2,Math.round(Math.min(w,h)/10));
      for (let y=0;y+h<=height;y+=step) for (let x=0;x+w<=width;x+=step) {
        const box=[x,y,w,h],probe=signature(image,box,5);
        if (!probe) continue;
        let score=.76,best;
        for (const ref of group) {
          const value=similarity(probe,ref.coarse);
          if (value>score) {score=value;best=ref;}
        }
        if (best) hits.push({box,score,best,step});
      }
    }
  }
  const found=[];
  for (const {box:[x,y,w,h],best,step} of distinct(hits,32)) {
    let winner;
    const delta=Math.max(1,Math.round(step/3));
    for (let dw=-2;dw<=2;dw++) for (let dx=-2;dx<=2;dx++) for (let dy=-2;dy<=2;dy++) {
      const a=x+dx*delta,b=y+dy*delta,c=w+dw*delta,d=Math.round(h*c/w);
      if (a<0 || b<0 || a+c>width || b+d>height || Math.min(c,d)<16) continue;
      const box=[a,b,c,d],probe=signature(image,box,10);
      if (!probe) continue;
      const score=similarity(probe,best.fine);
      if (!winner || score>winner.score) winner={score,box,probe};
    }
    if (!winner || winner.score<.8) continue;
    const ranked=refs.map(ref=>({id:ref.id,score:similarity(winner.probe,ref.fine)}))
      .sort((a,b)=>b.score-a.score);
    const {id,score}=ranked[0],margin=score-ranked[1].score;
    found.push({box:winner.box,id,score,margin});
  }
  return distinct(found,24);
}

// Each template is a complete, separately labelled patch (e.g. Lv40, 2 marks,
// or a rental badge). Coordinates are relative to the detected illustration.
export function labelReader(templates) {
  const patterns=templates.map(({field,value,region,image})=>{
    if (!["level","limitBreak","rental"].includes(field) || !valid(image)) throw Error("Invalid label");
    return {field,value,region,vector:signature(integral(image),[0,0,image.width,image.height],10,false)};
  });
  return (frame,box)=>{
    const image=integral(frame),[x,y,w,h]=box,values={};
    for (const {field,value,region:[left,top,width,height],vector} of patterns) {
      const a=Math.round(x+w*left),b=Math.round(y+h*top),c=Math.round(w*width),d=Math.round(h*height);
      if (!vector || a<0 || b<0 || a+c>frame.width || b+d>frame.height || Math.min(c,d)<10) continue;
      const patch=signature(image,[a,b,c,d],10,false);
      if (patch && similarity(patch,vector)>=.95) (values[field]??=new Set()).add(value);
    }
    return Object.fromEntries(Object.entries(values).filter(([,set])=>set.size===1).map(([k,set])=>[k,[...set][0]]));
  };
}

function consensus(samples,card) {
  function read(field) {
    const values=samples.map(sample=>sample[field]).filter(v=>v!=null);
    return values.length>=2 && new Set(values).size===1 ? values[0] : null;
  }
  const context=read("context"),rental=read("rental");
  let level=read("level"),limitBreak=read("limitBreak");
  if (!Number.isInteger(level) || level<1 || level>card.max) level=null;
  if (!Number.isInteger(limitBreak) || limitBreak<0 || limitBreak>4) limitBreak=null;
  if (limitBreak!==null && level>card.caps[limitBreak]) level=limitBreak=null;
  return {level,limitBreak,rental:typeof rental==="boolean"?rental:null,
    context:["used","recommended","alternative","unowned","forbidden"].includes(context)?context:"unknown"};
}

async function references(reader,cards,decode) {
  const ids=new Set(await reader.ids()),refs=[];
  for (const {id} of cards) {
    if (!ids.has(id)) continue;
    const raster=await decode(await reader.read(id));
    if (!valid(raster)) throw Error("Invalid reference");
    const image=integral(raster),box=[0,0,image.width,image.height];
    const coarse=signature(image,box,5),fine=signature(image,box,10);
    if (!coarse || !fine) throw Error("Low contrast");
    refs.push({id,coarse,fine,ratio:Math.round(10*image.height/image.width)/10});
  }
  return refs;
}

export async function matchCards({allowed,frames,cards,reader,decode=decodeImage,readLabels}) {
  if (allowed!==true || !Array.isArray(frames) || !frames.length) return hold("映像利用不可");
  if (!reader || !Array.isArray(cards)) return hold("照合画像なし");
  if (frames.length>24 || frames.some(f=>!f || !valid(f) || !Number.isFinite(f.seconds) || f.seconds<0))
    return hold("フレーム不正");
  let refs;
  try { refs=await references(reader,cards,decode); }
  catch { return hold("照合画像の取得失敗"); }
  if (refs.length<2) return hold("比較対象不足");

  const tracks=[];
  for (const frame of [...frames].sort((a,b)=>a.seconds-b.seconds)) {
    const {data,info}=await sharp(frame.data,{raw:{width:frame.width,height:frame.height,channels:3}})
      .resize(384,384,{fit:"inside",withoutEnlargement:true}).raw().toBuffer({resolveWithObject:true});
    for (const hit of locate(integral({...info,data}),refs)) {
      const box=hit.box.map((v,i)=>Math.round(v*(i%2?frame.height/info.height:frame.width/info.width)));
      const {seconds}=frame;
      const track=tracks.find(t=>seconds-t.seconds<=3 && overlaps(t.box,box));
      let labels;
      try { labels=await readLabels?.(frame,box); } catch { /* Unreadable labels stay unknown. */ }
      const center=[(box[0]+box[2]/2)/frame.width,(box[1]+box[3]/2)/frame.height];
      const row={...hit,box,center,seconds,labels:labels??{}};
      if (!track) tracks.push({seconds,box,rows:[row]});
      else if (!track.rows.some(r=>r.seconds===seconds)) track.rows.push(row);
    }
  }
  if (!tracks.length) return hold("絵柄未検出");
  return tracks.map(({rows})=>{
    const {id,seconds,box,center,score,margin}=rows[0];
    const reason=rows.some(r=>r.score<.95)?"一致度不足":rows.some(r=>r.margin<.05)?"僅差":
      rows.some(r=>r.id!==id)?"フレーム間で不一致":rows.length<2?"フレーム不足":null;
    const fields=reason?unknown:consensus(rows.map(r=>r.labels),cards.find(c=>c.id===id));
    return {id:reason?null:id,seconds,box,center,score,margin,reason,...fields};
  });
}
