// Minimal Snipe-IT + Teams Workflows mock for local testing and demos.
// Usage: node dev/mock-snipeit.mjs   (listens on :8090)
// Snipe-IT URL: http://localhost:8090   token: mock-token
// Teams workflow URL: http://localhost:8090/teams-webhook (logs posted cards)
import http from "node:http";

const users = [
  { id: 11, name: "Dana Morris", first_name: "Dana", last_name: "Morris", email: "dmorris@example.org", username: "dmorris", department: { name: "Fire" }, location: { name: "Station 51" }, assets_count: 2 },
  { id: 12, name: "Alicia Grant", first_name: "Alicia", last_name: "Grant", email: "agrant@example.org", username: "agrant", department: { name: "Human Resources" }, location: { name: "Main Office" }, assets_count: 2 },
  { id: 13, name: "Priya Shah", first_name: "Priya", last_name: "Shah", email: "pshah@example.org", username: "pshah", department: { name: "Planning" }, location: { name: "Main Office Annex" }, assets_count: 1 },
  { id: 14, name: "Ben Ortiz", first_name: "Ben", last_name: "Ortiz", email: "bortiz@example.org", username: "bortiz", department: { name: "Police" }, location: { name: "Police HQ" }, assets_count: 1 },
];
const u = (id) => { const x = users.find((y) => y.id === id); return x ? { id: x.id, name: x.name, type: "user", email: x.email } : null; };
const assets = [
  { id: 1, asset_tag: "AST-01042", name: "Getac F110 (Engine 2)", serial: "RF2X8K11", model: { name: "Getac F110 G6" }, category: { name: "Mobile Data Terminal" }, status_label: { name: "Deployed" }, assigned_to: u(11), location: { name: "Station 51" } },
  { id: 2, asset_tag: "AST-00318", name: "HP LaserJet M507", serial: "PHB8K22011", model: { name: "HP LaserJet Enterprise M507dn" }, category: { name: "Printer" }, status_label: { name: "Deployed" }, assigned_to: u(12), location: { name: "Main Office 2nd Floor" } },
  { id: 3, asset_tag: "AST-00977", name: "Dell OptiPlex 7010", serial: "7XQ2LM3", model: { name: "OptiPlex 7010 SFF" }, category: { name: "Desktop" }, status_label: { name: "Deployed" }, assigned_to: u(13), location: { name: "Main Office Annex" } },
  { id: 4, asset_tag: "AST-01107", name: "Panasonic Toughbook 40", serial: "4KTA09883", model: { name: "Toughbook 40" }, category: { name: "Laptop" }, status_label: { name: "Deployed" }, assigned_to: u(14), location: { name: "Police HQ" } },
  { id: 5, asset_tag: "AST-00451", name: "Surface Pro 9", serial: "0F3398KL", model: { name: "Surface Pro 9" }, category: { name: "Tablet" }, status_label: { name: "Deployed" }, assigned_to: u(12), location: { name: "Main Office" } },
  { id: 6, asset_tag: "AST-01210", name: "Motorola APX 6500 (Medic 1)", serial: "481CTV7720", model: { name: "APX 6500" }, category: { name: "Mobile Radio" }, status_label: { name: "Deployed" }, assigned_to: u(11), location: { name: "Station 51" } },
  { id: 7, asset_tag: "AST-00902", name: "Cisco Catalyst 9200 (Annex IDF)", serial: "FOC2231X0AB", model: { name: "C9200-48P" }, category: { name: "Network Switch" }, status_label: { name: "Deployed" }, assigned_to: null, location: { name: "Main Office Annex" } },
  { id: 8, asset_tag: "AST-01333", name: "Dell Latitude 5450 (spare)", serial: "9PL4QR2", model: { name: "Latitude 5450" }, category: { name: "Laptop" }, status_label: { name: "Ready to Deploy" }, assigned_to: null, location: { name: "IT Storage" } },
];
// Dates relative to today so asset alerts always have something to find
const day = (n) => { const d = new Date(Date.now() + n * 864e5).toISOString().slice(0, 10); return { date: d, formatted: d }; };
assets[1].warranty_expires = day(20);
assets[2].next_audit_date = day(-3);
assets[3].asset_eol_date = day(45);
assets[0].expected_checkin = day(-5);
const licenses = [
  { id: 61, name: "ArcGIS Online Creator", seats: 3 },
  { id: 62, name: "Adobe Acrobat Pro", seats: 2 },
];
licenses[1].expiration_date = day(25);
const seats = { 61: [{ id: 601, assigned_user: null, assigned_asset: null }, { id: 602, assigned_user: u(13), assigned_asset: null }, { id: 603, assigned_user: null, assigned_asset: null }], 62: [{ id: 611, assigned_user: u(12), assigned_asset: null }, { id: 612, assigned_user: u(14), assigned_asset: null }] };
const free = (id) => seats[id].filter((x) => !x.assigned_user && !x.assigned_asset).length;
const labels = [{ id: 1, name: "Ready to Deploy", type: "deployable" }, { id: 2, name: "Deployed", type: "deployable" }, { id: 3, name: "Out for Repair", type: "undeployable" }, { id: 4, name: "Retired", type: "archived" }];
const notes = [];
const stock=[{id:41,name:"AA batteries",remaining:24,purchase_cost:"1.25"},{id:42,name:"Black toner cartridge",remaining:3,purchase_cost:"$89.99"}];
const checkouts=[];

function send(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (url.pathname === "/teams-webhook") {
        console.log("[teams] card received:", body.slice(0, 300));
        res.writeHead(202);
        return res.end();
      }
      if (url.pathname.startsWith("/hardware/")) {
        const a = assets.find((x) => x.id === Number(url.pathname.split("/")[2]));
        res.writeHead(200, { "Content-Type": "text/html" });
        return res.end(`<h1>Mock Snipe-IT</h1><p>${a ? `${a.asset_tag} ${a.name}` : "Unknown asset"}</p><pre>${JSON.stringify(notes.filter((n) => a && n.asset === a.id), null, 2)}</pre>`);
      }
      if (!url.pathname.startsWith("/api/v1")) return send(res, 404, { status: "error", messages: "Not found" });
      if (req.headers.authorization !== "Bearer mock-token") return send(res, 401, { status: "error", messages: "Unauthenticated." });
      const p = url.pathname.slice(7);
      const search = (url.searchParams.get("search") || "").toLowerCase();
      let m;
      if(p==="/consumables") return send(res,200,{rows:stock.filter(x=>x.name.toLowerCase().includes(search))});
      if((m=p.match(/^\/consumables\/(\d+)(\/checkout|\/history)?$/))){
        const item=stock.find(i=>i.id===Number(m[1]));
        if(!item) return send(res,200,{status:"error",messages:"Item not found"});
        if(!m[2] && (req.method==="PATCH"||req.method==="PUT")){ if(item.id===42) return send(res,200,{status:"error",messages:"Nope"}); item.notes=JSON.parse(body||"{}").notes; return send(res,200,{status:"success"}); }
        if(!m[2]) return send(res,200,item);
        if(m[2]==="/history") return send(res,200,{rows:checkouts.filter(c=>c.item===item.id)});
        const b=JSON.parse(body||"{}");
        if(req.method!=="POST"||!users.some(u=>u.id===b.assigned_to)||!Number.isInteger(b.checkout_qty)||b.checkout_qty<1||b.checkout_qty>item.remaining||!b.note)
          return send(res,200,{status:"error",messages:"Invalid checkout"});
        item.remaining-=b.checkout_qty; checkouts.push({item:item.id,...b});
        return send(res,200,{status:"success"});
      }
      if (p === "/licenses") {
        const rows = licenses.filter((l) => !search || l.name.toLowerCase().includes(search)).map((l) => ({ ...l, free_seats_count: free(l.id) }));
        return send(res, 200, { total: rows.length, rows });
      }
      if ((m = p.match(/^\/licenses\/(\d+)$/))) {
        const l = licenses.find((x) => x.id === Number(m[1]));
        return send(res, 200, l ? { ...l, free_seats_count: free(l.id) } : { status: "error", messages: "License not found" });
      }
      if ((m = p.match(/^\/licenses\/(\d+)\/seats$/))) {
        if (!seats[m[1]]) return send(res, 200, { status: "error", messages: "License not found" });
        return send(res, 200, { total: seats[m[1]].length, rows: seats[m[1]] });
      }
      if ((m = p.match(/^\/licenses\/(\d+)\/seats\/(\d+)$/)) && req.method === "PATCH") {
        const seat = seats[m[1]]?.find((x) => x.id === Number(m[2]));
        if (!seat) return send(res, 200, { status: "error", messages: "Seat not found" });
        const b = JSON.parse(body || "{}");
        if (b.assigned_to === null) { seat.assigned_user = null; seat.assigned_asset = null; }
        else if (users.some((x) => x.id === b.assigned_to)) { if (seat.assigned_user) return send(res, 200, { status: "error", messages: "Seat is already assigned" }); seat.assigned_user = u(b.assigned_to); }
        else return send(res, 200, { status: "error", messages: "Invalid user" });
        seat.note = b.note;
        console.log("[snipeit] seat", m[1], m[2], body);
        return send(res, 200, { status: "success", messages: "Seat updated", payload: seat });
      }
      if (p === "/statuslabels") return send(res, 200, { rows: labels });
      if ((m = p.match(/^\/hardware\/(\d+)\/(checkout|checkin)$/)) && req.method === "POST") {
        const a = assets.find((x) => x.id === Number(m[1])); const b = JSON.parse(body || "{}");
        if (!a) return send(res, 200, { status: "error", messages: "Asset does not exist." });
        if (m[2] === "checkout") { if (a.assigned_to) return send(res, 200, { status: "error", messages: "Asset is already checked out" }); if (!users.some((x) => x.id === b.assigned_user)) return send(res, 200, { status: "error", messages: "Invalid user" }); a.assigned_to = u(b.assigned_user); a.status_label = { name: "Deployed" }; }
        else { if (!a.assigned_to) return send(res, 200, { status: "error", messages: "Asset is not checked out" }); a.assigned_to = null; a.status_label = { name: labels.find((l) => l.id === b.status_id)?.name ?? "Ready to Deploy" }; }
        console.log("[snipeit] asset", m[2], a.id, body);
        return send(res, 200, { status: "success", messages: "ok" });
      }
      if ((m = p.match(/^\/hardware\/(\d+)$/)) && req.method === "PATCH") {
        const a = assets.find((x) => x.id === Number(m[1])); const b = JSON.parse(body || "{}"); const l = labels.find((x) => x.id === b.status_id);
        if (!a || !l) return send(res, 200, { status: "error", messages: "Invalid asset or status" });
        a.status_label = { name: l.name }; console.log("[snipeit] asset status", a.id, l.name);
        return send(res, 200, { status: "success", messages: "ok" });
      }
      if (p === "/hardware") {
        const rows = assets.filter((a) => !search || JSON.stringify(a).toLowerCase().includes(search));
        const off = Number(url.searchParams.get("offset") || 0);
        return send(res, 200, { total: rows.length, rows: rows.slice(off, off + Number(url.searchParams.get("limit") || 50)) });
      }
      if ((m = p.match(/^\/hardware\/bytag\/(.+)$/))) {
        const a = assets.find((x) => x.asset_tag.toLowerCase() === decodeURIComponent(m[1]).toLowerCase());
        return send(res, 200, a ?? { status: "error", messages: "Asset does not exist." });
      }
      if ((m = p.match(/^\/hardware\/(\d+)$/))) {
        const a = assets.find((x) => x.id === Number(m[1]));
        return send(res, 200, a ?? { status: "error", messages: "Asset does not exist." });
      }
      if (p === "/users") {
        const rows = users.filter((x) => !search || JSON.stringify(x).toLowerCase().includes(search));
        return send(res, 200, { total: rows.length, rows });
      }
      if ((m = p.match(/^\/users\/(\d+)\/assets$/))) {
        const rows = assets.filter((a) => a.assigned_to?.id === Number(m[1]));
        return send(res, 200, { total: rows.length, rows });
      }
      if ((m = p.match(/^\/notes\/(\d+)\/store$/)) && req.method === "POST") {
        notes.push({ asset: Number(m[1]), ...JSON.parse(body || "{}"), at: new Date().toISOString() });
        console.log("[snipeit] note stored on asset", m[1], body);
        return send(res, 200, { status: "success", messages: "Note added" });
      }
      send(res, 404, { status: "error", messages: "Not found" });
    });
  })
  .listen(Number(process.env.MOCK_PORT || 8090), () => console.log("mock snipe-it on", process.env.MOCK_PORT || 8090));
