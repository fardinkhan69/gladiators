import { stringifyExact } from "./http/integers.ts";
import express from "express";
import { parseEvent, ValidationError } from "./http/validate.ts";
import type { Coordinator } from "./sessions/coordinator.ts";

export function createApp(coord: Coordinator) {
  const app = express();
  app.disable("x-powered-by");
  app.set("etag", false);

  app.get("/health", (_req, res) => { res.status(200).json({ status: "ok" }); });

  // Read the raw body ourselves so every parse failure maps to MALFORMED_JSON.
  app.post("/decide", express.text({ type: () => true, limit: "2mb" }), async (req, res) => {
    const raw = typeof req.body === "string" ? req.body : "";
    let ev;
    try {
      ev = parseEvent(raw);
    } catch (e) {
      if (e instanceof ValidationError) { res.status(400).json({ error: e.code }); return; }
      res.status(400).json({ error: "MALFORMED_JSON" });
      return;
    }
    try {
      const reply = await coord.submit(ev);
      res.status(reply.status).type("json").send(stringifyExact(reply.body));
    } catch (e) {
      console.error("decide failed", e);
      res.status(500).json({ error: "INTERNAL" });
    }
  });

  app.use((_req, res) => { res.status(404).json({ error: "NOT_FOUND" }); });
  // Body-parser errors (bad encoding, too large) -> MALFORMED_JSON on /decide.
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error("request error", (err as Error)?.message);
    res.status(400).json({ error: "MALFORMED_JSON" });
  });
  return app;
}
