// Sentry init for the standalone Node background runtimes (Slack socket runtime; and, on the agent
// host, the nightly ABC sync). Loaded BEFORE app code via `node --import ./runtime/sentry-instrument.mjs`
// so @sentry/node can auto-instrument imports.
//
// No-ops unless SENTRY_DSN is set, so local/dev runs stay silent. SENTRY_COMPONENT tags which
// process this is (slack-runtime | abc-sync | …) so issues are distinguishable in one Sentry project.
import * as Sentry from "@sentry/node";

// DSN is a public identifier (not a secret); literal fallback guarantees the Slack runtime reports
// in prod even without SENTRY_DSN in the env. Gated on NODE_ENV=production (the container sets it;
// the agent-host nightly sync stays gated behind its own SENTRY_DSN check in abc-nightly-sync.sh).
const LITERAL_DSN = "https://64100fe85831a3ae8523eb6e810773af@o4511120856449024.ingest.us.sentry.io/4511599368798208";
const dsn = process.env.SENTRY_DSN ?? (process.env.NODE_ENV === "production" ? LITERAL_DSN : undefined);

if (dsn) {
  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT ?? "production",
    release: process.env.SENTRY_RELEASE,
    tracesSampleRate: 1.0,
    sendDefaultPii: false,
    initialScope: {
      tags: { component: process.env.SENTRY_COMPONENT ?? "node-runtime" },
    },
  });
}

// Latitude tracing for agent turns (AI SDK spans), attached to the Sentry OTel provider when present.
// No-ops unless LATITUDE_API_KEY is set.
if (process.env.LATITUDE_API_KEY) {
  const [{ Latitude }, { registerTelemetry }, { OpenTelemetry }] = await Promise.all([
    import("@latitude-data/telemetry"),
    import("ai"),
    import("@ai-sdk/otel"),
  ]);
  const latitude = new Latitude({
    apiKey: process.env.LATITUDE_API_KEY,
    project: process.env.LATITUDE_PROJECT_SLUG ?? "pe-cc-agents",
  });
  await latitude.ready;
  registerTelemetry(new OpenTelemetry({ tracer: latitude.getTracer("vercelai") }));
  const flush = () => latitude.shutdown().catch(() => {});
  process.once("SIGTERM", flush);
  process.once("SIGINT", flush);
}

// Langfuse tracing for agent turns, beside Latitude and separate from it. See runtime/langfuse-tracing.mjs.
// No-ops unless the three LANGFUSE_* settings are present.
if (process.env.LANGFUSE_BASE_URL || process.env.LANGFUSE_PUBLIC_KEY || process.env.LANGFUSE_SECRET_KEY) {
  const [{ createLangfuseTracing }, { registerTelemetry }, { OpenTelemetry }] = await Promise.all([
    import("./langfuse-tracing.mjs"),
    import("ai"),
    import("@ai-sdk/otel"),
  ]);
  const langfuse = createLangfuseTracing();
  if (langfuse) {
    registerTelemetry(new OpenTelemetry({ tracer: langfuse.tracer }));
    process.once("SIGTERM", langfuse.shutdown);
    process.once("SIGINT", langfuse.shutdown);
  }
}
