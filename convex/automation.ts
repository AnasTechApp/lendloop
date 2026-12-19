import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { daysOverdue, isIsoDate, todayUtc } from "./lib/dates";

/**
 * Data access for the n8n -> Convex endpoints in http.ts. Kept as internal
 * functions so the only way in from outside is through a signed HTTP request.
 */

const firstName = (name: string) => name.split(" ")[0] ?? name;

export const overdueLoans = internalQuery({
  args: {},
  handler: async (ctx) => {
    const today = todayUtc();
    // Approved loans whose last day is before today, i.e. not back yet.
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "approved").lt("endDate", today))
      .take(500);

    const results = [];
    for (const loan of loans) {
      // If today's reminder already went out (say the workflow was re-run by
      // hand), don't hand the loan back: that would email the borrower twice.
      const sentToday = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", `${loan._id}:${today}`))
        .unique();
      if (sentToday?.status === "delivered") continue;

      const [borrower, tool] = await Promise.all([
        ctx.db.get("users", loan.borrowerId),
        ctx.db.get("tools", loan.toolId),
      ]);
      if (!borrower || !tool) continue;
      // Only what a reminder needs: who to remind, about what, since when.
      results.push({
        loanId: loan._id,
        borrower: { name: firstName(borrower.name), email: borrower.email },
        tool: { name: tool.name },
        endDate: loan.endDate,
        daysOverdue: daysOverdue(loan.endDate, today),
      });
    }
    return { date: today, loans: results };
  },
});

/**
 * n8n writes back one row per reminder it sent (or failed to send). Keyed by
 * loan + reminder date, so a retried request or a re-run of the daily
 * workflow updates the existing row instead of adding another.
 */
export const recordReminder = internalMutation({
  args: {
    loanId: v.string(),
    reminderDate: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId) return { ok: false as const, error: "unknown loan" };
    const loan = await ctx.db.get("loans", loanId);
    if (!loan) return { ok: false as const, error: "unknown loan" };
    if (!isIsoDate(args.reminderDate)) return { ok: false as const, error: "bad reminderDate" };

    const idempotencyKey = `${loanId}:${args.reminderDate}`;
    const status = args.status === "sent" ? "delivered" : "failed";
    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", idempotencyKey))
      .unique();

    if (existing) {
      // A later success wins over an earlier failure; never the other way round.
      if (existing.status !== "delivered") {
        await ctx.db.patch("automationEvents", existing._id, {
          status,
          attempts: existing.attempts + 1,
          lastError: args.error,
          completedAt: Date.now(),
        });
      }
      return { ok: true as const, duplicate: true, eventId: existing._id };
    }

    const eventId = await ctx.db.insert("automationEvents", {
      loanId,
      kind: "overdue_reminder",
      detail: args.reminderDate,
      idempotencyKey,
      status,
      attempts: 1,
      lastError: args.error,
      completedAt: Date.now(),
    });
    return { ok: true as const, duplicate: false, eventId };
  },
});
