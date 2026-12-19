import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireUser, requireAdmin, forbidden, notFound, badRequest } from "./lib/auth";
import { LIMITS, type LoanStatus } from "./lib/validators";
import { addDays, daysInRange, daysOverdue, isIsoDate, rangesOverlap, todayUtc } from "./lib/dates";
import { enqueueLoanNotification } from "./notifications";

const firstName = (name: string) => name.split(" ")[0] ?? name;

async function getLoan(ctx: QueryCtx, loanId: Id<"loans">): Promise<Doc<"loans">> {
  const loan = await ctx.db.get("loans", loanId);
  if (!loan) notFound("Loan not found.");
  return loan;
}

async function approvedLoansFor(ctx: QueryCtx, toolId: Id<"tools">) {
  return ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
}

/**
 * The dates an approved loan blocks for new requests. An overdue loan still has
 * the tool, so it blocks today too; later dates stay requestable because it may
 * well come back by then (approval is what waits for the actual return).
 */
function blocked(loan: Doc<"loans">, today: string) {
  return { startDate: loan.startDate, endDate: loan.endDate < today ? today : loan.endDate };
}

async function transition(
  ctx: MutationCtx,
  loan: Doc<"loans">,
  status: LoanStatus,
  extra: Partial<Pick<Doc<"loans">, "decidedAt" | "returnedAt">> = {},
) {
  await ctx.db.patch("loans", loan._id, { status, ...extra });
  await enqueueLoanNotification(ctx, loan._id, status);
}

export const request = mutation({
  args: {
    toolId: v.id("tools"),
    startDate: v.string(),
    endDate: v.string(),
    message: v.optional(v.string()),
  },
  handler: async (ctx, { toolId, startDate, endDate, message }) => {
    const me = await requireUser(ctx);
    const tool = await ctx.db.get("tools", toolId);
    if (!tool || tool.removedAt) notFound("That tool isn't listed any more.");
    if (tool.ownerId === me._id) badRequest("You can't borrow your own tool.");

    if (!isIsoDate(startDate) || !isIsoDate(endDate)) badRequest("Dates must be YYYY-MM-DD.");
    const today = todayUtc();
    if (startDate < today) badRequest("The start date is in the past.");
    if (endDate < startDate) badRequest("The end date is before the start date.");
    if (startDate > addDays(today, LIMITS.maxDaysAhead)) {
      badRequest(`You can book up to ${LIMITS.maxDaysAhead} days ahead.`);
    }
    if (daysInRange(startDate, endDate) > LIMITS.maxLoanDays) {
      badRequest(`Loans are limited to ${LIMITS.maxLoanDays} days.`);
    }

    const wanted = { startDate, endDate };
    const clash = (await approvedLoansFor(ctx, toolId)).find((l) =>
      rangesOverlap(blocked(l, today), wanted),
    );
    if (clash) {
      badRequest(
        clash.endDate < today
          ? "It's still out on a loan that hasn't come back yet. Try later dates."
          : `Already lent out from ${clash.startDate} to ${clash.endDate}. Try other dates.`,
      );
    }

    const mine = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", me._id))
      .collect();
    const duplicate = mine.find(
      (l) => l.toolId === toolId && l.status === "requested" && rangesOverlap(l, wanted),
    );
    if (duplicate) badRequest("You already have a pending request for these dates.");

    const note = message?.trim();
    if (note && note.length > LIMITS.message) {
      badRequest(`Keep the message under ${LIMITS.message} characters.`);
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      borrowerId: me._id,
      lenderId: tool.ownerId,
      startDate,
      endDate,
      message: note || undefined,
      status: "requested",
    });
    await enqueueLoanNotification(ctx, loanId, "requested");
    return loanId;
  },
});

export const approve = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.lenderId !== me._id) forbidden("Only the owner can approve this request.");
    if (loan.status !== "requested") badRequest(`This request is already ${loan.status}.`);
    const today = todayUtc();
    if (loan.endDate < today) badRequest("These dates have already passed. Decline it instead.");

    const tool = await ctx.db.get("tools", loan.toolId);
    if (!tool || tool.removedAt) badRequest("This listing has been removed.");

    // Mutations are serialisable, so this check can't race another approval.
    const approved = await approvedLoansFor(ctx, loan.toolId);
    // Until an overdue loan is marked returned we can't know when the tool is
    // free again, so the owner has to sort that out before promising it on.
    if (approved.some((l) => l.endDate < today)) {
      badRequest("It hasn't come back from the last loan yet. Mark that one returned first.");
    }
    const clash = approved.find((l) => rangesOverlap(l, loan));
    if (clash)
      badRequest(`You've already lent it out from ${clash.startDate} to ${clash.endDate}.`);

    const now = Date.now();
    await transition(ctx, loan, "approved", { decidedAt: now });

    // Anyone else waiting on overlapping dates can stop waiting.
    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", loan.toolId).eq("status", "requested"))
      .collect();
    for (const other of pending) {
      if (rangesOverlap(other, loan)) {
        await transition(ctx, other, "declined", { decidedAt: now });
      }
    }
  },
});

export const decline = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.lenderId !== me._id) forbidden("Only the owner can decline this request.");
    // An approved booking can still be called off by the owner until it starts.
    const declinable =
      loan.status === "requested" || (loan.status === "approved" && loan.startDate > todayUtc());
    if (!declinable) badRequest(`This request is already ${loan.status}.`);
    await transition(ctx, loan, "declined", { decidedAt: Date.now() });
  },
});

export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, loanId);
    if (loan.borrowerId !== me._id) forbidden("You can only cancel your own requests.");
    const cancellable =
      loan.status === "requested" || (loan.status === "approved" && loan.startDate > todayUtc());
    if (!cancellable) badRequest("This loan can't be cancelled any more.");
    await transition(ctx, loan, "cancelled", { decidedAt: Date.now() });
  },
});

export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const me = await requireUser(ctx);
    const loan = await getLoan(ctx, loanId);
    // The lender confirms the return; they're the one who has the tool back.
    if (loan.lenderId !== me._id) forbidden("Only the owner can mark this as returned.");
    if (loan.status !== "approved") badRequest("Only active loans can be marked returned.");
    if (loan.startDate > todayUtc())
      badRequest("This loan hasn't started yet. Cancel the booking instead.");
    await transition(ctx, loan, "returned", { returnedAt: Date.now() });
  },
});

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

async function activity(ctx: QueryCtx, loanId: Id<"loans">) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .collect();
  return events
    .map((e) => ({
      kind: e.kind,
      detail: e.detail,
      status: e.status,
      at: e.completedAt ?? e._creationTime,
    }))
    .sort((a, b) => b.at - a.at);
}

async function view(ctx: QueryCtx, loan: Doc<"loans">, today: string) {
  const [tool, lender, borrower] = await Promise.all([
    ctx.db.get("tools", loan.toolId),
    ctx.db.get("users", loan.lenderId),
    ctx.db.get("users", loan.borrowerId),
  ]);
  const overdue = loan.status === "approved" && loan.endDate < today;
  return {
    _id: loan._id,
    _creationTime: loan._creationTime,
    status: loan.status,
    startDate: loan.startDate,
    endDate: loan.endDate,
    message: loan.message ?? null,
    overdue,
    daysOverdue: overdue ? daysOverdue(loan.endDate, today) : 0,
    tool: { _id: loan.toolId, name: tool?.name ?? "Removed tool", removed: !!tool?.removedAt },
    lender: { name: lender ? firstName(lender.name) : "Unknown", trusted: !!lender?.trustedLender },
    borrower: { name: borrower ? firstName(borrower.name) : "Unknown" },
    activity: await activity(ctx, loan._id),
  };
}

/** Requests I've made as a borrower. */
export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUser(ctx);
    const today = todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", me._id))
      .order("desc")
      .take(200);
    return Promise.all(loans.map((l) => view(ctx, l, today)));
  },
});

/** Requests for my tools, as a lender. */
export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUser(ctx);
    const today = todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lender", (q) => q.eq("lenderId", me._id))
      .order("desc")
      .take(200);
    return Promise.all(loans.map((l) => view(ctx, l, today)));
  },
});

export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const today = todayUtc();
    const loans = await ctx.db.query("loans").order("desc").take(500);
    return Promise.all(loans.map((l) => view(ctx, l, today)));
  },
});
