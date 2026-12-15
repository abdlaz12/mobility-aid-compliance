import { handle } from "@/lib/http";
import { requireApiUser } from "@/lib/dal";
import { sendTest } from "@/lib/push";

/** POST /api/push/test: send a test notification (no patient data) to your own devices. */
export async function POST() {
  return handle(async () => {
    const user = await requireApiUser();
    await sendTest(user);
    return { ok: true };
  });
}
