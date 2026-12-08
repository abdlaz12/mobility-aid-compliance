import { handle } from "@/lib/http";
import { requireApiUser } from "@/lib/dal";
import { getOwnProfile } from "@/lib/dal-users";

/** GET /api/account: who is signed in (id, name, email, role) and whether they have a Pushover key. Any signed-in user. */
export async function GET() {
  return handle(async () => ({ user: await getOwnProfile(await requireApiUser()) }));
}
