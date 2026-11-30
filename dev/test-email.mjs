// npm run build && node dev/test-email.mjs. No tenant, credentials, or real messages are used.
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {mkdtemp,writeFile,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import Database from "better-sqlite3";
const dir=await mkdtemp(join(tmpdir(),"email-intake-")),fixture=join(dir,"fixture.json"),base="http://127.0.0.1:15158",path="/api/settings/email-intake";
let child,db,token;
async function set(first=[],second=[],fail=false){await writeFile(fixture,JSON.stringify({first,second,fail}));}
async function start(enabled){
  child=spawn(process.execPath,["--require","./dev/mock-graph.cjs","dist/index.cjs"],{stdio:"ignore",env:{...process.env,PORT:"15158",NODE_ENV:"production",DATA_DIR:dir,SEED_DEMO:"false",ADMIN_EMAIL:"admin@example.org",ADMIN_PASSWORD:"isolated-password",EMAIL_INTAKE_ENABLED:String(enabled),EMAIL_MAILBOX:"desk@example.org",EMAIL_TENANT_ID:"12345678-1111-1111-1111-123456789012",EMAIL_CLIENT_ID:"12345678-1111-1111-1111-123456789013",EMAIL_CLIENT_SECRET:"fixture",MOCK_GRAPH_FIXTURE:fixture,TEAMS_WEBHOOK_URL:"https://unit-teams.example.test/test"}});
  for(let i=0;i<100;i++){try{if((await fetch(base+"/api/health")).ok)return;}catch{}await delay(80);}throw Error("Server did not start");
}
async function stop(){if(child&&child.exitCode===null&&child.signalCode===null){const done=once(child,"exit");child.kill();await done;}}
async function api(url,body){const r=await fetch(base+url,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined});assert.equal(r.status,200);return r.json();}
try{
  await set();await start(true);
  assert.equal((await fetch(base+path)).status,401);
  token=(await api("/api/auth/login",{email:"admin@example.org",password:"isolated-password"})).token;
  const status=await api(path);assert.ok(status.ready);assert.ok(!JSON.stringify(status).includes("fixture"));
  db=new Database(join(dir,"helpdesk.db"),{readonly:true});
  const m={id:"graph-1",internetMessageId:"<1@example.org>",from:{emailAddress:{address:"STAFF@example.org",name:"Staff Member"}},subject:"Battery request",body:{contentType:"text",content:"Please send two AA batteries."},hasAttachments:true,receivedDateTime:new Date().toISOString()};
  const other={...m,id:"graph-2",internetMessageId:undefined,subject:"",body:{contentType:"html",content:"<p>Another &amp; different request</p>"}};
  await set([m,{...m,id:"copy"},{...m,id:"old",internetMessageId:"old",receivedDateTime:"2020-01-01T00:00:00Z"},{...m,internetMessageId:"auto",internetMessageHeaders:[{name:"Auto-Submitted",value:"auto-replied"}]},{...m,internetMessageId:"self",from:{emailAddress:{address:"desk@example.org"}}}],[other]);
  await delay(5);
  assert.equal((await api(path+"/check",{})).imported,2);
  const rows=db.prepare("SELECT * FROM tickets ORDER BY id").all();assert.equal(rows.length,2);assert.equal(rows[0].requester_email,"staff@example.org");assert.equal(rows[0].source,"email");assert.ok(rows[0].first_response_due);assert.match(rows[0].description,/Please send two AA batteries/);assert.equal(rows[1].subject,"(No subject)");assert.match(rows[1].description,/Another & different/);
  assert.equal((await api(path+"/check",{})).imported,2);
  const cards=(await readFile(fixture+".cards","utf8")).trim().split("\n");
  assert.equal(cards.length,2);assert.ok(cards.every(c=>c.includes("New ticket from help desk email")&&!c.includes("Please send two AA batteries")));
  await set([],[],true);const bad=await api(path+"/check",{});assert.match(bad.error,/503/);assert.ok(bad.retryAt);
  await stop();await set([m,other,{...m,id:"after",internetMessageId:"after-downtime"}]);await start(true);
  assert.equal((await api(path+"/check",{})).imported,3);
  await stop();await start(false);assert.equal((await api(path+"/check",{})).enabled,false);assert.equal(db.prepare("SELECT count(*) n FROM tickets").get().n,3);
  console.log("PASS: automatic startup, baseline, pagination, message parsing, attachment notice, SLA, deduplication, loop filtering, failure reporting, restart recovery, disabled state and protected status.");
}finally{await stop();db?.close();await rm(dir,{recursive:true,force:true});}
