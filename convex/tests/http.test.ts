import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { addDays, todayUtc } from "../lib/dates";
import { sign } from "../lib/signing";
import { setup, signIn, type T } from "../test.setup";

const SECRET = "test-n8n-to-convex-secret";
const day = (n: number) => addDays(todayUtc(), n);

beforeEach(() => vi.stubEnv("N8N_TO_CONVEX_SECRET", SECRET));
afterEach(() => vi.unstubAllEnvs());

async function signedFetch(
  t: T,
  method: "GET" | "POST",
  path: string,
  body = "",
  opts: { secret?: string; timestamp?: number } = {},
) {
  const { timestamp, signature } = await sign(opts.secret ?? SECRET, {
    method,
    path,
    body,
    timestamp: opts.timestamp,
  });
  return t.fetch(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-LendLoop-Timestamp": timestamp,
      "X-LendLoop-Signature": signature,
    },
    body: method === "POST" ? body : undefined,
  });
}

/** One overdue loan, one loan still within its dates, one returned late. */
async function seed() {
  const t = setup();
  const alice = await signIn(t, "Alice Khan", "alice@example.com");
  const bob = await signIn(t, "Bob Lee", "bob@example.com");
  const toolId = await alice.as.mutation(api.tools.create, {
    name: "Tile cutter",
    category: "hand_tools",
    condition: "fair",
    description: "",
  });
  const ids = await t.run(async (ctx) => {
    const base = { toolId, lenderId: alice.userId, borrowerId: bob.userId };
    return {
      overdue: await ctx.db.insert("loans", {
        ...base,
        startDate: day(-6),
        endDate: day(-3),
        status: "approved",
      }),
      current: await ctx.db.insert("loans", {
        ...base,
        startDate: day(-1),
        endDate: day(2),
        status: "approved",
      }),
      returned: await ctx.db.insert("loans", {
        ...base,
        startDate: day(-9),
        endDate: day(-7),
        status: "returned",
      }),
    };
  });
  return { t, ids };
}

describe("GET /n8n/overdue-loans", () => {
  test("returns only approved loans past their end date, with minimal fields", async () => {
    const { t, ids } = await seed();
    const res = await signedFetch(t, "GET", "/n8n/overdue-loans");
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual({
      date: todayUtc(),
      loans: [
        {
          loanId: ids.overdue,
          borrower: { name: "Bob", email: "bob@example.com" },
          tool: { name: "Tile cutter" },
          endDate: day(-3),
          daysOverdue: 3,
        },
      ],
    });
  });

  test.each([
    [
      "no signature",
      async (t: T) => t.fetch("/n8n/overdue-loans", { method: "GET" }),
    ],
    [
      "wrong secret",
      (t: T) =>
        signedFetch(t, "GET", "/n8n/overdue-loans", "", { secret: "nope" }),
    ],
    [
      "stale timestamp",
      (t: T) =>
        signedFetch(t, "GET", "/n8n/overdue-loans", "", {
          timestamp: Math.floor(Date.now() / 1000) - 600,
        }),
    ],
    [
      "signature for a different endpoint",
      async (t: T) => {
        const { timestamp, signature } = await sign(SECRET, {
          method: "POST",
          path: "/n8n/reminders",
          body: "",
        });
        return t.fetch("/n8n/overdue-loans", {
          method: "GET",
          headers: {
            "X-LendLoop-Timestamp": timestamp,
            "X-LendLoop-Signature": signature,
          },
        });
      },
    ],
  ])("rejects requests with %s", async (_label, call) => {
    const { t } = await seed();
    const res = await call(t);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "unauthorized" });
  });

  test("fails closed when the secret isn't configured", async () => {
    const { t } = await seed();
    vi.stubEnv("N8N_TO_CONVEX_SECRET", "");
    const res = await signedFetch(t, "GET", "/n8n/overdue-loans");
    expect(res.status).toBe(503);
  });
});

describe("POST /n8n/reminders", () => {
  const reminders = (t: T, loanId: Id<"loans">) =>
    t.run((ctx) =>
      ctx.db
        .query("automationEvents")
        .withIndex("by_loan", (q) => q.eq("loanId", loanId))
        .collect(),
    );

  test("records a reminder once, however many times n8n retries it", async () => {
    const { t, ids } = await seed();
    const body = JSON.stringify({
      loanId: ids.overdue,
      reminderDate: todayUtc(),
      status: "sent",
    });

    const first = await signedFetch(t, "POST", "/n8n/reminders", body);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ ok: true, duplicate: false });

    const second = await signedFetch(t, "POST", "/n8n/reminders", body);
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true });

    const rows = await reminders(t, ids.overdue);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "overdue_reminder",
      status: "delivered",
    });
  });

  test("a loan reminded today drops out of the overdue list until tomorrow", async () => {
    const { t, ids } = await seed();
    await signedFetch(
      t,
      "POST",
      "/n8n/reminders",
      JSON.stringify({ loanId: ids.overdue, reminderDate: todayUtc(), status: "sent" }),
    );
    const res = await signedFetch(t, "GET", "/n8n/overdue-loans");
    expect((await res.json()).loans).toEqual([]);
  });

  test("a failed reminder is retried on the next run", async () => {
    const { t, ids } = await seed();
    await signedFetch(
      t,
      "POST",
      "/n8n/reminders",
      JSON.stringify({ loanId: ids.overdue, reminderDate: todayUtc(), status: "failed" }),
    );
    const res = await signedFetch(t, "GET", "/n8n/overdue-loans");
    expect((await res.json()).loans.map((l: { loanId: string }) => l.loanId)).toEqual([
      ids.overdue,
    ]);
  });

  test("a later success replaces an earlier failure, but not the other way round", async () => {
    const { t, ids } = await seed();
    const post = (status: string) =>
      signedFetch(
        t,
        "POST",
        "/n8n/reminders",
        JSON.stringify({
          loanId: ids.overdue,
          reminderDate: todayUtc(),
          status,
          error: "smtp",
        }),
      );

    await post("failed");
    expect((await reminders(t, ids.overdue))[0].status).toBe("failed");
    await post("sent");
    expect((await reminders(t, ids.overdue))[0].status).toBe("delivered");
    await post("failed");
    expect((await reminders(t, ids.overdue))[0].status).toBe("delivered");
  });

  test("rejects a body that was changed after signing", async () => {
    const { t, ids } = await seed();
    const signedBody = JSON.stringify({
      loanId: ids.overdue,
      reminderDate: todayUtc(),
      status: "sent",
    });
    const { timestamp, signature } = await sign(SECRET, {
      method: "POST",
      path: "/n8n/reminders",
      body: signedBody,
    });
    const res = await t.fetch("/n8n/reminders", {
      method: "POST",
      headers: {
        "X-LendLoop-Timestamp": timestamp,
        "X-LendLoop-Signature": signature,
      },
      body: signedBody.replace("sent", "failed"),
    });
    expect(res.status).toBe(401);
    expect(await reminders(t, ids.overdue)).toHaveLength(0);
  });

  test("validates the body", async () => {
    const { t, ids } = await seed();
    const bad = await signedFetch(
      t,
      "POST",
      "/n8n/reminders",
      JSON.stringify({
        loanId: ids.overdue,
        reminderDate: "tomorrow",
        status: "sent",
      }),
    );
    expect(bad.status).toBe(400);

    const unknownLoan = await signedFetch(
      t,
      "POST",
      "/n8n/reminders",
      JSON.stringify({
        loanId: "not-a-loan",
        reminderDate: todayUtc(),
        status: "sent",
      }),
    );
    expect(unknownLoan.status).toBe(422);
  });
});
