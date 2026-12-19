import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireUser, requireAdmin, forbidden, notFound, badRequest } from "./lib/auth";
import { toolCategory, toolCondition, LIMITS } from "./lib/validators";
import { todayUtc } from "./lib/dates";
import { enqueueLoanNotification } from "./notifications";

const MAX_TOOLS = 200;

async function activeTool(ctx: QueryCtx, toolId: Id<"tools">): Promise<Doc<"tools">> {
  const tool = await ctx.db.get("tools", toolId);
  if (!tool || tool.removedAt) notFound("That tool isn't listed any more.");
  return tool;
}

/** The loan the tool is out on today, if any. */
async function currentLoan(ctx: QueryCtx, toolId: Id<"tools">, today: string) {
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  // Approved and not returned yet; that includes overdue loans whose end date has passed.
  return approved.find((l) => l.startDate <= today) ?? null;
}

function cleanText(value: string, field: string, max: number, required = true): string {
  const trimmed = value.trim();
  if (required && !trimmed) badRequest(`${field} is required.`);
  if (trimmed.length > max) badRequest(`${field} must be ${max} characters or fewer.`);
  return trimmed;
}

/**
 * Public landing page. Deliberately returns only name and category: no owner,
 * no description, no ids that could be used to look anything else up.
 */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db
      .query("tools")
      .order("desc")
      .filter((q) => q.eq(q.field("removedAt"), undefined))
      .take(MAX_TOOLS);
    return tools.map((t) => ({ name: t.name, category: t.category }));
  },
});

/** Signed-in browse view: every active tool with its availability today. */
export const list = query({
  args: { category: v.optional(toolCategory) },
  handler: async (ctx, { category }) => {
    const me = await requireUser(ctx);
    const today = todayUtc();

    const tools = category
      ? await ctx.db
          .query("tools")
          .withIndex("by_category", (q) => q.eq("category", category))
          .order("desc")
          .filter((q) => q.eq(q.field("removedAt"), undefined))
          .take(MAX_TOOLS)
      : await ctx.db
          .query("tools")
          .order("desc")
          .filter((q) => q.eq(q.field("removedAt"), undefined))
          .take(MAX_TOOLS);

    return Promise.all(
      tools.map(async (t) => {
          const owner = await ctx.db.get("users", t.ownerId);
          const loan = await currentLoan(ctx, t._id, today);
          return {
            _id: t._id,
            name: t.name,
            category: t.category,
            condition: t.condition,
            description: t.description,
            // First name only; neighbours sort out the handover in person.
            ownerName: owner?.name.split(" ")[0] ?? "A neighbour",
            ownerTrusted: owner?.trustedLender ?? false,
            isMine: t.ownerId === me._id,
            available: !loan,
            availableFrom: loan ? loan.endDate : null,
            overdue: !!loan && loan.endDate < today,
          };
        }),
    );
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUser(ctx);
    const today = todayUtc();
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", me._id))
      .order("desc")
      .collect();

    return Promise.all(
      tools
        .filter((t) => !t.removedAt)
        .map(async (t) => {
          const pending = await ctx.db
            .query("loans")
            .withIndex("by_tool_status", (q) => q.eq("toolId", t._id).eq("status", "requested"))
            .collect();
          return {
            ...t,
            available: !(await currentLoan(ctx, t._id, today)),
            pendingRequests: pending.length,
          };
        }),
    );
  },
});

export const create = mutation({
  args: {
    name: v.string(),
    category: toolCategory,
    condition: toolCondition,
    description: v.string(),
  },
  handler: async (ctx, args) => {
    const me = await requireUser(ctx);
    return await ctx.db.insert("tools", {
      ownerId: me._id,
      name: cleanText(args.name, "Name", LIMITS.toolName),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "Description", LIMITS.description, false),
    });
  },
});

export const update = mutation({
  args: {
    toolId: v.id("tools"),
    name: v.string(),
    category: toolCategory,
    condition: toolCondition,
    description: v.string(),
  },
  handler: async (ctx, { toolId, ...fields }) => {
    const me = await requireUser(ctx);
    const tool = await activeTool(ctx, toolId);
    // Admins can remove listings but not rewrite someone else's.
    if (tool.ownerId !== me._id) forbidden("You can only edit your own listings.");

    await ctx.db.patch("tools", toolId, {
      name: cleanText(fields.name, "Name", LIMITS.toolName),
      category: fields.category,
      condition: fields.condition,
      description: cleanText(fields.description, "Description", LIMITS.description, false),
    });
  },
});

/**
 * Owners delete their own listings; admins can remove anyone's. Either way the
 * row is soft-deleted so past loans still resolve, and any open requests are
 * declined so borrowers aren't left waiting on a tool that's gone.
 */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const me = await requireUser(ctx);
    const tool = await activeTool(ctx, toolId);
    const isOwner = tool.ownerId === me._id;
    if (!isOwner && me.role !== "admin") forbidden("You can only delete your own listings.");

    // Admins can still take a listing down mid-loan (say it's unsafe); the
    // active loan stays as-is so it can be returned normally.
    if (isOwner && (await currentLoan(ctx, toolId, todayUtc()))) {
      badRequest("This tool is out on loan. Mark it returned before deleting the listing.");
    }

    // Pending requests and bookings that haven't started yet can't go ahead.
    const today = todayUtc();
    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "requested"))
      .collect();
    const upcoming = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
      .collect();
    const open = [...pending, ...upcoming.filter((l) => l.startDate > today)];
    for (const loan of open) {
      await ctx.db.patch("loans", loan._id, { status: "declined", decidedAt: Date.now() });
      // Same notification path as a manual decline.
      await enqueueLoanNotification(ctx, loan._id, "declined");
    }

    await ctx.db.patch("tools", toolId, { removedAt: Date.now(), removedBy: me._id });
  },
});

/** Admin moderation view, including the owner's contact. */
export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const tools = await ctx.db
      .query("tools")
      .order("desc")
      .filter((q) => q.eq(q.field("removedAt"), undefined))
      .take(MAX_TOOLS);
    return Promise.all(
      tools.map(async (t) => {
          const owner = await ctx.db.get("users", t.ownerId);
          return {
            _id: t._id,
            name: t.name,
            category: t.category,
            ownerName: owner?.name ?? "Unknown",
            ownerEmail: owner?.email ?? "",
          };
        }),
    );
  },
});
