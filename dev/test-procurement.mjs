// Run after npm run build. Only uses loopback servers and a disposable database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp,rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { once } from "node:events";
const data=await mkdtemp(join(tmpdir(),"hd-procurement-")),api="http://127.0.0.1:15155",mock="http://127.0.0.1:18155",children=[];
function start(file,vars){const c=spawn(process.execPath,[file],{env:{...process.env,...vars},stdio:"ignore"});children.push(c);}
async function req(path,token,body,expect=200){
  const r=await fetch(api+path,{method:body?"POST":"GET",headers:{"Content-Type":"application/json",...(token?{Authorization:`Bearer ${token}`}:{})},body:body&&JSON.stringify(body)});
  const j=await r.json();assert.equal(r.status,expect,`${path}: ${JSON.stringify(j)}`);return j;
}
async function inventory(path){return (await fetch(mock+"/api/v1"+path,{headers:{Authorization:"Bearer mock-token"}})).json();}
try{
  start("dev/mock-snipeit.mjs",{MOCK_PORT:"18155"});
  start("dist/index.cjs",{NODE_ENV:"production",PORT:"15155",DATA_DIR:data,ADMIN_EMAIL:"test-admin@example.org",ADMIN_PASSWORD:"test-password-admin",SEED_DEMO:"true",SNIPEIT_URL:mock,SNIPEIT_API_TOKEN:"mock-token",TEAMS_WEBHOOK_URL:""});
  for(let n=0;n<100;n++){try{if((await fetch(api+"/api/health")).ok)break;}catch{}await pause(100);}
  const login=async(email,password)=>(await req("/api/auth/login",null,{email,password})).token;
  const a=await login("test-admin@example.org","test-password-admin");
  const u=await req("/api/users",a,{email:"test-review@example.org",name:"Test reviewer",password:"test-password-review",role:"agent"},201);
  const b=await login(u.email,"test-password-review");
  const base="/api/tickets/1/procurement";
  await req(base,null,null,401);
  await req(base+"/approvals",a,{item:"Headset",cents:2999,reviewer:1},400);
  for(const status of ["Approved","Declined"]){
    await req(base+"/approvals",a,{item:"Headset",cents:2999,reviewer:u.id},201);
    const [pending]=await req("/api/approval-inbox",b);assert.equal(pending.ticket,1);
    const path=`${base}/approvals/${pending.id}/decision`;
    await req(path,a,{status},403);await req(path,b,{status,reason:"Budget review"});await req(path,b,{status},409);
    assert.equal((await req("/api/approval-inbox",b)).length,0);
  }
  // Permission requests: system, level and who needs it; approval then a separate "granted" step
  await req(base+"/approvals",a,{kind:"permission",item:"RMS",level:"Read only",reviewer:u.id},400);
  await req(base+"/approvals",a,{kind:"permission",item:"RMS",level:"Read only",forUser:"Alicia",reviewer:1},400);
  await req(base+"/approvals",a,{kind:"permission",item:"ArcGIS Online",level:"Editor",forUser:"Alicia Grant",reviewer:u.id},201);
  let [perm]=await req("/api/approval-inbox",b);
  assert.equal(perm.kind,"permission");assert.equal(perm.cents,0);assert.equal(perm.access_level,"Editor");assert.equal(perm.for_user,"Alicia Grant");
  const pp=`${base}/approvals/${perm.id}`;
  await req(pp+"/granted",a,{},409);
  await req(pp+"/decision",b,{status:"Approved"});
  await req(pp+"/granted",a,{});await req(pp+"/granted",a,{},409);
  perm=(await req(base,a)).approvals.find(x=>x.id===perm.id);
  assert.equal(perm.status,"Granted");assert.ok(perm.granted);assert.equal(perm.grantedByName,"Help Desk Admin");
  const purchase=(await req(base,a)).approvals.find(x=>x.kind==="purchase");
  await req(`${base}/approvals/${purchase.id}/granted`,a,{},404);
  assert.deepEqual(await req("/api/permission-systems",a),["ArcGIS Online"]);
  const log=(await req("/api/tickets/1",a)).comments.filter(c=>c.kind==="system").map(c=>c.body).join("\n");
  assert.match(log,/asked Test reviewer to approve permission for Alicia Grant: Editor on ArcGIS Online/);
  assert.match(log,/Test reviewer approved permission for Alicia Grant/);assert.match(log,/marked as granted: permission for Alicia Grant/);
  const payload={ref:randomUUID(),item:41,qty:2};
  const before=(await inventory("/consumables/41")).remaining;
  await req(base+"/issues",a,payload,201);await req(base+"/issues",a,payload);
  assert.equal((await inventory("/consumables/41")).remaining,before-2);
  const {rows}=await inventory("/consumables/41/history");assert.equal(rows.length,1);
  assert.deepEqual(rows[0],{item:41,assigned_to:11,checkout_qty:2,note:`Help Desk ticket #1 | issue ${payload.ref}`});
  assert.match((await inventory("/consumables/41")).notes,/^Help Desk ticket #1: 2 issued to .+ on \d{4}-\d\d-\d\d$/);
  const warn=await req(base+"/issues",a,{ref:randomUUID(),item:42,qty:1},201);
  assert.match(warn.noteWarning,/Add it by hand/);
  assert.equal((await inventory("/consumables/42")).remaining,2);
  const supplies=async()=>(await req("/api/tickets/1/costs",a)).filter(c=>c.note.startsWith("Supplies:"));
  const costs=await supplies();
  assert.deepEqual(costs.map(c=>[c.cents,c.category]).sort(),[[250,"hardware"],[8999,"hardware"]]);
  assert.match(costs[0].note,/^Supplies: 2 x AA batteries at \$1\.25 \(issue /);
  await req(base+"/issues",a,payload);
  assert.equal((await supplies()).length,2,"replay must not add cost twice");
  await req(base+"/issues",a,{...payload,ref:randomUUID(),qty:before},409);
  await req("/api/tickets/3/procurement/issues",a,{...payload,ref:randomUUID()},409);
  assert.equal((await req(base,a)).issues.length,2);
  console.log("PASS: access, self-approval prevention, both reviewer decisions, immutable decisions, permission requests with grant step and ticket log, available stock, recipient, checkout note, replay, over-issue, unmatched requester.");
}finally{
  await Promise.all(children.map(async c=>{if(c.exitCode===null&&c.signalCode===null){const done=once(c,"exit");c.kill();await done;}}));
  await rm(data,{recursive:true,force:true});
}
