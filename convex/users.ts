import { v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { getCurrentUser, requireAdmin, badRequest } from "./lib/auth";
import { role } from "./lib/validators";

function adminEmails(): Set<string> {
  return new Set(
    (process.env.ADMIN_EMAILS ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  );
}

/**
 * Called by the client right after Clerk sign-in. Creates the user row on
 * first sign-in and keeps name/email in sync afterwards. Role is never taken
 * from the client: it's either bootstrapped from ADMIN_EMAILS on first
 * sign-in or changed by an admin / the CLI.
 */
export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) badRequest("Called users.store without being signed in.");

    // Notifications go to this address, so a token without one is a setup
    // problem (the Clerk "convex" JWT template must include the email claim).
    const email = (identity.email ?? "").trim().toLowerCase();
    if (!email)
      badRequest("Your sign-in token has no email address. Check the Clerk JWT template.");
    const name = identity.name ?? identity.givenName ?? email.split("@")[0] ?? "Neighbour";

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
      .unique();

    if (existing) {
      if (existing.name !== name || existing.email !== email) {
        await ctx.db.patch("users", existing._id, { name, email });
      }
      return existing._id;
    }

    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      // Only a verified address can claim an ADMIN_EMAILS entry.
      role: identity.emailVerified === true && adminEmails().has(email) ? "admin" : "user",
      trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getCurrentUser(ctx);
    if (!user) return null;
    return {
      _id: user._id,
      name: user.name,
      role: user.role,
      trustedLender: user.trustedLender,
    };
  },
});

export const listForAdmin = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").order("desc").take(500);
    return users.map((u) => ({
      _id: u._id,
      name: u.name,
      email: u.email,
      role: u.role,
      trustedLender: u.trustedLender,
    }));
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const target = await ctx.db.get("users", userId);
    if (!target) badRequest("User not found.");
    await ctx.db.patch("users", userId, { trustedLender: trusted });
  },
});

/** Ops escape hatch: `npx convex run users:setRole '{"email":"...","role":"admin"}'` */
export const setRole = internalMutation({
  args: { email: v.string(), role },
  handler: async (ctx, { email, role }) => {
    const user = await ctx.db
      .query("users")
      .withIndex("by_email", (q) => q.eq("email", email.toLowerCase()))
      .unique();
    if (!user) throw new Error(`No user with email ${email}. They need to sign in once first.`);
    await ctx.db.patch("users", user._id, { role });
    return user._id;
  },
});
