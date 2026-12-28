import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const policy =
  "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

export default defineConfig({
  plugins: [
    tailwindcss(),
    {
      name: "ranker-preview-csp",
      configurePreviewServer(server) {
        server.middlewares.use((req, res, next) => {
          const worker = req.url?.startsWith("/assets/worker-");
          res.setHeader(
            "Content-Security-Policy",
            worker ? `${policy}; script-src 'self' 'wasm-unsafe-eval'` : policy,
          );
          next();
        });
      },
    },
  ],
  worker: { format: "es" },
  build: { target: "es2024" },
});
