#!/usr/bin/env node
// Try a REAL Pushover account before relying on it (traceability FR5.1, FR5.2). Sends nothing unless you ask.
//   PUSHOVER_APP_TOKEN=<your application token> node scripts/try-pushover.mjs <user key>            check the key only
//   PUSHOVER_APP_TOKEN=<your application token> node scripts/try-pushover.mjs <user key> --send     also send a test message
// The application token is created at pushover.net/apps/build; the user key is on the Pushover home page (30 characters).
// Neither is ever printed. The test message contains no patient data.
const [key, flag] = process.argv.slice(2);
const token = process.env.PUSHOVER_APP_TOKEN;
if (!token || !key) {
  console.error("Usage: PUSHOVER_APP_TOKEN=... node scripts/try-pushover.mjs <user key> [--send]");
  process.exit(2);
}
if (!/^[A-Za-z0-9]{30}$/.test(key)) {
  console.error("A Pushover user key has 30 letters and digits. Check what you copied.");
  process.exit(2);
}

const post = async (path, fields) => {
  const res = await fetch(`https://api.pushover.net/1/${path}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields) });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};

const v = await post("users/validate.json", { token, user: key });
if (v.status !== 200 || v.body.status !== 1) {
  const what = (v.body.errors ?? []).join("; ") || `HTTP ${v.status}`;
  console.error(`FAIL  Pushover refused the check: ${what}`);
  console.error(/token/i.test(what) ? "      The application token looks wrong." : "      The user key looks wrong, or the person has no active device.");
  process.exit(1);
}
console.log(`PASS  the key is valid and has ${v.body.devices?.length ?? 0} device(s)`);

if (flag === "--send") {
  const t0 = Date.now();
  const r = await post("messages.json", { token, user: key, title: "TEST: Mobility Aid system", message: "This is a test. No patient data. If you can read this on your phone, notifications work.", priority: "0" });
  if (r.status === 200 && r.body.status === 1) console.log(`PASS  test message accepted by Pushover in ${Date.now() - t0} ms. Check the phone.`);
  else { console.error(`FAIL  message refused: ${(r.body.errors ?? []).join("; ") || `HTTP ${r.status}`}`); process.exit(1); }
} else {
  console.log("      Nothing was sent. Add --send to send a test message.");
}
