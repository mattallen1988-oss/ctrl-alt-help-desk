import crypto from "node:crypto";
import { userStore, ticketStore, commentStore, cannedStore, getSettings, saveSettings } from "./storage";
import { initialDueDates } from "./sla";

const DEFAULT_CANNED = [
  {
    title: "Acknowledge and investigating",
    body: "Hi {{requester.first_name}},\n\nThanks for reaching out. I've picked up ticket #{{ticket.id}} and I'm looking into it now. I'll update you as soon as I know more.\n\n{{agent.name}}\nIT Department",
  },
  {
    title: "Need more information",
    body: "Hi {{requester.first_name}},\n\nTo keep this moving, could you reply with:\n- When the problem started\n- Any error message (a screenshot helps)\n- Whether anyone else is affected\n\nThanks,\n{{agent.name}}",
  },
  {
    title: "Restart and test",
    body: "Hi {{requester.first_name}},\n\nPlease save your work, fully restart the device ({{asset.tag}}), and try again. Let me know if the issue comes back.\n\n{{agent.name}}",
  },
  {
    title: "Resolved, please confirm",
    body: "Hi {{requester.first_name}},\n\nI believe this is fixed. I'm marking ticket #{{ticket.id}} as resolved. If anything is still not right, just reply and it will reopen automatically.\n\n{{agent.name}}",
  },
];

const CONTACT: Record<string, [string, string, string]> = {"dmorris": ["555-0142", "Fire / Rescue", "A Shift (24/48)"], "agrant": ["555-0118", "Human Resources", "Day (8-5)"], "mlee": ["555-0131", "Planning and Inspections", "Day (8-5)"], "pshah": ["555-0107", "Finance", "Day (8-5)"], "tbecker": ["555-0125", "Public Works", "Day (7-3:30)"], "bortiz": ["555-0160", "Police", "Night (7p-7a)"]};

export function seedIfEmpty() {
  if (userStore.count() > 0) return;

  const email = (process.env.ADMIN_EMAIL || "admin@example.com").toLowerCase();
  let password = process.env.ADMIN_PASSWORD || "";
  let generated = false;
  if (password.length < 10) {
    password = crypto.randomBytes(9).toString("base64url");
    generated = true;
  }
  const admin = userStore.create({ email, name: process.env.ADMIN_NAME || "Help Desk Admin", password, role: "admin" });
  console.log("==============================================================");
  console.log(` First run: created admin account ${email}`);
  if (generated) console.log(` Temporary password: ${password}`);
  console.log(" Sign in and change this password under Account.");
  console.log("==============================================================");

  for (const c of DEFAULT_CANNED) cannedStore.create(c);

  if (process.env.SEED_DEMO !== "true") return;

  // ----- Demo data for evaluation only -----
  const jordan = userStore.create({ email: "jordan@example.com", name: "Jordan Reyes", password: crypto.randomBytes(12).toString("hex"), role: "agent" });
  const sam = userStore.create({ email: "sam@example.com", name: "Sam Whitfield", password: crypto.randomBytes(12).toString("hex"), role: "agent" });
  const s = getSettings();
  saveSettings({
    categoryAssignees: { "Radio / MDT": sam.id, Network: jordan.id },
    supportTeams: s.supportTeams.map((t) =>
      t.name === "Help Desk" ? { ...t, members: [admin.id, jordan.id, sam.id] }
      : t.name === "Network and Infrastructure" || t.name === "GIS" ? { ...t, members: [jordan.id] }
      : t.name === "Public Safety Technology" ? { ...t, members: [sam.id] }
      : t),
  });

  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000);
  const demo: {
    subject: string; description: string; priority: string; type: string; category: string;
    name: string; email: string; assignee: number | null; status: string; age: number;
    asset?: [number, string, string]; source: string; replied?: boolean; team?: string;
  }[] = [
    { subject: "MDT in Engine 2 will not connect to CAD", description: "The mobile data terminal shows 'No network' since this morning. Rebooted twice already.", priority: "critical", type: "incident", category: "Radio / MDT", name: "Capt. Dana Morris", email: "dmorris@example.org", assignee: sam.id, status: "open", age: 0.7, asset: [1, "AST-01042", "Getac F110 (Engine 2)"], source: "teams" },
    { subject: "Printer on 2nd floor jamming every few pages", description: "HR copier keeps jamming on tray 2. Paper looks fine.", priority: "normal", type: "incident", category: "Printer", name: "Alicia Grant", email: "agrant@example.org", assignee: null, status: "new", age: 3, asset: [2, "AST-00318", "HP LaserJet M507"], source: "portal" },
    { subject: "New hire laptop for Planning (starts Monday)", description: "Need a laptop, monitor, and M365 account for the new planner.", priority: "high", type: "request", category: "Hardware", name: "Marcus Lee", email: "mlee@example.org", assignee: jordan.id, status: "open", age: 20, source: "portal", replied: true },
    { subject: "Cannot reach the shared drive from Main Office annex", description: "S: drive mapping fails with 'network path not found'.", priority: "high", type: "incident", category: "Network", name: "Priya Shah", email: "pshah@example.org", assignee: jordan.id, status: "pending", age: 30, asset: [3, "AST-00977", "Dell OptiPlex 7010"], source: "agent", replied: true },
    { subject: "Parcel layer missing from the zoning web map", description: "The public zoning map stopped showing parcel boundaries after this morning's update.", priority: "high", type: "incident", category: "Software", name: "Marcus Lee", email: "mlee@example.org", assignee: jordan.id, status: "open", age: 5, source: "portal", team: "GIS" },
    { subject: "Desk phone shows 'Registering' after move", description: "Moved to office 114 and the phone will not register.", priority: "low", type: "incident", category: "Phone", name: "Tom Becker", email: "tbecker@example.org", assignee: null, status: "new", age: 50, source: "portal" },
    { subject: "Adobe Acrobat Pro license request", description: "Need to edit PDFs for council packets.", priority: "low", type: "request", category: "Software", name: "Alicia Grant", email: "agrant@example.org", assignee: jordan.id, status: "resolved", age: 120, source: "portal", replied: true },
    { subject: "Password reset for police records system", description: "Locked out after vacation.", priority: "high", type: "request", category: "Account / Access", name: "Officer Ben Ortiz", email: "bortiz@example.org", assignee: sam.id, status: "resolved", age: 70, source: "teams", replied: true },
    { subject: "HR copier jamming on tray 2 again", description: "The copier by HR is jamming every few pages. Probably the same problem Alicia reported.", priority: "normal", type: "incident", category: "Printer", name: "Tom Becker", email: "tbecker@example.org", assignee: null, status: "new", age: 1, asset: [2, "AST-00318", "HP LaserJet M507"], source: "email" },
  ];

  for (const d of demo) {
    const created = hoursAgo(d.age);
    const due = initialDueDates(d.priority, created, s);
    const t = ticketStore.create({
      subject: d.subject,
      description: d.description,
      priority: d.priority,
      type: d.type,
      category: d.category,
      requesterName: d.name,
      requesterEmail: d.email,
      ...(CONTACT[d.email.split("@")[0]] ? { phone: CONTACT[d.email.split("@")[0]][0], department: CONTACT[d.email.split("@")[0]][1], workShift: CONTACT[d.email.split("@")[0]][2] } : {}),
      team: d.team ?? (s.categoryTeams[d.category] || s.defaultTeam),
      assigneeId: d.assignee,
      assetId: d.asset?.[0] ?? null,
      assetTag: d.asset?.[1] ?? null,
      assetName: d.asset?.[2] ?? null,
      status: d.status,
      source: d.source,
      createdAt: created.toISOString(),
      firstResponseDue: due.firstResponseDue,
      resolutionDue: due.resolutionDue,
      firstResponseAt: d.replied ? new Date(created.getTime() + 40 * 60000).toISOString() : null,
      resolvedAt: d.status === "resolved" ? new Date(created.getTime() + 20 * 3600000).toISOString() : null,
      slaPausedAt: d.status === "pending" ? hoursAgo(6).toISOString() : null,
      csat: d.status === "resolved" ? 1 : null,
    });
    commentStore.add({ ticketId: t.id, kind: "system", authorId: null, authorName: "Seed", body: `Ticket created via ${d.source}`, minutes: 0 });
    if (d.replied && d.assignee) {
      const agent = userStore.get(d.assignee)!;
      commentStore.add({ ticketId: t.id, kind: "reply", authorId: agent.id, authorName: agent.name, body: `Hi ${d.name.split(" ")[0]}, I'm on this and will follow up shortly.`, minutes: 15 });
      commentStore.add({ ticketId: t.id, kind: "note", authorId: agent.id, authorName: agent.name, body: "Checked the switch port and DHCP lease. Waiting on requester to test.", minutes: 20 });
    }
  }
  void admin;
}
