import { trimTrailingSlashes } from "./text";
// Diagnostics collector. An agent makes a one-time link for a ticket. The person opens it, downloads a small
// read-only script, reviews what it found on their own screen, and chooses whether to send it. The report is
// saved on the ticket as an internal note. Nothing runs remotely: the person starts the script themselves.
import crypto from "node:crypto";
import type { Express, Request, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, commentStore, getSettings, now } from "./storage";
import { mailReady, sendMail, layout, appLink } from "./mailer";
import { audit } from "./audit";

const DAYS = 7;
sqlite.exec(`CREATE TABLE IF NOT EXISTS diag_links (hash TEXT PRIMARY KEY, ticket_id INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS diag_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket_id INTEGER NOT NULL, host TEXT NOT NULL, collected_at TEXT NOT NULL)`);

const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const base = (req: Request) => trimTrailingSlashes(getSettings().publicUrl || `${req.protocol}://${req.get("host")}`);

const WINDOWS = String.raw`# Help desk diagnostics (read only)
# This script only reads information about this computer. It shows you everything it found
# and asks before sending anything. It does not change settings, and it does not collect
# passwords, files, browsing history or the text of event log messages.
$ErrorActionPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$url = '__URL__'
$serverHost = ([Uri]$url).Host
$sections = New-Object System.Collections.ArrayList
function Add-Section($title, $lines) {
  $clean = @($lines | Where-Object { $_ } | ForEach-Object { ("$_").Trim() } | Select-Object -First 40)
  if ($clean.Count) { [void]$sections.Add(@{ title = $title; lines = $clean }) }
}
Write-Host 'Collecting information, one moment...'
$os = Get-CimInstance Win32_OperatingSystem
$cs = Get-CimInstance Win32_ComputerSystem
$up = (Get-Date) - $os.LastBootUpTime
Add-Section 'Computer' @(
  "Name: $env:COMPUTERNAME", "Signed-in user: $env:USERNAME", "Domain: $($cs.Domain)",
  "Model: $($cs.Manufacturer) $($cs.Model)", "Operating system: $($os.Caption) $($os.Version)",
  "Last restart: $($os.LastBootUpTime) ($([math]::Round($up.TotalDays,1)) days ago)",
  "Memory: $([math]::Round($cs.TotalPhysicalMemory/1GB,1)) GB total, $([math]::Round($os.FreePhysicalMemory/1MB,1)) GB free")
$pending = (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') -or (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired')
Add-Section 'Restart and updates' @("Restart pending: $pending",
  (Get-HotFix | Sort-Object InstalledOn -Descending | Select-Object -First 3 | ForEach-Object { "Update $($_.HotFixID) installed $($_.InstalledOn.ToString('yyyy-MM-dd'))" }))
Add-Section 'Disks' @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { "$($_.DeviceID) $([math]::Round($_.FreeSpace/1GB,1)) GB free of $([math]::Round($_.Size/1GB,1)) GB" })
$cfg = @(Get-NetIPConfiguration | Where-Object { $_.IPv4Address -and $_.NetAdapter.Status -eq 'Up' })
Add-Section 'Network adapters' @($cfg | ForEach-Object { "$($_.InterfaceAlias): IP $($_.IPv4Address.IPAddress), gateway $($_.IPv4DefaultGateway.NextHop), DNS $($_.DNSServer.ServerAddresses -join ', ')" })
$tests = @()
$gw = ($cfg | ForEach-Object { $_.IPv4DefaultGateway.NextHop } | Select-Object -First 1)
if ($gw) { $tests += "Gateway $gw reachable: $(Test-Connection -ComputerName $gw -Count 2 -Quiet)" }
$dns = Resolve-DnsName $serverHost -ErrorAction SilentlyContinue
$tests += "DNS lookup of $serverHost works: $([bool]$dns)"
$tcp = New-Object Net.Sockets.TcpClient
$ok = $false
try { $ok = $tcp.ConnectAsync($serverHost, 443).Wait(4000) -and $tcp.Connected } catch {}
$tcp.Close()
$tests += "Help desk server port 443 reachable: $ok"
$tests += "Internet (1.1.1.1) reachable: $(Test-Connection -ComputerName 1.1.1.1 -Count 2 -Quiet)"
Add-Section 'Connection tests' $tests
$mp = Get-MpComputerStatus
if ($mp) { Add-Section 'Security' @("Antivirus enabled: $($mp.AntivirusEnabled)", "Real-time protection: $($mp.RealTimeProtectionEnabled)", "Definitions age (days): $($mp.AntivirusSignatureAge)") }
$bat = Get-CimInstance Win32_Battery
if ($bat) { Add-Section 'Battery' @("Charge: $($bat.EstimatedChargeRemaining) percent", "Status code: $($bat.BatteryStatus)") }
Add-Section 'Busiest programs by memory' @(Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 5 | ForEach-Object { "$($_.ProcessName): $([math]::Round($_.WorkingSet64/1MB)) MB" })
$ev = Get-WinEvent -FilterHashtable @{ LogName = 'System','Application'; Level = 1,2; StartTime = (Get-Date).AddDays(-1) } -MaxEvents 500
Add-Section 'Errors in the last 24 hours (counts only)' @($ev | Group-Object ProviderName | Sort-Object Count -Descending | Select-Object -First 6 | ForEach-Object { "$($_.Name): $($_.Count)" })
Write-Host ''
foreach ($s in $sections) { Write-Host "== $($s.title)" -ForegroundColor Cyan; $s.lines | ForEach-Object { Write-Host "   $_" } }
Write-Host ''
$answer = Read-Host 'Send this to the help desk? Type Y to send, anything else to cancel'
if ($answer -notmatch '^[Yy]') { Write-Host 'Nothing was sent.'; return }
$body = @{ host = "$env:COMPUTERNAME"; sections = @($sections) } | ConvertTo-Json -Depth 5
try {
  Invoke-RestMethod -Uri $url -Method Post -ContentType 'application/json' -Body $body | Out-Null
  Write-Host 'Sent. Thank you, you can close this window.' -ForegroundColor Green
} catch {
  $file = Join-Path ([Environment]::GetFolderPath('Desktop')) 'diagnostics.txt'
  ($sections | ForEach-Object { "== $($_.title)"; $_.lines }) | Out-File $file
  Write-Host "Could not reach the help desk. A copy was saved to $file. Attach it to your ticket instead." -ForegroundColor Yellow
}
`;

const UNIX = String.raw`#!/bin/sh
# Help desk diagnostics (read only)
# This script only reads information about this computer. It shows you everything it found
# and asks before sending anything. It does not change settings, and it does not collect
# passwords, files or browsing history.
URL='__URL__'
SERVER=$(printf '%s' "$URL" | sed 's#^[a-z]*://##; s#[:/].*##')
OUT=$(mktemp)
section() { printf '== %s\n' "$1" >> "$OUT"; sed -n '1,40p' | cut -c1-160 >> "$OUT"; }
echo 'Collecting information, one moment...'
{ echo "Name: $(hostname)"; echo "Signed-in user: $(id -un)"; echo "System: $(uname -srm)"
  [ -r /etc/os-release ] && . /etc/os-release && echo "OS: $PRETTY_NAME"
  command -v sw_vers >/dev/null && echo "OS: $(sw_vers -productName) $(sw_vers -productVersion)"
  echo "Uptime: $(uptime | sed 's/^ *//')"; } | section Computer
df -h 2>/dev/null | grep -E '^/dev/|^Filesystem' | section Disks
if command -v ip >/dev/null; then ip -4 -o addr show up 2>/dev/null | awk '{print $2": "$4}'; ip route 2>/dev/null | grep '^default'; else ifconfig 2>/dev/null | grep -E '^[a-z0-9]+:|inet '; fi | section 'Network adapters'
GW=$(ip route 2>/dev/null | awk '/^default/ {print $3; exit}'); [ -z "$GW" ] && GW=$(route -n get default 2>/dev/null | awk '/gateway:/ {print $2}')
{ [ -n "$GW" ] && { ping -c 2 -W 2 "$GW" >/dev/null 2>&1 && echo "Gateway $GW reachable: True" || echo "Gateway $GW reachable: False"; }
  getent hosts "$SERVER" >/dev/null 2>&1 || nslookup "$SERVER" >/dev/null 2>&1 && echo "DNS lookup of $SERVER works: True" || echo "DNS lookup of $SERVER works: False"
  curl -s -o /dev/null -m 5 "https://$SERVER" && echo "Help desk server reachable: True" || echo "Help desk server reachable: False"
  ping -c 2 -W 2 1.1.1.1 >/dev/null 2>&1 && echo 'Internet (1.1.1.1) reachable: True' || echo 'Internet (1.1.1.1) reachable: False'; } | section 'Connection tests'
ps -Ao comm,rss 2>/dev/null | sort -k2 -nr | head -5 | awk '{printf "%s: %d MB\n", $1, $2/1024}' | section 'Busiest programs by memory'
echo; cat "$OUT"; echo
printf 'Send this to the help desk? Type Y to send, anything else to cancel: '; read ANSWER
case "$ANSWER" in y|Y) ;; *) echo 'Nothing was sent.'; rm -f "$OUT"; exit 0 ;; esac
esc() { sed 's/\\/\\\\/g; s/"/\\"/g; s/	/ /g'; }
JSON=$(awk -v host="$(hostname | esc)" 'BEGIN{printf "{\"host\":\"%s\",\"sections\":[", host}
  /^== /{ if (n++) printf "]},"; t=substr($0,4); gsub(/\\/,"\\\\",t); gsub(/"/,"\\\"",t); printf "{\"title\":\"%s\",\"lines\":[", t; first=1; next }
  { l=$0; gsub(/\\/,"\\\\",l); gsub(/"/,"\\\"",l); gsub(/\t/," ",l); printf "%s\"%s\"", (first?"":","), l; first=0 }
  END{ if (n) printf "]}"; printf "]}" }' "$OUT")
if printf '%s' "$JSON" | curl -s -f -m 20 -H 'Content-Type: application/json' --data-binary @- "$URL" >/dev/null; then echo 'Sent. Thank you.'; else cp "$OUT" "$HOME/diagnostics.txt"; echo "Could not reach the help desk. A copy was saved to $HOME/diagnostics.txt. Attach it to your ticket instead."; fi
rm -f "$OUT"
`;

const report = z.object({
  host: z.string().trim().min(1).max(80),
  sections: z.array(z.object({ title: z.string().trim().min(1).max(60), lines: z.array(z.string().max(200)).max(40) })).min(1).max(15),
});

export function registerDiagnostics(app: Express, agent: RequestHandler, deps: { limiter: (max: number, ms: number) => (k: string) => boolean; ipOf: (r: Request) => string }) {
  const hit = deps.limiter(30, 60 * 60000);
  const bad = deps.limiter(20, 15 * 60000);
  setInterval(() => sqlite.prepare("DELETE FROM diag_links WHERE expires<?").run(Date.now() - 86400000), 3600000).unref();

  const valid = (id: number, token: string) => {
    const r = sqlite.prepare("SELECT expires, used FROM diag_links WHERE hash=? AND ticket_id=?").get(sha(token), id) as { expires: number; used: number } | undefined;
    return !!r && !r.used && r.expires > Date.now();
  };
  const check = (req: Request) => {
    const id = Number(req.params.id), token = String(req.params.token);
    return Number.isInteger(id) && token.length >= 20 && token.length <= 100 && valid(id, token) ? id : null;
  };

  // ---- Agent side ----
  app.post("/api/tickets/:id/diagnostics", agent, async (req, res) => {
    const id = Number(req.params.id), t = ticketStore.get(id);
    if (!t) return res.status(404).json({ message: "Ticket not found" });
    const send = z.object({ send: z.boolean().optional() }).safeParse(req.body ?? {}).data?.send;
    if (send && !t.requesterEmail) return res.status(400).json({ message: "This ticket has no requester email" });
    if (send && !mailReady()) return res.status(400).json({ message: "Email sending is not set up. Copy the link instead." });
    const token = crypto.randomBytes(24).toString("base64url");
    const expires = Date.now() + DAYS * 86400000;
    sqlite.prepare("INSERT INTO diag_links(hash,ticket_id,expires,used,created_by,created_at) VALUES(?,?,?,0,?,?)").run(sha(token), id, expires, req.user!.name, now());
    const link = `${base(req)}/#/diag/${id}/${token}`;
    audit(req.user ?? null, "diagnostics.link", `ticket #${id}`, req.ip ?? "");
    let emailed = false;
    if (send) {
      void sendMail([t.requesterEmail], `Please run a quick check for ticket #${id}`, layout("Help us see what your computer sees", ["IT asked for a quick, read-only check of your computer. You will see everything it finds before anything is sent, and you choose whether to send it.", `The link works once and expires in ${DAYS} days.`], { href: link, label: "Start the check" }, "Only open this link if you were expecting it."), "diagnostics-link");
      emailed = true;
    }
    commentStore.add({ ticketId: id, kind: "note", authorId: req.user!.id, authorName: req.user!.name, body: emailed ? "Diagnostics link emailed to the requester." : "Diagnostics link created.", minutes: 0 });
    res.status(201).json({ link, expiresAt: new Date(expires).toISOString(), emailed });
  });

  app.get("/api/tickets/:id/diagnostics", agent, (req, res) => {
    const id = Number(req.params.id);
    const pending = (sqlite.prepare("SELECT COUNT(*) n FROM diag_links WHERE ticket_id=? AND used=0 AND expires>?").get(id, Date.now()) as { n: number }).n;
    const reports = sqlite.prepare("SELECT host, collected_at AS collectedAt FROM diag_reports WHERE ticket_id=? ORDER BY id DESC LIMIT 5").all(id);
    res.json({ pending, reports });
  });

  // ---- Person on the other end (no sign-in; the one-time link is the credential) ----
  app.get("/api/diag/:id/:token/info", (req, res) => {
    if (!hit(deps.ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const id = check(req);
    if (!id) { bad(deps.ipOf(req)); return res.status(404).json({ message: "This link has expired or was already used. Ask IT for a new one." }); }
    res.json({ ticketId: id, appName: getSettings().appName });
  });

  app.get("/api/diag/:id/:token/script/:os", (req, res) => {
    if (!hit(deps.ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const id = check(req);
    if (!id) { bad(deps.ipOf(req)); return res.status(404).json({ message: "This link has expired or was already used. Ask IT for a new one." }); }
    const os = req.params.os === "windows" ? "windows" : req.params.os === "unix" ? "unix" : null;
    if (!os) return res.status(404).json({ message: "Unknown system" });
    const url = `${base(req)}/api/diag/${id}/${req.params.token}`;
    res.set({ "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="${os === "windows" ? "helpdesk-diagnostics.ps1" : "helpdesk-diagnostics.sh"}"` });
    res.send((os === "windows" ? WINDOWS.replace(/\n/g, "\r\n") : UNIX).replace("__URL__", url));
  });

  app.post("/api/diag/:id/:token", (req, res) => {
    if (!hit(deps.ipOf(req))) return res.status(429).json({ message: "Too many attempts. Try again later." });
    const id = check(req);
    if (!id) { bad(deps.ipOf(req)); return res.status(404).json({ message: "This link has expired or was already used. Ask IT for a new one." }); }
    const p = report.safeParse(req.body);
    if (!p.success) return res.status(400).json({ message: "That report was not in the expected format" });
    // One report per link, consumed in one statement
    const used = sqlite.prepare("UPDATE diag_links SET used=1 WHERE hash=? AND used=0").run(sha(String(req.params.token)));
    if (!used.changes) return res.status(404).json({ message: "This link was already used." });
    const body = [`Diagnostics from ${p.data.host}, sent by the person on the ticket`, ...p.data.sections.map((s) => `\n${s.title}\n${s.lines.map((l) => "  " + l.replace(/\s+/g, " ").trim()).join("\n")}`)].join("\n");
    sqlite.prepare("INSERT INTO diag_reports(ticket_id,host,collected_at) VALUES(?,?,?)").run(id, p.data.host, now());
    commentStore.add({ ticketId: id, kind: "note", authorId: null, authorName: "Diagnostics collector", body, minutes: 0 });
    res.status(201).json({ ok: true });
  });
}
