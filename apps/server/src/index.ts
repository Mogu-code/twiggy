import { closeDb, loadEnv, startOrderSimulator } from "@twiggy/core";
import { createApp } from "./app.js";

loadEnv();

const app = createApp();
const simulator = startOrderSimulator();

const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  console.log(`Twiggy server listening on http://localhost:${port}`);
});

async function shutdown(): Promise<void> {
  simulator.stop();
  server.close();
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
