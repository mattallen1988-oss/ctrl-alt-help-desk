import { useState } from "react";
import {Contacts,Suggestions,blankContact} from "@/components/workspace-tools";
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
import { AssetPicker, SnipeUserSearch, type PickedAsset } from "@/components/snipe-pickers";

export default function NewTicketPage() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const { data: settings } = useQuery<{ categories: string[]; supportTeams: { name: string }[]; categoryTeams: Record<string, string>; defaultTeam: string }>({ queryKey: ["/api/settings"] });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const { data: workflows } = useQuery<{ id: number; name: string; active: boolean; description: string }[]>({ queryKey: ["/api/workflows"] });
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
  const set = (k: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const email = form.requesterEmail.trim();
  const { data: userAssets } = useQuery<SnipeAsset[]>({
    queryKey: ["/api/snipeit/user-assets", { email }],
    enabled: Boolean(cfg?.snipeit) && /.+@.+\..+/.test(email),
  });

  const create = useMutation({
    mutationFn: () =>
      api<TicketWithAssignee>("POST", "/api/tickets", {
        subject: form.subject,
        description: form.description,
        requesterName: form.requesterName,
        requesterEmail: form.requesterEmail,
        phone:form.phone,department:form.department,workShift:form.workShift,
        priority: form.priority,
        type: form.type,
        category: form.category || "Other",
        ...(form.team === "auto" ? {} : { team: form.team }),
        ...(form.workflow === "none" ? {} : { workflowId: Number(form.workflow) }),
        assigneeId: form.assignee === "auto" || form.assignee === "none" ? null : Number(form.assignee),
        ...(asset ?? {}),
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
            <Label htmlFor="subject">Subject</Label>
            <Input
              id="subject"
              value={form.subject}
              onChange={(e) => set("subject")(e.target.value)}
              placeholder="Laptop will not connect to VPN"
              required
              data-testid="input-subject"
            />
            <Suggestions subject={form.subject}/>
          </div>
          <div className="space-y-2">
            <Label htmlFor="desc">Details</Label>
            <Textarea
              id="desc"
              rows={7}
              value={form.description}
              onChange={(e) => set("description")(e.target.value)}
              placeholder="What happened, error messages, what has been tried"
              data-testid="input-description"
            />
          </div>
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
