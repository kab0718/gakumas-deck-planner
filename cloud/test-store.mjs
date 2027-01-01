// Model document reads separately from ordered subcollection queries.
export function knowledgeStore() {
  const rows=new Map();
  const collection=path=>({
    prefix:path+"/",
    doc:id=>({path:path+"/"+id,collection:key=>collection(path+"/"+id+"/"+key)}),
    orderBy:()=>({prefix:path+"/"})
  });
  const snapshot=(value,id)=>({id,exists:value!==undefined,data:()=>structuredClone(value),get:key=>value?.[key]});
  let tail=Promise.resolve();
  const runTransaction=fn=>{
    const task=tail.then(()=>fn({
      get:async ref=>ref.prefix ? {docs:[...rows].filter(([key])=>key.startsWith(ref.prefix))
        .map(([key,value])=>({id:key.slice(ref.prefix.length),value}))
        .sort((a,b)=>(b.value?.id ?? 0)-(a.value?.id ?? 0))
        .map(({id,value})=>snapshot(value,id))} : snapshot(rows.get(ref.path)),
      set:(ref,value,options)=>rows.set(ref.path,structuredClone(options?.merge ? {...rows.get(ref.path),...value} : value)),
      delete:ref=>rows.delete(ref.path)
    }));
    tail=task.catch(()=>{});
    return task;
  };
  return {collection,runTransaction};
}
