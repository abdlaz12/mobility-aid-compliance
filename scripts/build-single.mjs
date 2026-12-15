#!/usr/bin/env node
// Builds the frontend in live mode and puts it in web/public, so the backend serves the whole website
// (one process, one port, one address). Works on Windows, macOS and Linux.
//   node scripts/build-single.mjs
// Run it again after every change in frontend/, then start the backend (npm run dev, or npm run build && npm start in web/).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const frontend = path.join(root, "frontend");
const dist = path.join(frontend, "dist");
const publicDir = path.join(root, "web", "public");

if (!existsSync(path.join(frontend, "node_modules"))) { console.error("Run `npm ci` in frontend/ first."); process.exit(1); }

const build = spawnSync("npm", ["run", "build"], { cwd: frontend, stdio: "inherit", shell: true, env: { ...process.env, VITE_API: "live" } });
if (build.status !== 0) process.exit(build.status ?? 1);

// Remove what an earlier build left (hashed file names change every time), then copy the new build.
for (const old of ["assets", "icons", "index.html", "sw.js", "manifest.webmanifest"]) rmSync(path.join(publicDir, old), { recursive: true, force: true });
mkdirSync(publicDir, { recursive: true });
for (const name of readdirSync(dist)) cpSync(path.join(dist, name), path.join(publicDir, name), { recursive: true });
console.log(`\nThe website is in ${path.relative(root, publicDir)}. Start the backend and open it at its address (for example http://localhost:3000).`);
