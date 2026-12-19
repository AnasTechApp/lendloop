import { httpRouter } from "convex/server";
import { z } from "zod";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verify } from "./lib/signing";

/**
 * Endpoints n8n calls. Every request must be signed with N8N_TO_CONVEX_SECRET
 * (see lib/signing.ts). Responses are JSON; errors never echo the reason a
 * signature failed beyond "unauthorized" to the caller, but it is logged.
 */

const http = httpRouter();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function authenticate(request: Request, body: string): Promise<Response | null> {
  const secret = process.env.N8N_TO_CONVEX_SECRET;
  if (!secret) {
    console.error("N8N_TO_CONVEX_SECRET is not set; rejecting automation request");
    return json(503, { error: "automation not configured" });
  }
  const result = await verify(secret, {
    method: request.method,
    path: new URL(request.url).pathname,
    body,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
  });
  if (!result.ok) {
    console.warn(`Rejected n8n request to ${new URL(request.url).pathname}: ${result.reason}`);
    return json(401, { error: "unauthorized" });
  }
  return null;
}

http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx, request) => {
    const denied = await authenticate(request, "");
    if (denied) return denied;
    return json(200, await ctx.runQuery(internal.automation.overdueLoans, {}));
  }),
});

const reminderBody = z.object({
  loanId: z.string().min(1),
  reminderDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["sent", "failed"]),
  error: z.string().max(500).optional(),
});

http.route({
  path: "/n8n/reminders",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    // Read the raw body once: the signature covers these exact bytes.
    const raw = await request.text();
    const denied = await authenticate(request, raw);
    if (denied) return denied;

    let parsed;
    try {
      parsed = reminderBody.safeParse(JSON.parse(raw));
    } catch {
      return json(400, { error: "body must be JSON" });
    }
    if (!parsed.success) {
      return json(400, {
        error: "invalid body",
        issues: parsed.error.issues.map((i) => i.message),
      });
    }

    const result = await ctx.runMutation(internal.automation.recordReminder, parsed.data);
    if (!result.ok) return json(422, { error: result.error });
    return json(200, result);
  }),
});

export default http;
