import { budgetWarnings } from "./planning";
import { quoteNotes } from "./quotes";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { sqlite, ticketStore, userStore, commentStore, getSettings, now } from "./storage";
import { postTeamsCard } from "./teams";
import { appLink } from "./mailer";
import { pushTo } from "./push";
import { snipeit, SnipeError, snipeConfigured } from "./snipeit";
import { issueApprovalLink, emailOf } from "./access";
import { audit } from "./audit";

// Purchase request: item + estimate. Permission request: system + access level + who gets it (no cost).
// The approver is another agent (reviewer) or someone without a login, such as a supervisor (approverEmail).
import { approverProblem } from "./approvers";
const who = {reviewer:z.number().int().positive().optional(), approverEmail:z.string().trim().toLowerCase().email().max(200).optional(), approverName:z.string().trim().max(120).optional()};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const approval = z.discriminatedUnion("kind",[
  z.object({kind:z.literal("purchase"), quoteId:z.number().int().positive().optional(), category:z.enum(["hardware","software","services","other"]).default("other"), item:z.string().trim().min(1).max(300), cents:z.number().int().positive().max(99999999999), ...who}),
  z.object({kind:z.literal("permission"), item:z.string().trim().min(1).max(300), level:z.string().trim().min(1).max(100), forUser:z.string().trim().min(1).max(200), removeOn:day.optional().nullable(), ...who}),
]);
export const today = () => new Date().toLocaleDateString("en-CA");
const money=(c:number)=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(c/100);
export const label=(a:any)=>a.kind==="permission"?`permission for ${a.for_user}: ${a.access_level} on ${a.item}`:`purchase of ${a.item} (${money(a.cents)}${a.vendor?` from ${a.vendor}`:""})`;
export const log=(ticket:number,u:{id:number;name:string},body:string)=>{commentStore.add({ticketId:ticket,kind:"system",authorId:u.id,authorName:u.name,body,minutes:0});ticketStore.update(ticket,{});};
/** Tells an internal reviewer in Teams and on their phone. Teams webhooks cannot send a click back, so the buttons open the approvals page. */
async function approvalAlert(id:number,reviewerId:number,from:string){
  const a=sqlite.prepare("SELECT ticket,kind,item,cents,access_level,for_user FROM purchase_approvals WHERE id=?").get(id) as any;
  if(!a) return;
  const who=userStore.get(reviewerId)?.name??"Reviewer";
  const what=a.kind==="permission"?`${a.access_level} access to ${a.item} for ${a.for_user}`:`${a.item} ($${(a.cents/100).toFixed(2)})`;
  pushTo(reviewerId,{title:"Approval needed",body:`${what} (ticket #${a.ticket})`,url:"./#/approvals",tag:`approval-${id}`},"approval");
  if(!getSettings().teamsWebhookUrl) return;
  const base=appLink(`/tickets/${a.ticket}`);
  const acts=base?[{type:"Action.OpenUrl",title:"Open ticket to approve",url:base},{type:"Action.OpenUrl",title:"All my approvals",url:appLink("/approvals")}]:[];
  await postTeamsCard([{type:"TextBlock",text:`Approval needed from ${who}`,weight:"Bolder",color:"Warning"},{type:"TextBlock",text:`${from} asks for ${what}. Ticket #${a.ticket}.`,wrap:true}],acts).catch(e=>console.warn("[approvals]",(e as Error).message));
}
const decision = z.object({status:z.enum(["Approved","Declined"]), reason:z.string().trim().max(500).default("")});
const issue = z.object({item:z.number().int().positive(), qty:z.number().int().min(1).max(10000), ref:z.string().uuid()});
export const requests = `SELECT p.id,p.ticket,p.kind,p.item,p.cents,p.category,p.quote_id,p.vendor,p.access_level,p.for_user,p.granted,p.granted_by,p.reviewer,p.requester,p.status,p.created,p.decided,p.reason,
  p.approver_email,p.approver_name,p.token_expires,p.remove_on,p.removal_ticket,p.removed,p.license_id,p.license_name,p.seat_id,
  COALESCE(u.name, p.approver_name || ' (' || p.approver_email || ')', p.approver_email) AS reviewerName,a.name AS requesterName,g.name AS grantedByName,r.name AS removedByName
  FROM purchase_approvals p LEFT JOIN users u ON u.id=p.reviewer JOIN users a ON a.id=p.requester LEFT JOIN users g ON g.id=p.granted_by LEFT JOIN users r ON r.id=p.removed_by`;
/** Adds the issued stock to the ticket's costs, so it rolls up in the cost-by-department report. Once per issue. */
function recordSupplyCost(ref:string,by:string){
  const i=sqlite.prepare("SELECT * FROM consumable_issues WHERE ref=?").get(ref) as any;
  if(!i||!i.unit_cost) return;
  const tag=`(issue ${ref})`;
  if(sqlite.prepare("SELECT 1 FROM ticket_costs WHERE ticket_id=? AND note LIKE ?").get(i.ticket,`%${tag}`)) return;
  const each=`$${(i.unit_cost/100).toFixed(2)}`;
  sqlite.prepare("INSERT INTO ticket_costs(ticket_id,cents,note,by_name,created,category) VALUES(?,?,?,?,?,?)")
    .run(i.ticket,i.unit_cost*i.qty,`Supplies: ${i.qty} x ${i.name} at ${each} ${tag}`.slice(0,200),by,now(),"hardware");
}
function removeSupplyCost(ref:string){ sqlite.prepare("DELETE FROM ticket_costs WHERE note LIKE ?").run(`%(issue ${ref})`); }

export function registerProcurement(app: Express, auth: RequestHandler) {
  const base="/api/tickets/:id/procurement";
  app.use(base, auth, (req,res,next) => {
    if (!ticketStore.get(Number(req.params.id))) return res.status(404).json({message:"Ticket not found"});
    next();
  });
  app.get("/api/approval-inbox",auth,(req,res)=>res.json((sqlite.prepare(`${requests} WHERE reviewer=? AND status='Pending' ORDER BY p.created`).all(req.user!.id) as any[]).map(a=>({...a,budgetWarnings:a.kind==="purchase"?budgetWarnings(a.ticket,a.cents,a.category):[],quoteNotes:a.kind==="purchase"?quoteNotes(a):[]}))));
  app.get(base,(req,res)=>res.json({
    approvals:(sqlite.prepare(`${requests} WHERE ticket=? ORDER BY p.id DESC`).all(req.params.id) as any[]).map(a=>({...a,budgetWarnings:a.kind==="purchase"&&a.status==="Pending"?budgetWarnings(a.ticket,a.cents,a.category):[],quoteNotes:a.kind==="purchase"&&a.status==="Pending"?quoteNotes(a):[]})),
    issues:sqlite.prepare("SELECT i.*,u.name AS actorName,v.name AS verifierName FROM consumable_issues i JOIN users u ON u.id=i.actor LEFT JOIN users v ON v.id=i.verified_by WHERE ticket=? ORDER BY created DESC").all(req.params.id)
  }));
  // Systems used in earlier permission requests, offered as suggestions
  app.get("/api/permission-systems",auth,(_req,res)=>res.json((sqlite.prepare("SELECT item FROM purchase_approvals WHERE kind='permission' GROUP BY lower(item) ORDER BY COUNT(*) DESC, item LIMIT 50").all() as {item:string}[]).map(r=>r.item)));
  app.post(`${base}/approvals`,async(req,res)=>{
    const b=approval.safeParse({kind:"purchase",...req.body});
    if(!b.success) return res.status(400).json({message:req.body?.kind==="permission"?"Enter the system, the access level, who needs it and an approver.":"Enter the purchase, a positive estimate and a reviewer."});
    const d=b.data;
    let approverName="";
    if(d.reviewer){
      const reviewer=userStore.get(d.reviewer);
      if(d.reviewer===req.user!.id || !reviewer?.active) return res.status(400).json({message:"Choose another active agent as reviewer."});
      approverName=reviewer.name;
    } else if(d.approverEmail){
      if(d.approverEmail===req.user!.email.toLowerCase()) return res.status(400).json({message:"You cannot approve your own request. Enter someone else's email."});
      const agent=userStore.byEmail(d.approverEmail);
      if(agent?.id===req.user!.id) return res.status(400).json({message:"You cannot approve your own request."});
      approverName=d.approverName||d.approverEmail;
    } else return res.status(400).json({message:"Choose an approver."});
    let vendor="",quoteId:number|null=null;
    if(d.kind==="purchase"&&d.quoteId){
      const q=sqlite.prepare("SELECT id,vendor FROM quotes WHERE id=? AND ticket_id=?").get(d.quoteId,req.params.id) as {id:number;vendor:string}|undefined;
      if(!q) return res.status(400).json({message:"That quote is not on this ticket."});
      vendor=q.vendor; quoteId=q.id;
    }
    const problem=approverProblem(d.kind,d.kind==="purchase"?d.cents:0,{userId:d.reviewer,email:d.approverEmail});
    if(problem) return res.status(400).json({message:problem});
    const removeOn=d.kind==="permission"&&d.removeOn?d.removeOn:null;
    if(removeOn&&removeOn<=today()) return res.status(400).json({message:"The removal date must be in the future."});
    const row={vendor,category:d.kind==="purchase"?d.category:"other",kind:d.kind,item:d.item,cents:d.kind==="purchase"?d.cents:0,access_level:d.kind==="permission"?d.level:null,for_user:d.kind==="permission"?d.forUser:null};
    const r=sqlite.prepare("INSERT INTO purchase_approvals(ticket,kind,category,vendor,quote_id,item,cents,access_level,for_user,requester,reviewer,approver_email,approver_name,remove_on,created) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id").get(
      req.params.id,row.kind,row.category,row.vendor,quoteId,row.item,row.cents,row.access_level,row.for_user,req.user!.id,d.reviewer??null,d.reviewer?null:d.approverEmail,d.reviewer?null:approverName,removeOn,now()) as {id:number};
    log(Number(req.params.id),req.user!,`${req.user!.name} asked ${approverName}${d.reviewer?"":` (${d.approverEmail}) by email`} to approve ${label(row)}${removeOn?`. Access to be removed on ${removeOn}`:""}`);
    if(d.reviewer){
      void approvalAlert(r.id,d.reviewer,req.user!.name);
      return res.status(201).json({ok:true});
    }
    res.status(201).json({ok:true,...(await issueApprovalLink(r.id,req.user!))});
  });
  app.post(`${base}/approvals/:approval/decision`,(req,res)=>{
    const b=decision.safeParse(req.body);
    if(!b.success) return res.status(400).json({message:"Invalid decision."});
    const row=sqlite.prepare("SELECT * FROM purchase_approvals WHERE id=? AND ticket=?").get(req.params.approval,req.params.id) as any;
    if(!row || row.reviewer!==req.user!.id) return res.status(403).json({message:"Only the assigned reviewer can decide."});
    const r=sqlite.prepare("UPDATE purchase_approvals SET status=?,reason=?,decided=?,token_hash=NULL WHERE id=? AND status='Pending'").run(b.data.status,b.data.reason,now(),req.params.approval);
    if(!r.changes) return res.status(409).json({message:"This request has already been decided."});
    log(row.ticket,req.user!,`${req.user!.name} ${b.data.status.toLowerCase()} ${label(row)}${b.data.reason?`: ${b.data.reason}`:""}`);
    audit(req.user,"approval.decide",`#${row.ticket} ${b.data.status}: ${label(row)}`,req.ip);
    res.json({ok:true});
  });
  // Approval does not grant access by itself; whoever sets it up records when it was done.
  // Optionally checks out a Snipe-IT license seat to the person at the same time.
  app.post(`${base}/approvals/:approval/granted`,async(req,res)=>{
    const row=sqlite.prepare("SELECT * FROM purchase_approvals WHERE id=? AND ticket=?").get(req.params.approval,req.params.id) as any;
    if(!row || row.kind!=="permission") return res.status(404).json({message:"Permission request not found."});
    if(row.status!=="Approved") return res.status(409).json({message:row.status==="Granted"?"Access was already marked as granted.":"Access can only be granted after it is approved."});
    const licenseId=Number(req.body?.licenseId)||0;
    let seat:{id:number;name:string}|null=null;
    if(licenseId){
      if(!snipeConfigured()) return res.status(400).json({message:"Connect Snipe-IT to assign a license seat."});
      const email=emailOf(row.for_user)||(ticketStore.raw(row.ticket)?.requesterEmail??"");
      try{
        const u=email?await snipeit.findUserByEmail(email):null;
        if(!u) return res.status(409).json({message:`No Snipe-IT user matches ${email||"this person"}. Add their email to "Who needs it" or create the user in Snipe-IT. Access was not marked as granted.`});
        const name=String(req.body?.licenseName||"").slice(0,200)||await snipeit.licenseName(licenseId)||`License ${licenseId}`;
        seat={id:await snipeit.checkoutSeat(licenseId,u.id,`Help Desk ticket #${row.ticket}: ${row.access_level} on ${row.item}`),name};
      }catch(e){
        if(e instanceof SnipeError) return res.status(409).json({message:`${e.message}. Access was not marked as granted.`});
        throw e;
      }
    }
    const r=sqlite.prepare("UPDATE purchase_approvals SET status='Granted',granted=?,granted_by=?,license_id=?,license_name=?,seat_id=? WHERE id=? AND status='Approved'").run(now(),req.user!.id,seat?licenseId:null,seat?.name??null,seat?.id??null,row.id);
    if(!r.changes) return res.status(409).json({message:"Access was already marked as granted."});
    log(row.ticket,req.user!,`${req.user!.name} marked as granted: ${label(row)}${seat?`. Snipe-IT license seat checked out: ${seat.name}`:""}${row.remove_on?`. Removal due ${row.remove_on}`:""}`);
    audit(req.user,"access.grant",`#${row.ticket} ${label(row)}${seat?` (seat ${seat.id} of ${seat.name})`:""}`,req.ip);
    res.json({ok:true});
  });
  app.get(`${base}/stock`,async(req,res)=>res.json(await snipeit.consumables(String(req.query.q||"").slice(0,150))));
  app.post(`${base}/issues`,async(req,res)=>{
    const b=issue.safeParse(req.body);
    if(!b.success) return res.status(400).json({message:"Choose an item and a positive whole quantity (up to 10,000)."});
    const {item,qty,ref}=b.data, t=ticketStore.get(Number(req.params.id))!;
    const prior=sqlite.prepare("SELECT * FROM consumable_issues WHERE ref=?").get(ref) as any;
    if(prior) {
      if(prior.ticket===t.id && prior.item===item && prior.qty===qty && prior.actor===req.user!.id && prior.status==="Issued") return res.json({ok:true});
      return res.status(409).json({message:"This checkout attempt was already recorded. Check the ticket history."});
    }
    const [stock,users]=await Promise.all([snipeit.consumable(item),snipeit.searchUsers(t.requesterEmail,25)]);
    const matches=users.filter(u=>u.email && u.email===t.requesterEmail.trim().toLowerCase());
    if(matches.length!==1) return res.status(409).json({message:"A unique Snipe-IT user must match the ticket requester's email. No stock was issued."});
    if(qty>stock.remaining) return res.status(409).json({message:`Only ${stock.remaining} available. No stock was issued.`});
    const who=matches[0];
    const r=sqlite.prepare("INSERT OR IGNORE INTO consumable_issues(ref,ticket,item,name,qty,recipient,recipient_name,actor,created,status,unit_cost) VALUES(?,?,?,?,?,?,?,?,?,'Sending',?)").run(ref,t.id,item,stock.name,qty,who.id,who.name,req.user!.id,now(),stock.costCents);
    if(!r.changes) return res.status(409).json({message:"An existing checkout must be checked before issuing again."});
    try {
      await snipeit.checkout(item,who.id,qty,`Help Desk ticket #${t.id} | issue ${ref}`);
    } catch(e) {
      const rejected=e instanceof SnipeError && e.status===404;
      sqlite.prepare("UPDATE consumable_issues SET status=? WHERE ref=?").run(rejected?"Rejected":"Verify in Snipe-IT",ref);
      return res.status(409).json({message:rejected?`Snipe-IT rejected this checkout: ${(e as Error).message}`:"Checkout not confirmed. Check Snipe-IT history for the issue reference before retrying."});
    }
    sqlite.prepare("UPDATE consumable_issues SET status='Issued' WHERE ref=?").run(ref);
    recordSupplyCost(ref,req.user!.name);
    // Record the ticket number in the consumable's Notes in Snipe-IT. A failure here never undoes the issue.
    let noteWarning="";
    try { await snipeit.addConsumableNote(item,t.id,`Help Desk ticket #${t.id}: ${qty} issued to ${who.name} on ${now().slice(0,10)}`); }
    catch { noteWarning="The item was issued, but the ticket number could not be added to the notes in Snipe-IT. Add it by hand."; }
    res.status(201).json({ok:true,...(noteWarning?{noteWarning}:{})});
  });
  app.post(`${base}/issues/:ref/reconcile`,(req,res)=>{
    if(req.user!.role!=="admin") return res.status(403).json({message:"Admins only."});
    const status=req.body?.status;
    if(status!=="Issued" && status!=="Not issued") return res.status(400).json({message:"Invalid result."});
    const r=sqlite.prepare(`UPDATE consumable_issues SET status=?,verified_by=?,verified_at=? WHERE ref=? AND ticket=? AND
      (status='Verify in Snipe-IT' OR (status='Sending' AND created<?))`).run(status,req.user!.id,now(),req.params.ref,req.params.id,new Date(Date.now()-120000).toISOString());
    if(r.changes) { if(status==="Issued") recordSupplyCost(String(req.params.ref),req.user!.name); else removeSupplyCost(String(req.params.ref)); }
    if(!r.changes) return res.status(409).json({message:"Check the current status. In-flight requests need two minutes before reconciliation."});
    res.json({ok:true});
  });
}
