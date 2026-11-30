// Run from repository root: node --import tsx dev/test-workspace.mjs
import assert from "node:assert/strict";
import express from "express";
import {generateKeyPair,SignJWT} from "jose";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
const dir=await mkdtemp(join(tmpdir(),"hd-workspace-")),oid="11111111-1111-4111-8111-111111111111",tid="22222222-2222-4222-8222-222222222222",cid="33333333-3333-4333-8333-333333333333";
Object.assign(process.env,{DATA_DIR:dir,ENTRA_TENANT_ID:tid,ENTRA_CLIENT_ID:cid,ENTRA_CLIENT_SECRET:"test",ENTRA_REDIRECT_URI:"https://desk.example.org/api/auth/entra/callback",INTUNE_TENANT_ID:tid,INTUNE_CLIENT_ID:cid,INTUNE_CLIENT_SECRET:"test",REMOTE_SUPPORT_URL:"https://support.example.org/",TEAMS_WEBHOOK_URL:"https://cards.example.org/test",SEED_DEMO:"false"});
const {registerEntra}=await import("../server/entra.ts"),{registerWorkspace}=await import("../server/workspace-features.ts");
const {userStore,ticketStore,saveSettings}=await import("../server/storage.ts");
const {notifyTeams}=await import("../server/teams.ts");
const {privateKey,publicKey}=await generateKeyPair("RS256");
const user=userStore.create({email:"agent@example.org",name:"Agent",password:"tester-agent-12",role:"admin"});
const t=ticketStore.create({subject:"Printer jam",description:"never send this body",requesterEmail:"person@example.org",phone:"555-0100",department:"Fire",workShift:"Night"});
const app=express();app.use(express.json());registerEntra(app,async()=>publicKey);
const guard=(req,res,next)=>{if(req.headers.authorization!=="Bearer fixture")return res.sendStatus(401);req.user=user;next();};
registerWorkspace(app,guard,guard);
const srv=app.listen(0,"127.0.0.1");await once(srv,"listening");const root=`http://127.0.0.1:${srv.address().port}`;
const real=global.fetch;let nonce="",wrongNonce=false,cards=[];
global.fetch=async(url,init={})=>{
  const u=new URL(url);
  if(u.hostname==="login.microsoftonline.com"){
    if(init.body.get("grant_type")==="client_credentials")return Response.json({access_token:"intune",expires_in:3600});
    assert.ok(init.body.get("code_verifier"));const jwt=await new SignJWT({tid,oid,nonce:wrongNonce?"wrong":nonce}).setProtectedHeader({alg:"RS256"}).setSubject("sub").setIssuedAt().setExpirationTime("3m").setAudience(cid).setIssuer(`https://login.microsoftonline.com/${tid}/v2.0`).sign(privateKey);
    return Response.json({id_token:jwt,access_token:"profile"});
  }
  if(u.hostname==="cards.example.org"){cards.push(JSON.parse(init.body));return new Response(null,{status:202});}
  if(u.hostname==="graph.microsoft.com"){
    if(u.pathname.endsWith("/me"))return Response.json({id:oid,mail:"person@example.org",displayName:"Jane Smith",department:"Fire",businessPhones:["555-0100"]});
    assert.equal(u.searchParams.get("$filter"),"userPrincipalName eq 'person@example.org'");
    assert.equal(init.headers.Authorization,"Bearer intune");
    return Response.json({value:[{id:"d1",deviceName:"Field laptop",userPrincipalName:"person@example.org"},{id:"d2",deviceName:"Other laptop",userPrincipalName:"other@example.org"}]});
  }
  if(u.origin!==root)throw Error("Unexpected test network destination");return real(url,init);
};
async function flow(mode,code="fixture"){
  const begin=await real(root+"/api/auth/entra/start?mode="+mode,{redirect:"manual"});
  assert.equal(begin.status,302);const u=new URL(begin.headers.get("Location"));nonce=u.searchParams.get("nonce");assert.equal(u.searchParams.get("code_challenge_method"),"S256");
  const cookie=begin.headers.getSetCookie()[0].split(";")[0];
  const url=root+"/api/auth/entra/callback?"+new URLSearchParams({state:u.searchParams.get("state"),code});
  return real(url,{redirect:"manual",headers:{Cookie:cookie}});
}
try{
  assert.equal((await real(root+"/api/auth/entra/callback?code=bad&state=no")).status,400);
  const portal=await flow("portal");assert.equal(portal.status,302);assert.ok(!portal.headers.getSetCookie().some(x=>x.startsWith("__Host-hd_session=")));
  const pc=portal.headers.getSetCookie().find(x=>x.startsWith("__Host-hd_profile=")).split(";")[0];
  const p=await (await real(root+"/api/auth/entra/profile",{headers:{Cookie:pc}})).json();assert.equal(p.department,"Fire");assert.equal(p.phone,"555-0100");
  wrongNonce=true;assert.equal((await flow("portal")).status,401);wrongNonce=false;
  assert.equal((await flow("agent")).status,403);process.env.ENTRA_AGENT_BINDINGS=JSON.stringify({[oid]:user.id});
  assert.ok((await flow("agent")).headers.getSetCookie().some(c=>c.startsWith("__Host-hd_session=")));
  const h={Authorization:"Bearer fixture","Content-Type":"application/json"};
  const devicesUrl=root+`/api/tickets/${t.id}/intune`;assert.equal((await real(devicesUrl)).status,401);
  assert.deepEqual((await (await real(devicesUrl,{headers:h})).json()).devices.map(x=>x.name),["Field laptop"]);
  const persist=ticketStore.get(t.id);assert.equal(persist.workShift,"Night");assert.equal(persist.phone,"555-0100");
  const articles=async(url)=>(await (await real(root+url,{headers:h})).json()).map(a=>a.title);
  assert.ok((await articles("/api/portal/kb/suggest?q=printer%20jam")).length);assert.equal((await articles("/api/portal/kb/suggest?q=batteries")).length,0);assert.ok((await articles("/api/kb/suggest?q=batteries")).length);
  assert.equal((await real(root+`/api/tickets/${t.id}/support-handoff`,{method:"POST",headers:h})).status,200);
  saveSettings({teamsNotifyCreated:false,teamsNotifyEmail:true});notifyTeams(t,"email_created");assert.equal(cards.length,1);assert.ok(JSON.stringify(cards[0]).includes("New ticket from help desk email"));assert.ok(!JSON.stringify(cards[0]).includes("never send"));
  saveSettings({teamsNotifyEmail:false});notifyTeams(t,"email_created");assert.equal(cards.length,1);
  console.log("PASS: signed synthetic Entra callbacks, state and nonce checks, requester-only profile, mapped/nonmapped agents, filtered read-only Intune, KB visibility, contact persistence, console handoff and independent Teams email cards.");
}finally{global.fetch=real;srv.closeAllConnections();await new Promise(r=>srv.close(r));await rm(dir,{recursive:true,force:true});}
