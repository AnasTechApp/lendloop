import { afterEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { addDays, todayUtc } from "../lib/dates";
import { expectError, setup, signIn } from "../test.setup";

const drill = {
  name: "Cordless drill",
  category: "power_tools" as const,
  condition: "good" as const,
  description: "18V, two batteries.",
};

afterEach(() => vi.unstubAllEnvs());

describe("public listing", () => {
  test("shows only name and category, and hides removed tools", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    await alice.mutation(api.tools.create, drill);
    const ladderId = await alice.mutation(api.tools.create, {
      ...drill,
      name: "Ladder",
      category: "hand_tools",
    });
    await alice.mutation(api.tools.remove, { toolId: ladderId });

    const publicTools = await t.query(api.tools.listPublic, {});
    expect(publicTools).toEqual([
      { name: "Cordless drill", category: "power_tools" },
    ]);
  });
});

describe("listing ownership", () => {
  test("signed-out callers can't create listings", async () => {
    const t = setup();
    await expectError(t.mutation(api.tools.create, drill), "UNAUTHENTICATED");
  });

  test("users can edit and delete only their own listings", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    const { as: bob } = await signIn(t, "Bob Lee", "bob@example.com");
    const toolId = await alice.mutation(api.tools.create, drill);

    await expectError(
      bob.mutation(api.tools.update, { toolId, ...drill, name: "Mine now" }),
      "FORBIDDEN",
    );
    await expectError(bob.mutation(api.tools.remove, { toolId }), "FORBIDDEN");

    await alice.mutation(api.tools.update, {
      toolId,
      ...drill,
      name: "Drill (18V)",
    });
    const [mine] = await alice.query(api.tools.mine, {});
    expect(mine.name).toBe("Drill (18V)");
  });

  test("admins can remove any listing but not edit it", async () => {
    vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    const { as: admin } = await signIn(t, "Ada Admin", "admin@example.com");
    const toolId = await alice.mutation(api.tools.create, drill);

    await expectError(
      admin.mutation(api.tools.update, { toolId, ...drill, name: "Edited" }),
      "FORBIDDEN",
    );
    await admin.mutation(api.tools.remove, { toolId });
    expect(await alice.query(api.tools.mine, {})).toHaveLength(0);
  });

  test("rejects empty and oversized fields", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    await expectError(
      alice.mutation(api.tools.create, { ...drill, name: "   " }),
      "BAD_REQUEST",
    );
    await expectError(
      alice.mutation(api.tools.create, {
        ...drill,
        description: "x".repeat(501),
      }),
      "BAD_REQUEST",
    );
  });
});

describe("deleting a listing", () => {
  test("declines pending requests so borrowers aren't left waiting", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    const { as: bob } = await signIn(t, "Bob Lee", "bob@example.com");
    const toolId = await alice.mutation(api.tools.create, drill);
    const start = addDays(todayUtc(), 3);
    await bob.mutation(api.loans.request, {
      toolId,
      startDate: start,
      endDate: addDays(start, 1),
    });

    await alice.mutation(api.tools.remove, { toolId });

    const [request] = await bob.query(api.loans.myRequests, {});
    expect(request.status).toBe("declined");
  });

  test("is blocked for the owner while the tool is out on loan", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    const { as: bob } = await signIn(t, "Bob Lee", "bob@example.com");
    const toolId = await alice.mutation(api.tools.create, drill);
    const loanId = await bob.mutation(api.loans.request, {
      toolId,
      startDate: todayUtc(),
      endDate: addDays(todayUtc(), 2),
    });
    await alice.mutation(api.loans.approve, { loanId });

    await expectError(
      alice.mutation(api.tools.remove, { toolId }),
      "BAD_REQUEST",
      /out on loan/,
    );

    const [tool] = await bob.query(api.tools.list, {});
    expect(tool).toMatchObject({
      available: false,
      availableFrom: addDays(todayUtc(), 2),
    });
  });
});

describe("browse", () => {
  test("filters by category and flags the caller's own tools", async () => {
    const t = setup();
    const { as: alice } = await signIn(t, "Alice Khan", "alice@example.com");
    const { as: bob } = await signIn(t, "Bob Lee", "bob@example.com");
    await alice.mutation(api.tools.create, drill);
    await bob.mutation(api.tools.create, {
      ...drill,
      name: "Tent",
      category: "camping",
    });

    const camping = await alice.query(api.tools.list, { category: "camping" });
    expect(camping.map((t) => t.name)).toEqual(["Tent"]);
    expect(camping[0]).toMatchObject({
      isMine: false,
      ownerName: "Bob",
      available: true,
    });

    const all = await alice.query(api.tools.list, {});
    expect(all.find((t) => t.name === "Cordless drill")?.isMine).toBe(true);
  });
});
