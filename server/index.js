import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";

// Local runs read the key from app/.env (git-ignored); hosts set real env vars.
const envFile = fileURLToPath(new URL("../.env", import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const app = createApp();
const port = Number(process.env.PORT || 8787);
createServer(app.handle).listen(port, () => {
  console.log(`Second Opinion on http://localhost:${port} (engine: ${app.mockMode ? "demo (mock)" : "Clothsy AI"})`);
  if (!app.mockMode) app.warm().catch((e) => console.warn(`Warm-up skipped: ${e.code || e.message}`));
});
