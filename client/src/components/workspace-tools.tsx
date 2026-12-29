import { DeviceActions } from "@/components/intune-actions";
import {VersionHistory,kbText} from "@/components/version-history";
import {SharePointImport} from "@/components/sharepoint-import";
import {useEffect,useState} from "react";
import {useQuery,useMutation} from "@tanstack/react-query";
import {api,queryClient} from "@/lib/queryClient";
import {useAuth} from "@/lib/auth";
import {Input} from "@/components/ui/input";
import {Textarea} from "@/components/ui/textarea";
import {Button} from "@/components/ui/button";
import {PageHeader} from "@/components/common";
import {ClientPicker} from "@/components/client-links";
import {useClients,clientParam} from "@/lib/client-link";

export const blankContact={phone:"",department:"",workShift:""};
const selectCls="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
export function Contacts({value,change,hideDepartment}:{value:typeof blankContact;change:(x:typeof blankContact)=>void;hideDepartment?:boolean}){
  const cfg=useQuery<{departments?:string[]}>({queryKey:["/api/public/config"]});
  const list=cfg.data?.departments??[];
  // Values from Entra or Snipe-IT may differ in case or not be on the list; normalize or clear them
  useEffect(()=>{
    if(!list.length||!value.department||list.includes(value.department))return;
    const hit=list.find(d=>d.toLowerCase()===value.department.trim().toLowerCase());
    change({...value,department:hit??""});
  },[list.join("|"),value.department]);
  const star=<span className="text-destructive" aria-hidden="true">*</span>;
  const text=(key:"phone"|"workShift",label:string,max:number)=><label key={key}>{label} {star}<Input required value={value[key]} maxLength={max} minLength={key==="phone"?7:1} type={key==="phone"?"tel":"text"} placeholder={key==="workShift"?"e.g. Day, Night, A Shift":undefined} onChange={e=>change({...value,[key]:e.target.value})} data-testid={`input-${key}`}/></label>;
  return <fieldset className="rounded-md border p-3 text-sm"><legend className="px-1 font-medium">Contact and scheduling</legend><div className="grid gap-3 sm:grid-cols-2">
    {text("phone","Phone number",60)}
    {hideDepartment?null:<label>Department {star}<select required className={selectCls} value={value.department} onChange={e=>change({...value,department:e.target.value})} data-testid="input-department">
      <option value="" disabled>Choose a department</option>
      {list.map(d=><option key={d} value={d}>{d}</option>)}
    </select></label>}
    {text("workShift","Work shift",80)}</div></fieldset>;
}
export function RequesterDetails({ticket,save,saving}:{ticket:typeof blankContact;save:(x:typeof blankContact,done:()=>void)=>void;saving:boolean}){
  const [edit,setEdit]=useState<typeof blankContact|null>(null);
  const missing=!ticket.phone||!ticket.department||!ticket.workShift;
  if(edit)return <form className="space-y-2 text-sm" onSubmit={e=>{e.preventDefault();save(edit,()=>setEdit(null));}} data-testid="form-requester-details">
    <Contacts value={edit} change={setEdit}/>
    <div className="flex gap-2"><Button size="sm" type="submit" disabled={saving} data-testid="button-save-contact">Save</Button><Button size="sm" type="button" variant="ghost" onClick={()=>setEdit(null)}>Cancel</Button></div></form>;
  return <section className="space-y-1 text-sm" data-testid="section-requester-details">
    <div className="flex items-center justify-between"><h3 className="font-semibold">Contact and scheduling</h3><Button size="sm" variant="ghost" className="h-7" onClick={()=>setEdit({phone:ticket.phone||"",department:ticket.department||"",workShift:ticket.workShift||""})} data-testid="button-edit-contact">Edit</Button></div>
    <p>Phone: {ticket.phone||<span className="text-muted-foreground">Missing</span>}</p>
    <p>Department: {ticket.department||<span className="text-muted-foreground">Missing</span>}</p>
    <p>Work shift: {ticket.workShift||<span className="text-muted-foreground">Missing</span>}</p>
    {missing&&<p className="text-xs text-amber-700 dark:text-amber-400" data-testid="text-contact-missing">Contact details are required. Add them from the requester.</p>}
  </section>;
}
type Article={id:number;title:string;body:string;keywords:string;audience:string;client?:string};
const empty={id:0,title:"",body:"",keywords:"",audience:"draft"};
export function Suggestions({subject,detail="",portal=false,client}:{subject:string;detail?:string;portal?:boolean;client?:string}){
  const text=(subject.trim()+" "+detail.trim().slice(0,200)).trim();
  const [q,set]=useState("");useEffect(()=>{const t=setTimeout(()=>set(text),400);return ()=>clearTimeout(t);},[text]);
  const [voted,setVoted]=useState<Record<number,boolean>>({});
  const vote=useMutation({mutationFn:(v:{id:number;helpful:boolean})=>api("POST",portal?`/api/portal/kb/${v.id}/vote`:`/api/kb/${v.id}/vote`,{helpful:v.helpful}),onSuccess:(_r,v)=>setVoted(x=>({...x,[v.id]:v.helpful}))});
  const result=useQuery<Article[]>({queryKey:[portal?"/api/portal/kb/suggest":"/api/kb/suggest",{q,...(portal?clientParam(client):{})}],enabled:q.length>=3&&subject.trim().length>=3});
  if(subject.trim().length<3||q!==text||!result.data?.length)return null;
  return <section className="rounded-md border bg-muted/30 p-3 text-sm" data-testid="kb-suggestions"><h3 className="font-semibold">These articles may help</h3><p className="text-xs text-muted-foreground">Open one to read it. It may save you a ticket.</p>{result.data.map(a=><details key={a.id} className="mt-2"><summary className="cursor-pointer text-primary">{a.title}</summary><p className="mt-2 whitespace-pre-line">{a.body}</p><div className="mt-2 flex items-center gap-2 text-xs">{voted[a.id]===undefined?<><span className="text-muted-foreground">Did this help?</span><Button type="button" size="sm" variant="outline" className="h-6 px-2" onClick={()=>vote.mutate({id:a.id,helpful:true})}>Yes</Button><Button type="button" size="sm" variant="outline" className="h-6 px-2" onClick={()=>vote.mutate({id:a.id,helpful:false})}>No</Button></>:<span className="text-muted-foreground">Thanks for the feedback.</span>}</div></details>)}</section>;
}
export function KnowledgePage(){
  const {user}=useAuth();const clients=useClients();const q=useQuery<Article[]>({queryKey:["/api/kb"]});
  const [filter,setFilter]=useState(""),[draft,setDraft]=useState<Article|null>(null);const [hist,setHist]=useState<number|null>(null),[spOpen,setSpOpen]=useState(false);const sp=useQuery<{articleId:number;name:string;webUrl:string}[]>({queryKey:["/api/sharepoint/sources"]});const resync=useMutation({mutationFn:(id:number)=>api("POST",`/api/sharepoint/resync/${id}`),onSuccess:()=>{for(const k of ["/api/kb","/api/sharepoint/sources"])queryClient.invalidateQueries({queryKey:[k]});}});
  const save=useMutation({mutationFn:(a:Article)=>api(a.id?"PUT":"POST",a.id?`/api/kb/${a.id}`:"/api/kb",a),onSuccess:()=>{setDraft(null);for(const k of ["/api/kb","/api/kb/suggest","/api/portal/kb/suggest"])queryClient.invalidateQueries({queryKey:[k]});}});
  const stats=useQuery<{id:number;shown:number;helpful:number;notHelpful:number;reviewed:string;stale:boolean;needsWork:boolean;sourceTicket:number|null}[]>({queryKey:["/api/kb/stats"]});
  const st=(id:number)=>stats.data?.find(x=>x.id===id);
  const reviewed=useMutation({mutationFn:(id:number)=>api("POST",`/api/kb/${id}/reviewed`),onSuccess:()=>queryClient.invalidateQueries({queryKey:["/api/kb/stats"]})});
  const rows=(q.data||[]).filter(a=>(a.title+" "+a.keywords+" "+a.body).toLowerCase().includes(filter.toLowerCase()));
  return <><PageHeader title="Knowledge base" description="Find support articles or suggest them from a ticket subject." actions={user?.role==="admin"&&<div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>setSpOpen(true)} data-testid="button-sp-open">Import from SharePoint</Button><Button size="sm" onClick={()=>setDraft({...empty})}>New article</Button></div>}/>
    <div className="grid max-w-3xl gap-4 p-4 md:p-6"><Input aria-label="Search articles" placeholder="Search articles" value={filter} onChange={e=>setFilter(e.target.value)}/>
    {draft&&<form className="grid gap-3 rounded-md border p-4 text-sm" onSubmit={e=>{e.preventDefault();save.mutate(draft);}}><h2 className="font-semibold">{draft.id?"Edit article":"New article"}</h2>{(["title","keywords","body"] as const).map(k=><label className="capitalize" key={k}>{k}{k==="body"?<Textarea required value={draft[k]} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>:<Input required={k==="title"} value={draft[k]} onChange={e=>setDraft({...draft,[k]:e.target.value})}/>}</label>)}
    <label>Visibility<select className="ml-2 rounded border bg-background p-1" value={draft.audience} onChange={e=>setDraft({...draft,audience:e.target.value})}><option value="draft">Draft</option><option value="staff">Agents only</option><option value="public">Public portal and agents</option></select></label>
    <ClientPicker clients={clients} value={draft.client??""} onChange={v=>setDraft({...draft,client:v})} testid="select-kb-client"/>
    {save.error&&<p role="alert">{save.error.message}</p>}<div className="flex gap-2"><Button size="sm" disabled={save.isPending}>Save article</Button><Button type="button" variant="outline" size="sm" onClick={()=>setDraft(null)}>Cancel</Button></div></form>}
    {q.error?<p role="alert">{q.error.message}</p>:q.isLoading?"Loading articles…":!rows.length?"No matching articles.":rows.map(a=><div key={a.id} className="rounded-md border p-4"><details><summary className="cursor-pointer font-medium">{a.title}</summary><p className="my-2 whitespace-pre-line text-sm">{a.body}</p></details><div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">{(()=>{const x=st(a.id);return x&&<><span>Shown {x.shown}x</span><span>{x.helpful} helpful, {x.notHelpful} not helpful</span>{x.sourceTicket&&<a className="underline" href={`#/tickets/${x.sourceTicket}`}>From ticket #{x.sourceTicket}</a>}{x.needsWork&&<span className="rounded border border-red-500 px-1.5 text-red-700 dark:text-red-300">Needs work</span>}{x.stale&&<span className="rounded border border-amber-500 px-1.5 text-amber-700 dark:text-amber-300">Not reviewed in 180 days</span>}{user?.role==="admin"&&<button className="underline" onClick={()=>reviewed.mutate(a.id)}>Mark reviewed</button>}</>})()}{({public:"Public portal",staff:"Agents only",draft:"Draft"} as Record<string,string>)[a.audience]}{(()=>{const o=sp.data?.find(x=>x.articleId===a.id);return o&&<span>From SharePoint: <a className="underline" href={o.webUrl} target="_blank" rel="noreferrer noopener">{o.name}</a>{user?.role==="admin"&&<> <button className="underline" disabled={resync.isPending} onClick={()=>resync.mutate(a.id)} data-testid={`button-resync-${a.id}`}>Re-import</button></>}</span>})()}<span className="ml-auto flex gap-3">{user?.role==="admin"&&<button onClick={()=>setHist(hist===a.id?null:a.id)} data-testid={`button-kb-history-${a.id}`}>History</button>}{user?.role==="admin"&&<button onClick={()=>setDraft(a)}>Edit article</button>}</span></div>{hist===a.id&&<div className="mt-3"><VersionHistory base={`/api/kb/${a.id}`} current={kbText(a)} toText={d=>kbText(d.snapshot)} canRestore onRestored={()=>{for(const k of ["/api/kb","/api/kb/suggest","/api/portal/kb/suggest"])queryClient.invalidateQueries({queryKey:[k]});}}/></div>}</div>)}</div><SharePointImport open={spOpen} onClose={()=>setSpOpen(false)}/></>;
}
type Integrations={entra:boolean;intune:boolean;support:boolean};
export function IntegrationInfo(){
  const q=useQuery<Integrations>({queryKey:["/api/integrations/status"]});return <section className="max-w-xl space-y-3 py-1 text-sm"><h2 className="font-semibold">Status</h2>{q.error?<p>{q.error.message}</p>:q.data&&([["entra","Microsoft Entra SSO","Agent sign-in and requester profile autofill."],["intune","Microsoft Intune","Look up managed devices for the requester on a ticket."],["support","Remote support console","A separate, authenticated console. No unattended terminal in the help desk."]] as const).map(([k,n,d])=><div className="rounded border p-3" key={k}><strong>{n}</strong> · {q.data[k]?"Configured":"Not configured"}<p>{d}</p></div>)}</section>;
}
type Device={id:string;name:string;os:string;serial:string;compliance:string;lastSync:string};
export function DeviceSupport({id}:{id:number}){
  const [open,set]=useState(false),[url,setUrl]=useState("");const cfg=useQuery<Integrations>({queryKey:["/api/integrations/status"]});
  const devices=useQuery<{devices:Device[]}>({queryKey:[`/api/tickets/${id}/intune`],enabled:open&&!!cfg.data?.intune});
  const hand=useMutation({mutationFn:()=>api<{url:string}>("POST",`/api/tickets/${id}/support-handoff`),onSuccess:r=>{setUrl(r.url);queryClient.invalidateQueries({queryKey:["/api/tickets",id]});}});
  return <section className="space-y-2 rounded-md border p-3 text-sm"><h3 className="font-semibold">Endpoint support</h3><Button variant="outline" size="sm" onClick={()=>set(!open)}>{open?"Hide Intune devices":"View Intune devices"}</Button>{open&&(!cfg.data?.intune?<p>Intune is not configured.</p>:devices.isLoading?<p>Looking up managed devices…</p>:devices.error?<p role="alert">{devices.error.message}</p>:!devices.data?.devices.length?<p>No managed device found for this requester’s email.</p>:devices.data.devices.map(d=><div className="border-t pt-2" key={d.id}><strong>{d.name}</strong><p>{d.os} · {d.compliance}</p><p>Serial: {d.serial||"Not reported"}</p><p>Last sync: {d.lastSync?new Date(d.lastSync).toLocaleString():"Not reported"}</p><DeviceActions ticketId={id} deviceId={d.id} deviceName={d.name}/></div>))}
  {cfg.data?.support&&(url?<a className="block text-primary underline" href={url} target="_blank" rel="noreferrer">Continue to support console</a>:<Button size="sm" variant="outline" disabled={hand.isPending} onClick={()=>hand.mutate()}>Prepare support handoff</Button>)}{hand.error&&<p>{hand.error.message}</p>}</section>;
}
