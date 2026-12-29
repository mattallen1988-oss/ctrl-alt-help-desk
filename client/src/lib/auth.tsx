import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, setAuthToken, queryClient } from "./queryClient";
import type { PublicUser } from "@shared/schema";

export type AreaKey = string;
type AuthCtx = {
  access: Record<string, number>;
  can: (area: string, level?: 1 | 2) => boolean;
  user: PublicUser | null;
  loading: boolean;
  login: (email: string, password: string, code?: string) => Promise<"ok" | "mfa">;
  mfaSetupRequired: boolean;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [mfaSetupRequired, setMfa] = useState(false);
  const [idle, setIdle] = useState(0);
  const [access, setAccess] = useState<Record<string, number>>({});

  const refresh = () =>
    api<{ user: PublicUser; access?: Record<string, number>; mfaSetupRequired?: boolean; idleTimeoutMinutes?: number }>("GET", "/api/auth/me").then((r) => {
      setUser(r.user);
      setAccess(r.access ?? {});
      setMfa(!!r.mfaSetupRequired);
      setIdle(r.idleTimeoutMinutes ?? 0);
    });

  useEffect(() => {
    // Restores a session from the HttpOnly cookie when one exists
    refresh()
      .catch(() => setUser(null))
      .finally(() => setLoading(false));
    // A request blocked because two-step sign-in is now required shows the setup screen
    const onBlocked = () => setMfa(true);
    window.addEventListener("mfa-setup-required", onBlocked);
    return () => window.removeEventListener("mfa-setup-required", onBlocked);
  }, []);

  // Signs out on the client after the idle timeout (the server enforces it too)
  useEffect(() => {
    if (!user || !idle) return;
    let last = Date.now();
    const bump = () => (last = Date.now());
    const evs = ["pointerdown", "keydown", "scroll"];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const t = setInterval(() => {
      if (Date.now() - last > idle * 60000) logout();
    }, 30000);
    return () => {
      clearInterval(t);
      evs.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [user, idle]);

  const login = async (email: string, password: string, code?: string) => {
    const r = await api<{ token?: string; user?: PublicUser; mfaRequired?: boolean }>("POST", "/api/auth/login", { email, password, ...(code ? { code } : {}) });
    if (r.mfaRequired && !r.token) return "mfa";
    setAuthToken(r.token!);
    await refresh().catch(() => setUser(r.user!));
    queryClient.invalidateQueries({ queryKey: ["/api/public/config"] }); // staff get more than visitors
    return "ok";
  };
  const logout = async () => {
    await api("POST", "/api/auth/logout").catch(() => undefined);
    setAuthToken(null);
    setUser(null);
    setAccess({});
    setMfa(false);
    queryClient.clear();
  };

  return <Ctx.Provider value={{ access, can: (a, l = 1) => user?.role === "admin" || (access[a] ?? 0) >= l, user, loading, login, logout, mfaSetupRequired, refresh }}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useAuth outside provider");
  return c;
}
