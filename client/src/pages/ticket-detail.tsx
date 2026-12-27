import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { CannedResponse, Comment, PublicUser, SnipeAsset, TicketWithAssignee } from "@shared/schema";
import { PRIORITIES, STATUSES } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { AiHelpers } from "@/components/ai-helpers";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { Procurement } from "@/components/procurement";
import { CjisCard } from "@/components/cjis-card";
import { AttachmentsCard, MajorIncidentCard, AccessHeldCard } from "@/components/ticket-extras";
import { TicketWorkflows } from "@/components/workflows";
import { TicketOps } from "@/components/ticket-ops";
import { MergeDialog } from "@/components/merge";
import { WatchersCard } from "@/components/watchers";
import { TagsCard, FamilyCard, FieldsCard } from "@/components/ticket-structure";
import { ServiceCard } from "@/components/service-card";
import { Suggestions,DeviceSupport,RequesterDetails } from "@/components/workspace-tools";
import { RelatedPanel } from "@/components/related-tickets";
import {
  ArrowLeft,
  Copy,
  ExternalLink,
  Eye,
  HardDrive,
  Link2,
  Lock,
  MessageSquareText,
  Pencil,
  ThumbsDown,
  ThumbsUp,
  Timer,
  Settings2,
  GitMerge,
  Phone,
  Reply,
  UserCheck,
  CheckCircle2,
  Moon,
} from "lucide-react";
import { Initials, PriorityLabel, SlaChip, StatusPill, TypeLabel, cap, fillTemplate, fmtDate, fmtMinutes, timeAgo } from "@/components/common";
import { AssetPicker, type PickedAsset } from "@/components/snipe-pickers";

type Detail = {
  ticket: TicketWithAssignee;
  comments: Comment[];
  statusLink: string;
  related: TicketWithAssignee[];
  mergedInto: { id: number; subject: string } | null;
  mergedFrom: { id: number; subject: string; requesterName: string; requesterEmail: string; mergedAt: string }[];
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <div className="text-xs font-medium text-muted-foreground">{label}</div>
      {children}
    </div>
  );
}

export default function TicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  const ticketId = Number(id);
  const { user } = useAuth();
  const { toast } = useToast();
  const key = ["/api/tickets", ticketId];
  const { data, isLoading, error } = useQuery<Detail>({ queryKey: key, refetchInterval: 20000 });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const { data: slaPolicy } = useQuery<{ name: string | null }>({ queryKey: [`/api/tickets/${id}/sla-policy`], retry: false, refetchInterval: 20000 });
  const { data: settings } = useQuery<{ categories: string[]; supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"] });
  const { data: canned } = useQuery<CannedResponse[]>({ queryKey: ["/api/canned"] });
  const { data: outage } = useQuery<{ open: { title: string; client?: string; updates: { body: string }[] }[] }>({ queryKey: ["/api/outages"], retry: false });
  const { data: cfg } = useQuery<{ snipeit: boolean }>({ queryKey: ["/api/public/config"] });

  const [kind, setKind] = useState<"reply" | "note">("reply");
  const [body, setBody] = useState("");
  const [minutes, setMinutes] = useState("");
  const [assetOpen, setAssetOpen] = useState(false);
  const [pickAsset, setPickAsset] = useState<PickedAsset>(null);
  const [editSubject, setEditSubject] = useState<string | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Collision detection (Freshservice / FreeScout style)
  const [others, setOthers] = useState<{ name: string; typing: boolean }[]>([]);
  const typingRef = useRef(false);
  typingRef.current = body.trim().length > 0;
  useEffect(() => {
    let alive = true;
    const beat = () =>
      api<{ others: { name: string; typing: boolean }[] }>("POST", `/api/tickets/${ticketId}/presence`, { typing: typingRef.current })
        .then((r) => alive && setOthers(r.others))
        .catch(() => undefined);
    beat();
    const t = setInterval(beat, 15000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [ticketId]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: key });
    queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
    queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
  };

  const patch = useMutation({
    mutationFn: (p: Record<string, unknown>) => api("PATCH", `/api/tickets/${ticketId}`, p),
    onSuccess: invalidate,
    onError: (e: Error) => toast({ title: "Update failed", description: e.message, variant: "destructive" }),
  });

  const [snoozeDate, setSnoozeDate] = useState("");
  const snooze = useMutation({
    mutationFn: (until: string | null) => api("POST", `/api/tickets/${ticketId}/snooze`, { until }),
    onSuccess: () => {
      setSnoozeDate("");
      invalidate();
    },
    onError: (e: Error) => toast({ title: "Snooze failed", description: e.message, variant: "destructive" }),
  });
  const wake = useMutation({
    mutationFn: () => api("DELETE", `/api/tickets/${ticketId}/snooze`),
    onSuccess: invalidate,
    onError: (e: Error) => toast({ title: "Could not wake ticket", description: e.message, variant: "destructive" }),
  });
  const inDays = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const nextMonday = () => {
    const n = (8 - new Date().getDay()) % 7 || 7;
    return inDays(n);
  };

  const send = useMutation({
    mutationFn: (status?: string) =>
      api("POST", `/api/tickets/${ticketId}/comments`, {
        body,
        kind,
        status,
        minutes: Number(minutes) || 0,
      }),
    onSuccess: (_r, status) => {
      setBody("");
      setMinutes("");
      invalidate();
      toast({ title: kind === "note" ? "Note added" : status ? `Reply sent, ticket ${status}` : "Reply sent" });
    },
    onError: (e: Error) => toast({ title: "Could not send", description: e.message, variant: "destructive" }),
  });

  if (isLoading)
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  if (error || !data)
    return (
      <div className="p-6 text-sm">
        <p className="font-medium">Ticket not found.</p>
        <Link href="/" className="text-primary underline">
          Back to queue
        </Link>
      </div>
    );

  const t = data.ticket;
  const merged = !!data.mergedInto;
  const insertCanned = (c: CannedResponse) => {
    // Never quote a notice written for another client
    const notice = outage?.open.find((o) => !o.client || o.client === t.department);
    const text = fillTemplate(c.body, {
      ticketId: t.id,
      subject: t.subject,
      requesterName: t.requesterName,
      agentName: user?.name ?? "IT",
      assetTag: t.assetTag,
      assetName: t.assetName,
      department: t.department,
      priority: t.priority,
      status: t.status,
      category: t.category,
      team: t.team,
      outage: notice ? { title: notice.title, update: notice.updates[0]?.body ?? "" } : null,
    });
    setBody((b) => (b ? `${b}\n\n${text}` : text));
    setKind("reply");
    textRef.current?.focus();
  };

  const statusUrl = data.statusLink.startsWith("/") ? `${window.location.origin}${window.location.pathname}${data.statusLink.slice(1)}` : data.statusLink;

  return (
    <div className="flex flex-col">
      <div className="border-b px-4 py-3 md:px-6">
        <Link href="/" className="mb-2 inline-flex items-center gap-1 text-xs text-muted-foreground" data-testid="link-back">
          <ArrowLeft className="size-3.5" /> Queue
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
            {editSubject !== null ? (
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  patch.mutate({ subject: editSubject }, { onSuccess: () => setEditSubject(null) });
                }}
              >
                <Input value={editSubject} onChange={(e) => setEditSubject(e.target.value)} autoFocus data-testid="input-edit-subject" />
                <Button type="submit" size="sm" data-testid="button-save-subject">
                  Save
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditSubject(null)}>
                  Cancel
                </Button>
              </form>
            ) : (
              <h1 className="flex items-start gap-2 text-lg font-semibold leading-snug wrap-anywhere" data-testid="text-ticket-subject">
                <span className="whitespace-nowrap font-mono text-muted-foreground">#{t.id}</span>
                <span className="min-w-0">{t.subject}</span>
                <Button variant="ghost" size="icon" className={`size-7 shrink-0 ${merged ? "hidden" : ""}`} onClick={() => setEditSubject(t.subject)} aria-label="Edit subject" data-testid="button-edit-subject">
                  <Pencil className="size-3.5" />
                </Button>
              </h1>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <StatusPill status={t.status} />
              <PriorityLabel priority={t.priority} />
              <TypeLabel type={t.type} />
              <span>
                via {cap(t.source)} · opened {timeAgo(t.createdAt)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                navigator.clipboard?.writeText(statusUrl);
                toast({ title: "Requester status link copied" });
              }}
              data-testid="button-copy-status-link"
            >
              <Link2 /> Status link
            </Button>
            {!merged ? (
              <Button variant="outline" size="sm" onClick={() => setMergeOpen(true)} data-testid="button-merge">
                <GitMerge /> Merge
              </Button>
            ) : null}
            {!merged && t.status !== "resolved" && t.status !== "closed" && !(data as any).snooze ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" data-testid="button-snooze">
                    <Moon /> Snooze
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuLabel>Hide from queues until</DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => snooze.mutate(inDays(1))} data-testid="snooze-tomorrow">Tomorrow</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => snooze.mutate(inDays(3))}>In 3 days</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => snooze.mutate(nextMonday())}>Next Monday</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => snooze.mutate(inDays(7))}>In 1 week</DropdownMenuItem>
                  <DropdownMenuItem onClick={() => snooze.mutate(null)} data-testid="snooze-reply">Until the requester replies</DropdownMenuItem>
                  <div className="flex items-center gap-1 p-2" onKeyDown={(e) => e.stopPropagation()}>
                    <Input type="date" value={snoozeDate} min={inDays(1)} onChange={(e) => setSnoozeDate(e.target.value)} className="h-8" data-testid="input-snooze-date" />
                    <Button size="sm" className="h-8" disabled={!snoozeDate} onClick={() => snooze.mutate(snoozeDate)}>Set</Button>
                  </div>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            {merged ? null : t.status !== "resolved" && t.status !== "closed" ? (
              <Button size="sm" onClick={() => patch.mutate({ status: "resolved" })} data-testid="button-resolve">
                Resolve
              </Button>
            ) : (
              <Button variant="outline" size="sm" onClick={() => patch.mutate({ status: "open" })} data-testid="button-reopen">
                Reopen
              </Button>
            )}
          </div>
        </div>
      </div>

      {(data as any).snooze ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-indigo-50 px-4 py-2 text-sm text-indigo-900 dark:bg-indigo-500/10 dark:text-indigo-200 md:px-6" data-testid="banner-snoozed">
          <Moon className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            {(data as any).snooze.until ? `Snoozed until ${(data as any).snooze.until} at 6 AM` : "Snoozed until the requester replies"} by {(data as any).snooze.by}. The SLA clock keeps running.
          </span>
          <Button size="sm" variant="outline" className="h-7" onClick={() => wake.mutate()} data-testid="button-wake">Wake now</Button>
        </div>
      ) : null}
      {data.mergedInto ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-sky-50 px-4 py-2 text-sm text-sky-900 dark:bg-sky-500/10 dark:text-sky-200 md:px-6" data-testid="banner-merged">
          <GitMerge className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 wrap-anywhere">
            This ticket was merged into #{data.mergedInto.id}: {data.mergedInto.subject}. It is closed and read-only.
          </span>
          <Button asChild size="sm" variant="outline" className="h-7">
            <Link href={`/tickets/${data.mergedInto.id}`} data-testid="link-merged-target">
              Open #{data.mergedInto.id}
            </Link>
          </Button>
        </div>
      ) : null}
      <MergeDialog ticket={t} related={data.related} open={mergeOpen} onOpenChange={setMergeOpen} />

      {others.length > 0 ? (
        <div className="flex items-center gap-2 border-b bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200 md:px-6" data-testid="banner-collision">
          <Eye className="size-4" />
          {others.map((o) => `${o.name} is ${o.typing ? "typing a reply" : "viewing"}`).join(", ")}
        </div>
      ) : null}

      <div className="grid gap-0 lg:grid-cols-[1fr_320px]">
        {/* Conversation */}
        <div className="flex min-w-0 flex-col gap-4 p-4 md:p-6">
          <article className="order-1 rounded-md border p-4">
            <div className="mb-2 flex items-center gap-2">
              <Initials name={t.requesterName || t.requesterEmail || "?"} />
              <div className="min-w-0 text-sm">
                <div className="font-medium">{t.requesterName || "Unknown requester"}</div>
                <div className="text-xs text-muted-foreground">
                  {t.requesterEmail} · {fmtDate(t.createdAt)}
                </div>
              </div>
            </div>
            <p className="whitespace-pre-wrap text-sm wrap-anywhere" data-testid="text-description">
              {t.description || <span className="text-muted-foreground">No details provided.</span>}
            </p>
          </article>

          {/* On a phone the conversation and reply box come first and the tool cards follow */}
          <div className="order-6 space-y-4 lg:order-2">
          <Suggestions subject={t.subject}/>
          {merged ? null : <RelatedPanel key={`r${t.id}`} id={t.id} />}
          <AttachmentsCard key={`a${t.id}`} ticketId={t.id} readOnly={merged} />
          {merged ? null : (
            <>
              <MajorIncidentCard key={`m${t.id}`} ticketId={t.id} status={t.status} />
              <CjisCard key={`c${t.id}`} ticket={t.id} />
              <TicketWorkflows key={`w${t.id}`} ticket={t.id} assigneeId={t.assigneeId} />
              <Procurement key={t.id} ticket={t.id} email={t.requesterEmail} name={t.requesterName} agents={agents??[]} configured={!!cfg?.snipeit}/>
            </>
          )}
          </div>
          <ol className="order-3 space-y-3" data-testid="list-comments">
            {data.comments.map((c) =>
              c.kind === "system" ? (
                <li key={c.id} className="flex items-center gap-2 pl-2 text-xs text-muted-foreground">
                  <Settings2 className="size-3.5 shrink-0" />
                  <span className="wrap-anywhere">{c.body}</span>
                  <span className="shrink-0">· {timeAgo(c.createdAt)}</span>
                </li>
              ) : (
                <li
                  key={c.id}
                  className={
                    c.kind === "note"
                      ? "rounded-md border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/40 dark:bg-amber-500/10"
                      : "rounded-md border p-4"
                  }
                  data-testid={`comment-${c.id}`}
                >
                  <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
                    <Initials name={c.authorName} />
                    <span className="font-medium">{c.authorName}</span>
                    {c.kind === "note" ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 dark:text-amber-300">
                        <Lock className="size-3" /> Internal note
                      </span>
                    ) : c.authorId === null ? (
                      <span className="text-xs text-muted-foreground">Requester</span>
                    ) : null}
                    {c.mergedFrom ? (
                      <Link href={`/tickets/${c.mergedFrom}`} className="rounded border px-1.5 text-xs text-muted-foreground hover-elevate" data-testid={`badge-merged-from-${c.id}`}>
                        From #{c.mergedFrom}
                      </Link>
                    ) : null}
                    <span className="text-xs text-muted-foreground">{fmtDate(c.createdAt)}</span>
                    {c.minutes > 0 ? (
                      <span className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground">
                        <Timer className="size-3" /> {fmtMinutes(c.minutes)}
                      </span>
                    ) : null}
                  </div>
                  <p className="whitespace-pre-wrap text-sm wrap-anywhere">{c.body}</p>
                </li>
              ),
            )}
          </ol>

          {t.csat !== null ? (
            <div className="order-4 flex items-start gap-2 rounded-md border p-3 text-sm" data-testid="text-csat">
              {t.csat === 1 ? <ThumbsUp className="size-4 text-emerald-600" /> : <ThumbsDown className="size-4 text-red-600" />}
              <div>
                <div className="font-medium">Requester rated this {t.csat === 1 ? "good" : "poor"}</div>
                {t.csatComment ? <div className="text-muted-foreground">"{t.csatComment}"</div> : null}
              </div>
            </div>
          ) : null}

          {merged ? null : <div className="order-4"><AiHelpers ticketId={t.id} onDraft={(text) => { setBody((b) => (b ? `${b}\n\n${text}` : text)); setKind("reply"); textRef.current?.focus(); }} /></div>}
          {/* Composer (merged tickets are read-only) */}
          {merged ? null : (
          <div className={`order-5 rounded-md border ${kind === "note" ? "border-amber-300 dark:border-amber-500/40" : ""}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
              <Tabs value={kind} onValueChange={(v) => setKind(v as "reply" | "note")}>
                <TabsList className="h-8">
                  <TabsTrigger value="reply" className="text-xs" data-testid="tab-reply">
                    Reply to requester
                  </TabsTrigger>
                  <TabsTrigger value="note" className="text-xs" data-testid="tab-note">
                    Internal note
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="sm" data-testid="button-canned">
                    <MessageSquareText /> Canned
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel>Insert a canned response</DropdownMenuLabel>
                  {(canned ?? []).map((c) => (
                    <DropdownMenuItem key={c.id} onClick={() => insertCanned(c)} data-testid={`menu-canned-${c.id}`}>
                      {c.title}
                    </DropdownMenuItem>
                  ))}
                  {!canned?.length ? <DropdownMenuItem disabled>None yet</DropdownMenuItem> : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <Textarea
              ref={textRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={5}
              placeholder={kind === "note" ? "Only agents can see this" : `Reply to ${t.requesterName || "the requester"}`}
              className="resize-y rounded-none border-0 focus-visible:ring-0"
              data-testid="input-comment"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <Timer className="size-3.5" /> Time spent
                <Input
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))}
                  inputMode="numeric"
                  placeholder="min"
                  className="h-7 w-16 text-xs"
                  data-testid="input-minutes"
                />
              </label>
              <div className="flex flex-wrap gap-2">
                {kind === "reply" ? (
                  <>
                    <Button variant="outline" size="sm" disabled={!body.trim() || send.isPending} onClick={() => send.mutate("pending")} data-testid="button-send-pending">
                      Send, set pending
                    </Button>
                    <Button variant="outline" size="sm" disabled={!body.trim() || send.isPending} onClick={() => send.mutate("resolved")} data-testid="button-send-resolve">
                      Send and resolve
                    </Button>
                  </>
                ) : null}
                <Button size="sm" disabled={!body.trim() || send.isPending} onClick={() => send.mutate(undefined)} data-testid="button-send">
                  {kind === "note" ? "Add note" : "Send reply"}
                </Button>
              </div>
            </div>
          </div>
          )}
        </div>

        {/* Properties sidebar */}
        <aside className="border-t p-4 md:p-6 lg:border-l lg:border-t-0">
        <fieldset disabled={merged} className="min-w-0 space-y-5 disabled:opacity-70" data-testid="fieldset-properties">
          <RequesterDetails key={`c${t.id}`} ticket={{phone:t.phone,department:t.department,workShift:t.workShift}} saving={patch.isPending} save={(c,done)=>patch.mutate(c,{onSuccess:done})}/>
          <ServiceCard key={`s${t.id}`} ticketId={t.id} />
          <TagsCard key={`tg${t.id}`} ticketId={t.id} />
          <FamilyCard key={`fm${t.id}`} ticketId={t.id} />
          <FieldsCard key={`cf${t.id}`} ticketId={t.id} />
          <WatchersCard key={`w${t.id}`} ticketId={t.id} />
          <DeviceSupport key={t.id} id={t.id}/>
          <TicketOps key={`ops${t.id}`} ticket={t} snipeit={!!cfg?.snipeit} />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-1">
            <Field label="Status">
              <Select value={t.status} onValueChange={(v) => patch.mutate({ status: v })}>
                <SelectTrigger className="h-8" data-testid="select-status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {cap(s)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={t.priority} onValueChange={(v) => patch.mutate({ priority: v })}>
                <SelectTrigger className="h-8" data-testid="select-priority">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRIORITIES.map((p) => (
                    <SelectItem key={p} value={p}>
                      {cap(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Assignee">
              <Select value={t.assigneeId ? String(t.assigneeId) : "none"} onValueChange={(v) => patch.mutate({ assigneeId: v === "none" ? null : Number(v) })}>
                <SelectTrigger className="h-8" data-testid="select-assignee">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {(agents ?? [])
                    .filter((a) => a.active || a.id === t.assigneeId)
                    .map((a) => (
                      <SelectItem key={a.id} value={String(a.id)}>
                        {a.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Category">
              <Select value={t.category} onValueChange={(v) => patch.mutate({ category: v })}>
                <SelectTrigger className="h-8" data-testid="select-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from(new Set([...(settings?.categories ?? []), t.category])).map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Team">
              <Select value={t.team || undefined} onValueChange={(v) => patch.mutate({ team: v })}>
                <SelectTrigger className="h-8" data-testid="select-ticket-team">
                  <SelectValue placeholder="No team" />
                </SelectTrigger>
                <SelectContent>
                  {Array.from(new Set([...(settings?.supportTeams ?? []).map((x) => x.name), ...(t.team ? [t.team] : [])])).map((n) => (
                    <SelectItem key={n} value={n}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Type">
              <Select value={t.type} onValueChange={(v) => patch.mutate({ type: v })}>
                <SelectTrigger className="h-8" data-testid="select-ticket-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="incident">Incident</SelectItem>
                  <SelectItem value="request">Request</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {!t.assigneeId || t.assigneeId !== user?.id ? (
              <div className="flex items-end">
                <Button variant="outline" size="sm" className="w-full" onClick={() => patch.mutate({ assigneeId: user!.id })} data-testid="button-take">
                  Take it
                </Button>
              </div>
            ) : null}
          </div>

          <div className="space-y-2 rounded-md border p-3">
            <div className="text-xs font-semibold">Service level</div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">First response</span>
              <SlaChip state={t.responseSla} due={t.firstResponseDue} label="First response" />
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Resolution</span>
              <SlaChip state={t.resolutionSla} due={t.resolutionDue} label="Resolution" />
            </div>
            {slaPolicy?.name ? <div className="flex items-center justify-between text-xs" data-testid="text-sla-policy"><span className="text-muted-foreground">Policy</span><span>{slaPolicy.name}</span></div> : null}
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Time logged</span>
              <span className="tabular-nums" data-testid="text-time-spent">
                {fmtMinutes(t.minutesSpent)}
              </span>
            </div>
          </div>

          {cfg?.snipeit ? <AssetPanel ticket={t} onChange={() => setAssetOpen(true)} onClear={() => patch.mutate({ assetId: null, assetTag: null, assetName: null })} /> : null}

          {data.mergedFrom.length > 0 ? (
            <div className="space-y-2" data-testid="list-merged-tickets">
              <div className="text-xs font-semibold">Merged tickets</div>
              <ul className="space-y-1">
                {data.mergedFrom.map((r) => (
                  <li key={r.id}>
                    <Link href={`/tickets/${r.id}`} className="block rounded px-1 py-1 text-xs hover-elevate" data-testid={`link-merged-${r.id}`}>
                      <span className="block truncate">
                        <span className="font-mono text-muted-foreground">#{r.id}</span> {r.subject}
                      </span>
                      <span className="text-muted-foreground">{r.requesterName || r.requesterEmail} · merged {timeAgo(r.mergedAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {merged ? null : <AccessHeldCard key={`h${t.id}`} email={t.requesterEmail || ""} name={t.requesterName || ""} />}

          {data.related.length > 0 ? (
            <div className="space-y-2">
              <div className="text-xs font-semibold">Other tickets from this person</div>
              <ul className="space-y-1">
                {data.related.map((r) => (
                  <li key={r.id}>
                    <Link href={`/tickets/${r.id}`} className="flex items-center justify-between gap-2 rounded px-1 py-1 text-xs hover-elevate" data-testid={`link-related-${r.id}`}>
                      <span className="truncate">
                        <span className="font-mono text-muted-foreground">#{r.id}</span> {r.subject}
                      </span>
                      <StatusPill status={r.status} />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <Field label="Requester">
            <div className="text-sm">{t.requesterName || "Unknown"}</div>
            <div className="text-xs text-muted-foreground wrap-anywhere">{t.requesterEmail}</div>
            <Button
              variant="ghost"
              size="sm"
              className="mt-1 h-7 px-2 text-xs"
              onClick={() => {
                navigator.clipboard?.writeText(statusUrl);
                toast({ title: "Status link copied" });
              }}
              data-testid="button-copy-link-side"
            >
              <Copy className="size-3" /> Copy status link
            </Button>
          </Field>
        </fieldset>
        </aside>
      </div>

      {merged ? null : (
        <div className="fixed inset-x-0 bottom-0 z-30 flex gap-2 border-t bg-background p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] md:hidden" data-testid="mobile-actions">
          {t.assigneeId !== user?.id ? (
            <Button variant="outline" className="h-11 flex-1 px-2" disabled={patch.isPending} onClick={() => patch.mutate({ assigneeId: user?.id })} data-testid="mobile-take"><UserCheck /> Take it</Button>
          ) : null}
          {t.phone ? (
            <Button asChild variant="outline" className="h-11 flex-1 px-2"><a href={`tel:${t.phone.replace(/[^\d+]/g, "")}`} data-testid="mobile-call"><Phone /> Call</a></Button>
          ) : null}
          <Button className="h-11 flex-1 px-2" onClick={() => { textRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); textRef.current?.focus({ preventScroll: true }); }} data-testid="mobile-reply"><Reply /> Reply</Button>
          {t.status !== "resolved" && t.status !== "closed" ? (
            <Button variant="outline" className="h-11 flex-1 px-2" disabled={patch.isPending} onClick={() => patch.mutate({ status: "resolved" })} data-testid="mobile-resolve"><CheckCircle2 /> Resolve</Button>
          ) : (
            <Button variant="outline" className="h-11 flex-1 px-2" disabled={patch.isPending} onClick={() => patch.mutate({ status: "open" })} data-testid="mobile-reopen">Reopen</Button>
          )}
        </div>
      )}

      <Dialog open={assetOpen} onOpenChange={setAssetOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Link a Snipe-IT asset</DialogTitle>
          </DialogHeader>
          <AssetPicker value={pickAsset} onChange={setPickAsset} />
          <DialogFooter>
            <Button
              disabled={!pickAsset}
              onClick={() => {
                patch.mutate(pickAsset!, { onSuccess: () => setAssetOpen(false) });
                setPickAsset(null);
              }}
              data-testid="button-link-asset"
            >
              Link asset
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function AssetPanel({ ticket, onChange, onClear }: { ticket: TicketWithAssignee; onChange: () => void; onClear: () => void }) {
  const { data, isLoading, error } = useQuery<{ asset: SnipeAsset; tickets: TicketWithAssignee[] }>({
    queryKey: ["/api/snipeit/assets", ticket.assetId],
    enabled: Boolean(ticket.assetId),
  });
  if (!ticket.assetId)
    return (
      <div className="space-y-2 rounded-md border border-dashed p-3">
        <div className="text-xs font-semibold">Snipe-IT asset</div>
        <p className="text-xs text-muted-foreground">No asset linked. Linking one builds the device's repair history.</p>
        <Button variant="outline" size="sm" onClick={onChange} data-testid="button-open-link-asset">
          <HardDrive /> Link asset
        </Button>
      </div>
    );
  const a = data?.asset;
  const history = (data?.tickets ?? []).filter((x) => x.id !== ticket.id);
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="panel-asset">
      <div className="flex items-center justify-between">
        <div className="text-xs font-semibold">Snipe-IT asset</div>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={onChange} data-testid="button-change-asset">
            Change
          </Button>
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={onClear} data-testid="button-unlink-asset">
            Unlink
          </Button>
        </div>
      </div>
      <div className="font-mono text-sm">{ticket.assetTag}</div>
      {isLoading ? (
        <Skeleton className="h-16 w-full" />
      ) : error ? (
        <p className="text-xs text-destructive">Could not load live details: {(error as Error).message}</p>
      ) : a ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Model</dt>
          <dd className="wrap-anywhere">{a.model || a.name}</dd>
          <dt className="text-muted-foreground">Serial</dt>
          <dd className="font-mono wrap-anywhere">{a.serial || "None"}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>{a.status}</dd>
          <dt className="text-muted-foreground">Assigned</dt>
          <dd>{a.assignedTo || "Nobody"}</dd>
          <dt className="text-muted-foreground">Location</dt>
          <dd>{a.location || "None"}</dd>
        </dl>
      ) : null}
      {a?.url ? (
        <a href={a.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary" data-testid="link-snipeit-asset">
          Open in Snipe-IT <ExternalLink className="size-3" />
        </a>
      ) : null}
      {history.length > 0 ? (
        <div className="space-y-1 border-t pt-2">
          <div className="text-xs text-muted-foreground">Previous tickets on this device ({history.length})</div>
          {history.slice(0, 5).map((h) => (
            <Link key={h.id} href={`/tickets/${h.id}`} className="flex items-center justify-between gap-2 rounded px-1 py-0.5 text-xs hover-elevate">
              <span className="truncate">
                <span className="font-mono text-muted-foreground">#{h.id}</span> {h.subject}
              </span>
              <StatusPill status={h.status} />
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
