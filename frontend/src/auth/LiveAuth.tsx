import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "../api/client";
import type { Role, SessionUser } from "../data/types";
import { AuthCtx, type Auth, type SignInResult } from "./AuthContext";

type Me = { user: SessionUser & { hasPushoverKey: boolean } };

/**
 * Sign-in against the real backend (Auth.js, session cookie). The role comes from GET /api/account, never from the
 * browser: the server reads it from the database on every request, so a deactivated user is out at once.
 */
export function LiveAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [hasKey, setHasKey] = useState(false);
  const [ready, setReady] = useState(false);

  const load = useCallback(async (): Promise<SessionUser | null> => {
    try {
      const { user: me } = await api<Me>("/api/account");
      const u: SessionUser = { id: me.id, name: me.name, email: me.email, role: me.role as Role };
      setUser(u);
      setHasKey(me.hasPushoverKey);
      return u;
    } catch {
      setUser(null);
      return null;
    } finally {
      setReady(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const value = useMemo<Auth>(() => ({
    user,
    ready,
    async signIn(email, password): Promise<SignInResult> {
      const { csrfToken } = await api<{ csrfToken: string }>("/api/auth/csrf");
      // Without this header Auth.js answers with a redirect to an address of its own choosing. With it, the answer is
      // JSON ({ url }), and on a failure that url names the reason (too_many_attempts or a wrong password).
      const res = await fetch("/api/auth/callback/credentials", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Auth-Return-Redirect": "1" },
        body: new URLSearchParams({ csrfToken, email: email.trim(), password }),
      });
      const body = (await res.json().catch(() => null)) as { url?: string } | null;
      const me = await load();
      if (me) return { ok: true, user: me };
      return { ok: false, reason: (body?.url ?? "").includes("too_many_attempts") ? "locked" : "wrong" };
    },
    async signOut() {
      try {
        const { csrfToken } = await api<{ csrfToken: string }>("/api/auth/csrf");
        await fetch("/api/auth/signout", {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Auth-Return-Redirect": "1" },
          body: new URLSearchParams({ csrfToken }),
        });
      } finally {
        setUser(null);
        setHasKey(false);
      }
    },
    async changePassword(current, next) {
      if (next.length < 10) return "weak";
      try {
        await api("/api/account/password", { method: "POST", body: { currentPassword: current, newPassword: next } });
        return "ok";
      } catch (e) {
        if (e instanceof ApiError && e.status === 429) return "locked";
        return "wrong";
      }
    },
    pushoverKey: "",
    hasPushoverKey: hasKey,
    async savePushoverKey(key) {
      try {
        await api("/api/account/pushover", { method: "PUT", body: { key } });
        setHasKey(key !== "");
        return true;
      } catch {
        return false;
      }
    },
  }), [user, ready, hasKey, load]);

  return <AuthCtx.Provider value={value}>{children}</AuthCtx.Provider>;
}
