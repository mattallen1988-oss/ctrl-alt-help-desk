// Identity and endpoint settings that an admin can enter in the app (Settings > Identity & devices)
// instead of editing the server environment. Saved settings override the matching environment variables.
// Secrets are encrypted at rest with the same key as the saved email password.
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, userStore } from "./storage";
import { audit } from "./audit";
import { seal, unseal } from "./mail-config";
import { resetIntune } from "./workspace-features";

sqlite.exec(`CREATE TABLE IF NOT EXISTS identity_config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);

const KEYS = [
  "ENTRA_TENANT_ID", "ENTRA_CLIENT_ID", "ENTRA_CLIENT_SECRET", "ENTRA_REDIRECT_URI", "ENTRA_AGENT_BINDINGS",
  "INTUNE_TENANT_ID", "INTUNE_CLIENT_ID", "INTUNE_CLIENT_SECRET", "REMOTE_SUPPORT_URL",
] as const;
const original: Record<string, string | undefined> = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const LOGIN = () => process.env.MS_LOGIN_BASE || "https://login.microsoftonline.com";
const GRAPH = () => process.env.MS_GRAPH_BASE || "https://graph.microsoft.com";
const GUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const CALLBACK = "/api/auth/entra/callback";

const guid = z.string().trim().refine((v) => v === "" || GUID.test(v), "must be a GUID like 11111111-2222-3333-4444-555555555555");
const schema = z.object({
  entraTenant: guid.default(""), entraClient: guid.default(""), entraSecret: z.string().max(500).optional(),
  entraRedirect: z.string().trim().max(300).default(""),
  intuneTenant: guid.default(""), intuneClient: guid.default(""), intuneSecret: z.string().max(500).optional(),
  supportUrl: z.string().trim().max(300).default(""),
  // Local agent ID -> Entra user object ID. Blank means "not linked".
  links: z.record(z.string(), z.string().trim().max(60)).default({}),
});
type Cfg = Omit<z.infer<typeof schema>, "entraSecret" | "intuneSecret">;

const get = (k: string) => (sqlite.prepare("SELECT value FROM identity_config WHERE key=?").get(k) as { value: string } | undefined)?.value;
const put = (k: string, v: string) => sqlite.prepare("INSERT INTO identity_config(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, v);

function saved() {
  const raw = get("config");
  if (!raw) return null;
  try { return { cfg: JSON.parse(raw) as Cfg, entra: unseal(get("entraSecret") || ""), intune: unseal(get("intuneSecret") || "") }; } catch { return null; }
}
function bindingsFromEnv(): Record<string, string> {
  try { const b = JSON.parse(original.ENTRA_AGENT_BINDINGS || "{}"); return Object.fromEntries(Object.entries(b).map(([oid, id]) => [String(id), oid])); } catch { return {}; }
}
function fromEnv(): Cfg & { _entra: string; _intune: string } {
  return {
    entraTenant: original.ENTRA_TENANT_ID || "", entraClient: original.ENTRA_CLIENT_ID || "", entraRedirect: original.ENTRA_REDIRECT_URI || "",
    intuneTenant: original.INTUNE_TENANT_ID || "", intuneClient: original.INTUNE_CLIENT_ID || "", supportUrl: original.REMOTE_SUPPORT_URL || "",
    links: bindingsFromEnv(), _entra: original.ENTRA_CLIENT_SECRET || "", _intune: original.INTUNE_CLIENT_SECRET || "",
  };
}
function apply(c: Cfg, entraSecret: string, intuneSecret: string) {
  const e = process.env as Record<string, string | undefined>;
  e.ENTRA_TENANT_ID = c.entraTenant; e.ENTRA_CLIENT_ID = c.entraClient; e.ENTRA_CLIENT_SECRET = entraSecret; e.ENTRA_REDIRECT_URI = c.entraRedirect;
  e.INTUNE_TENANT_ID = c.intuneTenant; e.INTUNE_CLIENT_ID = c.intuneClient; e.INTUNE_CLIENT_SECRET = intuneSecret; e.REMOTE_SUPPORT_URL = c.supportUrl;
  const map: Record<string, number> = {};
  for (const [id, oid] of Object.entries(c.links)) if (oid && Number.isInteger(Number(id))) map[oid.toLowerCase()] = Number(id);
  e.ENTRA_AGENT_BINDINGS = JSON.stringify(map);
  resetIntune();
}
function restore() {
  for (const k of KEYS) { if (original[k] === undefined) delete process.env[k]; else process.env[k] = original[k]; }
  resetIntune();
}
export function loadIdentityConfig() {
  const s = saved();
  if (s) apply(s.cfg, s.entra ?? "", s.intune ?? "");
}

/** Turn a Microsoft sign-in error into a sentence an admin can act on. */
function explain(status: number, body: any): string {
  const d = String(body?.error_description || "");
  if (/AADSTS700016/.test(d)) return "Microsoft does not know this client ID in this tenant. Check the Application (client) ID.";
  if (/AADSTS7000215|AADSTS7000222|AADSTS50012/.test(d)) return "The client secret is wrong or expired. Create a new secret in the app registration and paste its Value, not its Secret ID.";
  if (/AADSTS90002|AADSTS900023/.test(d)) return "Microsoft does not know this tenant ID. Check the Directory (tenant) ID.";
  return `Microsoft returned HTTP ${status}. Check the tenant ID, client ID and secret.`;
}
type Result = { ok: boolean; message: string };
async function token(tenant: string, client: string, secret: string): Promise<{ ok: true; token: string } | { ok: false; message: string }> {
  try {
    const r = await fetch(`${LOGIN()}/${encodeURIComponent(tenant)}/oauth2/v2.0/token`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ client_id: client, client_secret: secret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return { ok: false, message: explain(r.status, j) };
    return { ok: true, token: j.access_token };
  } catch { return { ok: false, message: "Cannot reach Microsoft. Check the server network." }; }
}
async function testEntra(c: Cfg, secret: string): Promise<Result> {
  if (!c.entraTenant || !c.entraClient) return { ok: false, message: "Enter the tenant ID and client ID." };
  if (!secret) return { ok: false, message: "Enter the client secret." };
  try {
    const u = new URL(c.entraRedirect);
    if (u.protocol !== "https:" || u.pathname !== CALLBACK || u.search || u.hash) throw Error();
  } catch { return { ok: false, message: `The redirect address must be https and end with ${CALLBACK}.` }; }
  const t = await token(c.entraTenant, c.entraClient, secret);
  if (!t.ok) return t;
  return { ok: true, message: `The tenant, client ID and secret are valid. In the app registration, add this redirect URI (Web platform): ${c.entraRedirect}` };
}
async function testIntune(c: Cfg, secret: string): Promise<Result> {
  if (!c.intuneTenant || !c.intuneClient) return { ok: false, message: "Enter the tenant ID and client ID." };
  if (!secret) return { ok: false, message: "Enter the client secret." };
  const t = await token(c.intuneTenant, c.intuneClient, secret);
  if (!t.ok) return t;
  try {
    const r = await fetch(`${GRAPH()}/v1.0/deviceManagement/managedDevices?$top=1&$select=id`, { redirect: "error", signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${t.token}` } });
    if (r.status === 401 || r.status === 403) return { ok: false, message: "Signed in, but Intune refused the request. Grant the DeviceManagementManagedDevices.Read.All application permission and give admin consent." };
    if (!r.ok) return { ok: false, message: `Signed in, but the device lookup returned HTTP ${r.status}.` };
    return { ok: true, message: "Signed in and able to read managed devices." };
  } catch { return { ok: false, message: "Cannot reach Microsoft Graph. Check the server network." }; }
}
function testSupport(c: Cfg): Result {
  try {
    const u = new URL(c.supportUrl);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) throw Error();
    return { ok: true, message: "The address is valid. It opens when an agent chooses Continue to support console." };
  } catch { return { ok: false, message: "Use an https address with no login details, no query string and no #." }; }
}

export function registerIdentityConfig(app: Express, admin: RequestHandler) {
  const view = () => {
    const s = saved(), env = fromEnv();
    const { _entra, _intune, ...envCfg } = env;
    const cfg = s ? s.cfg : envCfg;
    const agents = userStore.list().filter((u) => u.role === "agent" || u.role === "admin").map((u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, oid: cfg.links[String(u.id)] || "" }));
    return {
      source: s ? "app" : "environment", config: cfg, agents,
      entraSecretSet: s ? !!s.entra : !!_entra, intuneSecretSet: s ? !!s.intune : !!_intune,
      secretLost: !!s && ((get("entraSecret") && s.entra === null) || (get("intuneSecret") && s.intune === null)),
      defaultRedirect: "",
    };
  };
  function resolve(body: unknown): { ok: false; error: string } | { ok: true; c: Cfg; entra: string; intune: string } {
    const p = schema.safeParse(body);
    if (!p.success) { const i = p.error.issues[0]; return { ok: false, error: `${i?.path.join(".") || "input"}: ${i?.message}` }; }
    const { entraSecret, intuneSecret, ...c } = p.data;
    const s = saved(), env = fromEnv();
    const entra = entraSecret || (s ? s.entra ?? "" : env._entra);
    const intune = intuneSecret || (s ? s.intune ?? "" : env._intune);
    const links: Record<string, string> = {};
    const seen = new Set<string>();
    for (const [id, oid] of Object.entries(c.links)) {
      if (!oid) continue;
      if (!GUID.test(oid)) return { ok: false, error: `links: The object ID for agent ${id} must be a GUID` };
      if (!userStore.get(Number(id))) return { ok: false, error: `links: Agent ${id} does not exist` };
      if (seen.has(oid.toLowerCase())) return { ok: false, error: "links: The same Microsoft account is linked to two agents" };
      seen.add(oid.toLowerCase()); links[id] = oid.toLowerCase();
    }
    c.links = links;
    if (c.entraRedirect) {
      try { const u = new URL(c.entraRedirect); if (u.protocol !== "https:" || u.pathname !== CALLBACK || u.search || u.hash || u.username) throw Error(); }
      catch { return { ok: false, error: `entraRedirect: Must be https and end with ${CALLBACK}` }; }
    }
    if (c.supportUrl && !testSupport(c).ok) return { ok: false, error: "supportUrl: Use an https address with no login details, query string or #" };
    if ((c.entraTenant || c.entraClient) && !(c.entraTenant && c.entraClient && entra && c.entraRedirect)) return { ok: false, error: "entraTenant: Sign-in needs the tenant ID, client ID, secret and redirect address together" };
    if ((c.intuneTenant || c.intuneClient) && !(c.intuneTenant && c.intuneClient && intune)) return { ok: false, error: "intuneTenant: Intune needs the tenant ID, client ID and secret together" };
    return { ok: true, c: c as Cfg, entra, intune };
  }

  app.get("/api/settings/identity-config", admin, (_req, res) => res.json(view()));

  app.post("/api/settings/identity-config/test", admin, async (req, res) => {
    const section = String(req.body?.section || "");
    const r = resolve(req.body?.form);
    if (!r.ok) return res.status(400).json({ message: r.error });
    if (section === "entra") return res.json(await testEntra(r.c, r.entra));
    if (section === "intune") return res.json(await testIntune(r.c, r.intune));
    if (section === "support") return res.json(testSupport(r.c));
    res.status(400).json({ message: "section: Unknown section" });
  });

  app.put("/api/settings/identity-config", admin, (req, res) => {
    const r = resolve(req.body);
    if (!r.ok) return res.status(400).json({ message: r.error });
    put("config", JSON.stringify(r.c)); put("entraSecret", seal(r.entra)); put("intuneSecret", seal(r.intune));
    apply(r.c, r.entra, r.intune);
    const changed = [req.body?.entraSecret && "Entra secret changed", req.body?.intuneSecret && "Intune secret changed"].filter(Boolean).join("; ");
    audit(req.user ?? null, "identity.config", `Entra ${r.c.entraClient ? "on" : "off"}; Intune ${r.c.intuneClient ? "on" : "off"}; support ${r.c.supportUrl ? "on" : "off"}; ${Object.keys(r.c.links).length} agent link(s)${changed ? "; " + changed : ""}`, req.ip ?? "");
    res.json(view());
  });

  app.delete("/api/settings/identity-config", admin, (req, res) => {
    sqlite.prepare("DELETE FROM identity_config").run();
    restore();
    audit(req.user ?? null, "identity.config.reset", "Saved identity settings removed; server settings in use", req.ip ?? "");
    res.json(view());
  });
}
