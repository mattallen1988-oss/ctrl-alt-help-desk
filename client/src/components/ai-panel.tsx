import { useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";

type C = { enabled: boolean; style: "ollama" | "openai"; url: string; model: string; timeoutSec: number; hasKey?: boolean; apiKey?: string; clearKey?: boolean };
const control = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

export function AiPanel() {
  const { toast } = useToast();
  const q = useQuery<C>({ queryKey: ["/api/settings/ai"] });
  const [f, setF] = useState<C | null>(null), [msg, setMsg] = useState("");
  useEffect(() => { if (q.data && !f) setF(q.data); }, [q.data, f]);
  const save = useMutation({
    mutationFn: () => api("PUT", "/api/settings/ai", f),
    onSuccess: () => { setF(null); queryClient.invalidateQueries({ queryKey: ["/api/settings/ai"] }); queryClient.invalidateQueries({ queryKey: ["/api/ai/status"] }); toast({ title: "AI helper settings saved" }); },
    onError: (e: Error) => toast({ title: e.message.replace(/^\d+:\s*/, ""), variant: "destructive" }),
  });
  const test = useMutation({
    mutationFn: () => api<{ sample: string }>("POST", "/api/settings/ai/test", f),
    onSuccess: (r) => setMsg(`Connected. The model said: ${r.sample}`),
    onError: (e: Error) => setMsg(e.message.replace(/^\d+:\s*/, "")),
  });
  if (!f) return <p className="text-sm text-muted-foreground">Loading...</p>;
  return (
    <div className="space-y-4" data-testid="ai-panel">
      <div>
        <h2 className="text-base font-semibold">AI helpers</h2>
        <p className="mt-1 text-sm text-muted-foreground">Summarize a ticket, draft a reply, and suggest a category and priority, using a model you run yourself, or a hosted service you give a key for. Off by default. Nothing is sent anywhere except the address below. Technicians review every suggestion. Tickets marked CJIS are never sent. Names, emails and phone numbers are removed before sending.</p>
      </div>
      <label className="flex items-center gap-2 text-sm"><Switch checked={f.enabled} onCheckedChange={(v) => setF({ ...f, enabled: v })} data-testid="ai-enabled" />Turn on AI helpers</label>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="ai-style">Server type</Label><select id="ai-style" className={control} value={f.style} onChange={(e) => setF({ ...f, style: e.target.value as C["style"] })} data-testid="ai-style"><option value="ollama">Ollama</option><option value="openai">OpenAI-compatible (llama.cpp, vLLM)</option></select></div>
        <div><Label htmlFor="ai-model">Model name</Label><Input id="ai-model" value={f.model} onChange={(e) => setF({ ...f, model: e.target.value })} data-testid="ai-model" /></div>
        <div className="sm:col-span-2"><Label htmlFor="ai-url">Server address</Label><Input id="ai-url" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} data-testid="ai-url" /></div>
        <div className="sm:col-span-2">
          <Label htmlFor="ai-key">Access key (only for hosted services)</Label>
          <Input id="ai-key" type="password" autoComplete="off" placeholder={f.hasKey && !f.clearKey ? "A key is saved. Type a new one to replace it." : "Leave empty for a server you run yourself"} value={f.apiKey ?? ""} onChange={(e) => setF({ ...f, apiKey: e.target.value })} data-testid="ai-key" />
          {f.hasKey ? <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" checked={!!f.clearKey} onChange={(e) => setF({ ...f, clearKey: e.target.checked })} data-testid="ai-clear-key" />Remove the saved key</label> : null}
          <p className="mt-1 text-xs text-muted-foreground">The key is stored encrypted and is never shown again. A key is only sent over https. With a hosted service, ticket text (names, emails and phone numbers removed) leaves your network. Cloudflare Workers AI: choose OpenAI-compatible, use the address https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1 and a model such as @cf/meta/llama-3.1-8b-instruct-fp8.</p>
        </div>
        <div><Label htmlFor="ai-timeout">Seconds to wait</Label><Input id="ai-timeout" type="number" min={5} max={300} value={f.timeoutSec} onChange={(e) => setF({ ...f, timeoutSec: Number(e.target.value) || 60 })} data-testid="ai-timeout" /></div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="ai-save">Save</Button>
        <Button variant="outline" onClick={() => { setMsg(""); test.mutate(); }} disabled={test.isPending} data-testid="ai-test">{test.isPending ? "Testing..." : "Test connection"}</Button>
        {msg ? <span className="text-sm" data-testid="ai-test-result">{msg}</span> : null}
      </div>
    </div>
  );
}
