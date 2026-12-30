import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  define: { "process.env": {} },
  // Uploaded logos are served by the API; in development their links point at this server.
  // In development the X sign-in comes back to PUBLIC_URL (this server) and is passed on too.
  server: { proxy: { "/logos/": process.env.VITE_API_URL || "http://localhost:8787", "/api/x/callback": process.env.VITE_API_URL || "http://localhost:8787" } },
  build: { target: "es2022", sourcemap: true },
});
