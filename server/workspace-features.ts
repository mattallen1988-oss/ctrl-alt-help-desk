import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { noticeFilter } from "./clients";
import { sqlite, ticketStore, getSettings, commentStore } from "./storage";

type Article={id:number;title:string;keywords:string;body:string;audience:string;client?:string};
const schema=z.object({title:z.string().trim().min(3).max(160),keywords:z.string().trim().max(400),body:z.string().trim().min(5).max(20000),audience:z.enum(["staff","public","draft"]),client:z.string().max(120).default("")});
const stop=new Set("a an the with is i my does not no cant cannot issue problem how to for and on in it please need help of at from".split(" "));
export const terms=(s:string)=>Array.from(new Set((s.toLowerCase().match(new RegExp("[\\p{L}\\p{N}]+","gu"))||[]).filter(w=>w.length>1&&!stop.has(w)).map(w=>w.length>4?w.replace(/s$/,""):w)));
export function registerWorkspace(app:Express,agent:RequestHandler,admin:RequestHandler){
  sqlite.exec("CREATE TABLE IF NOT EXISTS kb_articles(id INTEGER PRIMARY KEY,title TEXT NOT NULL,keywords TEXT NOT NULL,body TEXT NOT NULL,audience TEXT NOT NULL, client TEXT NOT NULL DEFAULT '')");
  if(!sqlite.prepare("SELECT id FROM kb_articles LIMIT 1").get()){
    const add=sqlite.prepare("INSERT INTO kb_articles(title,keywords,body,audience) VALUES(?,?,?,?)");
    sqlite.transaction(()=>{
      add.run("Printer is jammed or not printing","printer printing paper jam jamming copier toner","Check the display for the paper path or toner warning. Follow the printer’s on-screen instructions. If the warning returns, include the asset tag and exact error in your ticket.","public");
      add.run("Troubleshoot a VPN connection","vpn remote connection network","Check that you can open a normal website. Reopen your approved VPN client and note the error message. Do not include passwords or authentication codes in the ticket.","public");
      add.run("Gather details for a battery request","battery batteries wireless keyboard mouse","Note the battery size, quantity, and pickup location. Check available consumables before starting a purchase approval.","staff");
    })();
  }
  for(const [url,staff] of [["/api/kb/suggest",true],["/api/portal/kb/suggest",false]] as const){
    app.get(url,...(staff?[agent]:[]),(req,res)=>{
      if(!staff&&!getSettings().portalEnabled)return res.json([]);
      const words=terms(String(req.query.q||"").slice(0,400));if(!words.length)return res.json([]);
      const rows=sqlite.prepare("SELECT * FROM kb_articles WHERE audience='public' OR (?=1 AND audience='staff')").all(staff?1:0) as Article[];const sees=noticeFilter(req),mine=staff?rows:rows.filter(a=>sees(a.client??""));
      const scored=mine.map(a=>{const title=terms(a.title),tags=terms(a.keywords),text=terms(a.body);const base=words.reduce((s,w)=>s+(title.includes(w)?3:0)+(tags.includes(w)?2:0),0),hits=words.filter(w=>text.includes(w)).length;return {a,score:base>0?base+hits:hits>=2?hits:0}});
      res.json(scored.filter(x=>x.score>0).sort((a,b)=>b.score-a.score||a.a.id-b.a.id).slice(0,3).map(x=>{const {client,...a}=x.a;return staff?x.a:a;}));
    });
  }
  app.get("/api/kb",agent,(req,res)=>res.json(sqlite.prepare("SELECT * FROM kb_articles WHERE audience!='draft' OR ?=1 ORDER BY title").all(req.user?.role==="admin"?1:0)));
  for(const method of ["post","put"] as const)app[method](method==="post"?"/api/kb":"/api/kb/:id",admin,(req,res)=>{
    const b=schema.safeParse(req.body);if(!b.success)return res.status(400).json({message:"Enter a title, article body and valid visibility."});
    const v=b.data,fields=[v.title,v.keywords,v.body,v.audience,v.client];
    const r=method==="post"?sqlite.prepare("INSERT INTO kb_articles(title,keywords,body,audience,client) VALUES(?,?,?,?,?)").run(...fields):sqlite.prepare("UPDATE kb_articles SET title=?,keywords=?,body=?,audience=?,client=? WHERE id=?").run(...fields,req.params.id);
    if(!r.changes)return res.status(404).json({message:"Article not found"});res.json({ok:true});
  });
  app.get("/api/tickets/:id/intune",agent,async(req,res)=>{
    const t=ticketStore.raw(Number(req.params.id));if(!t)return res.status(404).json({message:"Ticket not found"});
    if(!intuneReady())return res.json({configured:false,devices:[]});
    const email=t.requesterEmail.trim().toLowerCase();if(!email)return res.json({configured:true,devices:[]});
    try{
      const q=new URLSearchParams({"$filter":`userPrincipalName eq '${email.replace(/'/g,"''")}'`,"$select":"id,deviceName,userPrincipalName,operatingSystem,osVersion,complianceState,lastSyncDateTime,serialNumber","$top":"50"});
      const devices=[];let url:string|null=(process.env.MS_GRAPH_BASE||"https://graph.microsoft.com")+"/v1.0/deviceManagement/managedDevices?"+q;
      const token=await intuneToken();
      while(url&&devices.length<100){
        if(new URL(url).origin!==new URL(process.env.MS_GRAPH_BASE||"https://graph.microsoft.com").origin)throw Error("Unexpected paging URL");
        const r:Response=await fetch(url,{redirect:"error",headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(12000)});
        if(!r.ok)throw Error(`Graph returned HTTP ${r.status}`);
        const j:any=await r.json();
        for(const d of j.value)if(d.userPrincipalName?.toLowerCase()===email)devices.push({id:d.id,name:d.deviceName,os:[d.operatingSystem,d.osVersion].filter(Boolean).join(" "),compliance:d.complianceState,lastSync:d.lastSyncDateTime,serial:d.serialNumber});
        url=j["@odata.nextLink"]||null;
      }
      res.json({configured:true,devices});
    }catch(e){res.status(502).json({message:`Intune lookup failed. ${e instanceof Error&&e.message.startsWith("Graph returned HTTP")?e.message:"Check the app credential, network and tenant configuration."}`});}
  });
  app.post("/api/tickets/:id/support-handoff",agent,(req,res)=>{
    const t=ticketStore.raw(Number(req.params.id));const url=supportUrl();
    if(!t||!url)return res.status(404).json({message:"Support console not configured or ticket not found."});
    commentStore.add({ticketId:t.id,kind:"note",authorId:req.user!.id,authorName:req.user!.name,body:"Prepared a handoff to the remote support console. This does not record endpoint access or consent.",minutes:0});
    res.json({url});
  });
}
const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function intuneReady(){return guid.test(process.env.INTUNE_TENANT_ID||"")&&guid.test(process.env.INTUNE_CLIENT_ID||"")&&!!process.env.INTUNE_CLIENT_SECRET;}
export function supportUrl(){try{const u=new URL(process.env.REMOTE_SUPPORT_URL||"");return u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash?u.href:"";}catch{return "";}}
let cached="",until=0;
export function resetIntune(){cached="";until=0;}
export async function intuneToken(){
  if(cached&&Date.now()<until)return cached;
  const e=process.env;
  const r=await fetch(`${process.env.MS_LOGIN_BASE||"https://login.microsoftonline.com"}/${e.INTUNE_TENANT_ID}/oauth2/v2.0/token`,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),body:new URLSearchParams({grant_type:"client_credentials",scope:"https://graph.microsoft.com/.default",client_id:e.INTUNE_CLIENT_ID!,client_secret:e.INTUNE_CLIENT_SECRET!})});
  if(!r.ok)throw Error("Token request failed");const j=await r.json();if(!j.access_token)throw Error("Token missing");cached=j.access_token;until=Date.now()+Math.max(0,(Number(j.expires_in)||3600)-100)*1000;return cached;
}
