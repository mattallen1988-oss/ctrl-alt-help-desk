import { QueryClient, QueryFunction } from "@tanstack/react-query";

const API_BASE = "__PORT_5000__".startsWith("__") ? "" : "__PORT_5000__";

// Session token held in memory. The server also sets an HttpOnly cookie,
// which keeps self-hosted users signed in across page reloads.
let authToken: string | null = null;
export function setAuthToken(t: string | null) {
  authToken = t;
}
/** Base URL and auth header for raw fetches (file uploads and downloads). */
export function rawFetch(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
  return fetch(`${API_BASE}${url}`, { ...init, headers, credentials: "same-origin" }).then(async (res) => {
    await throwIfResNotOk(res);
    return res;
  });
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function throwIfResNotOk(res: Response) {
  if (!res.ok) {
    let msg = res.statusText;
    try {
      const j = await res.json();
      msg = j.message || msg;
      if (res.status === 403 && j.mfaSetupRequired) window.dispatchEvent(new Event("mfa-setup-required"));
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, msg);
  }
}

export async function apiRequest(method: string, url: string, data?: unknown): Promise<Response> {
  const headers: Record<string, string> = {};
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  const res = await fetch(`${API_BASE}${url}`, {
    method,
    headers,
    body: data !== undefined ? JSON.stringify(data) : undefined,
    credentials: "same-origin",
  });
  await throwIfResNotOk(res);
  return res;
}

export async function api<T = any>(method: string, url: string, data?: unknown): Promise<T> {
  const res = await apiRequest(method, url, data);
  return res.json();
}

type UnauthorizedBehavior = "returnNull" | "throw";
export const getQueryFn: <T>(options: { on401: UnauthorizedBehavior }) => QueryFunction<T> =
  ({ on401 }) =>
  async ({ queryKey }) => {
    const [path, params] = queryKey as [string, Record<string, unknown> | undefined];
    let url = path;
    if (params && typeof params === "object") {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
      const s = qs.toString();
      if (s) url += `?${s}`;
    } else if (queryKey.length > 1) {
      url = queryKey.join("/");
    }
    const headers: Record<string, string> = {};
    if (authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetch(`${API_BASE}${url}`, { headers, credentials: "same-origin" });
    if (on401 === "returnNull" && res.status === 401) return null;
    await throwIfResNotOk(res);
    return await res.json();
  };

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      queryFn: getQueryFn({ on401: "throw" }),
      refetchInterval: false,
      refetchOnWindowFocus: true,
      staleTime: 15000,
      retry: false,
    },
    mutations: { retry: false },
  },
});
