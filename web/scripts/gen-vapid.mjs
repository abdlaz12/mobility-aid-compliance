// Prints a new VAPID key pair for Web Push. Put the three lines in the server environment (never in git).
//   node scripts/gen-vapid.mjs
import webpush from "web-push";
const k = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`);
console.log("VAPID_SUBJECT=mailto:your-team-address@your-domain.example   # a contact for the push services; use a team address, not a personal one");
