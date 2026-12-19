import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "./_generated/server";
import type { LoanStatus } from "./lib/validators";
import { sign, SIGNATURE_HEADER, TIMESTAMP_HEADER } from "./lib/signing";

/**
 * Outgoing loan notifications (Convex -> n8n).
 *
 * Mutations never call n8n directly. They write an `automationEvents` row
 * (the outbox) and schedule `deliver`, so the loan change and the intent to
 * notify commit together. `deliver` retries with backoff and leaves the row
 * as delivered / failed / skipped, which the UI shows on each loan.
 */

// Delay before attempt n+1. Five attempts over roughly an hour and a quarter.
export const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 60 * 60_000];
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const REQUEST_TIMEOUT_MS = 10_000;

export async function enqueueLoanNotification(
  ctx: MutationCtx,
  loanId: Id<"loans">,
  event: LoanStatus,
) {
  const idempotencyKey = `${loanId}:${event}`;
  const existing = await ctx.db
    .query("automationEvents")
    .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
    .unique();
  if (existing) return existing._id;

  const eventId = await ctx.db.insert("automationEvents", {
    loanId,
    kind: "notification",
    detail: event,
    idempotencyKey,
    status: "pending",
    attempts: 0,
  });
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, { eventId });
  return eventId;
}

/** Who hears about each transition, and nothing more than they need. */
function recipientRole(event: LoanStatus): "lender" | "borrower" {
  return event === "requested" || event === "cancelled" ? "lender" : "borrower";
}

const firstName = (name: string) => name.split(" ")[0] ?? name;

export const payloadFor = internalQuery({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get("automationEvents", eventId);
    if (!event || event.kind !== "notification") return null;
    const loan = await ctx.db.get("loans", event.loanId);
    if (!loan) return null;
    const [tool, lender, borrower] = await Promise.all([
      ctx.db.get("tools", loan.toolId),
      ctx.db.get("users", loan.lenderId),
      ctx.db.get("users", loan.borrowerId),
    ]);
    if (!tool || !lender || !borrower) return null;

    const type = event.detail as LoanStatus;
    const [recipient, other] =
      recipientRole(type) === "lender" ? [lender, borrower] : [borrower, lender];

    return {
      status: event.status,
      body: {
        eventId,
        type: `loan.${type}`,
        occurredAt: new Date(event._creationTime).toISOString(),
        recipient: { name: firstName(recipient.name), email: recipient.email },
        otherParty: { name: firstName(other.name) },
        tool: { name: tool.name },
        loan: { id: loan._id, startDate: loan.startDate, endDate: loan.endDate },
      },
    };
  },
});

export const recordAttempt = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    outcome: v.union(v.literal("delivered"), v.literal("retry"), v.literal("skipped")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { eventId, outcome, error }) => {
    const event = await ctx.db.get("automationEvents", eventId);
    if (!event || event.status !== "pending") return;

    if (outcome === "skipped") {
      await ctx.db.patch("automationEvents", eventId, {
        status: "skipped",
        lastError: error,
        completedAt: Date.now(),
      });
      return;
    }

    const attempts = event.attempts + 1;
    if (outcome === "delivered") {
      await ctx.db.patch("automationEvents", eventId, {
        status: "delivered",
        attempts,
        lastError: undefined,
        completedAt: Date.now(),
      });
      return;
    }

    if (attempts >= MAX_ATTEMPTS) {
      await ctx.db.patch("automationEvents", eventId, {
        status: "failed",
        attempts,
        lastError: error,
        completedAt: Date.now(),
      });
      console.error(`Notification ${eventId} failed after ${attempts} attempts: ${error}`);
      return;
    }

    await ctx.db.patch("automationEvents", eventId, { attempts, lastError: error });
    await ctx.scheduler.runAfter(RETRY_DELAYS_MS[attempts - 1], internal.notifications.deliver, {
      eventId,
    });
  },
});

export const deliver = internalAction({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const payload = await ctx.runQuery(internal.notifications.payloadFor, { eventId });
    if (!payload) {
      // The loan, tool or a user row is gone; nothing sensible to send.
      await ctx.runMutation(internal.notifications.recordAttempt, {
        eventId,
        outcome: "skipped",
        error: "loan data no longer available",
      });
      return;
    }
    if (payload.status !== "pending") return;

    const url = process.env.N8N_LOAN_EVENTS_WEBHOOK_URL;
    const secret = process.env.CONVEX_TO_N8N_SECRET;
    if (!url || !secret) {
      await ctx.runMutation(internal.notifications.recordAttempt, {
        eventId,
        outcome: "skipped",
        error: "n8n webhook not configured",
      });
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(url).pathname;
    } catch {
      await ctx.runMutation(internal.notifications.recordAttempt, {
        eventId,
        outcome: "skipped",
        error: "N8N_LOAN_EVENTS_WEBHOOK_URL is not a valid URL",
      });
      return;
    }
    const body = JSON.stringify(payload.body);
    const { timestamp, signature } = await sign(secret, { method: "POST", path: pathname, body });

    let error: string | undefined;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          // n8n can use this to drop duplicates if a retry races a slow success.
          "Idempotency-Key": eventId,
        },
        body,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) error = `n8n responded ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    await ctx.runMutation(internal.notifications.recordAttempt, {
      eventId,
      outcome: error ? "retry" : "delivered",
      error,
    });
  },
});
