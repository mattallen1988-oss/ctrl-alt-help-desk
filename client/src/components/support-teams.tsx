import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useToast } from "@/hooks/use-toast";
import { api } from "@/lib/queryClient";
import type { PublicUser, SettingsView } from "@shared/schema";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Plus, Send, Trash2 } from "lucide-react";

type Team = SettingsView["supportTeams"][number];

/** Support teams editor: members, default team and category routing. */
export function SupportTeamsPanel({
  d,
  up,
  categories,
  agents,
  savedTeams,
}: {
  d: SettingsView;
  up: <K extends keyof SettingsView>(k: K, v: SettingsView[K]) => void;
  categories: string[];
  agents: PublicUser[];
  savedTeams: string[];
}) {
  const [name, setName] = useState("");
  const teams = d.supportTeams;
  const setTeams = (next: Team[]) => up("supportTeams", next);
  const clean = name.trim();
  const exists = teams.some((t) => t.name.toLowerCase() === clean.toLowerCase());

  const remove = (n: string) => {
    if (teams.length <= 1) return;
    const next = teams.filter((t) => t.name !== n);
    setTeams(next);
    if (d.defaultTeam === n) up("defaultTeam", next[0].name);
    const routes = { ...d.categoryTeams };
    for (const k of Object.keys(routes)) if (routes[k] === n) delete routes[k];
    up("categoryTeams", routes);
  };

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div>
          <h2 className="font-semibold">Support teams</h2>
          <p className="text-sm text-muted-foreground">
            Teams are the groups that work tickets, like Help Desk or GIS. Agents see their teams' tickets under My teams, and load-balanced
            assignment picks the least busy member of the ticket's team.
          </p>
        </div>
        <div className="divide-y rounded-md border">
          {teams.map((t) => (
            <div key={t.name} className="space-y-2 p-3" data-testid={`row-team-${t.name}`}>
              <div className="flex items-center justify-between gap-2">
                <div className="font-medium">
                  {t.name}
                  {d.defaultTeam === t.name ? <span className="ml-2 rounded border px-1.5 py-0.5 text-xs text-muted-foreground">Default</span> : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={teams.length <= 1}
                  onClick={() => remove(t.name)}
                  aria-label={`Remove ${t.name}`}
                  data-testid={`button-remove-team-${t.name}`}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {agents.length === 0 ? <span className="text-sm text-muted-foreground">Add agents under Admin first.</span> : null}
                {agents.map((a) => {
                  const on = t.members.includes(a.id);
                  return (
                    <Button
                      key={a.id}
                      type="button"
                      size="sm"
                      variant={on ? "default" : "outline"}
                      aria-pressed={on}
                      onClick={() =>
                        setTeams(teams.map((x) => (x.name === t.name ? { ...x, members: on ? x.members.filter((m) => m !== a.id) : [...x.members, a.id] } : x)))
                      }
                      data-testid={`button-member-${t.name}-${a.id}`}
                    >
                      {a.name}
                    </Button>
                  );
                })}
              </div>
              <TeamChannel
                team={t.name}
                hint={d.teamChannelHints?.[t.name]}
                saved={savedTeams.includes(t.name)}
                onSaved={(hints) => up("teamChannelHints", hints)}
              />
            </div>
          ))}
        </div>
        <form
          className="flex max-w-md gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!clean || exists) return;
            setTeams([...teams, { name: clean, members: [] }]);
            setName("");
          }}
        >
          <Input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder="New team name, e.g. Security" data-testid="input-new-team" />
          <Button type="submit" variant="outline" disabled={!clean || exists} data-testid="button-add-team">
            <Plus className="size-4" /> Add
          </Button>
        </form>
        <p className="text-xs text-muted-foreground">Removing a team does not change existing tickets. Click Save changes to apply.</p>
      </section>

      <section className="space-y-3">
        <div>
          <h2 className="font-semibold">Routing</h2>
          <p className="text-sm text-muted-foreground">New tickets go to the team for their category. Portal, email and Teams tickets start in the default team.</p>
        </div>
        <div className="flex items-center gap-3 text-sm">
          <span className="w-40">Default team</span>
          <Select value={d.defaultTeam} onValueChange={(v) => up("defaultTeam", v)}>
            <SelectTrigger className="h-8 w-60" data-testid="select-default-team">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {teams.map((t) => (
                <SelectItem key={t.name} value={t.name}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {categories.map((c) => (
          <div key={c} className="flex items-center gap-3 text-sm">
            <span className="w-40 truncate">{c}</span>
            <Select
              value={d.categoryTeams[c] && teams.some((t) => t.name === d.categoryTeams[c]) ? d.categoryTeams[c] : "default"}
              onValueChange={(v) => {
                const next = { ...d.categoryTeams };
                if (v === "default") delete next[c];
                else next[c] = v;
                up("categoryTeams", next);
              }}
            >
              <SelectTrigger className="h-8 w-60" data-testid={`select-route-${c}`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">Default team</SelectItem>
                {teams.map((t) => (
                  <SelectItem key={t.name} value={t.name}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ))}
      </section>
    </div>
  );
}

/** Optional Teams channel for one team's workflow alerts. The URL is a secret, so only its host is shown after saving. */
function TeamChannel({
  team,
  hint,
  saved,
  onSaved,
}: {
  team: string;
  hint?: string;
  saved: boolean;
  onSaved: (hints: Record<string, string>) => void;
}) {
  const { toast } = useToast();
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  const save = useMutation({
    mutationFn: (value: string) => api<SettingsView>("PUT", "/api/settings/team-channels", { team, url: value }),
    onSuccess: (v, value) => {
      onSaved(v.teamChannelHints);
      setUrl("");
      setOpen(false);
      toast({ title: value ? `${team} channel saved` : `${team} alerts will use the main channel` });
    },
    onError: (e: Error) => toast({ title: "Could not save", description: e.message, variant: "destructive" }),
  });
  const test = useMutation({
    mutationFn: () => api<{ message: string }>("POST", "/api/settings/team-channels/test", { team }),
    onSuccess: (r) => toast({ title: r.message }),
    onError: (e: Error) => toast({ title: "Test failed", description: e.message, variant: "destructive" }),
  });
  const slug = team.replace(/\s+/g, "-");

  if (!saved) {
    return <p className="text-xs text-muted-foreground">Workflow alerts: save changes first, then you can give this team its own Teams channel.</p>;
  }
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground" data-testid={`text-channel-${slug}`}>
          Workflow alerts: {hint ? <>team channel ({hint})</> : "main help desk channel"}
        </span>
        {!open ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid={`button-edit-channel-${slug}`}>
            {hint ? "Change" : "Use a team channel"}
          </Button>
        ) : null}
        {hint ? (
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => test.mutate()} disabled={test.isPending} data-testid={`button-test-channel-${slug}`}>
              <Send className="size-4" /> Test
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => save.mutate("")} disabled={save.isPending} data-testid={`button-clear-channel-${slug}`}>
              Use main channel
            </Button>
          </>
        ) : null}
      </div>
      {open ? (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (url.trim()) save.mutate(url.trim());
          }}
        >
          <Input
            type="password"
            autoComplete="off"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://... (Teams Workflows URL)"
            aria-label={`Teams channel URL for ${team}`}
            data-testid={`input-channel-${slug}`}
          />
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={!url.trim() || save.isPending} data-testid={`button-save-channel-${slug}`}>
              Save
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={() => { setOpen(false); setUrl(""); }}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
