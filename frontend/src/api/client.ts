// The standalone frontend runs in one of two modes. `mock` (the default) uses the fake data in src/data and needs no
// server. `live` (VITE_API=live) talks to the backend in web/ through the same-origin proxy set up in vite.config.ts,
// so the session cookie of Auth.js works without any cross-origin setting.
export const LIVE = import.meta.env.VITE_API === "live";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Calls the backend and returns its JSON. A non-2xx answer throws ApiError with the backend's `error` text. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? "GET",
    credentials: "same-origin",
    headers: init.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* a non-JSON body keeps data null */ }
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`);
  return data as T;
}
