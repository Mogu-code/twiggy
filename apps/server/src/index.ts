import express, { type NextFunction, type Request, type Response } from "express";
import { ZodError } from "zod";
import {
  closeDb,
  CoreError,
  createEvalToken,
  evalTokenInputSchema,
  loadEnv,
} from "@twiggy/core";

loadEnv();

const app = express();
app.use(express.json());

app.get("/health", (_req: Request, res: Response) => {
  res.json({ ok: true });
});

app.post(
  "/api/eval/token",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = evalTokenInputSchema.parse(req.body);
      const result = await createEvalToken(input);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  }
);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      code: "VALIDATION_ERROR",
      message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    });
    return;
  }

  if (err instanceof CoreError) {
    res.status(err.status).json({
      code: err.code,
      message: err.message,
    });
    return;
  }

  if (
    err instanceof SyntaxError &&
    "status" in err &&
    (err as { status?: number }).status === 400
  ) {
    res.status(400).json({
      code: "INVALID_JSON",
      message: "Request body must be valid JSON.",
    });
    return;
  }

  console.error("Unhandled server error:", err);
  res.status(500).json({
    code: "INTERNAL_ERROR",
    message: "Internal server error.",
  });
});

const port = Number(process.env.PORT ?? 3001);
const server = app.listen(port, () => {
  console.log(`Twiggy server listening on http://localhost:${port}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
