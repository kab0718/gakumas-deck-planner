import {createHash} from "node:crypto";
import {GoogleAuth} from "google-auth-library";

// Only identifiers cross the queue. The IAM-protected worker reads its own records.
export function taskDispatcher(env=process.env,auth=new GoogleAuth({
  scopes:["https://www.googleapis.com/auth/cloud-platform"]})) {
  const {ANALYSIS_QUEUE:queue,ANALYSIS_URL:url,ANALYSIS_CALLER:caller}=env;
  if (!queue && !url && !caller) return undefined;
  if (!/^projects\/[a-z0-9-]+\/locations\/[a-z0-9-]+\/queues\/[\w-]+$/.test(queue??"") ||
      !/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(url??"") ||
      !/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(caller??""))
    throw Error("Invalid analysis configuration");
  return async (task)=>{
    const body=JSON.stringify(task);
    const name=queue+"/tasks/"+createHash("sha256").update(body).digest("hex");
    try {
      await auth.request({url:"https://cloudtasks.googleapis.com/v2/"+queue+"/tasks",
        method:"POST",timeout:5000,data:{task:{name,...(task.kind==="refresh" ? {dispatchDeadline:"1200s"}:{}),httpRequest:{
          httpMethod:"POST",url:url+"/analysis",headers:{"Content-Type":"application/json"},
          body:Buffer.from(body).toString("base64"),oidcToken:{serviceAccountEmail:caller,audience:url}
        }}}});
    } catch (error) {
      if (error.response?.status!==409) throw error;
    }
  };
}
