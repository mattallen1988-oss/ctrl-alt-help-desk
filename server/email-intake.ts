import { createHash } from "node:crypto";
import { sqlite } from "./storage";
import { z } from "zod";
import { createImapWorker, imapSelected } from "./imap-intake";

export type MailReceipt={mailbox:string;key:string;team?:string};
type Input={subject:string;description:string;requesterEmail:string;requesterName:string;type:string;priority:string;category:string};
type Sync={activated:string;checkpoint:string;window_end:string|null;next_page:string|null;last_success:string|null};
type Msg={id:string;internetMessageId?:string;receivedDateTime:string;subject?:string;from?:{emailAddress?:{name?:string;address?:string}};body?:{contentType?:string;content?:string};bodyPreview?:string;isDraft?:boolean;hasAttachments?:boolean;internetMessageHeaders?:{name:string;value:string}[]};
const graph="https://graph.microsoft.com";
const interval=60_000;
class ServiceError extends Error{constructor(message:string,public retry=60){super(message)}}
async function json(url:string,init:RequestInit,service:string){
  const r=await fetch(url,{...init,redirect:"error",signal:AbortSignal.timeout(20000)});
  if(!r.ok){
    const hint=r.status===403?" Check the mailbox-scoped Mail.Read role.":r.status===401?" Check the tenant and app credential.":"";
    throw new ServiceError(`${service} returned HTTP ${r.status}.${hint}`,Math.max(60,Number(r.headers.get("retry-after"))||60));
  }
  return r.json();
}
function mapMessage(m:Msg,mailbox:string){
  const address=m.from?.emailAddress?.address?.trim().toLowerCase();
  if(m.isDraft||!address||!z.email().safeParse(address).success||address===mailbox||/^(mailer-daemon|postmaster)@/i.test(address))return;
  const headers=new Map((m.internetMessageHeaders||[]).map(h=>[h.name.toLowerCase(),h.value.trim().toLowerCase()]));
  if((headers.has("auto-submitted")&&headers.get("auto-submitted")!=="no")||headers.get("return-path")==="<>")return;
  let text=m.body?.content??m.bodyPreview??"";
  if(m.body?.contentType?.toLowerCase()==="html")text=text.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi,"").replace(/<br\s*\/?>|<\/(?:div|p|li)>/gi,"\n").replace(/<[^>]+>/g,"").replace(/&nbsp;/gi," ").replace(/&lt;/gi,"<").replace(/&gt;/gi,">").replace(/&quot;/gi,'"').replace(/&amp;/gi,"&");
  text=text.trim();
  return {subject:(m.subject?.trim()||"(No subject)").slice(0,200),description:text.slice(0,20000)+(text.length>20000?"\n[Full text in original email.]":""),requesterEmail:address,requesterName:(m.from?.emailAddress?.name?.trim()||address).slice(0,120),type:"incident",priority:"normal",category:"Other"};
}
export type MailFile={name:string;bytes:Buffer};
export function createEmailWorker(create:(input:Input,receipt:MailReceipt,files:()=>Promise<MailFile[]>)=>Promise<unknown>,opts:{mailbox?:string;team?:string}={}){
  // IMAP_HOST selects plain IMAP; extra Microsoft mailboxes (opts.mailbox) always use Microsoft Graph
  if(imapSelected()&&!opts.mailbox)return createImapWorker(create,{team:opts.team});
  const e=process.env, enabled=e.EMAIL_INTAKE_ENABLED==="true", mailbox=(opts.mailbox??e.EMAIL_MAILBOX??"").trim().toLowerCase();
  const tenant=e.EMAIL_TENANT_ID||"",client=e.EMAIL_CLIENT_ID||"",secret=e.EMAIL_CLIENT_SECRET||"";
  const guid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  const ready=enabled&&z.email().safeParse(mailbox).success&&guid.test(tenant)&&guid.test(client)&&!!secret;
  const scope=tenant.toLowerCase()+":"+mailbox;
  let running=false, error="",retryAt=0,token="",expires=0,failures=0,stopped=false;
  let timer:ReturnType<typeof setInterval>|undefined;
  const row=()=>sqlite.prepare("SELECT * FROM email_sync WHERE mailbox=?").get(scope) as Sync|undefined;
  const clock=()=>new Date().toISOString();
  function init(){const t=clock();sqlite.prepare("INSERT OR IGNORE INTO email_sync(mailbox,activated,checkpoint) VALUES(?,?,?)").run(scope,t,t);}
  async function auth(){
    if(token&&Date.now()<expires)return token;
    const r=await json(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,{method:"POST",body:new URLSearchParams({client_id:client,client_secret:secret,scope:graph+"/.default",grant_type:"client_credentials"})},"Microsoft sign-in");
    if(typeof r.access_token!=="string"||!r.access_token)throw new ServiceError("Microsoft sign-in returned no token.");
    token=r.access_token;expires=Date.now()+Math.max(0,(Number(r.expires_in)||3600)-90)*1000;return token;
  }
  async function run(){
    if(!ready||running||stopped||Date.now()<retryAt)return;
    running=true;
    try{
      init();const s=row()!, end=s.window_end||clock(), start=new Date(Math.max(Date.parse(s.activated),Date.parse(s.checkpoint)-300000)).toISOString();
      const root=new URL(`/v1.0/users/${encodeURIComponent(mailbox)}/mailFolders/inbox/messages`,graph);
      root.search=new URLSearchParams({"$select":"id,internetMessageId,receivedDateTime,from,subject,body,isDraft,hasAttachments,internetMessageHeaders","$filter":`receivedDateTime ge ${start} and receivedDateTime lt ${end}`,"$orderby":"receivedDateTime asc","$top":"25"}).toString();
      let url=s.next_page||root.href;
      for(let page=0;page<20;page++){
        if(new URL(url).origin!==graph)throw new ServiceError("Unexpected Microsoft Graph paging URL.");
        const data=await json(url,{headers:{Authorization:`Bearer ${await auth()}`,Prefer:'outlook.body-content-type="text", IdType="ImmutableId"'}},"Microsoft Graph");
        if(!Array.isArray(data.value))throw new ServiceError("Unexpected Microsoft Graph mailbox response.");
        for(const m of data.value as Msg[]){
          const received=Date.parse(m.receivedDateTime);
          if(!m.id||!Number.isFinite(received)||received<Date.parse(s.activated)||received>=Date.parse(end))continue;
          const input=mapMessage(m,mailbox);if(!input)continue;
          const key=createHash("sha256").update(JSON.stringify([input.requesterEmail,m.internetMessageId||m.id])).digest("hex");
          // File attachments are fetched only when the message becomes a ticket or reply (inline images are skipped)
          const files=async():Promise<MailFile[]>=>{
            if(!m.hasAttachments)return [];
            try{
              const a=await json(new URL(`/v1.0/users/${encodeURIComponent(mailbox)}/messages/${encodeURIComponent(m.id)}/attachments`,graph).href,{headers:{Authorization:`Bearer ${await auth()}`}},"Microsoft Graph");
              return (Array.isArray(a.value)?a.value:[]).filter((x:any)=>x["@odata.type"]==="#microsoft.graph.fileAttachment"&&!x.isInline&&typeof x.contentBytes==="string").slice(0,10).map((x:any)=>({name:String(x.name||"attachment"),bytes:Buffer.from(x.contentBytes,"base64")}));
            }catch(err){console.warn("[email intake] attachments:",(err as Error).message);return [];}
          };
          await create(input,{mailbox:scope,key,...(opts.team?{team:opts.team}:{})},files);
        }
        url=data["@odata.nextLink"];
        if(!url){sqlite.prepare("UPDATE email_sync SET checkpoint=?,last_success=?,next_page=NULL,window_end=NULL WHERE mailbox=?").run(end,clock(),scope);break;}
        if(new URL(url).origin!==graph)throw new ServiceError("Unexpected Microsoft Graph paging URL.");
        sqlite.prepare("UPDATE email_sync SET next_page=?,window_end=? WHERE mailbox=?").run(url,end,scope);
      }
      error="";failures=0;retryAt=0;
    }catch(err){
      error=err instanceof ServiceError?err.message:"Mailbox check failed. Verify network connectivity and server configuration.";
      failures++;retryAt=Date.now()+1000*Math.max(Math.min(900,60*2**Math.min(4,failures-1)),err instanceof ServiceError?err.retry:0);token="";
      // If a paging URL expires, replay the same fixed time window. Receipts deduplicate completed messages.
      if(error.includes("HTTP 410")||error.includes("HTTP 400"))sqlite.prepare("UPDATE email_sync SET next_page=NULL WHERE mailbox=?").run(scope);
      console.warn("[email intake]",error);
    }finally{running=false;}
  }
  return {team:opts.team||"",run,start(){if(ready){init();void run();timer=setInterval(()=>void run(),interval);timer.unref();}},stop(){stopped=true;if(timer)clearInterval(timer);},status(){
    const s=ready?row():undefined;
    return {enabled,ready,mailbox,running,error:enabled&&!ready?"Missing or invalid EMAIL_* configuration. Check the server environment.":error,lastSuccess:s?.last_success||null,activated:s?.activated||null,retryAt:retryAt>Date.now()?new Date(retryAt).toISOString():null,
      imported:ready?(sqlite.prepare("SELECT COUNT(*) n FROM email_receipts WHERE mailbox=?").get(scope) as {n:number}).n:0};
  }};
}
