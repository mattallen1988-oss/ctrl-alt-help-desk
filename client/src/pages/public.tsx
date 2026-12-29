import { Gantt } from "@/components/gantt";
import { useEffect, useState } from "react";
import { Link, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient, rawFetch } from "@/lib/queryClient";
import { fileSize, saveBlob } from "@/components/ticket-extras";
import { useAuth } from "@/lib/auth";
import { Logo } from "@/components/app-shell";
import { StatusPill, fmtDate } from "@/components/common";
import { CheckCircle2, HardDrive, LifeBuoy, Paperclip, Siren, ThumbsDown, ThumbsUp, Wrench } from "lucide-react";
import { cn } from "@/lib/utils";
import { SignIn } from "@/pages/my";
import { Register } from "@/components/register";
import { clientKey, clientParam, rememberClient } from "@/lib/client-link";
import {Contacts,Suggestions,blankContact} from "@/components/workspace-tools";
import { WorkflowPersonFields, blankPerson, personPayload, type PersonDraft, type WorkflowKind } from "@/components/workflows";
import { TemplateFields, type PortalTemplate } from "@/components/template-fields";
import { CatalogList } from "@/components/catalog-list";

type PublicConfig = { appName: string; portalEnabled: boolean; snipeit: boolean;entra:boolean; requireSignIn?: boolean; registration?: boolean; signInHelp?: string; separateClients?: boolean; helpUrl?: string };

export function PublicFrame({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  const { data: cfg } = useQuery<PublicConfig>({ queryKey: ["/api/public/config"] });
  useEffect(() => {
    document.documentElement.classList.toggle("dark", window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  }, []);
  return (
    <div className="min-h-screen bg-muted/40">
      <header className="border-b bg-background">
        <div className={cn("mx-auto flex h-14 items-center justify-between px-4", wide ? "max-w-3xl" : "max-w-xl")}>
          <Logo name={cfg?.appName || "Ctrl-Alt-Help Desk"} />
          <div className="flex items-center gap-4 text-sm">
            <Link href="/service-status" className="text-primary" data-testid="link-portal-status">
              Service status
            </Link>
            <Link href="/my" className="text-primary" data-testid="link-portal-my">
              My tickets
            </Link>
            <Link href="/submit" className="text-primary" data-testid="link-portal-new">
              New request
            </Link>
            {cfg?.helpUrl ? <a href={cfg.helpUrl} target="_blank" rel="noreferrer" className="text-primary" data-testid="link-portal-help">Help</a> : null}
          </div>
        </div>
      </header>
      <main className={cn("mx-auto px-4 py-8", wide ? "max-w-3xl" : "max-w-xl")}>{children}</main>
    </div>
  );
}

export function LoginPage() {
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [needCode, setNeedCode] = useState(false);
  const { data: cfg } = useQuery<PublicConfig>({ queryKey: ["/api/public/config"] });
  return (
    <div className="flex min-h-screen items-center justify-center bg-muted/40 p-4">
      <form
        className="w-full max-w-sm space-y-4 rounded-lg border bg-background p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          setErr("");
          setBusy(true);
          try {
            const r = await login(email, password, needCode ? code : undefined);
            if (r === "mfa") {
              setNeedCode(true);
              setCode("");
            }
          } catch (x) {
            setErr((x as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Logo name={cfg?.appName || "Ctrl-Alt-Help Desk"} />
        <div>
          <h1 className="text-base font-semibold">Agent sign in</h1>
          {cfg?.entra&&<a className="my-3 block rounded border p-2 text-center text-sm text-primary" href="/api/auth/entra/start?mode=agent">Sign in with Microsoft</a>}
          <p className="text-sm text-muted-foreground">Staff who need help can use the request portal instead.</p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required data-testid="input-email" />
        </div>
        <div className="space-y-2">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            data-testid="input-password"
          />
        </div>
        {needCode ? (
          <div className="space-y-2">
            <Label htmlFor="code">6-digit code from your authenticator app</Label>
            <Input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required autoFocus data-testid="input-mfa-code" />
          </div>
        ) : null}
        {err ? (
          <p className="text-sm text-destructive" data-testid="text-login-error">
            {err}
          </p>
        ) : null}
        <Button type="submit" className="w-full" disabled={busy} data-testid="button-login">
          {busy ? "Signing in..." : needCode ? "Verify and sign in" : "Sign in"}
        </Button>
        {cfg?.portalEnabled ? (
          <Link href="/submit" className="block text-center text-sm text-primary" data-testid="link-to-portal">
            Submit a request without signing in
          </Link>
        ) : null}
      </form>
    </div>
  );
}

export function PortalPage() {
  const { toast } = useToast();
  const { data: cfg } = useQuery<PublicConfig>({ queryKey: ["/api/public/config"] });
  const [type, setType] = useState<"incident" | "request">("incident");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [contact,setContact]=useState({...blankContact});
  const profile=useQuery<{name:string;email:string;phone:string;department:string}|null>({queryKey:["/api/auth/entra/profile"],enabled:!!cfg?.entra});
  useEffect(()=>{if(profile.data){const p=profile.data;setName(p.name);setEmail(p.email);setContact(c=>({...c,phone:p.phone,department:p.department}));}},[profile.data]);
  const [description, setDescription] = useState("");
  const [workflow, setWorkflow] = useState("");
  // Templates: the requester picks a request type first, or "Something else" for the open form
  const { data: templates } = useQuery<PortalTemplate[]>({ queryKey: ["/api/portal/templates"] });
  const [picked, setPicked] = useState<"none" | "free" | number>("none");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const tpl = typeof picked === "number" ? templates?.find((t) => t.id === picked) : undefined;
  const [files, setFiles] = useState<File[]>([]);
  const session = useQuery<{ email: string | null; name?: string; phone?: string; department?: string; workShift?: string; clientKey?: string | null; account?: "none" | "pending" | "active" }>({ queryKey: ["/api/my/session"] });
  // With separate clients, the private link says who the request is for
  const route = useParams<{ client?: string }>();
  // A registered person belongs to one client, whichever link they open
  const registered = !!session.data?.account && session.data.account !== "none";
  const link = (registered && session.data?.clientKey) || route.client || clientKey() || session.data?.clientKey || "";
  const client = useQuery<{ name: string }>({ queryKey: [`/api/public/client/${encodeURIComponent(link)}`], enabled: !!cfg?.separateClients && !!link, retry: false });
  useEffect(() => { if (client.data) rememberClient(link); }, [client.data, link]);
  const forClient = cfg?.separateClients ? client.data?.name : undefined;
  useEffect(() => {
    const m = session.data;
    if (m?.email) {
      setEmail((e) => e || m.email!);
      setName((n) => n || m.name || "");
      setContact((c) => ({ ...c, phone: c.phone || m.phone || "", department: c.department || m.department || "", workShift: c.workShift || m.workShift || "" }));
    }
  }, [session.data]);
  const { data: portalFlows } = useQuery<{ id: number; name: string; description: string; kind?: WorkflowKind }[]>({ queryKey: ["/api/portal/workflows"] });
  const flow = type === "request" ? portalFlows?.find((w) => String(w.id) === workflow) : undefined;
  const [person, setPerson] = useState<PersonDraft>(blankPerson);
  const kindFlow = !tpl && flow?.kind ? flow : undefined;
  const subj = kindFlow ? `${kindFlow.name}: ${person.name.trim()}` : subject;
  const [assetId, setAssetId] = useState<number | null>(null);
  const [done, setDone] = useState<{ id: number; accessKey: string } | null>(null);
  const [majorId, setMajorId] = useState<number | null>(null);
  const notices = useQuery<{ open: { id: number; title: string; updates: { body: string }[] }[] }>({ queryKey: ["/api/public/status", clientParam(link)], refetchInterval: 60000 });
  const known = useQuery<{ id: number; message: string; since: string }[]>({ queryKey: ["/api/public/known-issues", clientParam(link)], refetchInterval: 60000 });

  const [lookupEmail, setLookupEmail] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setLookupEmail(/.+@.+\..+/.test(email.trim()) ? email.trim() : ""), 500);
    return () => clearTimeout(t);
  }, [email]);
  const { data: myAssets } = useQuery<{ id: number; assetTag: string; name: string; model: string }[]>({
    queryKey: ["/api/portal/assets", { email: lookupEmail }],
    enabled: Boolean(lookupEmail) && Boolean(cfg?.snipeit),
  });

  const submit = useMutation({
    mutationFn: async () => {
      const a = myAssets?.find((x) => x.id === assetId);
      const made = await api<{ id: number; accessKey: string }>("POST", "/api/portal/tickets", {
        ...contact,
        ...(forClient ? { client: link } : {}),
        name,
        email,
        type: tpl ? tpl.type : type,
        ...(tpl ? { templateId: tpl.id, answers } : { subject: subj }),
        description,
        ...(majorId ? { majorId } : {}),
        ...(!tpl && flow ? { workflowId: flow.id, ...(flow.kind ? { workflowPerson: personPayload(person) } : {}) } : {}),
        ...(a ? { assetId: a.id, assetTag: a.assetTag, assetName: a.name || a.model } : {}),
      });
      // Files go up after the request exists; a failed file does not lose the request
      const failed: string[] = [];
      for (const f of files) {
        try {
          await rawFetch(`/api/portal/tickets/${made.id}/${made.accessKey}/attachments`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(f.name) }, body: f });
        } catch {
          failed.push(f.name);
        }
      }
      if (failed.length) toast({ title: "Request sent, but some files did not upload", description: failed.join(", "), variant: "destructive" });
      return made;
    },
    onSuccess: (d) => {
      setDone(d);
      setFiles([]);
      queryClient.invalidateQueries({ queryKey: ["/api/my/tickets"] });
    },
    onError: (e: Error) => toast({ title: "Could not submit", description: e.message, variant: "destructive" }),
  });

  if (cfg && !cfg.portalEnabled)
    return (
      <PublicFrame>
        <p className="text-sm">The request portal is turned off. Please contact IT directly.</p>
      </PublicFrame>
    );

  if (cfg?.separateClients && !forClient) {
    if (session.isLoading || (link && client.isLoading)) return <PublicFrame><div className="text-sm text-muted-foreground">Loading...</div></PublicFrame>;
    return (
      <PublicFrame>
        <div className="space-y-2 rounded-lg border bg-background p-6 text-sm" data-testid="need-client-link">
          <h1 className="text-lg font-semibold">Open your request link</h1>
          <p>To send a request, use the link you were given. If you cannot find it, ask the person who supports you to send it again.</p>
          <p>{cfg.registration ? "Already registered?" : "Already sent a request?"} <Link href="/my" className="text-primary">{cfg.registration ? "Sign in" : "See my tickets"}</Link></p>
        </div>
      </PublicFrame>
    );
  }

  if (cfg?.requireSignIn && session.isLoading)
    return <PublicFrame><div className="text-sm text-muted-foreground">Loading...</div></PublicFrame>;
  if (cfg?.registration && session.data?.account === "pending")
    return (
      <PublicFrame>
        <div className="space-y-2 rounded-lg border bg-background p-6 text-sm" data-testid="register-pending">
          <h1 className="text-lg font-semibold">Waiting for approval</h1>
          <p>Your email is confirmed. We will email {session.data.email} when you can send requests.</p>
          {cfg.signInHelp ? <p>{cfg.signInHelp}</p> : null}
        </div>
      </PublicFrame>
    );
  if (cfg?.registration && !registered)
    return (
      <PublicFrame>
        <Register client={forClient ? link : undefined} clientName={forClient} email={session.data?.email ?? undefined} help={cfg.signInHelp} />
      </PublicFrame>
    );
  if (cfg?.requireSignIn && !session.data?.email)
    return (
      <PublicFrame>
        <SignIn returnTo="/submit" title="Sign in to send a request" blurb="Sign in once and your name and contact details are filled in for you." />
      </PublicFrame>
    );

  if (done) {
    const status = `#/status/${done.id}/${done.accessKey}`;
    return (
      <PublicFrame>
        <div className="space-y-4 rounded-lg border bg-background p-6 text-center" data-testid="panel-submitted">
          <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
          <h1 className="text-lg font-semibold">Request #{done.id} received</h1>
          <p className="text-sm text-muted-foreground">IT has your request. Bookmark the status page to follow progress and reply.</p>
          <PortalUpload path={`/api/portal/tickets/${done.id}/${done.accessKey}`} label="Add a screenshot or file (optional)" />
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-center">
            <a href={status}>
              <Button className="w-full" data-testid="button-view-status">
                View status
              </Button>
            </a>
            <Link href="/my">
              <Button variant="outline" className="w-full" data-testid="button-see-my">
                See all my tickets
              </Button>
            </Link>
            <Button
              variant="outline"
              onClick={() => {
                setDone(null);
                setPicked("none");
                setAnswers({});
                setMajorId(null);
                setSubject("");
                setDescription("");
                setAssetId(null);
              }}
              data-testid="button-another"
            >
              Submit another
            </Button>
          </div>
        </div>
      </PublicFrame>
    );
  }

  const choices = [
    { v: "incident" as const, icon: Wrench, title: "Something is broken", sub: "Errors, outages, hardware problems" },
    { v: "request" as const, icon: LifeBuoy, title: "I need something", sub: "Access, software, new equipment" },
  ];

  const banners = (
    <>
      {notices.data?.open.length ? (
        <div className="mb-4 space-y-2" data-testid="portal-outages">
          {notices.data.open.map((p) => (
            <div key={p.id} className="rounded-lg border border-amber-400 bg-amber-50 p-4 text-sm text-amber-950">
              <div className="font-semibold">{p.title}</div>
              <p className="mt-1 wrap-anywhere">{p.updates[0]?.body}</p>
              <Link href="/service-status" className="mt-1 inline-block text-xs text-primary">See the latest updates</Link>
            </div>
          ))}
        </div>
      ) : null}
      {known.data?.length ? (
        <div className="mb-4 space-y-2" data-testid="known-issues">
          {known.data.map((k) => (
            <div key={k.id} className={cn("rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-950 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-100", majorId === k.id && "ring-2 ring-red-500")}>
              <div className="flex items-center gap-1.5 font-semibold"><Siren className="size-4" /> Known issue</div>
              <p className="mt-1 wrap-anywhere">{k.message}</p>
              <p className="mt-1 text-xs opacity-80">Reported {fmtDate(k.since)}. IT is working on it.</p>
              {majorId === k.id ? (
                <p className="mt-2 text-xs font-medium">Your request below will be added to this issue. You will get the update when it is fixed.</p>
              ) : (
                <Button size="sm" variant="outline" className="mt-2 bg-background" onClick={() => { setMajorId(k.id); setType("incident"); if (!subject) setSubject(`Affected by: ${k.message.slice(0, 120)}`); }} data-testid={`button-affects-me-${k.id}`}>
                  This affects me too
                </Button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </>
  );

  if (templates?.length && picked === "none")
    return (
      <PublicFrame>
        {banners}
        <div className="space-y-4" data-testid="template-picker">
          <div>
            {forClient ? <p className="text-sm font-medium" data-testid="text-client">{forClient}</p> : null}
            <h1 className="text-lg font-semibold">How can IT help?</h1>
            <p className="text-sm text-muted-foreground">Pick the closest match. We will ask only what we need.</p>
          </div>
          <CatalogList templates={templates} onPick={setPicked} />
          <p className="text-center text-xs text-muted-foreground">
            Already sent one? <Link href="/my" className="text-primary">See my tickets</Link>
          </p>
        </div>
      </PublicFrame>
    );

  return (
    <PublicFrame>
      {banners}
      <form
        className="space-y-5 rounded-lg border bg-background p-5 sm:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          submit.mutate();
        }}
      >
        <div>
          {forClient ? <p className="text-sm font-medium" data-testid="text-client">{forClient}</p> : null}
          <h1 className="text-lg font-semibold">{tpl ? tpl.name : "How can IT help?"}</h1>
          <p className="text-sm text-muted-foreground">A few quick fields. We will reply by email and on your status page.</p>
          {templates?.length ? (
            <button type="button" className="mt-1 text-xs text-primary" onClick={() => { setPicked("none"); setAnswers({}); }} data-testid="button-change-template">
              Choose a different request type
            </button>
          ) : null}
        </div>
        <div className={cn("grid grid-cols-2 gap-2", tpl && "hidden")} role="radiogroup">
          {choices.map((c) => (
            <button
              key={c.v}
              type="button"
              role="radio"
              aria-checked={type === c.v}
              onClick={() => setType(c.v)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-md border p-3 text-left hover-elevate",
                type === c.v && "border-primary ring-1 ring-primary",
              )}
              data-testid={`button-type-${c.v}`}
            >
              <c.icon className={cn("size-5", type === c.v ? "text-primary" : "text-muted-foreground")} />
              <span className="text-sm font-medium">{c.title}</span>
              <span className="text-xs text-muted-foreground">{c.sub}</span>
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="p-name">Your name</Label>
            <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" data-testid="input-portal-name" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="p-email">Work email</Label>
            <Input id="p-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required readOnly={!!cfg?.requireSignIn} className={cfg?.requireSignIn ? "bg-muted/50" : undefined} autoComplete="email" data-testid="input-portal-email" />
            {cfg?.requireSignIn ? <button type="button" className="text-xs text-primary" data-testid="button-portal-signout" onClick={async () => { await api("POST", "/api/my/logout"); setEmail(""); setName(""); setContact({ ...blankContact }); queryClient.setQueryData(["/api/my/session"], { email: null }); }}>Not you? Sign out</button> : null}
          </div>
        </div>
        {myAssets && myAssets.length > 0 ? (
          <div className="space-y-1.5" data-testid="portal-assets">
            <Label>Which device? (optional)</Label>
            <div className="flex flex-wrap gap-2">
              {myAssets.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => setAssetId(assetId === a.id ? null : a.id)}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs hover-elevate",
                    assetId === a.id && "border-primary ring-1 ring-primary",
                  )}
                  data-testid={`button-portal-asset-${a.id}`}
                >
                  <HardDrive className="size-3.5" />
                  <span className="font-mono">{a.assetTag}</span>
                  <span className="text-muted-foreground">{a.model || a.name}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <div className="space-y-1.5">
          {cfg?.entra&&(profile.data?<Button type="button" variant="ghost" size="sm" onClick={async()=>{await api("POST","/api/auth/entra/forget");await profile.refetch();setEmail("");setName("");setContact({...blankContact});}}>Clear Microsoft profile</Button>:<a className="block text-sm text-primary underline" href="/api/auth/entra/start?mode=portal">Fill my details with Microsoft</a>)}
          <Contacts value={contact} change={setContact} hideDepartment={!!forClient}/>
          {!tpl && type === "request" && portalFlows?.length ? (
            <div className="space-y-1.5 pb-2">
              <Label htmlFor="p-flow">Request type</Label>
              <select id="p-flow" className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={workflow} onChange={(e) => setWorkflow(e.target.value)} data-testid="select-portal-workflow">
                <option value="">Something else</option>
                {portalFlows.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              {flow?.description ? <p className="text-xs text-muted-foreground" data-testid="text-portal-workflow-hint">{flow.description}</p> : null}
            </div>
          ) : null}
          {tpl ? <TemplateFields fields={tpl.fields} answers={answers} change={setAnswers} /> : kindFlow ? <WorkflowPersonFields kind={kindFlow.kind!} value={person} onChange={setPerson} idPrefix="pp" /> : <Label htmlFor="p-subject">{type === "incident" ? "What is wrong?" : "What do you need?"}</Label>}
          {tpl || kindFlow ? null : <Input
            id="p-subject"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            required
            placeholder={type === "incident" ? "MDT in Engine 51 will not log in" : flow ? `${flow.name}: employee name and date` : "Access to the shared Fire drive"}
            data-testid="input-portal-subject"
          />}
          {tpl || kindFlow ? null : <Suggestions portal client={link} subject={subject} detail={description}/>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="p-desc">{tpl ? "Anything else we should know? (optional)" : "Details (optional)"}</Label>
          <Textarea id="p-desc" rows={4} value={description} onChange={(e) => setDescription(e.target.value)} data-testid="input-portal-description" />
        </div>
        <div className="space-y-1.5">
          <Label className="flex cursor-pointer items-center gap-1.5 text-sm text-primary">
            <Paperclip className="size-4" /> Attach files (optional)
            <input
              type="file"
              multiple
              className="sr-only"
              data-testid="input-portal-attach"
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.target.value = "";
                const big = picked.filter((f) => f.size > 15 * 1024 * 1024);
                if (big.length) toast({ title: "File too large", description: `${big.map((f) => f.name).join(", ")} is over 15 MB`, variant: "destructive" });
                setFiles((cur) => [...cur, ...picked.filter((f) => f.size <= 15 * 1024 * 1024)].slice(0, 5));
              }}
            />
          </Label>
          {files.length ? (
            <ul className="space-y-1 text-xs" data-testid="list-portal-attach">
              {files.map((f, i) => (
                <li key={f.name + i} className="flex items-center justify-between gap-2 rounded border px-2 py-1">
                  <span className="truncate">{f.name} <span className="text-muted-foreground">({fileSize(f.size)})</span></span>
                  <button type="button" className="text-primary" onClick={() => setFiles(files.filter((_, j) => j !== i))}>Remove</button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Screenshots, PDFs, Office files and text, up to 5 files of 15 MB each.</p>
          )}
        </div>
        <Button type="submit" className="w-full" disabled={submit.isPending} data-testid="button-portal-submit">
          {submit.isPending ? "Sending..." : "Send to IT"}
        </Button>
      </form>
      <p className="mt-4 text-center text-xs text-muted-foreground">
        IT staff? <Link href="/login" className="text-primary">Sign in</Link>
      </p>
    </PublicFrame>
  );
}

type StatusData = {
  appName: string;
  clientKey?: string | null;
  ticket: {
    id: number;
    subject: string;
    description: string;
    status: string;
    type: string;
    createdAt: string;
    resolvedAt: string | null;
    assetTag: string | null;
    assetName: string | null;
    assigneeName: string | null;
    requesterName: string;
    csat: number | null;
    mergedInto: number | null;
    canReopen?: boolean;
  };
  comments: { id: number; authorName: string; body: string; createdAt: string; fromRequester: boolean }[];
  attachments?: { id: number; name: string; size: number; createdAt: string; fromRequester: boolean }[];
};

/** Upload control for the requester's status page. */
function PortalUpload({ path, label }: { path: string; label: string }) {
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string[]>([]);
  return (
    <div className="space-y-1 text-left text-sm">
      <Label className="flex cursor-pointer items-center gap-1.5 text-primary">
        <Paperclip className="size-4" /> {busy ? "Uploading..." : label}
        <input
          type="file"
          multiple
          className="sr-only"
          disabled={busy}
          data-testid="input-portal-file"
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            setBusy(true);
            for (const f of files) {
              try {
                await rawFetch(`${path}/attachments`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(f.name) }, body: f });
                setSent((s) => [...s, f.name]);
              } catch (x) {
                toast({ title: `Could not upload ${f.name}`, description: (x as Error).message, variant: "destructive" });
              }
            }
            setBusy(false);
            queryClient.invalidateQueries({ queryKey: [path] });
          }}
        />
      </Label>
      <p className="text-xs text-muted-foreground">Images, PDFs, Office files and text, up to 15 MB each.</p>
      {sent.length ? <p className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="text-portal-uploaded">Sent: {sent.join(", ")}</p> : null}
    </div>
  );
}

export function StatusPage() {
  const { id, key, act } = useParams<{ id: string; key: string; act?: string }>();
  return <StatusView path={`/api/portal/tickets/${id}/${key}`} act={act} />;
}

/** The requester's view of one ticket. `path` is either the key-based link or the signed-in My tickets path. */
type ProjectView = { name: string; status: string; startDate?: string | null; targetDate: string | null; progress: number; taskCount: number; doneCount: number; updates: { author: string; body: string; created: string }[] };
function ProjectProgress({ path }: { path: string }) {
  const { data } = useQuery<ProjectView | null>({ queryKey: [`${path}/project`], refetchInterval: 60000 });
  if (!data) return null;
  return (
    <div className="rounded-lg border bg-background p-5" data-testid="project-progress">
      <div className="text-xs text-muted-foreground">This request became a project</div>
      <h2 className="text-base font-semibold wrap-anywhere">{data.name}</h2>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={data.progress} aria-valuemin={0} aria-valuemax={100} aria-label="Project progress"><div className="h-full bg-primary" style={{ width: `${data.progress}%` }} /></div>
      {data.startDate && data.targetDate && data.startDate <= data.targetDate ? <div className="mt-3"><Gantt rows={[{ key: "p", label: "Project", start: data.startDate, end: data.targetDate, pct: data.progress, done: data.status === "done" }]} zoom="month" bare empty="" /></div> : null}
      <div className="mt-1 text-xs text-muted-foreground">{data.progress}% done · {data.doneCount} of {data.taskCount} tasks · {data.status.replace(/_/g, " ")}{data.targetDate ? ` · target ${data.targetDate}` : ""}</div>
      {data.updates.length ? <ul className="mt-3 space-y-2 text-sm">{data.updates.map((u, i) => <li key={i} className="rounded border p-2"><div className="text-xs text-muted-foreground">{u.author} · {fmtDate(u.created)}</div><div className="whitespace-pre-line wrap-anywhere">{u.body}</div></li>)}</ul> : null}
    </div>
  );
}

export function StatusView({ path, back, act }: { path: string; back?: { href: string; label: string }; act?: string }) {
  const { toast } = useToast();
  const { data, isLoading, error } = useQuery<StatusData>({ queryKey: [path], refetchInterval: 30000 });
  useEffect(() => rememberClient(data?.clientKey), [data?.clientKey]);
  const [reply, setReply] = useState("");
  const [rating, setRating] = useState<1 | -1 | null>(act === "good" ? 1 : null);
  const [csatComment, setCsatComment] = useState("");
  const [reopening, setReopening] = useState(act === "reopen");
  const [reason, setReason] = useState("");
  const reopen = useMutation({
    mutationFn: () => api("POST", `${path}/reopen`, { reason }),
    onSuccess: () => {
      setReopening(false);
      setReason("");
      queryClient.invalidateQueries({ queryKey: [path] });
      queryClient.invalidateQueries({ queryKey: ["/api/my/tickets"] });
      toast({ title: "Request reopened", description: "IT has been told it is not fixed." });
    },
    onError: (e: Error) => toast({ title: "Could not reopen", description: e.message, variant: "destructive" }),
  });

  const send = useMutation({
    mutationFn: () => api("POST", `${path}/reply`, { body: reply }),
    onSuccess: () => {
      setReply("");
      queryClient.invalidateQueries({ queryKey: [path] });
      toast({ title: "Reply sent to IT" });
    },
    onError: (e: Error) => toast({ title: "Could not send", description: e.message, variant: "destructive" }),
  });
  const rate = useMutation({
    mutationFn: () => api("POST", `${path}/csat`, { rating, comment: csatComment }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [path] });
      toast({ title: "Thanks for the feedback" });
    },
  });

  if (isLoading)
    return (
      <PublicFrame wide>
        <Skeleton className="h-40 w-full" />
      </PublicFrame>
    );
  if (error || !data)
    return (
      <PublicFrame wide>
        <p className="text-sm" data-testid="text-status-error">
          {(error as Error)?.message || "We could not find that request."}
        </p>
      </PublicFrame>
    );

  const t = data.ticket;
  const isDone = t.status === "resolved" || t.status === "closed";
  const steps = ["Received", "In progress", "Resolved"];
  const stepIdx = isDone ? 2 : t.status === "new" ? 0 : 1;

  return (
    <PublicFrame wide>
      <div className="space-y-5">
        {back ? (
          <Link href={back.href} className="inline-block text-sm text-primary" data-testid="link-back-my">
            {back.label}
          </Link>
        ) : null}
        {path.startsWith("/api/portal/tickets/") ? <ProjectProgress path={path} /> : null}
        <div className="rounded-lg border bg-background p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-muted-foreground">Request #{t.id}</div>
              <h1 className="text-lg font-semibold wrap-anywhere" data-testid="text-status-subject">
                {t.subject}
              </h1>
            </div>
            <StatusPill status={t.status} />
          </div>
          <ol className="mt-4 grid grid-cols-3 gap-2" aria-label="Progress">
            {steps.map((s, i) => (
              <li key={s} className="space-y-1">
                <div className={cn("h-1.5 rounded-full", i <= stepIdx ? "bg-primary" : "bg-muted")} />
                <div className={cn("text-xs", i <= stepIdx ? "font-medium" : "text-muted-foreground")}>{s}</div>
              </li>
            ))}
          </ol>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-muted-foreground">Opened</dt>
              <dd>{fmtDate(t.createdAt)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Handled by</dt>
              <dd>{t.assigneeName || "Waiting for a technician"}</dd>
            </div>
            {t.assetTag ? (
              <div>
                <dt className="text-muted-foreground">Device</dt>
                <dd className="font-mono">{t.assetTag}</dd>
              </div>
            ) : null}
          </dl>
          {t.mergedInto ? (
            <p className="mt-4 rounded-md border bg-muted/40 p-3 text-sm" data-testid="text-status-merged">
              Your request was combined with request #{t.mergedInto} because it is about the same issue. You can keep using this page; the status and replies below
              come from the combined request.
            </p>
          ) : null}
          {t.description ? <p className="mt-4 whitespace-pre-wrap border-t pt-4 text-sm wrap-anywhere">{t.description}</p> : null}
        </div>

        {isDone && t.canReopen ? (
          <div className={cn("space-y-3 rounded-lg border bg-background p-5", reopening && "border-primary")} data-testid="panel-reopen">
            <h2 className="text-sm font-semibold">Is it still not fixed?</h2>
            {reopening ? (
              <>
                <Textarea rows={3} placeholder="What is still wrong? (optional)" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="input-reopen-reason" />
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => reopen.mutate()} disabled={reopen.isPending} data-testid="button-reopen-confirm">
                    {reopen.isPending ? "Reopening..." : "Reopen this request"}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setReopening(false)}>Cancel</Button>
                </div>
              </>
            ) : (
              <Button size="sm" variant="outline" onClick={() => setReopening(true)} data-testid="button-reopen">
                Reopen this request
              </Button>
            )}
          </div>
        ) : null}

        {isDone && !t.mergedInto && t.csat === null ? (
          <div className="space-y-3 rounded-lg border bg-background p-5" data-testid="panel-csat">
            <h2 className="text-sm font-semibold">How did IT do on this one?</h2>
            <div className="flex gap-2">
              <Button variant={rating === 1 ? "default" : "outline"} onClick={() => setRating(1)} data-testid="button-csat-good">
                <ThumbsUp /> Good
              </Button>
              <Button variant={rating === -1 ? "default" : "outline"} onClick={() => setRating(-1)} data-testid="button-csat-bad">
                <ThumbsDown /> Not good
              </Button>
            </div>
            {rating !== null ? (
              <>
                <Textarea rows={2} placeholder="Anything to add? (optional)" value={csatComment} onChange={(e) => setCsatComment(e.target.value)} data-testid="input-csat-comment" />
                <Button size="sm" onClick={() => rate.mutate()} disabled={rate.isPending} data-testid="button-csat-submit">
                  Send feedback
                </Button>
              </>
            ) : null}
          </div>
        ) : isDone && t.csat !== null ? (
          <p className="text-sm text-muted-foreground" data-testid="text-csat-thanks">
            Thanks, your feedback was recorded.
          </p>
        ) : null}

        {data.attachments?.length || !isDone ? (
          <div className="space-y-3 rounded-lg border bg-background p-5" data-testid="panel-status-files">
            <h2 className="text-sm font-semibold">Files</h2>
            {data.attachments?.length ? (
              <ul className="divide-y text-sm">
                {data.attachments.map((a) => (
                  <li key={a.id} className="flex items-center gap-2 py-2">
                    <button type="button" className="min-w-0 flex-1 text-left text-primary hover:underline wrap-anywhere" onClick={() => rawFetch(`${path}/attachments/${a.id}`).then((r) => saveBlob(r, a.name))}>
                      {a.name}
                    </button>
                    <span className="shrink-0 text-xs text-muted-foreground">{fileSize(a.size)} · {a.fromRequester ? "From you" : "From IT"}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {!isDone ? <PortalUpload path={path} label="Attach a file" /> : null}
          </div>
        ) : null}

        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Conversation</h2>
          {data.comments.length === 0 ? <p className="text-sm text-muted-foreground">No replies yet. IT will respond here.</p> : null}
          {data.comments.map((c) => (
            <div key={c.id} className={cn("rounded-lg border bg-background p-4", c.fromRequester && "ml-6 border-primary/30")} data-testid={`status-comment-${c.id}`}>
              <div className="mb-1 flex items-center gap-2 text-xs">
                <span className="font-medium">{c.fromRequester ? "You" : c.authorName}</span>
                <span className="text-muted-foreground">{fmtDate(c.createdAt)}</span>
              </div>
              <p className="whitespace-pre-wrap text-sm wrap-anywhere">{c.body}</p>
            </div>
          ))}
          <div className="space-y-2 rounded-lg border bg-background p-4">
            <Label htmlFor="s-reply">{isDone ? "Still having trouble? Reply to reopen" : "Add a reply"}</Label>
            <Textarea id="s-reply" rows={3} value={reply} onChange={(e) => setReply(e.target.value)} data-testid="input-status-reply" />
            <Button size="sm" disabled={!reply.trim() || send.isPending} onClick={() => send.mutate()} data-testid="button-status-reply">
              Send reply
            </Button>
          </div>
        </div>
      </div>
    </PublicFrame>
  );
}

type ApprovalView = { quote?: { vendor: string; ref: string; compared: number; lowest: boolean } | null; appName: string; kind: "purchase" | "permission"; item: string; cents: number; level: string | null; forUser: string | null; removeOn: string | null; status: string; decided: string | null; reason: string; approverName: string | null; requestedBy: string; ticket: { id: number; subject: string; requesterName: string } | null; expired: boolean };

/** Approval page for supervisors and others without a help desk login. */
export function ApprovePage() {
  const { id, token } = useParams<{ id: string; token: string }>();
  const path = `/api/public/approvals/${id}/${token}`;
  const { data, isLoading, error } = useQuery<ApprovalView>({ queryKey: [path] });
  const [choice, setChoice] = useState<"Approved" | "Declined" | "">("");
  const [reason, setReason] = useState("");
  const decide = useMutation({
    mutationFn: () => api<{ status: string }>("POST", path, { status: choice, reason }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [path] }),
  });
  const money = (c: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(c / 100);
  if (isLoading) return <PublicFrame><Skeleton className="h-40 w-full" /></PublicFrame>;
  if (error || !data) return <PublicFrame><p className="rounded-lg border bg-background p-5 text-sm" data-testid="text-approve-error">{(error as Error)?.message.replace(/^\d+:\s*/, "") || "This approval link is not valid."}</p></PublicFrame>;
  const decided = data.status !== "Pending";
  return (
    <PublicFrame>
      <div className="space-y-4 rounded-lg border bg-background p-5 sm:p-6" data-testid="panel-approve">
        <div>
          <h1 className="text-lg font-semibold">{data.kind === "permission" ? "Approve access" : "Approve a purchase"}</h1>
          <p className="text-sm text-muted-foreground">{data.requestedBy} in IT is asking {data.approverName ? data.approverName : "you"} to review this request.</p>
        </div>
        <dl className="grid gap-3 rounded-md bg-muted/50 p-4 text-sm sm:grid-cols-2">
          {data.kind === "permission" ? (
            <>
              <div><dt className="text-xs text-muted-foreground">System</dt><dd className="font-medium wrap-anywhere">{data.item}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Access level</dt><dd className="font-medium">{data.level}</dd></div>
              <div><dt className="text-xs text-muted-foreground">For</dt><dd className="font-medium wrap-anywhere">{data.forUser}</dd></div>
              <div><dt className="text-xs text-muted-foreground">How long</dt><dd className="font-medium">{data.removeOn ? `Until ${data.removeOn}` : "Ongoing"}</dd></div>
            </>
          ) : (
            <>
              <div><dt className="text-xs text-muted-foreground">Purchase</dt><dd className="font-medium wrap-anywhere">{data.item}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Estimated total</dt><dd className="font-medium">{money(data.cents)}</dd></div>
              {data.quote && <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Vendor quote</dt><dd className="font-medium wrap-anywhere">{data.quote.vendor}{data.quote.ref ? `, quote ${data.quote.ref}` : ""}{data.quote.lowest ? ` (lowest of ${data.quote.compared} quotes)` : data.quote.compared > 1 ? ` (compared with ${data.quote.compared - 1} other ${data.quote.compared === 2 ? "quote" : "quotes"})` : ""}</dd></div>}
            </>
          )}
          {data.ticket ? <div className="sm:col-span-2"><dt className="text-xs text-muted-foreground">Ticket #{data.ticket.id}</dt><dd className="wrap-anywhere">{data.ticket.subject}{data.ticket.requesterName ? ` (from ${data.ticket.requesterName})` : ""}</dd></div> : null}
        </dl>
        {decided ? (
          <p className="rounded-md border p-3 text-sm" data-testid="text-approve-done">
            <CheckCircle2 className="mr-1 inline size-4 text-emerald-600" />
            This request was {data.status.toLowerCase()}{data.decided ? ` on ${fmtDate(data.decided)}` : ""}.{data.reason ? ` Note: ${data.reason}` : ""} You can close this page.
          </p>
        ) : data.expired ? (
          <p className="rounded-md border p-3 text-sm" data-testid="text-approve-expired">This link has expired. Ask IT to send a new one.</p>
        ) : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); decide.mutate(); }}>
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={choice === "Approved" ? "default" : "outline"} onClick={() => setChoice("Approved")} data-testid="button-choose-approve"><ThumbsUp /> Approve</Button>
              <Button type="button" variant={choice === "Declined" ? "default" : "outline"} onClick={() => setChoice("Declined")} data-testid="button-choose-decline"><ThumbsDown /> Decline</Button>
            </div>
            {choice ? (
              <div className="space-y-1.5">
                <Label htmlFor="a-reason">{choice === "Declined" ? "Reason (required)" : "Note for IT (optional)"}</Label>
                <Textarea id="a-reason" rows={3} maxLength={500} required={choice === "Declined"} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="input-approve-reason" />
              </div>
            ) : null}
            {decide.error ? <p role="alert" className="text-sm text-destructive">{decide.error.message.replace(/^\d+:\s*/, "")}</p> : null}
            <Button type="submit" className="w-full" disabled={!choice || decide.isPending} data-testid="button-approve-submit">{decide.isPending ? "Sending..." : choice ? `Send: ${choice === "Approved" ? "approve" : "decline"}` : "Choose approve or decline"}</Button>
            <p className="text-xs text-muted-foreground">This link works once. Your decision is recorded on the ticket with your email address.</p>
          </form>
        )}
      </div>
    </PublicFrame>
  );
}

export function DiagnosticsPage() {
  const { id, token } = useParams<{ id: string; token: string }>();
  const q = useQuery<{ ticketId: number; appName: string }>({ queryKey: [`/api/diag/${id}/${token}/info`], retry: false });
  const dl = (os: string) => `/api/diag/${id}/${token}/script/${os}`;
  return (
    <PublicFrame>
      <div className="space-y-4 rounded-lg border bg-background p-5 sm:p-6" data-testid="diag-page">
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading...</p> : q.error ? (
          <>
            <h1 className="text-lg font-semibold">This link cannot be used</h1>
            <p className="text-sm text-muted-foreground">It has expired or was already used. Ask IT for a new one.</p>
          </>
        ) : (
          <>
            <div>
              <h1 className="text-lg font-semibold">Quick computer check for request #{id}</h1>
              <p className="text-sm text-muted-foreground">IT asked for this to help fix your problem. It takes under a minute.</p>
            </div>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li>It only reads information. It changes nothing on your computer.</li>
              <li>It looks at the computer name, system version, restart time, free disk space, network settings, connection tests, and the busiest programs.</li>
              <li>It does not read your files, passwords, browsing history, or the text of error messages.</li>
              <li>You see everything it found first, and nothing is sent unless you type Y.</li>
            </ul>
            <div className="space-y-2">
              <p className="text-sm font-medium">Windows</p>
              <a href={dl("windows")}><Button className="w-full" data-testid="button-diag-windows">Download for Windows</Button></a>
              <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
                <li>Open the Start menu, type PowerShell, and open it.</li>
                <li>Type: powershell -ExecutionPolicy Bypass -File "$HOME\Downloads\helpdesk-diagnostics.ps1"</li>
                <li>Read the results, then type Y to send them.</li>
              </ol>
            </div>
            <div className="space-y-2">
              <p className="text-sm font-medium">Mac or Linux</p>
              <a href={dl("unix")}><Button variant="outline" className="w-full" data-testid="button-diag-unix">Download for Mac or Linux</Button></a>
              <p className="text-xs text-muted-foreground">Open Terminal and type: sh ~/Downloads/helpdesk-diagnostics.sh</p>
            </div>
            <p className="text-xs text-muted-foreground">You can open the downloaded file in a text editor first. It is short and plain text. The link works once.</p>
          </>
        )}
      </div>
    </PublicFrame>
  );
}

type PublicStatus = {
  enabled: boolean; level: "ok" | "degraded" | "outage";
  open: { id: number; title: string; impact: string; state: string; startedAt: string; updates: { id: number; state: string; body: string; createdAt: string }[] }[];
  resolved: { id: number; title: string; startedAt: string; resolvedAt: string | null; updates: { id: number; state: string; body: string; createdAt: string }[] }[];
  known: { message: string; since: string }[];
  maintenance: { title: string; message: string; startsAt: string; endsAt: string; active: boolean }[];
};
const STATE_WORD: Record<string, string> = { investigating: "Investigating", identified: "Cause found", monitoring: "Monitoring", resolved: "Resolved" };
const stamp = (s: string) => new Date(s).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Service status for requesters: current notices, known issues, planned maintenance. */
export function ServiceStatusPage() {
  const q = useQuery<PublicStatus>({ queryKey: ["/api/public/status", clientParam()], refetchInterval: 60000 });
  const s = q.data;
  const banner = !s ? "" : !s.enabled ? "The status page is not available." : s.level === "ok" ? "No known problems. Everything is working." : s.level === "outage" ? "There is an outage." : "Some services have problems.";
  return (
    <PublicFrame wide>
      <div className="space-y-4" data-testid="service-status">
        <h1 className="text-xl font-semibold">Service status</h1>
        {!s ? <Skeleton className="h-16" /> : (
          <>
            <div role="status" className={cn("rounded-lg border p-4 text-sm font-medium", s.level === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-950" : s.level === "outage" ? "border-red-300 bg-red-50 text-red-950" : "border-amber-400 bg-amber-50 text-amber-950")} data-testid="status-banner">{banner}</div>
            {s.open.map((p) => (
              <div key={p.id} className="space-y-2 rounded-lg border bg-background p-4 text-sm" data-testid={`status-open-${p.id}`}>
                <div className="font-semibold">{p.title} <span className="ml-1 text-xs font-normal text-muted-foreground">{p.impact === "outage" ? "Outage" : "Degraded"} · since {stamp(p.startedAt)}</span></div>
                <ul className="space-y-1.5 border-l pl-3">{p.updates.map((u) => <li key={u.id}><span className="font-medium">{STATE_WORD[u.state]}</span> <span className="text-xs text-muted-foreground">{stamp(u.createdAt)}</span><div className="whitespace-pre-wrap wrap-anywhere">{u.body}</div></li>)}</ul>
              </div>
            ))}
            {s.known.map((k, i) => (
              <div key={i} className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-950"><div className="flex items-center gap-1.5 font-semibold"><Siren className="size-4" /> Known issue</div><p className="mt-1 wrap-anywhere">{k.message}</p><p className="mt-1 text-xs opacity-80">Reported {stamp(k.since)}. IT is working on it.</p></div>
            ))}
            {s.maintenance.map((m, i) => (
              <div key={i} className="rounded-lg border border-amber-500 bg-amber-50 p-4 text-sm text-amber-950"><div className="flex items-center gap-1.5 font-semibold"><Wrench className="size-4" /> {m.active ? "Maintenance in progress" : "Planned maintenance"}: {m.title}</div><p className="mt-1 text-xs">{m.active ? `Until ${stamp(m.endsAt)}` : `${stamp(m.startsAt)} to ${stamp(m.endsAt)}`}</p>{m.message ? <p className="mt-1 wrap-anywhere">{m.message}</p> : null}</div>
            ))}
            {s.resolved.length ? (
              <div className="space-y-2">
                <h2 className="text-sm font-semibold">Resolved in the last 7 days</h2>
                {s.resolved.map((p) => <div key={p.id} className="rounded-lg border bg-background p-3 text-sm"><span className="font-medium">{p.title}</span> <span className="text-xs text-muted-foreground">resolved {p.resolvedAt ? stamp(p.resolvedAt) : ""}</span><div className="mt-1 whitespace-pre-wrap text-muted-foreground wrap-anywhere">{p.updates[0]?.body}</div></div>)}
              </div>
            ) : null}
            <p className="text-center text-xs text-muted-foreground">Still having trouble? <Link href="/submit" className="text-primary">Send a request</Link></p>
          </>
        )}
      </div>
    </PublicFrame>
  );
}
