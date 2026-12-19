import { describe, expect, test } from "vitest";
import { api } from "../_generated/api";
import { addDays, todayUtc } from "../lib/dates";
import { expectError, setup, signIn, type T } from "../test.setup";

async function world() {
  const t = setup();
  const alice = await signIn(t, "Alice Khan", "alice@example.com"); // lender
  const bob = await signIn(t, "Bob Lee", "bob@example.com"); // borrower
  const cara = await signIn(t, "Cara Diaz", "cara@example.com"); // another borrower
  const toolId = await alice.as.mutation(api.tools.create, {
    name: "Hedge trimmer",
    category: "garden",
    condition: "good",
    description: "",
  });
  return { t, alice, bob, cara, toolId };
}

const day = (n: number) => addDays(todayUtc(), n);

async function events(t: T) {
  return t.run((ctx) => ctx.db.query("automationEvents").collect());
}

describe("requesting", () => {
  test("validates dates and ownership", async () => {
    const { alice, bob, toolId } = await world();

    await expectError(
      alice.as.mutation(api.loans.request, {
        toolId,
        startDate: day(1),
        endDate: day(2),
      }),
      "BAD_REQUEST",
      /your own tool/,
    );
    await expectError(
      bob.as.mutation(api.loans.request, {
        toolId,
        startDate: day(-1),
        endDate: day(2),
      }),
      "BAD_REQUEST",
      /past/,
    );
    await expectError(
      bob.as.mutation(api.loans.request, {
        toolId,
        startDate: day(3),
        endDate: day(2),
      }),
      "BAD_REQUEST",
      /before the start/,
    );
    await expectError(
      bob.as.mutation(api.loans.request, {
        toolId,
        startDate: day(1),
        endDate: day(40),
      }),
      "BAD_REQUEST",
      /30 days/,
    );
    await expectError(
      bob.as.mutation(api.loans.request, {
        toolId,
        startDate: "2026-02-30",
        endDate: day(2),
      }),
      "BAD_REQUEST",
    );
  });

  test("queues a notification for the lender", async () => {
    const { t, bob, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
      message: "  Need it for Saturday  ",
    });

    expect(await events(t)).toMatchObject([
      {
        loanId,
        kind: "notification",
        detail: "requested",
        idempotencyKey: `${loanId}:requested`,
      },
    ]);
    const [mine] = await bob.as.query(api.loans.myRequests, {});
    expect(mine.message).toBe("Need it for Saturday");
  });

  test("rejects a duplicate pending request for the same dates", async () => {
    const { bob, toolId } = await world();
    await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });
    await expectError(
      bob.as.mutation(api.loans.request, {
        toolId,
        startDate: day(2),
        endDate: day(4),
      }),
      "BAD_REQUEST",
      /already have a pending request/,
    );
  });
});

describe("approving", () => {
  test("only the lender can approve or decline", async () => {
    const { alice, bob, cara, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(2),
    });

    await expectError(
      bob.as.mutation(api.loans.approve, { loanId }),
      "FORBIDDEN",
    );
    await expectError(
      cara.as.mutation(api.loans.decline, { loanId }),
      "FORBIDDEN",
    );
    await alice.as.mutation(api.loans.approve, { loanId });
    await expectError(
      alice.as.mutation(api.loans.approve, { loanId }),
      "BAD_REQUEST",
    );
  });

  test("declines overlapping requests and blocks new ones for those dates", async () => {
    const { t, alice, bob, cara, toolId } = await world();
    const bobLoan = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(3),
    });
    const caraOverlap = await cara.as.mutation(api.loans.request, {
      toolId,
      startDate: day(3),
      endDate: day(5),
    });
    const caraLater = await cara.as.mutation(api.loans.request, {
      toolId,
      startDate: day(6),
      endDate: day(7),
    });

    await alice.as.mutation(api.loans.approve, { loanId: bobLoan });

    const statuses = Object.fromEntries(
      (await alice.as.query(api.loans.incoming, {})).map((l) => [
        l._id,
        l.status,
      ]),
    );
    expect(statuses).toEqual({
      [bobLoan]: "approved",
      [caraOverlap]: "declined",
      [caraLater]: "requested",
    });

    await expectError(
      cara.as.mutation(api.loans.request, {
        toolId,
        startDate: day(2),
        endDate: day(2),
      }),
      "BAD_REQUEST",
      /Already lent out/,
    );

    const keys = (await events(t)).map((e) => e.idempotencyKey);
    expect(keys).toContain(`${bobLoan}:approved`);
    expect(keys).toContain(`${caraOverlap}:declined`);
  });
});

describe("after approval", () => {
  test("borrower can cancel before the start date, not after", async () => {
    const { alice, bob, toolId } = await world();
    const future = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(5),
      endDate: day(6),
    });
    await alice.as.mutation(api.loans.approve, { loanId: future });
    await bob.as.mutation(api.loans.cancel, { loanId: future });

    const current = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await alice.as.mutation(api.loans.approve, { loanId: current });
    await expectError(
      bob.as.mutation(api.loans.cancel, { loanId: current }),
      "BAD_REQUEST",
    );
    await expectError(
      alice.as.mutation(api.loans.cancel, { loanId: current }),
      "FORBIDDEN",
    );
  });

  test("only the lender marks a loan returned, which frees the tool", async () => {
    const { alice, bob, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    expect((await bob.as.query(api.tools.list, {}))[0].available).toBe(false);

    await expectError(
      bob.as.mutation(api.loans.markReturned, { loanId }),
      "FORBIDDEN",
    );
    await alice.as.mutation(api.loans.markReturned, { loanId });

    expect((await bob.as.query(api.tools.list, {}))[0].available).toBe(true);
    const [loan] = await bob.as.query(api.loans.myRequests, {});
    expect(loan.status).toBe("returned");
  });
});

describe("lender changes of plan", () => {
  test("lender can call off an approved booking until it starts", async () => {
    const { alice, bob, toolId } = await world();
    const future = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(5),
      endDate: day(6),
    });
    await alice.as.mutation(api.loans.approve, { loanId: future });
    await alice.as.mutation(api.loans.decline, { loanId: future });
    const [loan] = await bob.as.query(api.loans.myRequests, {});
    expect(loan.status).toBe("declined");

    const current = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(0),
      endDate: day(1),
    });
    await alice.as.mutation(api.loans.approve, { loanId: current });
    await expectError(alice.as.mutation(api.loans.decline, { loanId: current }), "BAD_REQUEST");
  });

  test("a loan can't be marked returned before it starts", async () => {
    const { alice, bob, toolId } = await world();
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(3),
      endDate: day(4),
    });
    await alice.as.mutation(api.loans.approve, { loanId });
    await expectError(
      alice.as.mutation(api.loans.markReturned, { loanId }),
      "BAD_REQUEST",
      /hasn't started/,
    );
  });

  test("an overdue loan keeps the tool blocked until it's returned", async () => {
    const { t, alice, bob, cara, toolId } = await world();
    const overdue = await t.run((ctx) =>
      ctx.db.insert("loans", {
        toolId,
        lenderId: alice.userId,
        borrowerId: bob.userId,
        startDate: day(-5),
        endDate: day(-2),
        status: "approved",
      }),
    );
    const [listed] = await cara.as.query(api.tools.list, {});
    expect(listed).toMatchObject({ available: false, overdue: true });

    // Can't ask for it today, but later dates can be requested...
    await expectError(
      cara.as.mutation(api.loans.request, { toolId, startDate: day(0), endDate: day(1) }),
      "BAD_REQUEST",
      /hasn't come back/,
    );
    const later = await cara.as.mutation(api.loans.request, {
      toolId,
      startDate: day(2),
      endDate: day(3),
    });
    // ...and only approved once the overdue one is back.
    await expectError(
      alice.as.mutation(api.loans.approve, { loanId: later }),
      "BAD_REQUEST",
      /Mark that one returned first/,
    );
    await alice.as.mutation(api.loans.markReturned, { loanId: overdue });
    await alice.as.mutation(api.loans.approve, { loanId: later });
  });
});

describe("read models", () => {
  test("each user only sees loans they're part of; admin view is admin-only", async () => {
    const { alice, bob, cara, toolId } = await world();
    await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: day(1),
      endDate: day(1),
    });

    expect(await cara.as.query(api.loans.myRequests, {})).toHaveLength(0);
    expect(await cara.as.query(api.loans.incoming, {})).toHaveLength(0);
    expect(await alice.as.query(api.loans.incoming, {})).toHaveLength(1);
    await expectError(alice.as.query(api.loans.listForAdmin, {}), "FORBIDDEN");
  });

  test("flags overdue loans", async () => {
    const { t, alice, bob, toolId } = await world();
    await t.run(async (ctx) => {
      await ctx.db.insert("loans", {
        toolId,
        lenderId: alice.userId,
        borrowerId: bob.userId,
        startDate: day(-5),
        endDate: day(-2),
        status: "approved",
      });
    });
    const [loan] = await bob.as.query(api.loans.myRequests, {});
    expect(loan).toMatchObject({ overdue: true, daysOverdue: 2 });
  });
});
