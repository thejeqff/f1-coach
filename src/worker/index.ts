import { Hono } from "hono";
import { telemetryRoutes } from "./routes/telemetry";
import { profileRoutes } from "./routes/profile";
import { knowledgeRoutes } from "./routes/knowledge";
import { chatRoutes } from "./routes/chat";
import { DEFAULT_GEMINI_MODEL, normalizeThinkingLevel } from "./services/gemini";
import { ALL_TRACK_REFERENCES } from "../shared/disciplineReferenceData";

const app = new Hono<{ Bindings: Env }>();

// Cloudflare Access edge auth check (active when AUTH_MODE === "cloudflare-access")
app.use("/api/*", async (c, next) => {
  if (String(c.env.AUTH_MODE) === "cloudflare-access") {
    const email = c.req.header("Cf-Access-Authenticated-User-Email");
    const jwt = c.req.header("Cf-Access-Jwt-Assertion");
    if (!email && !jwt) {
      return c.json({ error: "Unauthorized: Cloudflare Access session required" }, 401);
    }
  }
  await next();
});

app.get("/api/health", (c) => {
  const model = c.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  return c.json({
    ok: true,
    model,
    summary_model: c.env.GEMINI_SUMMARY_MODEL?.trim() || model,
    thinking_level: normalizeThinkingLevel(c.env.GEMINI_THINKING_LEVEL, "MEDIUM"),
    auth_mode: c.env.AUTH_MODE || "dev",
    gemini_configured: Boolean(c.env.GEMINI_API_KEY && c.env.GEMINI_API_KEY !== "your_gemini_api_key_here"),
  });
});

app.get("/api/reference/tracks", (c) => {
  return c.json({ tracks: Object.values(ALL_TRACK_REFERENCES) });
});

app.route("/api/sessions", telemetryRoutes);
app.route("/api/profile", profileRoutes);
app.route("/api/knowledge", knowledgeRoutes);
app.route("/api/chat", chatRoutes);

app.onError((err, c) => {
  console.error(JSON.stringify({ event: "unhandled_worker_error", message: err.message }));
  return c.json({ error: "Something went wrong on the server. Please try again in a moment." }, 500);
});

export default app;
