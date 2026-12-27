import { defineConfig } from "vite";
export default defineConfig({
  build: { target: "es2024" },
  preview: {
    headers: {
      "Content-Security-Policy":
        "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    },
  },
});
