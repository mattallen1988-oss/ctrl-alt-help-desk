import { useEffect, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { StatusPill, fmtDate } from "@/components/common";
import { PublicFrame, StatusView } from "@/pages/public";
import { cn } from "@/lib/utils";
import { Inbox, MailCheck, MessageCircleReply } from "lucide-react";

type Mine = { id: number; subject: string; status: string; type: string; createdAt: string; updatedAt: string; resolvedAt: string | null; assigneeName: string | null; mergedInto: number | null; waitingOnYou: boolean };
type Cfg = { portalEnabled: boolean; entra: boolean; emailLinks?: boolean; signInHelp?: string; registration?: boolean };
type Session = { email: string | null };

const isDone = (s: string) => s === "resolved" || s === "closed";

export function SignIn({ returnTo, title = "My tickets", blurb = "Sign in to see the requests you have sent and where they stand." }: { returnTo?: string; title?: string; blurb?: string }) {
  const { data: cfg } = useQuery<Cfg>({ queryKey: ["/api/public/config"] });
  const { toast } = useToast();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const send = useMutation({
    mutationFn: () => api("POST", "/api/my/link", { email }),
    onSuccess: () => { if (returnTo) localStorage.setItem("hd_after_signin", returnTo); setSent(true); },
    onError: (e: Error) => toast({ title: "Could not send the link", description: e.message, variant: "destructive" }),
  });
  return (
    <div className="space-y-4 rounded-lg border bg-background p-5 sm:p-6" data-testid="my-signin">
      <div>
        <h1 className="text-lg font-semibold">{title}</h1>
        <p className="text-sm text-muted-foreground">{blurb}</p>
      </div>
      {sent ? (
        <div className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm" data-testid="text-link-sent">
          <MailCheck className="mt-0.5 size-4 shrink-0 text-emerald-600" />
          <p>If that address can sign in here, we sent a link to it. The link works once and expires in 15 minutes.</p>
        </div>
      ) : cfg?.emailLinks ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            send.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="my-email">Work email</Label>
            <Input id="my-email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-my-email" />
          </div>
          <Button type="submit" className="w-full" disabled={send.isPending} data-testid="button-my-link">
            {send.isPending ? "Sending..." : "Email me a sign-in link"}
          </Button>
        </form>
      ) : null}
      {cfg?.entra ? (
        <a href={`/api/auth/entra/start?mode=my${returnTo === "/submit" ? "&to=submit" : ""}`} className="block">
          <Button variant="outline" className="w-full" data-testid="button-my-microsoft">
            Sign in with Microsoft
          </Button>
        </a>
      ) : null}
      {cfg && !cfg.emailLinks && !cfg.entra ? (
        <p className="text-sm text-muted-foreground" data-testid="text-no-signin">
          Sign-in is not set up on this help desk yet. Use the status link in your request emails, or contact IT.
        </p>
      ) : null}
      {cfg?.signInHelp ? <p className="rounded-md border bg-muted/40 p-3 text-sm" data-testid="text-signin-help">{cfg.signInHelp}</p> : null}
      {returnTo ? null : (
        <p className="text-center text-xs text-muted-foreground">
          {cfg?.registration ? "New here?" : "Need help now?"} <Link href="/submit" className="text-primary">{cfg?.registration ? "Register" : "Send a new request"}</Link>
        </p>
      )}
    </div>
  );
}

export function MyTicketsPage() {
  const { data: session, isLoading } = useQuery<Session>({ queryKey: ["/api/my/session"] });
  const [tab, setTab] = useState<"open" | "resolved" | "all">("open");
  const [q, setQ] = useState("");
  const signedIn = !!session?.email;
  const list = useQuery<Mine[]>({ queryKey: ["/api/my/tickets"], enabled: signedIn, refetchInterval: 30000 });
  const out = useMutation({
    mutationFn: () => api("POST", "/api/my/logout"),
    onSuccess: () => {
      queryClient.setQueryData(["/api/my/session"], { email: null });
      queryClient.removeQueries({ queryKey: ["/api/my/tickets"] });
    },
  });

  if (isLoading)
    return (
      <PublicFrame wide>
        <Skeleton className="h-40 w-full" />
      </PublicFrame>
    );
  if (!signedIn)
    return (
      <PublicFrame>
        <SignIn />
      </PublicFrame>
    );

  const all = list.data ?? [];
  const shown = all
    .filter((t) => (tab === "all" ? true : tab === "open" ? !isDone(t.status) : isDone(t.status)))
    .filter((t) => !q.trim() || t.subject.toLowerCase().includes(q.trim().toLowerCase()) || String(t.id) === q.trim().replace("#", ""));
  const openCount = all.filter((t) => !isDone(t.status)).length;
  const tabs = [
    { v: "open" as const, label: `Open (${openCount})` },
    { v: "resolved" as const, label: "Resolved" },
    { v: "all" as const, label: "All" },
  ];

  return (
    <PublicFrame wide>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-lg font-semibold">My tickets</h1>
            <p className="truncate text-xs text-muted-foreground" data-testid="text-my-email">
              Signed in as {session!.email}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link href="/submit">
              <Button size="sm" data-testid="button-my-new">
                New request
              </Button>
            </Link>
            <Button size="sm" variant="ghost" onClick={() => out.mutate()} data-testid="button-my-signout">
              Sign out
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border bg-background p-0.5" role="tablist">
            {tabs.map((t) => (
              <button key={t.v} role="tab" aria-selected={tab === t.v} onClick={() => setTab(t.v)} className={cn("rounded px-3 py-1 text-sm", tab === t.v ? "bg-primary text-primary-foreground" : "text-muted-foreground")} data-testid={`tab-my-${t.v}`}>
                {t.label}
              </button>
            ))}
          </div>
          <Input className="h-9 max-w-xs flex-1" placeholder="Search my tickets" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search my tickets" data-testid="input-my-search" />
        </div>
        {list.isLoading ? (
          <Skeleton className="h-32 w-full" />
        ) : shown.length === 0 ? (
          <div className="rounded-lg border bg-background p-8 text-center text-sm text-muted-foreground" data-testid="my-empty">
            <Inbox className="mx-auto mb-2 size-8 opacity-60" />
            {all.length === 0 ? "You have not sent any requests yet." : tab === "open" ? "No open requests. Nice." : "Nothing matches."}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border bg-background" data-testid="my-list">
            {shown.map((t) => (
              <li key={t.id}>
                <Link href={`/my/${t.id}`} className="flex flex-col gap-1 p-4 hover-elevate sm:flex-row sm:items-center sm:justify-between" data-testid={`my-row-${t.id}`}>
                  <div className="min-w-0">
                    <div className="text-xs text-muted-foreground">
                      #{t.id}
                      {t.mergedInto ? ` (combined into #${t.mergedInto})` : ""}
                    </div>
                    <div className="truncate text-sm font-medium">{t.subject}</div>
                    <div className="text-xs text-muted-foreground">
                      Updated {fmtDate(t.updatedAt)}
                      {" · "}
                      {t.assigneeName ? `Handled by ${t.assigneeName}` : isDone(t.status) ? "Completed" : "Waiting for a technician"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {t.waitingOnYou ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900 dark:bg-amber-500/20 dark:text-amber-100" data-testid={`flag-waiting-${t.id}`}>
                        <MessageCircleReply className="size-3.5" /> Waiting for your reply
                      </span>
                    ) : null}
                    <StatusPill status={t.status} />
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PublicFrame>
  );
}

/** Opened from the emailed link. The token is consumed by a POST so mail scanners that only open links cannot use it up. */
export function MySignInPage() {
  const { token } = useParams<{ token: string }>();
  const [, go] = useLocation();
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    api<{ registered?: boolean }>("POST", "/api/my/verify", { token })
      .then(async (r) => {
        // Read who is signed in now, so the next page does not start from the signed-out answer
        await queryClient.fetchQuery({ queryKey: ["/api/my/session"], staleTime: 0 });
        if (r.registered) localStorage.setItem("hd_after_signin", "/submit");
        if (live) { const back = localStorage.getItem("hd_after_signin"); localStorage.removeItem("hd_after_signin"); go(back === "/submit" ? "/submit" : "/my", { replace: true }); }
      })
      .catch((e: Error) => live && setErr(e.message));
    return () => {
      live = false;
    };
  }, [token]);
  return (
    <PublicFrame>
      <div className="rounded-lg border bg-background p-6 text-center text-sm" data-testid="my-verify">
        {err ? (
          <div className="space-y-3">
            <p>{err}</p>
            <Link href="/my" className="text-primary">
              Get a new link
            </Link>
          </div>
        ) : (
          "Signing you in..."
        )}
      </div>
    </PublicFrame>
  );
}

export function MyTicketPage() {
  const { id } = useParams<{ id: string }>();
  const { data: session, isLoading } = useQuery<Session>({ queryKey: ["/api/my/session"] });
  if (isLoading)
    return (
      <PublicFrame wide>
        <Skeleton className="h-40 w-full" />
      </PublicFrame>
    );
  if (!session?.email)
    return (
      <PublicFrame>
        <SignIn />
      </PublicFrame>
    );
  return <StatusView path={`/api/my/tickets/${id}`} back={{ href: "/my", label: "Back to my tickets" }} />;
}
