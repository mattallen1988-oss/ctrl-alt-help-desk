import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

export type TplField = { id: string; label: string; kind: "text" | "longtext" | "choice" | "yesno" | "date"; required: boolean; options: string[]; help: string };
export type PortalTemplate = { id: number; name: string; description: string; icon: string; type: "incident" | "request"; fields: TplField[]; serviceGroup?: string; eta?: string; cost?: string; includes?: string; keywords?: string };

const sel = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

/** The questions of one template. Answers are keyed by field id. */
export function TemplateFields({ fields, answers, change, prefix = "tpl" }: { fields: TplField[]; answers: Record<string, string>; change: (a: Record<string, string>) => void; prefix?: string }) {
  const set = (id: string, v: string) => change({ ...answers, [id]: v });
  return (
    <div className="space-y-3">
      {fields.map((f) => {
        const id = `${prefix}-${f.id}`;
        const v = answers[f.id] ?? "";
        return (
          <div key={f.id} className="space-y-1.5">
            <Label htmlFor={id}>
              {f.label}
              {f.required ? "" : " (optional)"}
            </Label>
            {f.kind === "longtext" ? (
              <Textarea id={id} rows={3} value={v} onChange={(e) => set(f.id, e.target.value)} required={f.required} data-testid={`input-${id}`} />
            ) : f.kind === "choice" ? (
              <select id={id} className={sel} value={v} onChange={(e) => set(f.id, e.target.value)} required={f.required} data-testid={`input-${id}`}>
                <option value="">Choose one</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : f.kind === "yesno" ? (
              <select id={id} className={sel} value={v} onChange={(e) => set(f.id, e.target.value)} required={f.required} data-testid={`input-${id}`}>
                <option value="">Choose one</option>
                <option value="Yes">Yes</option>
                <option value="No">No</option>
              </select>
            ) : (
              <Input id={id} type={f.kind === "date" ? "date" : "text"} value={v} onChange={(e) => set(f.id, e.target.value)} required={f.required} maxLength={300} data-testid={`input-${id}`} />
            )}
            {f.help ? <p className="text-xs text-muted-foreground">{f.help}</p> : null}
          </div>
        );
      })}
    </div>
  );
}
