import { closeDb, loadEnv, startOrderSimulator } from "@twiggy/core";
import { createApp } from "./app.js";

loadEnv();

const app = createApp();
const simulator = startOrderSimulator();

const port = Number(process.env.PORT ?? 3001);
const host = "0.0.0.0";
const server = app.listen(port, host, () => {
  console.log(`Twiggy server listening on http://${host}:${port}`);
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down...`);
  simulator.stop();
  server.close(() => {
    void closeDb().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
