import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// In live mode the backend (web/) answers /api. API_TARGET says where it runs (default: next dev on port 3000).
// The Host header is kept, so Auth.js builds its redirects for the address the browser actually uses.
const target = process.env.API_TARGET || "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { host: "127.0.0.1", port: 5173, proxy: { "/api": { target, changeOrigin: false } } },
  preview: { host: "127.0.0.1", port: 4173 },
});
