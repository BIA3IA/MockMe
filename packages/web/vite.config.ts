import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Evita problemi CORS in sviluppo: la dashboard chiama `/api/*` sulla
      // stessa origine del dev server di Vite, che inoltra alla Management
      // API (porta dedicata, vedi docs/technical-spec.md). In produzione
      // (nessun proxy Vite), vedi `CORS_ORIGIN` in packages/api/.env.example.
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: true,
      },
    },
  },
});
