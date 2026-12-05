import { PushToggle } from "@/components/governance";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { CannedResponse, PublicUser } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { useAuth } from "@/lib/auth";
import { EmptyState, Initials, PageHeader, cap } from "@/components/common";
import { MessageSquareText, Pencil, Plus, Trash2 } from "lucide-react";
import { MfaCard } from "@/pages/operations";

// ---------------- Canned responses ----------------
export function CannedPage() {
  const { toast } = useToast();
  const { data } = useQuery<CannedResponse[]>({ queryKey: ["/api/canned"] });
  const [edit, setEdit] = useState<{ id?: number; title: string; body: string } | null>(null);
  const save = useMutation({
    mutationFn: () => (edit!.id ? api("PUT", `/api/canned/${edit!.id}`, edit) : api("POST", "/api/canned", edit)),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/canned"] });
      setEdit(null);
      toast({ title: "Saved" });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const del = useMutation({
    mutationFn: (id: number) => api("DELETE", `/api/canned/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/canned"] }),
  });
  return (
    <div>
      <PageHeader
        title="Canned responses"
        description="Reusable replies. Placeholders fill in automatically when inserted."
        actions={
          <Button size="sm" onClick={() => setEdit({ title: "", body: "" })} data-testid="button-new-canned">
            <Plus /> New response
          </Button>
        }
      />
      <div className="space-y-3 p-4 md:p-6">
        <p className="text-xs text-muted-foreground">
          Placeholders: <code className="font-mono">{"{{requester.first_name}}"}</code>, <code className="font-mono">{"{{requester.name}}"}</code>,{" "}
          <code className="font-mono">{"{{ticket.id}}"}</code>, <code className="font-mono">{"{{ticket.subject}}"}</code>, <code className="font-mono">{"{{agent.name}}"}</code>,{" "}
          <code className="font-mono">{"{{asset.tag}}"}</code>
        </p>
        {!data?.length ? <EmptyState icon={<MessageSquareText className="size-8" />} title="No canned responses yet" /> : null}
        <div className="grid gap-3 md:grid-cols-2">
          {(data ?? []).map((c) => (
            <div key={c.id} className="rounded-md border p-4" data-testid={`card-canned-${c.id}`}>
              <div className="mb-2 flex items-center justify-between gap-2">
                <h2 className="truncate text-sm font-semibold">{c.title}</h2>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" className="size-7" onClick={() => setEdit(c)} aria-label="Edit" data-testid={`button-edit-canned-${c.id}`}>
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    onClick={() => confirm(`Delete "${c.title}"?`) && del.mutate(c.id)}
                    aria-label="Delete"
                    data-testid={`button-delete-canned-${c.id}`}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
              <p className="line-clamp-4 whitespace-pre-wrap text-xs text-muted-foreground">{c.body}</p>
            </div>
          ))}
        </div>
      </div>
      <Dialog open={edit !== null} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{edit?.id ? "Edit response" : "New response"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Title</Label>
              <Input value={edit?.title ?? ""} onChange={(e) => setEdit((x) => x && { ...x, title: e.target.value })} data-testid="input-canned-title" />
            </div>
            <div className="space-y-1.5">
              <Label>Body</Label>
              <Textarea rows={8} value={edit?.body ?? ""} onChange={(e) => setEdit((x) => x && { ...x, body: e.target.value })} data-testid="input-canned-body" />
            </div>
          </div>
          <DialogFooter>
            <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="button-save-canned">
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------- Agents ----------------
export function AgentsPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const { data } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", email: "", password: "", role: "agent" });
  const [resetFor, setResetFor] = useState<PublicUser | null>(null);
  const [newPw, setNewPw] = useState("");
  const inv = () => queryClient.invalidateQueries({ queryKey: ["/api/users"] });
  const mfa = useQuery<number[]>({ queryKey: ["/api/users/mfa"] });
  const { data: roles } = useQuery<{ key: string; label: string }[]>({ queryKey: ["/api/roles/names"] });
  const resetMfa = useMutation({
    mutationFn: (u: PublicUser) => api("POST", `/api/users/${u.id}/mfa/reset`),
    onSuccess: () => {
      mfa.refetch();
      toast({ title: "Two-step sign-in reset", description: "They were signed out and will set it up again at next sign-in." });
    },
  });

  const create = useMutation({
    mutationFn: () => api("POST", "/api/users", form),
    onSuccess: () => {
      inv();
      setOpen(false);
      setForm({ name: "", email: "", password: "", role: "agent" });
      toast({ title: "Agent added" });
    },
    onError: (e: Error) => toast({ title: "Could not add agent", description: e.message, variant: "destructive" }),
  });
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: number; patch: Record<string, unknown> }) => api("PATCH", `/api/users/${id}`, patch),
    onSuccess: () => {
      inv();
      toast({ title: "Saved" });
    },
    onError: (e: Error) => toast({ title: "Could not update", description: e.message, variant: "destructive" }),
  });

  return (
    <div>
      <PageHeader
        title="Agents"
        description="People who work tickets. Requesters do not need accounts."
        actions={
          <Button size="sm" onClick={() => setOpen(true)} data-testid="button-add-agent">
            <Plus /> Add agent
          </Button>
        }
      />
      <div className="overflow-x-auto p-4 md:p-6">
        <table className="w-full text-sm" data-testid="table-agents">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="py-2 font-medium">Name</th>
              <th className="py-2 font-medium">Role</th>
              <th className="py-2 font-medium">Active</th>
              <th className="py-2 font-medium">Two-step</th>
              <th className="py-2 text-right font-medium">Password</th>
            </tr>
          </thead>
          <tbody>
            {(data ?? []).map((u) => (
              <tr key={u.id} className="border-b" data-testid={`row-agent-${u.id}`}>
                <td className="py-2.5">
                  <div className="flex items-center gap-2">
                    <Initials name={u.name} />
                    <div className="min-w-0">
                      <div className="font-medium">{u.name}</div>
                      <div className="truncate text-xs text-muted-foreground">{u.email}</div>
                    </div>
                  </div>
                </td>
                <td className="py-2.5">
                  <Select value={u.role} disabled={u.id === user?.id} onValueChange={(v) => update.mutate({ id: u.id, patch: { role: v } })}>
                    <SelectTrigger className="h-8 w-[190px]" data-testid={`select-role-${u.id}`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(roles ?? [{ key: "agent", label: "Agent" }, { key: "admin", label: "Admin" }]).map((r) => <SelectItem key={r.key} value={r.key}>{r.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </td>
                <td className="py-2.5">
                  <Switch
                    checked={u.active}
                    disabled={u.id === user?.id}
                    onCheckedChange={(v) => update.mutate({ id: u.id, patch: { active: v } })}
                    data-testid={`switch-active-${u.id}`}
                  />
                </td>
                <td className="py-2.5 text-xs">
                  {mfa.data?.includes(u.id) ? (
                    <span className="inline-flex items-center gap-1">
                      On
                      <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={() => confirm(`Reset two-step sign-in for ${u.name}? Use this when they lose their phone.`) && resetMfa.mutate(u)} data-testid={`button-reset-mfa-${u.id}`}>Reset</Button>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Off</span>
                  )}
                </td>
                <td className="py-2.5 text-right">
                  <Button variant="outline" size="sm" onClick={() => setResetFor(u)} data-testid={`button-reset-${u.id}`}>
                    Reset
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add agent</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <Input placeholder="Full name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} data-testid="input-agent-name" />
            <Input placeholder="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} data-testid="input-agent-email" />
            <Input
              placeholder="Temporary password (10+ characters)"
              type="password"
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              data-testid="input-agent-password"
            />
            <Select value={form.role} onValueChange={(v) => setForm({ ...form, role: v })}>
              <SelectTrigger data-testid="select-agent-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(roles ?? [{ key: "agent", label: "Agent" }, { key: "admin", label: "Admin" }]).map((r) => <SelectItem key={r.key} value={r.key}>{r.key === "admin" ? "Admin (can change settings)" : r.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button onClick={() => create.mutate()} disabled={create.isPending} data-testid="button-save-agent">
              Add agent
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resetFor !== null} onOpenChange={(o) => !o && setResetFor(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset password for {resetFor?.name}</DialogTitle>
          </DialogHeader>
          <Input type="password" placeholder="New password (10+ characters)" value={newPw} onChange={(e) => setNewPw(e.target.value)} data-testid="input-reset-password" />
          <DialogFooter>
            <Button
              onClick={() =>
                update.mutate(
                  { id: resetFor!.id, patch: { password: newPw } },
                  {
                    onSuccess: () => {
                      setResetFor(null);
                      setNewPw("");
                    },
                  },
                )
              }
              data-testid="button-save-reset"
            >
              Set password
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------------- Account ----------------
export function AccountPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({
    mutationFn: () => api("POST", "/api/account/password", { current, next }),
    onSuccess: () => {
      setCurrent("");
      setNext("");
      toast({ title: "Password changed" });
    },
    onError: (e: Error) => toast({ title: "Could not change password", description: e.message, variant: "destructive" }),
  });
  return (
    <div>
      <PageHeader title="Account" description={`${user?.name} · ${user?.email} · ${cap(user?.role ?? "")}`} />
      <form
        className="max-w-sm space-y-3 p-4 md:p-6"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate();
        }}
      >
        <h2 className="text-sm font-semibold">Change password</h2>
        <div className="space-y-1.5">
          <Label htmlFor="cur">Current password</Label>
          <Input id="cur" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" data-testid="input-current-password" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="new">New password</Label>
          <Input id="new" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" data-testid="input-new-password" />
          <p className="text-xs text-muted-foreground">At least 10 characters.</p>
        </div>
        <Button type="submit" disabled={change.isPending} data-testid="button-change-password">
          Change password
        </Button>
      </form>
      <div className="border-t p-4 md:p-6">
        <MfaCard />
      </div>
      <div className="border-t p-4 md:p-6"><PushToggle /></div>
    </div>
  );
}
