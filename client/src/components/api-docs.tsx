import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

type Op = { summary: string; description?: string; parameters?: { name: string; in: string; description?: string }[] };
type Spec = { paths: Record<string, Record<string, Op>>; servers: { url: string }[] };

const SAMPLES: Record<string, string> = {
  "Bash (openssl)": `# SECRET is the signing secret, TS and SIG come from the request headers, BODY is the raw request body
EXPECTED="sha256=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')"
[ "$EXPECTED" = "$SIG" ] && echo valid || echo invalid`,
  "Node.js": `import crypto from "node:crypto";
// raw is the request body exactly as received (a string or Buffer), not re-encoded JSON
export function valid(raw, headers, secret) {
  const ts = headers["x-helpdesk-timestamp"];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // reject old messages
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(ts + "." + raw).digest("hex");
  const got = headers["x-helpdesk-signature"] || "";
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}`,
  Python: `import hmac, hashlib, time

def valid(raw: bytes, headers: dict, secret: str) -> bool:
    ts = headers["X-Helpdesk-Timestamp"]
    if abs(time.time() - int(ts)) > 300:  # reject old messages
        return False
    want = "sha256=" + hmac.new(secret.encode(), ts.encode() + b"." + raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(want, headers["X-Helpdesk-Signature"])`,
  PowerShell: `function Test-Signature($Raw, $Ts, $Sig, $Secret) {
  $h = [System.Security.Cryptography.HMACSHA256]::new([Text.Encoding]::UTF8.GetBytes($Secret))
  $hash = ($h.ComputeHash([Text.Encoding]::UTF8.GetBytes("$Ts.$Raw")) | ForEach-Object { $_.ToString("x2") }) -join ""
  return ("sha256=$hash" -eq $Sig)
}`,
};

export function ApiDocs({ base }: { base: string }) {
  const { data } = useQuery<Spec>({ queryKey: ["/api/v1/openapi.json"] });
  const [lang, setLang] = useState("Bash (openssl)");
  const ops = Object.entries(data?.paths ?? {}).flatMap(([path, m]) => Object.entries(m).map(([method, op]) => ({ path, method: method.toUpperCase(), op })));
  return (
    <div className="space-y-5" data-testid="api-docs">
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Endpoint reference</h3>
        <p className="text-xs text-muted-foreground">Send your key in the X-API-Key header, or as a Bearer token. Machine readable description: <a className="text-primary underline" href={`${base}/api/v1/openapi.json`} target="_blank" rel="noopener noreferrer">openapi.json</a> (it holds no ticket data, so no key is needed). Keys can read tickets flagged CJIS when asked for by number, so keep them secret.</p>
        <ul className="divide-y rounded-lg border text-sm">
          {ops.map(({ path, method, op }) => (
            <li key={method + path} className="p-2.5" data-testid={`api-op-${method}-${path}`}>
              <div className="flex flex-wrap items-baseline gap-2"><span className="w-14 font-mono text-xs font-semibold">{method}</span><code className="font-mono text-xs">{path}</code></div>
              <p className="text-xs">{op.summary}{op.description ? `. ${op.description}` : ""}</p>
              {!!op.parameters?.filter((p) => p.in === "query").length && <p className="text-xs text-muted-foreground">Filters: {op.parameters.filter((p) => p.in === "query").map((p) => p.name).join(", ")}</p>}
            </li>
          ))}
        </ul>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Examples</h3>
        <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-relaxed">{`# Open tickets with a tag, newest first
curl -H "X-API-Key: $KEY" "${base}/api/v1/tickets?status=open_all&tag=onboarding&limit=20"

# Create a ticket with a tag and a custom field
curl -X POST ${base}/api/v1/tickets -H "X-API-Key: $KEY" -H "Content-Type: application/json" \\
  -d '{"subject":"New hire laptop","requesterEmail":"hr@example.org","tags":["onboarding"],"customFields":{"start_date":"2027-01-05"}}'

# Change status, replace tags, clear a field
curl -X PATCH ${base}/api/v1/tickets/42 -H "X-API-Key: $KEY" -H "Content-Type: application/json" \\
  -d '{"status":"pending","tags":["onboarding","laptop"],"customFields":{"start_date":null}}'`}</pre>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-semibold">Checking a webhook signature</h3>
        <p className="text-xs text-muted-foreground">Every webhook call carries X-Helpdesk-Event, X-Helpdesk-Delivery, X-Helpdesk-Timestamp and X-Helpdesk-Signature. The signature is sha256= followed by the hex HMAC SHA-256 of the timestamp, a dot, and the raw body, using the signing secret. Compare in constant time and reject messages older than five minutes.</p>
        <div className="flex flex-wrap gap-1.5">{Object.keys(SAMPLES).map((l) => <button key={l} type="button" onClick={() => setLang(l)} className={`rounded-md border px-2 py-1 text-xs ${lang === l ? "bg-primary text-primary-foreground" : "bg-background"}`}>{l}</button>)}</div>
        <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-relaxed" data-testid="webhook-sample">{SAMPLES[lang]}</pre>
        <pre className="overflow-x-auto rounded-md border bg-muted p-3 font-mono text-xs leading-relaxed">{`Example body
{"event":"ticket.status_changed","createdAt":"2026-12-12T15:04:05.000Z",
 "ticket":{"id":42,"subject":"Printer jam","status":"pending","priority":"high","type":"incident",
           "category":"Printer","team":"Help desk","assignee":"Terry Tech","tags":["floor-2"],"url":"${base}/#/tickets/42"},
 "change":{"from":"open","to":"pending"}}`}</pre>
      </div>
    </div>
  );
}
