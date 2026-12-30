import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { OpenTelemetry } from "@ai-sdk/otel";
import { generateText } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JavaScript runtime module
import { createLangfuseTracing } from "../../runtime/langfuse-tracing.mjs";

const keys = { LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test" };
let close = async () => {};
afterEach(async () => close());

async function receiver(status = 200) {
  const got: { url?: string; auth?: string; body: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    got.push({ url: request.url, auth: request.headers.authorization, body });
    response.writeHead(status, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  close = () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); });
  return { got, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const turn = (tracer: any) =>
  generateText({
    model: new MockLanguageModelV4({
      doGenerate: {
        content: [{ type: "text", text: "Roof is ready" }],
        finishReason: { unified: "stop", raw: "stop" },
        usage: { inputTokens: { total: 11, noCache: 11, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 7, text: 7, reasoning: 0 } },
        warnings: [],
      },
    }),
    prompt: "Is it ready?",
    telemetry: { functionId: "roofing-ops-agent:test", integrations: [new OpenTelemetry({ tracer })] },
  });

describe("Langfuse tracing", () => {
  it("is off without settings, and off with a warning when they are incomplete or not encrypted", () => {
    const warn = vi.fn();
    expect(createLangfuseTracing({}, { warn })).toBeNull();
    expect(warn).not.toHaveBeenCalled();
    for (const wrong of [keys, { ...keys, LANGFUSE_BASE_URL: "nonsense" }, { ...keys, LANGFUSE_BASE_URL: "http://langfuse.example.com" }, { LANGFUSE_BASE_URL: "https://langfuse.example.com" }])
      expect(createLangfuseTracing(wrong, { warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("sk-lf-test");
  });

  it("sends one agent turn, with its agent name, model call and token use", async () => {
    const { got, base } = await receiver();
    const langfuse = createLangfuseTracing({ ...keys, LANGFUSE_BASE_URL: base });
    await turn(langfuse.tracer);
    await langfuse.shutdown();
    expect(got).toHaveLength(1);
    expect(got[0].url).toBe("/api/public/otel/v1/traces");
    expect(got[0].auth).toBe(`Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`);
    expect(got[0].body).toContain("roofing-ops-agent:test");
    expect(got[0].body).toContain("gen_ai.usage.output_tokens");
    expect(got[0].body).toContain("Roof is ready");
  });

  it("never fails the turn when Langfuse refuses", async () => {
    const { base } = await receiver(401);
    const langfuse = createLangfuseTracing({ ...keys, LANGFUSE_BASE_URL: base });
    await expect(turn(langfuse.tracer)).resolves.toMatchObject({ text: "Roof is ready" });
    await langfuse.shutdown();
  });
});
