import { Mail } from "lucide-react";
import { useQuery,useMutation } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { api,queryClient } from "@/lib/queryClient";
type Info={enabled:boolean;ready:boolean;mailbox:string;running:boolean;error:string;lastSuccess:string|null;activated:string|null;retryAt:string|null;imported:number;extra?:{mailbox:string;team?:string;enabled:boolean;ready:boolean;running:boolean;error:string;lastSuccess:string|null;imported:number}[]};
const path="/api/settings/email-intake";
export function EmailIntakePanel(){
  const q=useQuery<Info>({queryKey:[path],refetchInterval:15000});
  const check=useMutation({mutationFn:()=>api<Info>("POST",path+"/check"),onSuccess:data=>queryClient.setQueryData([path],data)});
  const s=q.data;
  if(!s)return <p className="py-5 text-sm">{q.error?q.error.message:"Loading mailbox status…"}</p>;
  return <section className="max-w-2xl space-y-5 py-5"><header className="flex gap-3"><Mail className="mt-0.5 size-5 text-primary"/><div><h2 className="font-semibold">Email-to-ticket intake</h2><p className="text-sm text-muted-foreground">New messages in the help desk inbox open tickets automatically.</p></div></header>
    <div className="rounded-md border p-4 text-sm"><div className="flex items-center justify-between gap-3"><strong>Microsoft 365 inbox</strong><span className="rounded border px-2 py-0.5 text-xs">{!s.enabled?"Off":s.error?"Needs attention":s.running?"Checking":s.lastSuccess?"Connected":"Waiting for first check"}</span></div>
      <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2"><dt>Mailbox</dt><dd className="break-all">{s.mailbox||"Not configured"}</dd><dt>Last successful check</dt><dd>{s.lastSuccess?new Date(s.lastSuccess).toLocaleString():"Not yet checked"}</dd><dt>Tickets imported</dt><dd>{s.imported}</dd></dl>
      {!!s.error&&<p className="mt-3 text-destructive" role="alert">{s.error}</p>}{s.retryAt&&<p className="mt-2">Next retry after {new Date(s.retryAt).toLocaleTimeString()}.</p>}
      <Button className="mt-4" size="sm" variant="outline" disabled={!s.ready||s.running||!!s.retryAt||check.isPending} onClick={()=>check.mutate()}>{check.isPending||s.running?"Checking…":"Check inbox now"}</Button>{check.error&&<p role="alert">{check.error.message}</p>}</div>
    {!!s.extra?.length&&<div className="rounded-md border p-4 text-sm"><h3 className="font-semibold">Extra mailboxes</h3><p className="mb-2 text-muted-foreground">Mail sent to these opens tickets for the team shown. They use the same app credentials.</p>{s.extra.map(m=><div key={m.mailbox} className="flex flex-wrap justify-between gap-2 border-t py-2"><span className="break-all">{m.mailbox}{m.team?` → ${m.team}`:""}</span><span>{m.error?<span className="text-destructive">{m.error}</span>:m.lastSuccess?`Checked ${new Date(m.lastSuccess).toLocaleTimeString()}`:"Waiting for first check"} · {m.imported} imported</span></div>)}</div>}
    <div className="space-y-2 text-sm"><h3 className="font-semibold">Connect a mailbox on your Linux server</h3><ol className="ml-5 list-decimal space-y-1.5"><li>Choose a dedicated help desk mailbox and grant the app read access only to that mailbox.</li><li>Set the five <code>EMAIL_*</code> variables from <code>.env.example</code> in the server environment. Keep the client secret on the server.</li><li>Restart the service and send a new test email. Each new message opens a separate ticket. Attachments stay in Outlook.</li></ol><p className="text-muted-foreground">Checks run every minute. Older messages are not imported on first activation. See “Email-to-ticket intake” in the deployment README for exact steps.</p></div>
  </section>;
}
