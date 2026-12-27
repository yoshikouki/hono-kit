import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "hono-rsc-cloudflare-basic",
    entrypoint: "./src/index.tsx",
    compatibilityDate: "2026-07-16",
    compatibilityFlags: ["nodejs_als"],
  },
});
