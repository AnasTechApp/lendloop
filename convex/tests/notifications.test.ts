import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import { addDays, todayUtc } from "../lib/dates";
import { verify } from "../lib/signing";
import { MAX_ATTEMPTS } from "../notifications";
import { setup, signIn } from "../test.setup";

const WEBHOOK = "https://n8n.example.com/webhook/lendloop-loan-events";
const SECRET = "test-convex-to-n8n-secret";

async function requestLoan() {
  const t = setup();
  const alice = await signIn(t, "Alice Khan", "alice@example.com");
  const bob = await signIn(t, "Bob Lee", "bob@example.com");
  const toolId = await alice.as.mutation(api.tools.create, {
    name: "Pressure washer",
    category: "cleaning",
    condition: "like_new",
    description: "Owner's private note: garage code 4421",
  });
  const start = addDays(todayUtc(), 1);
  const loanId = await bob.as.mutation(api.loans.request, {
    toolId,
    startDate: start,
    endDate: addDays(start, 1),
  });
  return { t, alice, bob, loanId };
}

const notificationRows = (t: ReturnType<typeof setup>) =>
  t.run((ctx) => ctx.db.query("automationEvents").collect());

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("N8N_LOAN_EVENTS_WEBHOOK_URL", WEBHOOK);
  vi.stubEnv("CONVEX_TO_N8N_SECRET", SECRET);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("loan notifications", () => {
  test("posts a signed, minimal payload to n8n and records delivery", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t, loanId } = await requestLoan();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe(WEBHOOK);

    const headers = new Headers(init.headers);
    const body = init.body as string;
    const check = await verify(SECRET, {
      method: "POST",
      path: "/webhook/lendloop-loan-events",
      body,
      timestamp: headers.get("X-LendLoop-Timestamp"),
      signature: headers.get("X-LendLoop-Signature"),
    });
    expect(check).toEqual({ ok: true });

    const payload = JSON.parse(body);
    expect(payload).toMatchObject({
      type: "loan.requested",
      recipient: { name: "Alice", email: "alice@example.com" },
      otherParty: { name: "Bob" },
      tool: { name: "Pressure washer" },
      loan: { id: loanId },
    });
    // Data minimisation: the lender's notification carries nothing about the
    // borrower beyond a first name, and nothing from the listing but its name.
    expect(body).not.toContain("bob@example.com");
    expect(body).not.toContain("Lee");
    expect(body).not.toContain("garage code");

    const [row] = await notificationRows(t);
    expect(row).toMatchObject({ status: "delivered", attempts: 1 });
  });

  test("the borrower is the recipient once the lender decides", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { t, alice, loanId } = await requestLoan();
    await alice.as.mutation(api.loans.approve, { loanId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const payloads = fetchMock.mock.calls.map((c) =>
      JSON.parse((c as unknown as [string, RequestInit])[1].body as string),
    );
    const approved = payloads.find((p) => p.type === "loan.approved");
    expect(approved.recipient).toEqual({
      name: "Bob",
      email: "bob@example.com",
    });
    expect(JSON.stringify(approved)).not.toContain("alice@example.com");
  });

  test("retries with backoff and gives up after the last attempt", async () => {
    const fetchMock = vi.fn(async () => new Response("nope", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t } = await requestLoan();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(MAX_ATTEMPTS);
    const [row] = await notificationRows(t);
    expect(row).toMatchObject({
      status: "failed",
      attempts: MAX_ATTEMPTS,
      lastError: "n8n responded 502",
    });
  });

  test("recovers if a later attempt succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"))
      .mockResolvedValue(new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const { t } = await requestLoan();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [row] = await notificationRows(t);
    expect(row).toMatchObject({ status: "delivered", attempts: 2 });
    expect(row.lastError).toBeUndefined();
  });

  test("is marked skipped, not failed, when n8n isn't configured", async () => {
    vi.stubEnv("N8N_LOAN_EVENTS_WEBHOOK_URL", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const { t } = await requestLoan();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(fetchMock).not.toHaveBeenCalled();
    const [row] = await notificationRows(t);
    expect(row.status).toBe("skipped");
  });

  test("shows up as activity on the loan", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("ok")),
    );
    const { t, bob } = await requestLoan();
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const [loan] = await bob.as.query(api.loans.myRequests, {});
    expect(loan.activity).toMatchObject([
      { kind: "notification", detail: "requested", status: "delivered" },
    ]);
  });
});
