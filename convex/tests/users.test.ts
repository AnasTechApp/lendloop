import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { expectError, setup, signIn } from "../test.setup";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("users.store", () => {
  test("ADMIN_EMAILS only applies to a verified address", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
    const t = setup();

    const unverified = t.withIdentity({
      name: "Not Admin",
      email: "admin@example.com",
      emailVerified: false,
      tokenIdentifier: "clerk|unverified",
    });
    await unverified.mutation(api.users.store, {});
    expect((await unverified.query(api.users.me, {}))?.role).toBe("user");

    const { as: admin } = await signIn(t, "Ada Admin", "Admin@Example.com");
    expect((await admin.query(api.users.me, {}))?.role).toBe("admin");
  });

  test("refuses a token without an email claim", async () => {
    const t = setup();
    const noEmail = t.withIdentity({ name: "Someone", tokenIdentifier: "clerk|no-email" });
    await expectError(noEmail.mutation(api.users.store, {}), "BAD_REQUEST", /JWT template/);
  });

  test("only admins can mark a trusted lender", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
    const t = setup();
    const alice = await signIn(t, "Alice Khan", "alice@example.com");
    const admin = await signIn(t, "Ada Admin", "admin@example.com");

    await expectError(
      alice.as.mutation(api.users.setTrustedLender, { userId: alice.userId, trusted: true }),
      "FORBIDDEN",
    );
    await admin.as.mutation(api.users.setTrustedLender, { userId: alice.userId, trusted: true });
    expect((await alice.as.query(api.users.me, {}))?.trustedLender).toBe(true);
  });
});
