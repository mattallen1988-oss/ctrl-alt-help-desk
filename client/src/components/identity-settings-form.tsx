import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, queryClient } from "@/lib/queryClient";

type Cfg = {
  entraTenant: string; entraClient: string; entraRedirect: string;
  intuneTenant: string; intuneClient: string; supportUrl: string; links: Record<string, string>;
};
type Agent = { id: number; name: string; email: string; role: string; active: boolean; oid: string };
type View = { source: "app" | "environment"; config: Cfg; agents: Agent[]; entraSecretSet: boolean; intuneSecretSet: boolean; secretLost: boolean };
type Result = { ok: boolean; message: string };
const path = "/api/settings/identity-config";
const callback = "/api/auth/entra/callback";
const Label = ({ t, children }: { t: string; children: React.ReactNode }) => <label className="block space-y-1 text-sm"><span className="font-medium">{t}</span>{children}</label>;

export function IdentitySettingsForm() {
  const q = useQuery<View>({ queryKey: [path] });
  const [c, setC] = useState<Cfg | null>(null);
  const [entraSecret, setEntraSecret] = useState("");
  const [intuneSecret, setIntuneSecret] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tests, setTests] = useState<Record<string, Result>>({});
  useEffect(() => { if (q.data && !c) setC({ ...q.data.config, entraRedirect: q.data.config.entraRedirect || window.location.origin + callback }); }, [q.data, c]);
  if (!q.data || !c) return <p className="py-3 text-sm">{q.error ? q.error.message : "Loading identity settings…"}</p>;
  const v = q.data;
  const set = (p: Partial<Cfg>) => { setC({ ...c, ...p }); setMsg(null); setTests({}); };
  const body = () => ({ ...c, entraSecret: entraSecret || undefined, intuneSecret: intuneSecret || undefined });
  const fail = (e: unknown) => setMsg({ ok: false, text: (e as Error).message.replace(/^\d+:\s*/, "").replace(/^[a-zA-Z.]+:\s*/, "") });
  async function run(name: string, fn: () => Promise<void>) { setBusy(name); setMsg(null); try { await fn(); } catch (e) { fail(e); } finally { setBusy(""); } }
  const doTest = (section: string) => run("test-" + section, async () => {
    const r = await api<Result>("POST", path + "/test", { section, form: body() });
    setTests({ [section]: r });
  });
  const refresh = (d: View) => {
    queryClient.setQueryData([path], d); setC({ ...d.config, entraRedirect: d.config.entraRedirect || window.location.origin + callback });
    setEntraSecret(""); setIntuneSecret(""); setTests({});
    queryClient.invalidateQueries({ queryKey: ["/api/integrations/status"] });
    queryClient.invalidateQueries({ queryKey: ["/api/public/config"] });
  };
  const doSave = () => run("save", async () => { refresh(await api<View>("PUT", path, body())); setMsg({ ok: true, text: "Saved. The new settings are in use now." }); });
  const doReset = () => run("reset", async () => {
    if (!window.confirm("Remove the saved identity settings and go back to the server environment settings?")) return;
    refresh(await api<View>("DELETE", path)); setMsg({ ok: true, text: "Saved settings removed. The server environment settings are in use." });
  });
  const link = (id: number, oid: string) => set({ links: { ...c.links, [String(id)]: oid } });
  const Test = ({ k }: { k: string }) => tests[k] ? <p className={tests[k].ok ? "text-sm" : "text-sm text-destructive"} role="status">{tests[k].ok ? "OK. " : "Failed. "}{tests[k].message}</p> : null;
  const testBtn = (k: string) => <Button size="sm" variant="outline" disabled={!!busy} onClick={() => doTest(k)} data-testid={`button-identity-test-${k}`}>{busy === "test-" + k ? "Testing…" : "Test"}</Button>;

  return (
    <section className="space-y-5 rounded-md border p-4" data-testid="identity-settings-form">
      <header>
        <h2 className="font-semibold">Identity and endpoint settings</h2>
        <p className="text-sm text-muted-foreground">{v.source === "app" ? "These settings were saved in the app." : "Showing the settings from the server environment. Saving here replaces them."} Leave a section empty to keep it turned off.</p>
      </header>
      {v.secretLost && <p className="text-sm text-destructive" role="alert">A saved secret cannot be read on this server, for example after a restore. Enter it again and save.</p>}

      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Microsoft sign-in (Entra)</h3>
        <p className="text-xs text-muted-foreground">Lets staff fill their details from Microsoft and lets agents sign in with Microsoft. A Microsoft admin creates an app registration (Web platform) with the delegated User.Read permission and adds the redirect address below.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Label t="Tenant ID"><Input value={c.entraTenant} onChange={(e) => set({ entraTenant: e.target.value })} autoComplete="off" data-testid="input-entra-tenant" /></Label>
          <Label t="Client ID"><Input value={c.entraClient} onChange={(e) => set({ entraClient: e.target.value })} autoComplete="off" data-testid="input-entra-client" /></Label>
          <Label t="Client secret"><Input type="password" value={entraSecret} onChange={(e) => { setEntraSecret(e.target.value); setMsg(null); }} placeholder={v.entraSecretSet && !entraSecret ? "Saved. Leave blank to keep it" : "Paste the secret Value"} autoComplete="new-password" data-testid="input-entra-secret" /></Label>
          <Label t="Redirect address"><Input value={c.entraRedirect} onChange={(e) => set({ entraRedirect: e.target.value })} data-testid="input-entra-redirect" /></Label>
        </div>
        <div className="flex gap-2">{testBtn("entra")}</div>
        <Test k="entra" />
      </div>

      {c.entraClient && <div className="space-y-3">
        <h3 className="text-sm font-semibold">Agents who can sign in with Microsoft</h3>
        <p className="text-xs text-muted-foreground">Paste each agent's Entra user object ID (Entra admin center, Users, the user, Object ID). Only linked, active agents can use Microsoft sign-in. Roles stay as set in the help desk.</p>
        <div className="space-y-2">
          {v.agents.map((a) => (
            <div key={a.id} className="grid items-center gap-2 md:grid-cols-[1fr_1.4fr]">
              <div className="text-sm"><strong>{a.name}</strong> <span className="text-muted-foreground">{a.email} ({a.role}{a.active ? "" : ", disabled"})</span></div>
              <Input value={c.links[String(a.id)] || ""} onChange={(e) => link(a.id, e.target.value)} placeholder="Object ID (optional)" autoComplete="off" aria-label={`Object ID for ${a.name}`} />
            </div>
          ))}
        </div>
      </div>}

      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Microsoft Intune device lookup</h3>
        <p className="text-xs text-muted-foreground">Shows the requester's managed devices on a ticket. Needs an app registration with the DeviceManagementManagedDevices.Read.All application permission and admin consent.</p>
        <div className="grid gap-3 md:grid-cols-2">
          <Label t="Tenant ID"><Input value={c.intuneTenant} onChange={(e) => set({ intuneTenant: e.target.value })} autoComplete="off" data-testid="input-intune-tenant" /></Label>
          <Label t="Client ID"><Input value={c.intuneClient} onChange={(e) => set({ intuneClient: e.target.value })} autoComplete="off" data-testid="input-intune-client" /></Label>
          <Label t="Client secret"><Input type="password" value={intuneSecret} onChange={(e) => { setIntuneSecret(e.target.value); setMsg(null); }} placeholder={v.intuneSecretSet && !intuneSecret ? "Saved. Leave blank to keep it" : "Paste the secret Value"} autoComplete="new-password" data-testid="input-intune-secret" /></Label>
        </div>
        <div className="flex gap-2">{testBtn("intune")}</div>
        <Test k="intune" />
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-semibold">Remote support console</h3>
        <p className="text-xs text-muted-foreground">The https address of your separate, secured console. No login details, query string or #. The help desk only opens it and adds a ticket note.</p>
        <Label t="Console address"><Input value={c.supportUrl} onChange={(e) => set({ supportUrl: e.target.value })} placeholder="https://support.example.org/" data-testid="input-support-url" /></Label>
        <div className="flex gap-2">{c.supportUrl && testBtn("support")}</div>
        <Test k="support" />
      </div>

      {msg && <p className={msg.ok ? "text-sm" : "text-sm text-destructive"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!!busy} onClick={doSave} data-testid="button-identity-save">{busy === "save" ? "Saving…" : "Save"}</Button>
        {v.source === "app" && <Button size="sm" variant="ghost" disabled={!!busy} onClick={doReset}>Use server settings</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Secrets are stored encrypted and are never shown again. Test checks the tenant, client ID and secret with Microsoft. It does not complete a user sign-in.</p>
    </section>
  );
}
