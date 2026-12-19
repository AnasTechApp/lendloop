import { ConvexError } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/**
 * Every authorization decision goes through these helpers. The UI hides
 * buttons too, but that is cosmetic; these are the checks that matter.
 */

export async function getCurrentUser(ctx: QueryCtx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
    .unique();
}

export async function requireUser(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await getCurrentUser(ctx);
  if (!user) {
    // Either signed out, or signed in but `users.store` hasn't run yet.
    throw new ConvexError({ code: "UNAUTHENTICATED", message: "Please sign in first." });
  }
  return user;
}

export async function requireAdmin(ctx: QueryCtx): Promise<Doc<"users">> {
  const user = await requireUser(ctx);
  if (user.role !== "admin") {
    throw new ConvexError({ code: "FORBIDDEN", message: "Admins only." });
  }
  return user;
}

export function forbidden(message: string): never {
  throw new ConvexError({ code: "FORBIDDEN", message });
}

export function badRequest(message: string): never {
  throw new ConvexError({ code: "BAD_REQUEST", message });
}

export function notFound(message: string): never {
  throw new ConvexError({ code: "NOT_FOUND", message });
}
