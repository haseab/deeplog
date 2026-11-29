import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
export function reporter(id,name,stages){
 const directory=path.join(os.homedir(),'.bb/processes');fs.mkdirSync(directory,{recursive:true});
 const file=path.join(directory,'!00-00-00-'+id+'.json');
 const value={id,name,path:'',status:'running',phase:stages[0],stages:stages.map((label,i)=>({label,state:i===0?'current':'pending'})),metrics:[],pids:[process.pid],updatedAt:Date.now(),stale:false,detail:'',retryAt:null};let stopped=false;
 const publish=()=>{if(stopped)return;value.updatedAt=Date.now();fs.writeFileSync(file+'.tmp',JSON.stringify(value),{mode:0o600});fs.renameSync(file+'.tmp',file);};
 const timer=setInterval(publish,10000);publish();
 return {value,publish,finish(status,detail=''){clearInterval(timer);value.status=status;value.detail=detail;value.completedAt=Date.now();if(status==='complete')value.stages.forEach(s=>s.state='complete');publish();stopped=true;}};
}
