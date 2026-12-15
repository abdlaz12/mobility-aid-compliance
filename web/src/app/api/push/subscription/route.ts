import { handle, readJson } from "@/lib/http";
import { HttpError, requireApiUser } from "@/lib/dal";
import { parseSubscription, publicKey, pushStatus, removeSubscription, saveSubscription } from "@/lib/push";

/** GET /api/push/subscription: whether Web Push is set up, the public key the browser needs, and how many of your devices are on. */
export async function GET() {
  return handle(async () => {
    const user = await requireApiUser();
    return { ...(await pushStatus(user)), publicKey: publicKey() };
  });
}

/** POST /api/push/subscription: turn notifications on for this device. Body: the browser's subscription JSON. */
export async function POST(request: Request) {
  return handle(async () => {
    const user = await requireApiUser();
    const parsed = parseSubscription(await readJson(request));
    if (!parsed.ok) throw new HttpError(400, parsed.error);
    await saveSubscription(user, parsed.value);
    return { ok: true };
  });
}

/** DELETE /api/push/subscription: turn notifications off for this device. Body: {endpoint}. */
export async function DELETE(request: Request) {
  return handle(async () => {
    const user = await requireApiUser();
    const body = await readJson(request);
    if (typeof body.endpoint !== "string") throw new HttpError(400, "Missing push endpoint.");
    await removeSubscription(user, body.endpoint);
    return { ok: true };
  });
}
