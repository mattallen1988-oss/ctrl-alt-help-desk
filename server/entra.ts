import { createRequesterSession, setRequesterCookie } from "./requester";
import {createHash,randomBytes} from "node:crypto";
import {createRemoteJWKSet,jwtVerify,type JWTVerifyGetKey} from "jose";
import type {Express,Request} from "express";
import {sessionStore,userStore} from "./storage";
import {audit} from "./audit";
const rnd=()=>randomBytes(32).toString("base64url");
// Cookie names use the __Host- prefix (secure, path=/, no domain). Older unprefixed names are still read.
const cookie=(r:Request,k:string)=>{const parts=(r.headers.cookie||"").split(/;\s*/);const find=(n:string)=>parts.find(x=>x.startsWith(n+"="))?.slice(n.length+1);return find("__Host-"+k)??find(k);};
const opts={httpOnly:true,secure:true,sameSite:"lax" as const,path:"/"};
const callback="/api/auth/entra/callback";
const cfg=()=>({tenant:process.env.ENTRA_TENANT_ID||"",client:process.env.ENTRA_CLIENT_ID||"",secret:process.env.ENTRA_CLIENT_SECRET||"",redirect:process.env.ENTRA_REDIRECT_URI||""});
const guid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
export function entraReady(){const {tenant,client,secret,redirect}=cfg();try{const u=new URL(redirect);return guid.test(tenant)&&guid.test(client)&&!!secret&&u.protocol==="https:"&&u.pathname===callback&&!u.search&&!u.hash&&!u.username&&!u.password;}catch{return false;}}
const logins=new Map<string,{nonce:string;verifier:string;browser:string;agent:boolean;my?:boolean;to?:string;expires:number}>();
type Profile={name:string;email:string;department:string;phone:string};
const profiles=new Map<string,{profile:Profile;expires:number}>();
const timer=setInterval(()=>{for(const map of [logins,profiles])map.forEach((v,k)=>{if(v.expires<Date.now())map.delete(k);});},60000);timer.unref();
const keySets=new Map<string,JWTVerifyGetKey>();
const keys:JWTVerifyGetKey=(h,t)=>{const tenant=cfg().tenant;let k=keySets.get(tenant);if(!k){k=createRemoteJWKSet(new URL(`https://login.microsoftonline.com/${encodeURIComponent(tenant)}/discovery/v2.0/keys`));keySets.set(tenant,k);}return k(h,t);};
export function registerEntra(app:Express,verificationKeys:JWTVerifyGetKey=keys){
  app.get("/api/auth/entra/profile",(req,res)=>{res.set("Cache-Control","no-store");const saved=profiles.get(cookie(req,"hd_profile")||"");res.json(saved&&saved.expires>Date.now()?saved.profile:null);});
  app.post("/api/auth/entra/forget",(req,res)=>{profiles.delete(cookie(req,"hd_profile")||"");res.clearCookie("__Host-hd_profile",opts).json({ok:true});});
  app.get("/api/auth/entra/start",(req,res)=>{
    const {tenant,client,redirect}=cfg();
    if(!entraReady())return res.status(503).send("Microsoft sign-in is not configured.");
    if(logins.size>=2000)return res.status(429).send("Sign-in is busy. Try again shortly.");
    const state=rnd(),browser=rnd(),nonce=rnd(),verifier=rnd();
    logins.set(state,{browser,nonce,verifier,agent:req.query.mode==="agent",my:req.query.mode==="my",to:req.query.to==="submit"?"/#/submit":"",expires:Date.now()+600000});
    res.cookie("__Host-hd_oidc",browser,{...opts,maxAge:600000});
    res.redirect(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize?`+new URLSearchParams({client_id:client,response_type:"code",redirect_uri:redirect,response_mode:"query",scope:"openid profile email User.Read",nonce,state,code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")}));
  });
  app.get(callback,async(req,res)=>{
    const {tenant,client,secret,redirect}=cfg();
    res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer"});
    const state=String(req.query.state||""),s=logins.get(state);
    if(!entraReady()||!s||s.expires<Date.now()||s.browser!==cookie(req,"hd_oidc"))return res.status(400).send("Sign-in expired or did not match this browser. Start again.");
    logins.delete(state);res.clearCookie("__Host-hd_oidc",opts);
    if(!req.query.code)return res.status(400).send("Microsoft sign-in was cancelled or denied. Return to the help desk to try again.");
    try{
      const r=await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),body:new URLSearchParams({client_id:client,client_secret:secret,grant_type:"authorization_code",redirect_uri:redirect,code:String(req.query.code),code_verifier:s.verifier})});
      if(!r.ok)throw Error();const token=await r.json();
      const {payload:p}=await jwtVerify(token.id_token,verificationKeys,{issuer:`https://login.microsoftonline.com/${tenant}/v2.0`,audience:client,algorithms:["RS256"],requiredClaims:["exp","iat","oid","tid","nonce","sub"]});
      if(p.nonce!==s.nonce||p.tid!==tenant||!guid.test(String(p.oid)))throw Error();
      const g=await fetch("https://graph.microsoft.com/v1.0/me?$select=id,displayName,mail,userPrincipalName,department,businessPhones,mobilePhone",{redirect:"error",headers:{Authorization:`Bearer ${token.access_token}`},signal:AbortSignal.timeout(12000)});
      if(!g.ok)throw Error();const me=await g.json();if(me.id!==p.oid)throw Error();
      if(s.agent){
        // Only a server-pinned immutable object ID may enter the agent workspace.
        const binding=JSON.parse(process.env.ENTRA_AGENT_BINDINGS||"{}")[String(p.oid)];
        const agent=Number.isInteger(binding)?userStore.get(binding):undefined;
        if(!agent?.active)return res.status(403).send("Your Microsoft account is not assigned an active help desk agent account. Use the request portal or contact an administrator.");
        const session=sessionStore.create(agent.id,"entra");audit(agent,"login.entra",agent.email,req.ip);res.cookie("__Host-hd_session",session.token,{...opts,expires:new Date(session.expiresAt)});
      }
      const profile={name:me.displayName||"",email:me.mail||me.userPrincipalName||"",department:me.department||"",phone:me.businessPhones?.[0]||me.mobilePhone||""};
      const key=rnd();profiles.set(key,{profile,expires:Date.now()+3600000});res.cookie("__Host-hd_profile",key,{...opts,maxAge:3600000});
      if(!s.agent&&profile.email){const rs=createRequesterSession(profile.email);setRequesterCookie(res,true,rs.token,rs.expires);}
      res.redirect(new URL(redirect).origin+(s.agent?"/#/":s.my?(s.to||"/#/my"):"/#/submit"));
    }catch{res.status(401).send("Microsoft sign-in or profile lookup failed. Check the tenant, app registration and delegated User.Read permission.");}
  });
}
