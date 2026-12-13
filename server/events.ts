// A tiny in-process event bus. Ticket changes are announced here so features such as webhooks and
// parent and child tickets can react without the ticket code knowing about them.
// A listener that throws never affects the ticket change that caused the event.
export type TicketEvent = "ticket.created" | "ticket.status_changed" | "ticket.assigned" | "ticket.priority_changed" | "ticket.commented";
type Listener = (type: TicketEvent, data: { ticketId: number; from?: string | number | null; to?: string | number | null; kind?: string; author?: string }) => void;
const listeners: Listener[] = [];
export const onEvent = (fn: Listener) => { listeners.push(fn); };
export function emit(type: TicketEvent, data: Parameters<Listener>[1]) {
  for (const fn of listeners) { try { fn(type, data); } catch (e) { console.warn("[events]", (e as Error).message); } }
}
