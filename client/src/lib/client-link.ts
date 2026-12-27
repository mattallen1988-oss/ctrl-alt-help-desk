import { useQuery } from "@tanstack/react-query";

// The client link this browser came in with, so "New request" and "Service status" keep working after it.
const STORE = "hd_client";
let memory = "";

export function clientKey(): string {
  try {
    return localStorage.getItem(STORE) || memory;
  } catch {
    return memory;
  }
}
export function rememberClient(key?: string | null) {
  if (!key) return;
  memory = key;
  try {
    localStorage.setItem(STORE, key);
  } catch {
    /* storage blocked */
  }
}
/** Query parameters for the public notice and article routes. */
export const clientParam = (key = clientKey()) => (key ? { client: key } : {});

/** Client names for the pickers on staff pages. Empty when clients are not kept separate. */
export function useClients(): string[] {
  const { data } = useQuery<{ separateClients?: boolean; departments: string[] }>({ queryKey: ["/api/settings"] });
  return data?.separateClients ? data.departments : [];
}
