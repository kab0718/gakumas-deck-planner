// Model document reads separately from ordered subcollection queries.
export function knowledgeStore() {
  const rows=new Map();
  const collection=path=>({
    doc:id=>({path:path+"/"+id,collection:key=>collection(path+"/"+id+"/"+key)}),
    orderBy:()=>({prefix:path+"/"})
  });
  const snapshot=value=>({exists:value!==undefined,data:()=>structuredClone(value),get:key=>value?.[key]});
  let tail=Promise.resolve();
  const runTransaction=fn=>{
    const task=tail.then(()=>fn({
      get:async ref=>ref.prefix ? {docs:[...rows].filter(([key])=>key.startsWith(ref.prefix))
        .map(([,value])=>value).sort((a,b)=>b.id-a.id).map(snapshot)} : snapshot(rows.get(ref.path)),
      set:(ref,value)=>rows.set(ref.path,structuredClone(value)),
      delete:ref=>rows.delete(ref.path)
    }));
    tail=task.catch(()=>{});
    return task;
  };
  return {collection,runTransaction};
}
