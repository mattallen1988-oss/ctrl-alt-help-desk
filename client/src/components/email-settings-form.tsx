import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { api, queryClient } from "@/lib/queryClient";

type Cfg = {
  provider: "imap" | "graph"; preset: "icloud" | "gmail" | "other"; address: string; receive: boolean; send: boolean; login: string; folder: string;
  imapHost: string; imapPort: number; imapSecure: boolean; smtpHost: string; smtpPort: number; smtpSecure: boolean; smtpLogin: string; fromName: string;
  tenant: string; client: string;
};
type View = { source: "app" | "environment"; config: Cfg; passwordSet: boolean; secretSet: boolean; passwordLost: boolean; sendReady: boolean };
type Test = Record<string, { ok: boolean; message: string; user?: string }>;
const path = "/api/settings/email-config";
const PRESETS: Record<string, Partial<Cfg>> = {
  icloud: { imapHost: "imap.mail.me.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.mail.me.com", smtpPort: 587, smtpSecure: false },
  gmail: { imapHost: "imap.gmail.com", imapPort: 993, imapSecure: true, smtpHost: "smtp.gmail.com", smtpPort: 587, smtpSecure: false },
};
const HINT: Record<string, string> = {
  icloud: "iCloud needs an app password from account.apple.com (Sign-In and Security). For a custom domain address, use the primary @icloud.com address as the login name.",
  gmail: "Gmail needs two-step verification and an app password from your Google account.",
  other: "Use the server names from your mail provider. Most providers need an app password.",
};
const field = "flex h-9 w-full rounded-md border border-input bg-background px-2 text-sm";
const Label = ({ t, children }: { t: string; children: React.ReactNode }) => <label className="block space-y-1 text-sm"><span className="font-medium">{t}</span>{children}</label>;

export function EmailSettingsForm() {
  const q = useQuery<View>({ queryKey: [path] });
  const [c, setC] = useState<Cfg | null>(null);
  const [password, setPassword] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [test, setTest] = useState<Test | null>(null);
  const [adv, setAdv] = useState(false);
  useEffect(() => { if (q.data && !c) setC(q.data.config); }, [q.data, c]);
  if (!q.data || !c) return <p className="py-3 text-sm">{q.error ? q.error.message : "Loading email settings…"}</p>;
  const v = q.data;
  const set = (p: Partial<Cfg>) => { setC({ ...c, ...p }); setMsg(null); setTest(null); };
  const body = () => ({ ...c, password: password || undefined, secret: secret || undefined });
  const fail = (e: unknown) => setMsg({ ok: false, text: (e as Error).message.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, "") });
  async function run(name: string, fn: () => Promise<void>) { setBusy(name); setMsg(null); try { await fn(); } catch (e) { fail(e); } finally { setBusy(""); } }
  const pick = (p: string) => set({ preset: p as Cfg["preset"], ...(PRESETS[p] || {}) });
  const pw = v.passwordSet && !password;

  const doTest = () => run("test", async () => {
    const t = await api<Test>("POST", path + "/test", body());
    setTest(t);
    const next: Partial<Cfg> = {};
    if (t.imap?.ok && t.imap.user) next.login = t.imap.user;
    if (t.smtp?.ok && t.smtp.user && t.smtp.user !== (next.login || c.login || c.address)) next.smtpLogin = t.smtp.user;
    if (Object.keys(next).length) setC((x) => (x ? { ...x, ...next } : x));
  });
  const doSave = () => run("save", async () => {
    const d = await api<View>("PUT", path, body());
    queryClient.setQueryData([path], d); setC(d.config); setPassword(""); setSecret(""); setTest(null);
    queryClient.invalidateQueries({ queryKey: ["/api/settings/email-intake"] });
    setMsg({ ok: true, text: "Saved. The new settings are in use now." });
  });
  const doSend = () => run("send", async () => {
    const r = await api<{ result: string; to: string; error: string }>("POST", path + "/send-test", {});
    setMsg(r.result === "sent" ? { ok: true, text: `Test email sent to ${r.to}.` } : { ok: false, text: r.error || "The test email was not sent." });
  });
  const doReset = () => run("reset", async () => {
    if (!window.confirm("Remove the saved email settings and go back to the server environment settings?")) return;
    const d = await api<View>("DELETE", path);
    queryClient.setQueryData([path], d); setC(d.config); setPassword(""); setSecret(""); setTest(null);
    queryClient.invalidateQueries({ queryKey: ["/api/settings/email-intake"] });
    setMsg({ ok: true, text: "Saved settings removed. The server environment settings are in use." });
  });

  return (
    <section className="space-y-4 rounded-md border p-4" data-testid="email-settings-form">
      <header>
        <h2 className="font-semibold">Email settings</h2>
        <p className="text-sm text-muted-foreground">{v.source === "app" ? "These settings were saved in the app." : "Showing the settings from the server environment. Saving here replaces them."}</p>
      </header>
      {v.passwordLost && <p className="text-sm text-destructive" role="alert">The saved password cannot be read on this server, for example after a restore. Enter it again and save.</p>}
      <div className="grid gap-3 md:grid-cols-2">
        <Label t="Mail service">
          <select className={field} value={c.provider === "graph" ? "graph" : c.preset} onChange={(e) => (e.target.value === "graph" ? set({ provider: "graph" }) : (set({ provider: "imap" }), pick(e.target.value)))} data-testid="select-mail-service">
            <option value="icloud">iCloud Mail</option><option value="gmail">Gmail</option><option value="other">Other (IMAP and SMTP)</option><option value="graph">Microsoft 365 (Graph)</option>
          </select>
        </Label>
        <Label t="Help desk email address"><Input value={c.address} onChange={(e) => set({ address: e.target.value })} placeholder="helpdesk@example.org" data-testid="input-mail-address" /></Label>
        {c.provider === "imap" ? <>
          <Label t={c.preset === "icloud" ? "Login name (your @icloud.com address)" : "Login name"}><Input value={c.login} onChange={(e) => set({ login: e.target.value })} placeholder={c.address || "Same as the address"} autoComplete="off" data-testid="input-mail-login" /></Label>
          <Label t="App password"><Input type="password" value={password} onChange={(e) => { setPassword(e.target.value); setMsg(null); }} placeholder={pw ? "Saved. Leave blank to keep it" : "Paste the app password"} autoComplete="new-password" data-testid="input-mail-password" /></Label>
        </> : <>
          <Label t="Tenant ID"><Input value={c.tenant} onChange={(e) => set({ tenant: e.target.value })} autoComplete="off" /></Label>
          <Label t="Client ID"><Input value={c.client} onChange={(e) => set({ client: e.target.value })} autoComplete="off" /></Label>
          <Label t="Client secret"><Input type="password" value={secret} onChange={(e) => { setSecret(e.target.value); setMsg(null); }} placeholder={v.secretSet && !secret ? "Saved. Leave blank to keep it" : "Paste the client secret"} autoComplete="new-password" /></Label>
        </>}
      </div>
      <p className="text-xs text-muted-foreground">{c.provider === "graph" ? "Needs an Entra app registration with Mail.Read and Mail.Send scoped to this mailbox. Ask a Microsoft admin." : HINT[c.preset]}</p>
      <div className="flex flex-wrap gap-6">
        <label className="flex items-center gap-2 text-sm"><Switch checked={c.receive} onCheckedChange={(x) => set({ receive: x })} data-testid="switch-mail-receive" />Open tickets from incoming email</label>
        <label className="flex items-center gap-2 text-sm"><Switch checked={c.send} onCheckedChange={(x) => set({ send: x })} data-testid="switch-mail-send" />Send replies and alerts by email</label>
      </div>
      {c.receive && c.provider === "imap" && <p className="text-xs text-muted-foreground">The help desk reads every new message in the folder below and turns it into a ticket. Use a dedicated mailbox, or a folder that only holds help desk mail. Existing mail is not imported.</p>}
      {c.provider === "imap" && <>
        <button type="button" className="text-sm underline" onClick={() => setAdv(!adv)} aria-expanded={adv}>{adv ? "Hide advanced settings" : "Advanced settings"}</button>
        {adv && <div className="grid gap-3 md:grid-cols-2">
          <Label t="Incoming server (IMAP)"><Input value={c.imapHost} onChange={(e) => set({ imapHost: e.target.value })} /></Label>
          <div className="grid grid-cols-2 gap-3"><Label t="Port"><Input type="number" value={c.imapPort} onChange={(e) => set({ imapPort: Number(e.target.value) })} /></Label>
            <Label t="Security"><select className={field} value={c.imapSecure ? "ssl" : "plain"} onChange={(e) => set({ imapSecure: e.target.value === "ssl" })}><option value="ssl">SSL/TLS</option><option value="plain">STARTTLS or none</option></select></Label></div>
          <Label t="Outgoing server (SMTP)"><Input value={c.smtpHost} onChange={(e) => set({ smtpHost: e.target.value })} /></Label>
          <div className="grid grid-cols-2 gap-3"><Label t="Port"><Input type="number" value={c.smtpPort} onChange={(e) => set({ smtpPort: Number(e.target.value) })} /></Label>
            <Label t="Security"><select className={field} value={c.smtpSecure ? "ssl" : "starttls"} onChange={(e) => set({ smtpSecure: e.target.value === "ssl" })}><option value="starttls">STARTTLS (port 587)</option><option value="ssl">SSL/TLS (port 465)</option></select></Label></div>
          <Label t="Sending login name (if different)"><Input value={c.smtpLogin} onChange={(e) => set({ smtpLogin: e.target.value })} placeholder="Full email address" /></Label>
          <Label t="Sender name"><Input value={c.fromName} onChange={(e) => set({ fromName: e.target.value })} placeholder="Help Desk" /></Label>
          <Label t="Folder to read"><Input value={c.folder} onChange={(e) => set({ folder: e.target.value })} /></Label>
        </div>}
      </>}
      {test && <ul className="space-y-1 text-sm" role="status">{Object.entries(test).map(([k, r]) => <li key={k} className={r.ok ? "" : "text-destructive"}><strong>{k === "imap" ? "Incoming" : k === "smtp" ? "Outgoing" : "Microsoft 365"}:</strong> {r.ok ? "OK. " : "Failed. "}{r.message}</li>)}</ul>}
      {msg && <p className={msg.ok ? "text-sm" : "text-sm text-destructive"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!!busy} onClick={doTest} data-testid="button-mail-test">{busy === "test" ? "Testing…" : "Test connection"}</Button>
        <Button size="sm" disabled={!!busy} onClick={doSave} data-testid="button-mail-save">{busy === "save" ? "Saving…" : "Save"}</Button>
        <Button size="sm" variant="outline" disabled={!!busy || !v.sendReady} onClick={doSend} data-testid="button-mail-send-test">{busy === "send" ? "Sending…" : "Send test email to me"}</Button>
        {v.source === "app" && <Button size="sm" variant="ghost" disabled={!!busy} onClick={doReset}>Use server settings</Button>}
      </div>
      <p className="text-xs text-muted-foreground">The password is stored encrypted and is never shown again. Backups contain it in encrypted form only.</p>
    </section>
  );
}
