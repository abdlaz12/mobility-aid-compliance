import { NextResponse } from "next/server";
import { checkBearerKey } from "@/lib/api-key";
import { recordHeartbeat } from "@/lib/heartbeat";
import { readTextLimited } from "@/lib/http";

/**
 * POST /api/model/heartbeat: for the model service (same API key as the intake). Send it every minute or so, also
 * when no one is in view. Optional body `{"model_version": "..."}`. If the reports stop for longer than the
 * "detection service offline after" setting, the care team is notified that monitoring is paused.
 */
export async function POST(request: Request) {
  const auth = checkBearerKey(request.headers.get("authorization"));
  if (auth === "missing_config") return NextResponse.json({ error: "Server is missing INTAKE_API_KEY" }, { status: 500 });
  if (auth !== "ok") return NextResponse.json({ error: "Missing or wrong API key" }, { status: 401 });
  const text = await readTextLimited(request, 1024);
  if (text === null) return NextResponse.json({ error: "Body is too large (1 KiB at most)" }, { status: 413 });
  let version: string | undefined;
  if (text.trim()) {
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      if (body && typeof body === "object" && typeof body.model_version === "string") version = body.model_version;
    } catch {
      return NextResponse.json({ error: "Body is not valid JSON" }, { status: 400 });
    }
  }
  await recordHeartbeat(version);
  return NextResponse.json({ ok: true });
}
