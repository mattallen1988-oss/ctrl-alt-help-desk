import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { X } from "lucide-react";

export type Holiday = { date: string; name: string };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const nth = (y: number, m: number, dow: number, n: number) => { const d = new Date(y, m, 1); d.setDate(1 + ((dow - d.getDay() + 7) % 7) + (n - 1) * 7); return d; };
const last = (y: number, m: number, dow: number) => { const d = new Date(y, m + 1, 0); d.setDate(d.getDate() - ((d.getDay() - dow + 7) % 7)); return d; };
// A holiday on Saturday is observed Friday, on Sunday it is observed Monday
const observed = (d: Date) => { const o = new Date(d); if (d.getDay() === 6) o.setDate(d.getDate() - 1); if (d.getDay() === 0) o.setDate(d.getDate() + 1); return o; };

/** United States federal holidays for a year. Towns usually add or drop a few, so staff can edit the list. */
export function federalHolidays(y: number): Holiday[] {
  const fixed = (m: number, day: number) => observed(new Date(y, m, day));
  return [
    { date: ymd(fixed(0, 1)), name: "New Year's Day" },
    { date: ymd(nth(y, 0, 1, 3)), name: "Martin Luther King Jr. Day" },
    { date: ymd(nth(y, 1, 1, 3)), name: "Presidents Day" },
    { date: ymd(last(y, 4, 1)), name: "Memorial Day" },
    { date: ymd(fixed(5, 19)), name: "Juneteenth" },
    { date: ymd(fixed(6, 4)), name: "Independence Day" },
    { date: ymd(nth(y, 8, 1, 1)), name: "Labor Day" },
    { date: ymd(nth(y, 9, 1, 2)), name: "Columbus Day" },
    { date: ymd(fixed(10, 11)), name: "Veterans Day" },
    { date: ymd(nth(y, 10, 4, 4)), name: "Thanksgiving" },
    { date: ymd(fixed(11, 25)), name: "Christmas Day" },
  ];
}

export function HolidayCalendar({ value, onChange }: { value: Holiday[]; onChange: (v: Holiday[]) => void }) {
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const year = new Date().getFullYear();
  const today = ymd(new Date());
  const sorted = [...value].sort((a, b) => a.date.localeCompare(b.date));
  const merge = (add: Holiday[]) => onChange([...value, ...add.filter((h) => !value.some((v) => v.date === h.date))]);
  const upcoming = sorted.filter((h) => h.date >= today).length;
  return (
    <div className="space-y-2 rounded-md border p-3" data-testid="holiday-calendar">
      <div className="text-sm font-medium">Holidays</div>
      <p className="text-xs text-muted-foreground">The SLA clock stops on these days, like a weekend. Critical tickets still run around the clock. Changes apply to tickets created or reopened afterward.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => merge(federalHolidays(year))} data-testid="button-holidays-add-year">Add {year} federal holidays</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => merge(federalHolidays(year + 1))} data-testid="button-holidays-add-next">Add {year + 1} federal holidays</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input type="date" className="h-8 w-40" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Holiday date" data-testid="input-holiday-date" />
        <Input className="h-8 w-48" placeholder="Name, such as Day after Thanksgiving" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label="Holiday name" data-testid="input-holiday-name" />
        <Button type="button" size="sm" disabled={!date} onClick={() => { merge([{ date, name: name.trim() || "Holiday" }]); setDate(""); setName(""); }} data-testid="button-holiday-add">Add</Button>
      </div>
      {sorted.length ? (
        <ul className="max-h-56 divide-y overflow-auto rounded-md border text-sm" data-testid="holiday-list">
          {sorted.map((h) => (
            <li key={h.date} className={"flex items-center justify-between px-2 py-1 " + (h.date < today ? "text-muted-foreground" : "")}>
              <span><span className="tabular-nums">{h.date}</span> {h.name}</span>
              <Button type="button" size="icon" variant="ghost" className="size-6" aria-label={`Remove ${h.name} ${h.date}`} onClick={() => onChange(value.filter((x) => x.date !== h.date))}><X className="size-3.5" /></Button>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-muted-foreground">No holidays yet.</p>}
      {sorted.length ? <p className="text-xs text-muted-foreground">{upcoming} upcoming. Select Save changes to keep them.</p> : null}
    </div>
  );
}
