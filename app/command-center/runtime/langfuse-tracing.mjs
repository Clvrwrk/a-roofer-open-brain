// Langfuse tracing for agent turns: each model call, tool call, cost and time, grouped by turn.
// Off unless LANGFUSE_BASE_URL, LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are all set.
//
// Uses Langfuse's OpenTelemetry address and the OpenTelemetry packages already in this app, so it adds
// no Langfuse code. It has its own tracer provider: Sentry's and Latitude's spans never reach Langfuse,
// and Langfuse never changes theirs. A wrong setting or an unreachable server never stops an agent.
//
// Traces hold the full text of prompts, tool results and answers, which can include customer details.
// Read docs/54 (Langfuse row) before setting the keys.
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { BasicTracerProvider, BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";

export function createLangfuseTracing(env = process.env, { warn = console.warn } = {}) {
  const [base, publicKey, secretKey] = ["LANGFUSE_BASE_URL", "LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"].map((name) => env[name]?.trim());
  if (!base && !publicKey && !secretKey) return null;
  try {
    if (!base || !publicKey || !secretKey) throw new Error("all three settings are needed");
    const url = new URL("api/public/otel/v1/traces", base.endsWith("/") ? base : `${base}/`);
    // Traces carry customer text: only an encrypted address, except on this machine.
    if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("LANGFUSE_BASE_URL must use https");
    const provider = new BasicTracerProvider({
      spanProcessors: [
        new BatchSpanProcessor(
          new OTLPTraceExporter({
            url: url.href,
            headers: {
              Authorization: `Basic ${Buffer.from(`${publicKey}:${secretKey}`).toString("base64")}`,
              "x-langfuse-ingestion-version": "4",
            },
          }),
        ),
      ],
    });
    return { tracer: provider.getTracer("vercelai"), shutdown: () => provider.shutdown().catch(() => {}) };
  } catch (error) {
    warn(`Langfuse tracing is off: ${error.message}`);
    return null;
  }
}
