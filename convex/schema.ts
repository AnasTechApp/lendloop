import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { toolCategory, toolCondition, loanStatus, role } from "./lib/validators";

export default defineSchema({
  users: defineTable({
    // Clerk identity, as issued in the Convex JWT template.
    tokenIdentifier: v.string(),
    name: v.string(),
    email: v.string(),
    role,
    trustedLender: v.boolean(),
  })
    .index("by_token", ["tokenIdentifier"])
    .index("by_email", ["email"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: toolCategory,
    condition: toolCondition,
    description: v.string(),
    // Soft delete so loan history keeps pointing at a real record.
    removedAt: v.optional(v.number()),
    removedBy: v.optional(v.id("users")),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"]),

  loans: defineTable({
    toolId: v.id("tools"),
    borrowerId: v.id("users"),
    // Denormalised from the tool so "incoming requests" is a single index lookup.
    lenderId: v.id("users"),
    // Calendar days, inclusive, as YYYY-MM-DD.
    startDate: v.string(),
    endDate: v.string(),
    message: v.optional(v.string()),
    status: loanStatus,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_lender", ["lenderId"])
    .index("by_status_end", ["status", "endDate"]),

  // Everything the automation layer did for a loan: outgoing webhooks and
  // reminders written back by n8n. Doubles as the delivery outbox.
  automationEvents: defineTable({
    loanId: v.id("loans"),
    kind: v.union(v.literal("notification"), v.literal("overdue_reminder")),
    // For notifications: the loan event that triggered it (requested, approved...).
    // For reminders: the reminder date.
    detail: v.string(),
    // Notifications: `${loanId}:${status}`. Reminders: `${loanId}:${reminderDate}`.
    idempotencyKey: v.string(),
    status: v.union(
      v.literal("pending"),
      v.literal("delivered"),
      v.literal("failed"),
      v.literal("skipped"),
    ),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    completedAt: v.optional(v.number()),
  })
    .index("by_loan", ["loanId"])
    .index("by_key", ["idempotencyKey"]),
});
