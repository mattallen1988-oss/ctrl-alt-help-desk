import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fmtDate } from "@/components/common";
import { api, queryClient } from "@/lib/queryClient";

type Item = { id: number; title: string; changedBy: string; changedAt: string; note: string };
type Detail = Item & { snapshot: Record<string, any>; fields?: { id: string; label: string; kind: string }[] };

/** Lines that are only in the old text (restoring brings them back) or only in the current text (restoring removes them). */
export function lineDiff(oldText: string, curText: string) {
  const a = oldText.split("\n"), b = curText.split("\n");
  if (a.length * b.length > 250000) return a.map((t) => ({ t, k: "add" as const }));
  const m = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) m[i][j] = a[i] === b[j] ? m[i + 1][j + 1] + 1 : Math.max(m[i + 1][j], m[i][j + 1]);
  const out: { t: string; k: "same" | "add" | "del" }[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ t: a[i], k: "same" }); i++; j++; }
    else if (m[i + 1][j] >= m[i][j + 1]) out.push({ t: a[i++], k: "add" });
    else out.push({ t: b[j++], k: "del" });
  }
  while (i < a.length) out.push({ t: a[i++], k: "add" });
  while (j < b.length) out.push({ t: b[j++], k: "del" });
  return out;
}

export const kbText = (s: Record<string, any>) => `Title: ${s.title}\nVisibility: ${({ public: "Public portal and agents", staff: "Agents only", draft: "Draft" } as Record<string, string>)[s.audience] ?? s.audience}\nKeywords: ${s.keywords}\n\n${s.body}`;
export const docText = (s: Record<string, any>, fields: { id: string; label: string; kind: string }[] = []) =>
  [`Title: ${s.title}`, ...fields.map((f) => `${f.label}: ${s.data?.[f.id] === undefined || s.data?.[f.id] === "" ? "" : f.kind === "yesno" ? (s.data[f.id] ? "Yes" : "No") : s.data[f.id]}`)].join("\n");

/** Earlier versions of an article or document, with what a restore would change. `current` is the text shown now. */
export function VersionHistory({ base, current, toText, canRestore, onRestored }: {
  base: string; current: string; toText: (d: Detail) => string; canRestore: boolean; onRestored?: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const { data } = useQuery<Item[]>({ queryKey: [base + "/versions"], staleTime: 0 });
  const { data: detail } = useQuery<Detail>({ queryKey: [`${base}/versions/${open}`], enabled: open !== null, staleTime: 0 });
  const restore = useMutation({
    mutationFn: (id: number) => api("POST", `${base}/versions/${id}/restore`),
    onSuccess: () => { setOpen(null); queryClient.invalidateQueries({ queryKey: [base + "/versions"] }); queryClient.invalidateQueries({ queryKey: [base] }); onRestored?.(); },
  });
  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3 text-sm" data-testid="version-history">
      <h3 className="flex items-center gap-1.5 font-semibold"><History className="size-4" /> Earlier versions</h3>
      {!data ? <p className="text-muted-foreground">Loading...</p> : !data.length ? <p className="text-muted-foreground">No earlier versions yet. The version before each change is kept here.</p> : (
        <ul className="space-y-1">
          {data.map((v) => (
            <li key={v.id}>
              <button type="button" className={`w-full rounded px-2 py-1 text-left hover-elevate ${open === v.id ? "bg-muted" : ""}`} onClick={() => setOpen(open === v.id ? null : v.id)} aria-expanded={open === v.id} data-testid={`button-version-${v.id}`}>
                <span className="font-medium">{fmtDate(v.changedAt)}</span> <span className="text-muted-foreground">replaced by {v.changedBy}{v.note ? ` · ${v.note}` : ""}</span>
              </button>
              {open === v.id ? (
                <div className="mt-1 space-y-2 px-2">
                  {!detail || detail.id !== v.id ? <p className="text-muted-foreground">Loading...</p> : (() => {
                    const lines = lineDiff(toText(detail), current);
                    const changed = lines.some((l) => l.k !== "same");
                    return <>
                      <p className="text-xs text-muted-foreground">{changed ? "Restoring this version adds the green lines and removes the red ones." : "This version matches the current text."}</p>
                      <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded border bg-background p-2 text-xs" data-testid="version-diff">
                        {lines.map((l, i) => <div key={i} className={l.k === "add" ? "bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100" : l.k === "del" ? "bg-red-100 text-red-950 line-through dark:bg-red-950 dark:text-red-100" : ""}>{l.k === "add" ? "+ " : l.k === "del" ? "- " : "  "}{l.t}</div>)}
                      </pre>
                      {canRestore ? <Button size="sm" disabled={restore.isPending} onClick={() => confirm("Restore this version? The current text is kept in the history, so you can undo it.") && restore.mutate(v.id)} data-testid={`button-restore-${v.id}`}>Restore this version</Button> : null}
                      {restore.isError ? <p role="alert" className="text-xs text-destructive">{(restore.error as Error).message.replace(/^\d+:\s*/, "")}</p> : null}
                    </>;
                  })()}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
