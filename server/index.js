import { createServer } from "node:http";
import { createApp } from "./app.js";

const app = createApp();
const port = Number(process.env.PORT || 8787);
createServer(app.handle).listen(port, () => {
  console.log(`Second Opinion on http://localhost:${port} (engine: ${app.mockMode ? "demo (mock)" : "Clothsy AI"})`);
});
