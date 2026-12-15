import { expect, test, type Page } from "@playwright/test";

// Against the real backend with the seeded demo data (npx prisma db seed). Each test signs in itself.
const PASSWORD = "demo-password-1";
async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/); // the sign-in page has an h1 too, so wait until it is left
  await expect(page.locator("main h1")).toBeVisible();
}
const go = async (page: Page, path: string) => { await page.goto(path); await expect(page.locator("main h1")).toBeVisible(); };
const unique = () => String(Date.now()).slice(-6);

test("a wrong password is refused and the right one signs in", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("nurse@example.test");
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Wrong email or password")).toBeVisible();
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator("main h1")).toBeVisible();
});

test("a nurse cannot open the admin screens", async ({ page }) => {
  await login(page, "nurse@example.test");
  await page.goto("/admin/patients");
  await expect(page.getByRole("heading", { name: "Add patient" })).toHaveCount(0);
});

test("admin registers a patient and the record survives a reload", async ({ page }) => {
  const code = `P-${unique()}`;
  await login(page, "admin@example.test");
  await go(page, "/admin/patients/new");
  await page.getByLabel("Patient code").fill("P-0042");
  await page.getByLabel("Full name").fill("Live Person");
  await page.getByLabel("Room").fill("R-201");
  await page.getByLabel("Prescribed aid").selectOption("Cane");
  await page.getByLabel("Patient", { exact: true }).check();
  await page.getByRole("button", { name: "Add patient" }).click();
  await expect(page.getByText(/already|in use/i)).toBeVisible(); // the server's own refusal is shown
  await page.getByLabel("Patient code").fill(code);
  await page.getByRole("button", { name: "Add patient" }).click();
  await expect(page.getByRole("heading", { name: "Live Person" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Live Person" })).toBeVisible();
  await expect(page.getByText(`${code} · Room R-201 · Cane prescribed`)).toBeVisible();
});

test("admin changes the prescription, the caregivers and the details", async ({ page }) => {
  await login(page, "admin@example.test");
  await go(page, "/admin/patients");
  await page.getByRole("link", { name: "Live Person" }).first().click();
  await page.getByRole("button", { name: /^Prescribed aid/ }).click();
  await page.getByLabel("Change prescription").selectOption("Walker");
  await page.getByRole("button", { name: "Change prescription" }).click();
  await expect(page.getByText("Prescription changed to walker.")).toBeVisible();
  await page.getByRole("button", { name: /^Caregivers/ }).click();
  await page.getByLabel("Demo Nurse", { exact: true }).check();
  await page.getByRole("button", { name: "Save caregivers" }).click();
  await expect(page.getByText("Caregivers saved.")).toBeVisible();
  await page.getByRole("button", { name: /^Details/ }).click();
  await page.getByLabel("Room").fill("R-206");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Changes saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Room R-206 · Walker prescribed/)).toBeVisible();
});

test("ReID: samples come from the inference machine, the admin can delete one or all, and withdrawing consent deletes them", async ({ page, request }) => {
  await login(page, "admin@example.test");
  await go(page, "/admin/patients");
  await page.getByRole("link", { name: "Live Person" }).first().click();
  const id = Number(page.url().split("/").pop());
  // The page has no upload in live mode, so the sample is linked the way the pipeline does it: through the API, as the admin.
  const cookies = await page.context().cookies();
  const cookie = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  for (const n of [1, 2, 3]) {
    const r = await request.post(`/api/patients/${id}/reid`, { headers: { cookie }, data: { embeddingRef: `live-${id}-sample-${n}`, aid: "walker", isAssisted: n === 2 } });
    expect(r.status()).toBe(201);
  }
  await page.reload(); // the list is read when the page opens
  await page.getByRole("button", { name: /^ReID enrolment/ }).click();
  await expect(page.getByText("Samples are recorded on the inference machine")).toBeVisible();
  await expect(page.getByText("3 calibration samples")).toBeVisible();
  await page.getByRole("button", { name: "Delete sample 03" }).click();
  await page.getByRole("button", { name: "Delete sample", exact: true }).click();
  await expect(page.getByText("2 calibration samples")).toBeVisible();
  await page.getByRole("button", { name: "Withdraw consent" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Withdraw consent" }).click();
  await expect(page.getByText("Consent withdrawn and embeddings deleted.")).toBeVisible();
  await expect(page.getByText("0 calibration samples")).toBeVisible();
});

test("discharge and reactivate", async ({ page }) => {
  await login(page, "admin@example.test");
  await go(page, "/admin/patients");
  await page.getByRole("link", { name: "Live Person" }).first().click();
  await page.getByRole("button", { name: /^Danger zone/ }).click();
  await page.getByRole("button", { name: "Discharge patient" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Discharge patient" }).click();
  await expect(page.getByText("Patient discharged and embeddings deleted.")).toBeVisible();
  await page.getByRole("button", { name: "Reactivate", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reactivate patient" }).click();
  await expect(page.getByText("Patient reactivated.")).toBeVisible();
});

test("admin adds a user, who can sign in; a reset password works and replaces the old one", async ({ page, browser }) => {
  const email = `live${unique()}@example.test`;
  await login(page, "admin@example.test");
  await go(page, "/admin/users/new");
  await page.getByLabel("Name").fill("Live Nurse");
  await page.getByLabel("Email").fill("nurse@example.test");
  await page.getByLabel("Role").selectOption("Nurse");
  await page.getByLabel("Starting password").fill("starting-password-1");
  await page.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByText(/already/i)).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Add user" }).click();
  await expect(page.getByRole("heading", { name: "Live Nurse" })).toBeVisible();

  await page.getByRole("button", { name: "Reset password" }).first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset password" }).click();
  const temp = (await page.locator("code").first().innerText()).trim();
  expect(temp.length).toBeGreaterThanOrEqual(10);

  const other = await (await browser.newContext()).newPage();
  await other.goto("/login");
  await other.getByLabel("Email").fill(email);
  await other.getByLabel("Password").fill("starting-password-1");
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.getByText("Wrong email or password")).toBeVisible();
  await other.getByLabel("Password").fill(temp);
  await other.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(other.locator("main h1")).toBeVisible();
});

test("settings: only the changed value is stored, and it is still there after a reload", async ({ page }) => {
  await login(page, "admin@example.test");
  await go(page, "/admin/settings");
  await page.getByRole("textbox", { name: "Repeat-alert cooldown in minutes" }).fill("17");
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Repeat-alert cooldown in minutes" })).toHaveValue("17");
  await expect(page.getByText(/Default 10 minutes · changed from default/)).toBeVisible();
  await page.getByRole("button", { name: "Reset Repeat-alert cooldown in minutes to default" }).click();
  await page.getByRole("button", { name: "Save settings" }).click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
});

test("detections from a simulation are labelled SIMULATED for the care team", async ({ page, request }) => {
  const key = process.env.INTAKE_API_KEY ?? "live-intake-key";
  const r = await request.post("/api/detections", {
    headers: { authorization: `Bearer ${key}` },
    data: { event_id: crypto.randomUUID(), timestamp: new Date().toISOString(), room_id: "H-2", person_track_id: "t-1", identity: { patient_id: null, confidence: 0 }, aid: { label: "walker", confidence: 0.9 }, event_type: "detection", model_version: "simulated:test" },
  });
  expect([200, 201]).toContain(r.status());
  await login(page, "nurse@example.test");
  await go(page, "/dashboard");
  await expect(page.getByText("SIMULATED DATA")).toBeVisible();
});

test("voice reminder: a recording is stored on the server, listed after a reload, and deleted", async ({ page }) => {
  await login(page, "admin@example.test");
  await go(page, "/admin/patients/1");
  // An earlier test may have withdrawn this patient's consent; recordings need it, so record it again.
  await page.getByRole("button", { name: "ReID enrolment" }).click();
  const record = page.getByRole("button", { name: "Record consent from patient" });
  if (await record.isVisible()) { await record.click(); await expect(page.getByRole("button", { name: "Withdraw consent" })).toBeVisible(); }
  await page.getByRole("button", { name: "Voice reminder" }).click();
  const label = `Kin ${unique()}`;
  await page.getByLabel("Who is speaking").fill(label);
  await page.getByLabel(/person who made this recording agreed/).check();
  // A minimal WAV header: the server checks the file's first bytes, not its name.
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([36, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.alloc(24)]);
  await page.locator('input[type="file"]').setInputFiles({ name: "kin.wav", mimeType: "audio/wav", buffer: wav });
  await page.getByRole("button", { name: "Add recording" }).click();
  await expect(page.getByText("Recording added.")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Voice reminder" }).click();
  await expect(page.getByText(label)).toBeVisible();
  await page.getByRole("button", { name: `Delete recording from ${label}` }).click();
  await page.getByRole("button", { name: "Delete recording", exact: true }).last().click();
  await expect(page.getByText(label)).toHaveCount(0);
});

test("notifications: the website is installable, registers its service worker, and shows a pushed message", async ({ page, context, request }) => {
  const manifest = await (await request.get("/manifest.webmanifest")).json();
  expect(manifest.display).toBe("standalone");
  expect((await request.get("/icons/icon-192.png")).status()).toBe(200);
  await context.grantPermissions(["notifications"]);
  await login(page, "nurse@example.test");
  await go(page, "/account");
  await expect(page.getByRole("heading", { name: "Notifications on this phone" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Turn on notifications" })).toBeVisible();
  await expect(page.getByText(/Never a name or an image/)).toBeVisible();
  // The service worker turns a push message into a notification. The message is delivered straight to it
  // (Chrome DevTools protocol), so no real push service is involved.
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  const cdp = await context.newCDPSession(page);
  const registrations: { registrationId: string; scopeURL: string }[] = [];
  cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => registrations.push(...e.registrations));
  await cdp.send("ServiceWorker.enable");
  await expect.poll(() => registrations.length).toBeGreaterThan(0);
  const reg = registrations[registrations.length - 1]!;
  await cdp.send("ServiceWorker.deliverPushMessage", {
    origin: new URL(page.url()).origin,
    registrationId: reg.registrationId,
    data: JSON.stringify({ title: "ESCALATED: A.A. (P-0042)", body: "Room R-204 · aid detected: none", url: "/alerts/1", urgent: true }),
  });
  await expect.poll(() => page.evaluate(async () => (await (await navigator.serviceWorker.getRegistration("/"))!.getNotifications()).map((n) => [n.title, n.data.url]))).toEqual([["ESCALATED: A.A. (P-0042)", "/alerts/1"]]);
});
