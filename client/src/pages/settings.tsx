import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicUser, SettingsView } from "@shared/schema";
import { PRIORITIES } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { GovernancePanel } from "@/components/governance";
import { EmailIntakePanel } from "@/components/email-intake-panel";
import { ImportPanel } from "@/components/import-panel";
import { RolesPanel } from "@/components/roles-panel";
import { AiPanel } from "@/components/ai-panel";
import { VisibilityPanel } from "@/components/visibility-panel";
import { MaintenancePanel } from "@/components/maintenance-panel";
import { IdentitySettingsForm } from "@/components/identity-settings-form";
import { IntegrationInfo } from "@/components/workspace-tools";
import { SupportTeamsPanel } from "@/components/support-teams";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { PageHeader, cap } from "@/components/common";
import { HolidayCalendar } from "@/components/holiday-calendar";
import { WebhooksPanel } from "@/components/webhooks-panel";
import { AlertsPanel } from "@/components/alerts-panel";
import { IntuneActionsSettings } from "@/components/intune-actions";
import { SlaPoliciesPanel } from "@/components/sla-policies-panel";
import { ClientLinks } from "@/components/client-links";
import { FieldsPanel } from "@/components/fields-panel";
import { ApiDocs } from "@/components/api-docs";
import { Copy, KeyRound, Send, PlugZap, Monitor } from "lucide-react";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-2 border-b py-4 last:border-b-0 md:grid-cols-[240px_1fr] md:gap-6">
      <div>
        <Label className="text-sm">{label}</Label>
        {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Toggle({ checked, onChange, label, testid }: { checked: boolean; onChange: (v: boolean) => void; label: string; testid: string }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Switch checked={checked} onCheckedChange={onChange} data-testid={testid} />
      {label}
    </label>
  );
}

function SecretInput({ isSet, value, onChange, placeholder, testid, onClear }: { isSet: boolean; value: string; onChange: (v: string) => void; placeholder: string; testid: string; onClear: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        type="password"
        value={value === "__clear__" ? "" : value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={isSet ? "Saved. Type to replace." : placeholder}
        className="min-w-0 flex-1"
        autoComplete="off"
        data-testid={testid}
      />
      {isSet ? (
        <Button type="button" variant="ghost" size="sm" onClick={onClear} data-testid={`${testid}-clear`}>
          {value === "__clear__" ? "Will clear on save" : "Clear"}
        </Button>
      ) : null}
    </div>
  );
}

export default function SettingsPage() {
  const { toast } = useToast();
  const { data: s } = useQuery<SettingsView>({ queryKey: ["/api/settings"] });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [d, setD] = useState<SettingsView | null>(null);
  const [secrets, setSecrets] = useState({ snipeitToken: "", teamsWebhookUrl: "", teamsOutgoingSecret: "" });
  const [cats, setCats] = useState("");
  const [depts, setDepts] = useState("");
  const [newKey, setNewKey] = useState("");
  const [reportEmails, setReportEmails] = useState("");
  const mail = useQuery<{ ready: boolean; mailbox: string; log: { id: number; created: string; kind: string; recipients: string; subject: string; status: string; error: string | null }[] }>({ queryKey: ["/api/settings/mail"] });
  const run = useMutation({
    mutationFn: (url: string) => api<any>("POST", url),
    onSuccess: (r, url) => {
      if (url.includes("weekly")) toast({ title: "Weekly report", description: `Email: ${r.email}. Teams: ${r.teams}.` });
      else toast({ title: `Checked ${r.checked} assets`, description: r.opened.length ? `Opened ${r.opened.map((n: number) => `#${n}`).join(", ")}` : "No new alert tickets." });
      mail.refetch();
    },
    onError: (e: Error) => toast({ title: "Could not run", description: e.message, variant: "destructive" }),
  });

  useEffect(() => {
    if (s) {
      setD(s);
      setCats(s.categories.join("\n"));
      setDepts(s.departments.join("\n"));
      setReportEmails(s.weeklyReport.emails.join("\n"));
    }
  }, [s]);

  const save = useMutation({
    mutationFn: () => {
      const { snipeitTokenSet, teamsOutgoingSecretSet, apiKeySet, teamsWebhookUrlSet, teamsWebhookUrlHint, teamChannelHints, ...rest } = d!;
      return api<SettingsView>("PUT", "/api/settings", {
        ...rest,
        categories: cats
          .split("\n")
          .map((c) => c.trim())
          .filter(Boolean),
        departments: Array.from(new Set(depts.split("\n").map((c) => c.trim()).filter(Boolean))),
        weeklyReport: { ...rest.weeklyReport, emails: Array.from(new Set(reportEmails.split(/[\n,;]/).map((c) => c.trim()).filter(Boolean))) },
        ...secrets,
      });
    },
    onSuccess: (v) => {
      queryClient.setQueryData(["/api/settings"], v);
      queryClient.invalidateQueries({ queryKey: ["/api/public/config"] });
      queryClient.invalidateQueries({ queryKey: ["/api/settings/clients"] });
      queryClient.invalidateQueries({ queryKey: ["/api/snipeit/status"] });
      setSecrets({ snipeitToken: "", teamsWebhookUrl: "", teamsOutgoingSecret: "" });
      toast({ title: "Settings saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const test = useMutation({
    mutationFn: (which: "snipeit" | "teams") => api<{ message: string }>("POST", `/api/settings/test-${which}`),
    onSuccess: (r) => toast({ title: r.message }),
    onError: (e: Error) => toast({ title: "Test failed", description: e.message, variant: "destructive" }),
  });
  const genKey = useMutation({
    mutationFn: () => api<{ apiKey: string }>("POST", "/api/settings/api-key"),
    onSuccess: (r) => {
      setNewKey(r.apiKey);
      queryClient.invalidateQueries({ queryKey: ["/api/settings"] });
    },
  });

  if (!d) return <PageHeader title="Settings" />;
  const up = <K extends keyof SettingsView>(k: K, v: SettingsView[K]) => setD({ ...d, [k]: v });
  const base = (d.publicUrl || window.location.origin).replace(/\/+$/, "");
  const catList = cats
    .split("\n")
    .map((c) => c.trim())
    .filter(Boolean);
  const activeAgents = (agents ?? []).filter((a) => a.active);

  return (
    <div>
      <PageHeader
        title="Settings"
        description="Changes apply right away after saving"
        actions={
          <Button size="sm" onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-settings">
            {save.isPending ? "Saving..." : "Save changes"}
          </Button>
        }
      />
      {d.secretsUnreadable && (
        <p className="mx-4 mt-4 rounded-md border border-destructive p-3 text-sm text-destructive md:mx-6" role="alert" data-testid="banner-secrets-unreadable">
          Some saved secrets (such as the Snipe-IT token or Teams links) cannot be read on this server, for example after a restore without the encryption key. Enter them again and save.
        </p>
      )}
      <Tabs defaultValue="general" className="p-4 md:p-6">
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="general" data-testid="tab-general">General</TabsTrigger>
          <TabsTrigger value="sla" data-testid="tab-sla">SLA and hours</TabsTrigger>
          <TabsTrigger value="assign" data-testid="tab-assign">Assignment</TabsTrigger>
          <TabsTrigger value="teams-groups" data-testid="tab-support-teams">Support teams</TabsTrigger>
          <TabsTrigger value="snipeit" data-testid="tab-snipeit">Snipe-IT</TabsTrigger>
          <TabsTrigger value="teams" data-testid="tab-teams">Microsoft Teams</TabsTrigger>
          <TabsTrigger value="email" data-testid="tab-email">Email intake</TabsTrigger>
          <TabsTrigger value="endpoints">Identity &amp; devices</TabsTrigger>
          <TabsTrigger value="security" data-testid="tab-security">Security</TabsTrigger>
          <TabsTrigger value="automation" data-testid="tab-automation">Automation</TabsTrigger>
          <TabsTrigger value="requester-mail" data-testid="tab-requester-mail">Requester emails</TabsTrigger>
          <TabsTrigger value="governance" data-testid="tab-governance">Costs, retention &amp; backup</TabsTrigger>
          <TabsTrigger value="roles" data-testid="tab-roles">Roles</TabsTrigger>
          <TabsTrigger value="ai" data-testid="tab-ai">AI helpers</TabsTrigger>
          <TabsTrigger value="visibility" data-testid="tab-visibility">Visibility</TabsTrigger>
          <TabsTrigger value="maintenance" data-testid="tab-maintenance">Maintenance</TabsTrigger>
          <TabsTrigger value="wallboard" data-testid="tab-wallboard">Wallboard</TabsTrigger>
          <TabsTrigger value="import" data-testid="tab-import">Import</TabsTrigger>
          <TabsTrigger value="fields" data-testid="tab-fields">Fields and tags</TabsTrigger>
          <TabsTrigger value="webhooks" data-testid="tab-webhooks">Webhooks</TabsTrigger>
          <TabsTrigger value="alerts" data-testid="tab-alerts">Alert senders</TabsTrigger>
          <TabsTrigger value="api" data-testid="tab-api">API</TabsTrigger>
        </TabsList>
        <TabsContent value="governance" className="max-w-4xl"><GovernancePanel /></TabsContent>
        <TabsContent value="email" className="max-w-4xl"><EmailIntakePanel /></TabsContent>
        <TabsContent value="import" className="max-w-4xl"><ImportPanel /></TabsContent>
        <TabsContent value="roles" className="max-w-5xl"><RolesPanel /></TabsContent>
        <TabsContent value="ai" className="max-w-4xl"><AiPanel /></TabsContent>
        <TabsContent value="fields" className="max-w-4xl"><FieldsPanel /></TabsContent>
        <TabsContent value="webhooks" className="max-w-4xl"><WebhooksPanel /></TabsContent>
        <TabsContent value="alerts" className="max-w-4xl"><AlertsPanel /></TabsContent>
        <TabsContent value="visibility" className="max-w-4xl"><VisibilityPanel /></TabsContent>
        <TabsContent value="maintenance" className="max-w-4xl"><MaintenancePanel /></TabsContent>
        <TabsContent value="wallboard" className="max-w-4xl">
          <div className="space-y-4 py-4">
            <p className="text-sm text-muted-foreground">
              A full-screen, read-only summary for a wall display. It shows ticket counts, SLA risk and the tickets that need attention, and refreshes every 20 seconds. Requester names, emails and phone numbers are never shown, and CJIS-flagged tickets show "Restricted ticket".
            </p>
            <div className="flex flex-wrap gap-2">
              <Button asChild data-testid="button-open-wallboard">
                <a href="#/wallboard" target="_blank" rel="noopener noreferrer"><Monitor className="mr-2 h-4 w-4" />Open wallboard in a new tab</a>
              </Button>
              <Button asChild variant="outline" data-testid="button-open-wallboard-hidden">
                <a href="#/wallboard?subjects=0" target="_blank" rel="noopener noreferrer">Open with subjects hidden</a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              The screen needs a signed-in agent session. Use a dedicated agent account for the TV.
            </p>
          </div>
        </TabsContent>

        <TabsContent value="security" className="max-w-4xl">
          <Row label="Require two-step sign-in" hint="Agents who sign in with a password must use an authenticator app code. Microsoft sign-in is exempt because Entra ID enforces its own MFA. Turn it on for your own account first (Account page).">
            <Toggle checked={d.requireMfa} onChange={(v) => up("requireMfa", v)} label={d.requireMfa ? "Required for password sign-in" : "Optional"} testid="switch-require-mfa" />
          </Row>
          <Row label="Password sign-in" hint="With Microsoft sign-in set up, limit passwords to admins so a local emergency admin still works if Entra ID is down.">
            <select className="flex h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm" value={d.passwordLogin} onChange={(e) => up("passwordLogin", e.target.value as "all" | "admins")} data-testid="select-password-login">
              <option value="all">All agents</option>
              <option value="admins">Admins only (agents use Microsoft)</option>
            </select>
          </Row>
          <Row label="Sign out after inactivity" hint="Minutes without activity before an agent is signed out. 0 turns it off. CJIS 5.5.5 calls for 30 minutes or less on shared or unattended devices.">
            <Input type="number" min={0} max={720} className="max-w-[120px]" value={d.idleTimeoutMinutes} onChange={(e) => up("idleTimeoutMinutes", Math.max(0, Number(e.target.value) || 0))} data-testid="input-idle-timeout" />
          </Row>
          <Row label="Audit log" hint="Sign-ins, setting changes, approvals, access changes and deletions are recorded.">
            <a href="#/audit" className="text-sm text-primary hover:underline">Open the audit log</a>
          </Row>
        </TabsContent>

        <TabsContent value="automation" className="max-w-4xl">
          <Row label="Access reviews" hint="Opens one ticket per system listing everyone with access, so the owner can confirm or remove it. 0 turns it off. 90 days is common.">
            <div className="flex flex-wrap items-center gap-2">
              Every <Input type="number" min={0} max={366} className="w-[90px]" value={d.accessReviewDays} onChange={(e) => up("accessReviewDays", Math.max(0, Number(e.target.value) || 0))} data-testid="input-review-days" /> days, for
              <select className="flex h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm" value={d.accessReviewTeam} onChange={(e) => up("accessReviewTeam", e.target.value)} aria-label="Review team"><option value="">Default routing</option>{(d.supportTeams ?? []).map((t) => <option key={t.name}>{t.name}</option>)}</select>
            </div>
          </Row>
          <Row label="Asset alerts from Snipe-IT" hint="Opens a ticket for each asset whose warranty or end of life is coming up, plus one weekly ticket listing overdue audits. 0 turns a check off. Runs daily.">
            <div className="grid gap-2 text-sm">
              <label className="flex flex-wrap items-center gap-2">Warranty ending within <Input type="number" min={0} max={365} className="w-[90px]" value={d.assetAlerts.warrantyDays} onChange={(e) => up("assetAlerts", { ...d.assetAlerts, warrantyDays: Math.max(0, Number(e.target.value) || 0) })} data-testid="input-warranty-days" /> days</label>
              <label className="flex flex-wrap items-center gap-2">End of life within <Input type="number" min={0} max={365} className="w-[90px]" value={d.assetAlerts.eolDays} onChange={(e) => up("assetAlerts", { ...d.assetAlerts, eolDays: Math.max(0, Number(e.target.value) || 0) })} /> days</label>
              <Toggle checked={d.assetAlerts.returnsDue} onChange={(v) => up("assetAlerts", { ...d.assetAlerts, returnsDue: v })} label="Weekly overdue-return ticket (past the expected check-in date)" testid="switch-returns-due" />
              <label className="flex flex-wrap items-center gap-2">Software license expiring within <Input type="number" min={0} max={365} className="w-[90px]" value={d.assetAlerts.licenseDays} onChange={(e) => up("assetAlerts", { ...d.assetAlerts, licenseDays: Math.max(0, Number(e.target.value) || 0) })} data-testid="input-license-days" /> days</label>
              <Toggle checked={d.assetAlerts.auditDue} onChange={(v) => up("assetAlerts", { ...d.assetAlerts, auditDue: v })} label="Weekly overdue-audit ticket" testid="switch-audit-due" />
              <label className="flex flex-wrap items-center gap-2">Team <select className="flex h-9 w-full max-w-xs rounded-md border border-input bg-background px-3 text-sm" value={d.assetAlerts.team} onChange={(e) => up("assetAlerts", { ...d.assetAlerts, team: e.target.value })}><option value="">Default routing</option>{(d.supportTeams ?? []).map((t) => <option key={t.name}>{t.name}</option>)}</select></label>
              <div><Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate("/api/ops/asset-alerts/run")} data-testid="button-run-asset-alerts">Check assets now</Button> <span className="text-xs text-muted-foreground">Uses saved settings.</span></div>
            </div>
          </Row>
          <Row label="Weekly report" hint="A summary of the last 7 days: new, resolved, SLA, satisfaction and busiest teams. Uses the server time zone (TZ).">
            <div className="grid gap-2 text-sm">
              <Toggle checked={d.weeklyReport.enabled} onChange={(v) => up("weeklyReport", { ...d.weeklyReport, enabled: v })} label={d.weeklyReport.enabled ? "On" : "Off"} testid="switch-weekly-report" />
              <div className="flex flex-wrap items-center gap-2">
                Send on
                <select className="flex h-9 rounded-md border border-input bg-background px-3 text-sm" value={d.weeklyReport.day} onChange={(e) => up("weeklyReport", { ...d.weeklyReport, day: Number(e.target.value) })} aria-label="Day">{DAYS.map((x, i) => <option key={x} value={i}>{x}</option>)}</select>
                at
                <select className="flex h-9 rounded-md border border-input bg-background px-3 text-sm" value={d.weeklyReport.hour} onChange={(e) => up("weeklyReport", { ...d.weeklyReport, hour: Number(e.target.value) })} aria-label="Hour">{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric" })}</option>)}</select>
              </div>
              <Textarea rows={2} placeholder="Email addresses, one per line" value={reportEmails} onChange={(e) => setReportEmails(e.target.value)} data-testid="input-report-emails" />
              <Toggle checked={d.weeklyReport.teams} onChange={(v) => up("weeklyReport", { ...d.weeklyReport, teams: v })} label="Also post to the main Teams channel" testid="switch-report-teams" />
              <div><Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate("/api/ops/weekly-report/send")} data-testid="button-send-report">Send now</Button> <span className="text-xs text-muted-foreground">Save first. Uses saved settings.</span></div>
            </div>
          </Row>
          <Row label="Recurring tickets" hint="Routine work on a schedule.">
            <a href="#/recurring" className="text-sm text-primary hover:underline">Manage recurring tickets</a>
          </Row>
        </TabsContent>

        <TabsContent value="requester-mail" className="max-w-4xl">
          <Row label="Outbound email" hint="Sent from the help desk mailbox through Microsoft Graph. Needs EMAIL_SEND_ENABLED=true, the Mail.Send permission and PUBLIC_URL for links.">
            {mail.data ? (
              <p className="text-sm" data-testid="text-mail-status">{mail.data.ready ? `Ready. Sending as ${mail.data.mailbox}.` : "Not set up. Emails are skipped and logged below."}</p>
            ) : null}
          </Row>
          <Row label="Email requesters when" hint="Replies to these emails thread back into the ticket. Internal notes are never emailed.">
            <div className="grid gap-2">
              <Toggle checked={d.emailRequesterCreated} onChange={(v) => up("emailRequesterCreated", v)} label="A ticket is opened for them (with the ticket number and status link)" testid="switch-mail-created" />
              <Toggle checked={d.emailRequesterReplies} onChange={(v) => up("emailRequesterReplies", v)} label="An agent sends a public reply" testid="switch-mail-replies" />
              <Toggle checked={d.emailRequesterResolved} onChange={(v) => up("emailRequesterResolved", v)} label="The ticket is resolved" testid="switch-mail-resolved" />
            </div>
          </Row>
          <Row label="Recent emails" hint="Last 25 sent or skipped">
            {mail.data?.log.length ? (
              <ul className="divide-y text-xs" data-testid="list-mail-log">
                {mail.data.log.map((m) => (
                  <li key={m.id} className="py-1.5">
                    <span className={m.status === "sent" ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>{m.status}</span> · {new Date(m.created).toLocaleString()} · {m.kind}
                    <div className="wrap-anywhere">{m.subject} → {m.recipients}</div>
                    {m.error ? <div className="text-destructive wrap-anywhere">{m.error}</div> : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">No emails yet.</p>
            )}
          </Row>
        </TabsContent>
        <TabsContent value="endpoints" className="max-w-4xl space-y-4 py-4"><IdentitySettingsForm /><IntuneActionsSettings /><IntegrationInfo/></TabsContent>
        <TabsContent value="teams-groups" className="max-w-4xl py-4">
          <SupportTeamsPanel d={d} up={up} categories={catList} agents={activeAgents} savedTeams={(s?.supportTeams ?? []).map((t) => t.name)} />
        </TabsContent>

        <TabsContent value="general" className="max-w-4xl">
          <Row label="Help desk name" hint="Shown in the header, portal and Teams cards">
            <Input value={d.appName} onChange={(e) => up("appName", e.target.value)} data-testid="input-app-name" />
          </Row>
          <Row label="Public URL" hint="How staff reach this server, for example https://helpdesk.example.org. Used in Teams buttons and status links.">
            <Input value={d.publicUrl} onChange={(e) => up("publicUrl", e.target.value)} placeholder="https://helpdesk.example.org" data-testid="input-public-url" />
          </Row>
          <Row label="Help link" hint="Opens from Help and guides in the sidebar and the portal header. Leave empty to hide it.">
            <Input value={d.helpUrl ?? ""} onChange={(e) => up("helpUrl", e.target.value)} placeholder="https://github.com/mattallen1988-oss/ctrl-alt-help-desk/wiki" data-testid="input-help-url" />
          </Row>
          <Row label="Request portal" hint="Lets staff submit tickets without an account">
            <Toggle checked={d.portalEnabled} onChange={(v) => up("portalEnabled", v)} label={d.portalEnabled ? `On at ${base}/#/submit` : "Off"} testid="switch-portal" />
          </Row>
          <Row label="Require sign-in" hint="Staff must sign in (Microsoft or an emailed link) before sending a request. Their name and email are filled in from their last ticket.">
            <Toggle checked={d.requireSignIn} onChange={(v) => up("requireSignIn", v)} label={d.requireSignIn ? "Sign-in required" : d.requireRegistration ? "Off. Registration below already asks people to sign in" : "Anyone with the link can send a request"} testid="switch-require-signin" />
          </Row>
          <Row label="Require registration" hint="New people give their name and email and confirm the address before they can send a request. After that they sign in with an emailed link. Tickets that arrive by email are not affected.">
            <Toggle checked={d.requireRegistration} onChange={(v) => up("requireRegistration", v)} label={d.requireRegistration ? "People must register first" : "No registration"} testid="switch-require-registration" />
          </Row>
          {d.requireRegistration ? (
            <Row label="Approve new people" hint="Admins get an email when somebody registers. Approve, block or remove people under Registered people in the menu.">
              <Toggle checked={d.approveRegistrations} onChange={(v) => up("approveRegistrations", v)} label={d.approveRegistrations ? "An admin approves each new person" : "Anyone who confirms their email can start"} testid="switch-approve-registrations" />
            </Row>
          ) : null}
          {d.requireSignIn || d.requireRegistration ? (
            <>
              <Row label="Email domains allowed to sign in" hint="For emailed links, such as example.gov. People with past tickets and agents can always get a link. Microsoft sign-in needs no list.">
                <Input value={d.signInDomains} onChange={(e) => up("signInDomains", e.target.value)} placeholder="example.gov" data-testid="input-signin-domains" />
              </Row>
              <Row label="Message for people who cannot sign in" hint="Shown under the sign-in options, for example the help desk phone number.">
                <Input value={d.signInHelp} onChange={(e) => up("signInHelp", e.target.value)} placeholder="Cannot sign in? Call IT at 910-555-0100." data-testid="input-signin-help" />
              </Row>
            </>
          ) : null}
          <Row label="Categories" hint="One per line">
            <Textarea rows={8} value={cats} onChange={(e) => setCats(e.target.value)} className="font-mono text-sm" data-testid="input-categories" />
          </Row>
          <Row label="Departments" hint="One per line. Shown as the Department drop-down on every intake form.">
            <Textarea rows={10} value={depts} onChange={(e) => setDepts(e.target.value)} className="font-mono text-sm" data-testid="input-departments" />
          </Row>
          <Row label="Keep clients separate" hint="For one help desk that serves several companies. Each department above is a client with its own private request link, and no client sees another's name, notices or tickets.">
            <Toggle checked={d.separateClients} onChange={(v) => up("separateClients", v)} label={d.separateClients ? "Each client uses its own link" : "Everyone picks a department from the list"} testid="switch-separate-clients" />
          </Row>
          {d.separateClients ? (
            <Row label="Client links" hint="Send each client only its own link.">
              {s?.separateClients ? <ClientLinks base={base} /> : <p className="text-sm text-muted-foreground">Save changes to get the links.</p>}
            </Row>
          ) : null}
        </TabsContent>

        <TabsContent value="sla" className="max-w-4xl">
          <Row label="Targets by priority" hint="Hours. Use 0 for no target. Critical always runs around the clock.">
            <div className="overflow-x-auto">
              <table className="text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th className="pb-2 pr-4 font-medium">Priority</th>
                    <th className="pb-2 pr-4 font-medium">First response</th>
                    <th className="pb-2 font-medium">Resolve</th>
                  </tr>
                </thead>
                <tbody>
                  {[...PRIORITIES].reverse().map((p) => (
                    <tr key={p}>
                      <td className="py-1 pr-4">{cap(p)}</td>
                      {(["response", "resolve"] as const).map((f) => (
                        <td key={f} className="py-1 pr-4">
                          <Input
                            type="number"
                            min={0}
                            step="0.5"
                            className="h-8 w-24"
                            value={d.sla[p][f]}
                            onChange={(e) => up("sla", { ...d.sla, [p]: { ...d.sla[p], [f]: Number(e.target.value) } })}
                            data-testid={`input-sla-${p}-${f}`}
                          />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Row>
          <div className="my-4 border-t pt-4"><SlaPoliciesPanel base={d.sla} lists={{ categories: catList, teams: (s?.supportTeams ?? []).map((t) => t.name), departments: Array.from(new Set(depts.split("\n").map((c) => c.trim()).filter(Boolean))) }} /></div>
          <Row label="Warning window" hint="Minutes before a breach that tickets show in SLA at risk and Teams is warned">
            <Input type="number" className="w-28" value={d.slaWarnMinutes} onChange={(e) => up("slaWarnMinutes", Number(e.target.value))} data-testid="input-sla-warn" />
          </Row>
          <Row label="Business hours" hint="SLA clocks only run during these hours for low, normal and high tickets">
            <div className="space-y-3">
              <Toggle checked={d.businessHours.enabled} onChange={(v) => up("businessHours", { ...d.businessHours, enabled: v })} label={d.businessHours.enabled ? "Business hours only" : "24x7 for all priorities"} testid="switch-business-hours" />
              {d.businessHours.enabled ? (
                <>
                  <div className="flex items-center gap-2 text-sm">
                    <Input type="number" min={0} max={23} className="h-8 w-20" value={d.businessHours.start} onChange={(e) => up("businessHours", { ...d.businessHours, start: Number(e.target.value) })} data-testid="input-hours-start" />
                    <span>to</span>
                    <Input type="number" min={1} max={24} className="h-8 w-20" value={d.businessHours.end} onChange={(e) => up("businessHours", { ...d.businessHours, end: Number(e.target.value) })} data-testid="input-hours-end" />
                    <span className="text-muted-foreground">(24-hour clock, server time zone)</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS.map((name, i) => {
                      const on = d.businessHours.days.includes(i);
                      return (
                        <Button
                          key={name}
                          type="button"
                          size="sm"
                          variant={on ? "default" : "outline"}
                          onClick={() =>
                            up("businessHours", {
                              ...d.businessHours,
                              days: on ? d.businessHours.days.filter((x) => x !== i) : [...d.businessHours.days, i].sort(),
                            })
                          }
                          data-testid={`button-day-${i}`}
                        >
                          {name}
                        </Button>
                      );
                    })}
                  </div>
                  <HolidayCalendar value={d.businessHours.holidays ?? []} onChange={(h) => up("businessHours", { ...d.businessHours, holidays: h })} />
                </>
              ) : null}
            </div>
          </Row>
        </TabsContent>

        <TabsContent value="assign" className="max-w-4xl">
          <Row label="Automatic assignment" hint="Applies to new tickets that have no assignee">
            <Select value={d.assignmentMode} onValueChange={(v) => up("assignmentMode", v as SettingsView["assignmentMode"])}>
              <SelectTrigger className="max-w-sm" data-testid="select-assignment-mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Category owners only, otherwise leave unassigned</SelectItem>
                <SelectItem value="load_balanced">Category owners, then the agent with the fewest open tickets</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row label="Category owners" hint="New tickets in a category go to this person first">
            <div className="space-y-2">
              {catList.map((c) => (
                <div key={c} className="flex items-center gap-3">
                  <span className="w-40 truncate text-sm">{c}</span>
                  <Select
                    value={d.categoryAssignees[c] ? String(d.categoryAssignees[c]) : "none"}
                    onValueChange={(v) => {
                      const next = { ...d.categoryAssignees };
                      if (v === "none") delete next[c];
                      else next[c] = Number(v);
                      up("categoryAssignees", next);
                    }}
                  >
                    <SelectTrigger className="h-8 w-56" data-testid={`select-owner-${c}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No owner</SelectItem>
                      {activeAgents.map((a) => (
                        <SelectItem key={a.id} value={String(a.id)}>
                          {a.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          </Row>
        </TabsContent>

        <TabsContent value="snipeit" className="max-w-4xl">
          <Row label="Snipe-IT URL" hint="Base address, for example https://assets.example.org">
            <Input value={d.snipeitUrl} onChange={(e) => up("snipeitUrl", e.target.value)} placeholder="https://snipeit.example.org" data-testid="input-snipeit-url" />
          </Row>
          <Row label="API token" hint="Snipe-IT: your name > Manage API Keys > Create New Token. Use an account that can view assets and users.">
            <SecretInput
              isSet={d.snipeitTokenSet}
              value={secrets.snipeitToken}
              onChange={(v) => setSecrets({ ...secrets, snipeitToken: v })}
              onClear={() => setSecrets({ ...secrets, snipeitToken: "__clear__" })}
              placeholder="Paste the personal access token"
              testid="input-snipeit-token"
            />
          </Row>
          <Row label="Write ticket notes to Snipe-IT" hint="Adds a note to the asset history when a linked ticket is opened or resolved. Needs Snipe-IT 8.3 or newer.">
            <Toggle checked={d.snipeitWriteNotes} onChange={(v) => up("snipeitWriteNotes", v)} label={d.snipeitWriteNotes ? "On" : "Off"} testid="switch-snipeit-notes" />
          </Row>
          <Row label="Connection">
            <Button variant="outline" size="sm" onClick={() => test.mutate("snipeit")} disabled={test.isPending} data-testid="button-test-snipeit">
              <PlugZap /> Test connection
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">Save first if you changed the URL or token.</p>
          </Row>
        </TabsContent>

        <TabsContent value="teams" className="max-w-4xl">
          <Row label="Channel alerts (Workflows webhook)" hint="In Teams: channel ... > Workflows > Send webhook alerts to a channel. Paste the URL it gives you.">
            <SecretInput
              isSet={d.teamsWebhookUrlSet}
              value={secrets.teamsWebhookUrl}
              onChange={(v) => setSecrets({ ...secrets, teamsWebhookUrl: v })}
              onClear={() => setSecrets({ ...secrets, teamsWebhookUrl: "__clear__" })}
              placeholder="https://...powerplatform.com/... or logic.azure.com/..."
              testid="input-teams-webhook"
            />
            {d.teamsWebhookUrlSet ? <p className="mt-1 text-xs text-muted-foreground">Currently posting to {d.teamsWebhookUrlHint}</p> : null}
          </Row>
          <Row label="Post a card when">
            <div className="grid gap-2 sm:grid-cols-2">
              <Toggle checked={d.teamsNotifyCreated} onChange={(v) => up("teamsNotifyCreated", v)} label="A non-email ticket is created" testid="switch-teams-created" />
              <Toggle checked={d.teamsNotifyEmail} onChange={(v) => up("teamsNotifyEmail", v)} label="An email opens a ticket" testid="switch-teams-email" />
              <Toggle checked={d.teamsNotifyWorkflow} onChange={(v) => up("teamsNotifyWorkflow", v)} label="A workflow step is ready for a team (posts to the team's own channel if one is set under Support teams)" testid="switch-teams-workflow" />
              <Toggle checked={d.teamsNotifyAssigned} onChange={(v) => up("teamsNotifyAssigned", v)} label="A ticket is assigned" testid="switch-teams-assigned" />
              <Toggle checked={d.teamsNotifyReplies} onChange={(v) => up("teamsNotifyReplies", v)} label="A requester replies" testid="switch-teams-replies" />
              <Toggle checked={d.teamsNotifyResolved} onChange={(v) => up("teamsNotifyResolved", v)} label="A ticket is resolved" testid="switch-teams-resolved" />
              <Toggle checked={d.teamsNotifyFeedback} onChange={(v) => up("teamsNotifyFeedback", v)} label="A requester rates a ticket Not good or reopens it" testid="switch-teams-feedback" />
              <Toggle checked={d.teamsNotifySla} onChange={(v) => up("teamsNotifySla", v)} label="An SLA is at risk or breached" testid="switch-teams-sla" />
            </div>
          </Row>
          <Row label="Test">
            <Button variant="outline" size="sm" onClick={() => test.mutate("teams")} disabled={test.isPending} data-testid="button-test-teams">
              <Send /> Send test card
            </Button>
          </Row>
          <Row label="Create tickets from Teams (outgoing webhook)" hint="Team ... > Manage team > Apps > Create an outgoing webhook. Use this callback URL, then paste the security token Teams shows you.">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded border bg-muted px-2 py-1.5 font-mono text-xs" data-testid="text-outgoing-url">
                  {base}/api/teams/outgoing
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => {
                    navigator.clipboard?.writeText(`${base}/api/teams/outgoing`);
                    toast({ title: "Callback URL copied" });
                  }}
                  aria-label="Copy callback URL"
                  data-testid="button-copy-outgoing"
                >
                  <Copy />
                </Button>
              </div>
              <SecretInput
                isSet={d.teamsOutgoingSecretSet}
                value={secrets.teamsOutgoingSecret}
                onChange={(v) => setSecrets({ ...secrets, teamsOutgoingSecret: v })}
                onClear={() => setSecrets({ ...secrets, teamsOutgoingSecret: "__clear__" })}
                placeholder="Security token from Teams"
                testid="input-teams-secret"
              />
              <p className="text-xs text-muted-foreground">
                Staff then type <span className="font-mono">@HelpDesk printer on 2nd floor is jammed</span> in the channel. <span className="font-mono">@HelpDesk status 42</span> checks a ticket. Requires HTTPS.
              </p>
            </div>
          </Row>
        </TabsContent>

        <TabsContent value="api" className="max-w-4xl">
          <Row label="API key" hint="For Power Automate, scripts or monitoring tools. Send it in the X-API-Key header.">
            <div className="space-y-2">
              <p className="text-sm">{d.apiKeySet ? "A key is set. Generating a new one replaces it." : "No key yet."}</p>
              <Button variant="outline" size="sm" onClick={() => genKey.mutate()} disabled={genKey.isPending} data-testid="button-generate-key">
                <KeyRound /> {d.apiKeySet ? "Regenerate key" : "Generate key"}
              </Button>
              {newKey ? (
                <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-500/40 dark:bg-amber-500/10">
                  <p className="text-xs font-medium">Copy this now. It will not be shown again.</p>
                  <code className="block break-all font-mono text-xs" data-testid="text-new-api-key">
                    {newKey}
                  </code>
                </div>
              ) : null}
            </div>
          </Row>
          <Row label="Documentation"><ApiDocs base={base} /></Row>
        </TabsContent>
      </Tabs>
    </div>
  );
}
