// POST /api/credit-memos/hold { requestId, decision: "confirm"|"decline"|"release", note? }
// docs/133: 14 days after a request is sent with no credit memo, the audit PROPOSES a payment hold
// on the original invoice. Only a person places one (Chris 2026-12-22), so agents are refused here.

import type { APIRoute } from "astro";
import { actorCanAccessDepartment, buildUnauthorizedResponse, hasPermission } from "@lib/access-control";
import { jsonApiResponse } from "@lib/agent-api";
import { createServerSupabaseClient } from "@lib/supabase.server";

export const prerender = false;

const STATUS: Record<string, string> = { confirm: "confirmed", decline: "declined", release: "released" };

export const POST: APIRoute = async ({ locals, request }) => {
  const actor = locals.actor;
  if (!actor) return buildUnauthorizedResponse();
  if (actor.type !== "human" || !actorCanAccessDepartment(actor, "accounting") || !hasPermission(actor, "approval.decide")) {
    return jsonApiResponse({ error: "forbidden", error_description: "Only a person in accounting can decide a payment hold." }, { status: 403 });
  }
  const body = (await request.json().catch(() => ({}))) as { requestId?: string; decision?: string; note?: string };
  const requestId = String(body.requestId ?? "").trim();
  const status = STATUS[String(body.decision ?? "")];
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || !status) {
    return jsonApiResponse({ error: "invalid_request", error_description: "requestId and decision (confirm|decline|release) are required." }, { status: 400 });
  }

  const { client, config } = createServerSupabaseClient();
  if (!client) return jsonApiResponse({ error: "supabase_unconfigured", error_description: config.missing.join(", ") }, { status: 503 });

  const { data, error } = await client.rpc("invoice_payment_hold_decide", {
    p_request: requestId,
    p_decision: status,
    p_person: actor.displayName,
    p_note: typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 500) : null,
  });
  if (error) return jsonApiResponse({ error: "write_failed", error_description: error.message }, { status: 500 });
  if (!(data as any)?.ok) {
    return jsonApiResponse({ error: "not_actionable", error_description: "There is no hold waiting for that decision." }, { status: 409 });
  }
  return jsonApiResponse(data as Record<string, unknown>);
};
