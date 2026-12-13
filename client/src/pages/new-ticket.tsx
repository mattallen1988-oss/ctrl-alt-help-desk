import { FieldInput, type FieldDef } from "@/components/ticket-structure";
import { useState } from "react";
import {Contacts,Suggestions,blankContact} from "@/components/workspace-tools";
import { DuplicateWarning } from "@/components/related-tickets";
import { WorkflowPersonFields, blankPerson, personPayload, type PersonDraft, type WorkflowKind } from "@/components/workflows";
import { useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicUser, SnipeAsset, TicketWithAssignee } from "@shared/schema";
import { PRIORITIES } from "@shared/schema";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { PageHeader, cap } from "@/components/common";
import { TemplateFields, type TplField } from "@/components/template-fields";
import { AssetPicker, SnipeUserSearch, type PickedAsset } from "@/components/snipe-pickers";

export default function NewTicketPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { data: settings } = useQuery<{ categories: string[]; supportTeams: { name: string }[]; categoryTeams: Record<string, string>; defaultTeam: string }>({ queryKey: ["/api/settings"] });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const { data: workflows } = useQuery<{ id: number; name: string; active: boolean; description: string; kind?: WorkflowKind }[]>({ queryKey: ["/api/workflows"] });
  const { data: cfg } = useQuery<{ snipeit: boolean }>({ queryKey: ["/api/public/config"] });

  const [form, setForm] = useState({
    ...blankContact,
    subject: "",
    description: "",
    requesterName: "",
    requesterEmail: "",
    priority: "normal",
    type: "incident",
    category: "",
    assignee: "auto",
    team: "auto",
    workflow: "none",
  });
  const [asset, setAsset] = useState<PickedAsset>(null);
  type AgentTpl = { id: number; name: string; active: boolean; type: string; priority: string; category: string; team: string; fields: TplField[]; subjectField: string };
  const { data: templates } = useQuery<AgentTpl[]>({ queryKey: ["/api/templates"] });
  const [tplId, setTplId] = useState("none");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const tpl = templates?.find((t) => String(t.id) === tplId && t.active);
  const pickTemplate = (v: string) => {
    setTplId(v);
    setAnswers({});
    const t = templates?.find((x) => String(x.id) === v);
    // The template fills in routing; the agent can still change any of it
    if (t) setForm((f) => ({ ...f, type: t.type, priority: t.priority, category: t.category, team: t.team || "auto" }));
  };
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const email = form.requesterEmail.trim();
  const { data: userAssets } = useQuery<SnipeAsset[]>({
    queryKey: ["/api/snipeit/user-assets", { email }],
    enabled: Boolean(cfg?.snipeit) && /.+@.+\..+/.test(email),
  });

  const [person, setPerson] = useState<PersonDraft>(blankPerson);
  const flowKind = form.workflow === "none" ? "" : (workflows ?? []).find((w) => String(w.id) === form.workflow)?.kind ?? "";
  const { data: fieldDefs } = useQuery<{ fields: FieldDef[] }>({ queryKey: ["/api/custom-fields"] });
  const [cf, setCf] = useState<Record<string, string | null>>({});
  const formFields = (fieldDefs?.fields ?? []).filter((f) => f.onForm);
  const create = useMutation({
    mutationFn: () =>
      api<TicketWithAssignee>("POST", "/api/tickets", {
        subject: tpl ? "" : form.subject,
        description: form.description,
        ...(tpl ? { templateId: tpl.id, answers } : {}),
        requesterName: form.requesterName,
        requesterEmail: form.requesterEmail,
        phone:form.phone,department:form.department,workShift:form.workShift,
        priority: form.priority,
        type: form.type,
        category: form.category || "Other",
        ...(form.team === "auto" ? {} : { team: form.team }),
        ...(form.workflow === "none" ? {} : { workflowId: Number(form.workflow), ...(flowKind ? { workflowPerson: personPayload(person) } : {}) }),
        assigneeId: form.assignee === "auto" || form.assignee === "none" ? null : Number(form.assignee),
        ...(asset ?? {}),
        ...(Object.keys(cf).length ? { customFields: cf } : {}),
      }),
    onSuccess: (t) => {
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
      toast({ title: `Ticket #${t.id} created` });
      navigate(`/tickets/${t.id}`);
    },
    onError: (e: Error) => toast({ title: "Could not create ticket", description: e.message, variant: "destructive" }),
  });

  return (
    <div>
      <PageHeader title="New ticket" description="Log a call, walk-up or email on someone's behalf" />
      <form
        className="grid max-w-5xl gap-6 p-4 md:grid-cols-[1fr_320px] md:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="space-y-5">
          <div className="space-y-2">
            <Label>Requester</Label>
            {cfg?.snipeit ? (
              <SnipeUserSearch onPick={(u) => setForm((f) => ({ ...f, requesterName: u.name, requesterEmail: u.email,department:u.department,phone:"",workShift:"" }))} />
            ) : null}
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={form.requesterName}
                onChange={(e) => set("requesterName")(e.target.value)}
                placeholder="Name"
                data-testid="input-requester-name"
              />
              <Input
                value={form.requesterEmail}
                onChange={(e) => set("requesterEmail")(e.target.value)}
                placeholder="Email"
                type="email"
                data-testid="input-requester-email"
              />
            </div>
          </div>
          <div className="space-y-2">
            <Contacts value={{phone:form.phone,department:form.department,workShift:form.workShift}} change={c=>setForm(f=>({...f,...c}))}/>
            {templates?.some((t) => t.active) ? (
              <div className="space-y-1.5 pb-2">
                <Label htmlFor="tpl">Start from a template</Label>
                <select id="tpl" className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={tplId} onChange={(e) => pickTemplate(e.target.value)} data-testid="select-template">
                  <option value="none">No template</option>
                  {templates.filter((t) => t.active).map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </div>
            ) : null}
            {tpl ? <TemplateFields fields={tpl.fields} answers={answers} change={setAnswers} prefix="agent-tpl" /> : <><Label htmlFor="subject">Subject</Label>
            <Input
              id="subject"
              value={form.subject}
              onChange={(e) => set("subject")(e.target.value)}
              placeholder="Laptop will not connect to VPN"
              required
              data-testid="input-subject"
            />
            <Suggestions subject={form.subject} detail={form.description}/><DuplicateWarning subject={form.subject} email={form.requesterEmail}/></>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="desc">{tpl ? "Extra notes" : "Details"}</Label>
            <Textarea
              id="desc"
              rows={7}
              value={form.description}
              onChange={(e) => set("description")(e.target.value)}
              placeholder="What happened, error messages, what has been tried"
              data-testid="input-description"
            />
          </div>
          {formFields.length ? (
            <div className="grid gap-3 sm:grid-cols-2" data-testid="form-custom-fields">
              {formFields.map((f) => <FieldInput key={f.id} def={f} value={cf[f.key] ?? null} onChange={(v) => setCf((c) => ({ ...c, [f.key]: v }))} />)}
            </div>
          ) : null}
          {cfg?.snipeit ? (
            <div className="space-y-2">
              <Label>Asset (Snipe-IT)</Label>
              <AssetPicker value={asset} onChange={setAsset} suggestions={userAssets} />
            </div>
          ) : null}
        </div>

        <div className="space-y-4 md:border-l md:pl-6">
          <div className="space-y-2">
            <Label>Type</Label>
            <Select value={form.type} onValueChange={set("type")}>
              <SelectTrigger data-testid="select-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="incident">Incident (something is broken)</SelectItem>
                <SelectItem value="request">Request (needs something)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Priority</Label>
            <Select value={form.priority} onValueChange={set("priority")}>
              <SelectTrigger data-testid="select-priority">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {cap(p)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Category</Label>
            <Select value={form.category} onValueChange={set("category")}>
              <SelectTrigger data-testid="select-category">
                <SelectValue placeholder="Choose a category" />
              </SelectTrigger>
              <SelectContent>
                {(settings?.categories ?? []).map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Support team</Label>
            <Select value={form.team} onValueChange={set("team")}>
              <SelectTrigger data-testid="select-team">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Route by category{(settings ? (settings.categoryTeams[form.category || "Other"] || settings.defaultTeam) : "") ? ` (${settings ? (settings.categoryTeams[form.category || "Other"] || settings.defaultTeam) : ""})` : ""}</SelectItem>
                {(settings?.supportTeams ?? []).map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Workflow</Label>
            <Select value={form.workflow} onValueChange={set("workflow")}>
              <SelectTrigger data-testid="select-workflow">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">None</SelectItem>
                {(workflows ?? []).filter((w) => w.active).map((w) => (
                  <SelectItem key={w.id} value={String(w.id)}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {form.workflow !== "none" ? (
              <p className="text-xs text-muted-foreground">{(workflows ?? []).find((w) => String(w.id) === form.workflow)?.description || "Creates team tasks on the ticket."}</p>
            ) : null}
            {flowKind ? <WorkflowPersonFields kind={flowKind} value={person} onChange={(v) => { setPerson(v); setForm((f) => (!f.subject || f.subject === `${(workflows ?? []).find((w) => String(w.id) === f.workflow)?.name}: ${person.name}` ? { ...f, subject: v.name ? `${(workflows ?? []).find((w) => String(w.id) === f.workflow)?.name}: ${v.name}` : "" } : f)); }} idPrefix="nt" /> : null}
          </div>
          <div className="space-y-2">
            <Label>Assignee</Label>
            <Select value={form.assignee} onValueChange={set("assignee")}>
              <SelectTrigger data-testid="select-assignee">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">Use assignment rules</SelectItem>
                {(agents ?? [])
                  .filter((a) => a.active)
                  .map((a) => (
                    <SelectItem key={a.id} value={String(a.id)}>
                      {a.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Rules pick the category owner, or the least busy member of the team if turned on in Settings.</p>
          </div>
          <Button type="submit" className="w-full" disabled={create.isPending} data-testid="button-create-ticket">
            {create.isPending ? "Creating..." : "Create ticket"}
          </Button>
        </div>
      </form>
    </div>
  );
}
