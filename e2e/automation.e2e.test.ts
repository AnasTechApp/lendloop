// @vitest-environment node
/**
 * End-to-end check of the Convex <-> n8n integration against a real n8n.
 *
 * Convex runs in-process (convex-test) behind a small HTTP bridge, so n8n's
 * HTTP Request nodes hit the real http.ts handlers, and Convex's outgoing
 * webhook hits n8n's real Webhook node. Nothing on either side is mocked.
 *
 *   docker compose up -d n8n        # imports and publishes the workflows
 *   npm run test:e2e
 *
 * See README "Testing" for the environment variables this expects.
 */
import { createServer, type Server } from "node:http";
import { exec } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { addDays, todayUtc } from "../convex/lib/dates";
import { sign } from "../convex/lib/signing";
import { setup, signIn, type T } from "../convex/test.setup";

const N8N_URL = process.env.N8N_URL ?? "http://localhost:5678";
const BRIDGE_PORT = Number(process.env.CONVEX_BRIDGE_PORT ?? 3211);
// How to run the n8n CLI against the instance under test. The CLI starts its
// own task broker, so it needs a port the running instance isn't using.
const N8N_CLI =
  process.env.N8N_CLI ??
  "docker compose exec -T -e N8N_RUNNERS_BROKER_PORT=5690 n8n n8n";
const CONVEX_TO_N8N_SECRET =
  process.env.CONVEX_TO_N8N_SECRET ?? "local-convex-to-n8n-secret";
const N8N_TO_CONVEX_SECRET =
  process.env.N8N_TO_CONVEX_SECRET ?? "local-n8n-to-convex-secret";
const WEBHOOK = `${N8N_URL}/webhook/lendloop-loan-events`;

let t: T;
let bridge: Server;

/** Forwards plain HTTP to the in-process Convex HTTP router. */
function startBridge(): Promise<Server> {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers))
      if (typeof v === "string") headers.set(k, v);
    const response = await t.fetch(req.url!, {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
    });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  return new Promise((resolve) =>
    server.listen(BRIDGE_PORT, "0.0.0.0", () => resolve(server)),
  );
}

beforeAll(async () => {
  const health = await fetch(`${N8N_URL}/healthz`).catch(() => null);
  if (!health?.ok)
    throw new Error(`n8n isn't reachable at ${N8N_URL}. Start it first.`);

  vi.stubEnv("N8N_LOAN_EVENTS_WEBHOOK_URL", WEBHOOK);
  vi.stubEnv("CONVEX_TO_N8N_SECRET", CONVEX_TO_N8N_SECRET);
  vi.stubEnv("N8N_TO_CONVEX_SECRET", N8N_TO_CONVEX_SECRET);
  t = setup();
  bridge = await startBridge();
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await new Promise((resolve) => bridge?.close(resolve));
});

function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !/^(VITEST|NODE_ENV$|NODE_OPTIONS$)/.test(k),
    ),
  ) as NodeJS.ProcessEnv; // Next's typings mark NODE_ENV as required; it's deliberately absent.
}

const events = () => t.run((ctx) => ctx.db.query("automationEvents").collect());

describe("Convex -> n8n loan notifications", () => {
  test("a loan request is delivered, verified and acknowledged by n8n", async () => {
    const alice = await signIn(t, "Alice Khan", "alice@example.com");
    const bob = await signIn(t, "Bob Lee", "bob@example.com");
    const toolId = await alice.as.mutation(api.tools.create, {
      name: "Wheelbarrow",
      category: "garden",
      condition: "good",
      description: "",
    });
    const loanId = await bob.as.mutation(api.loans.request, {
      toolId,
      startDate: addDays(todayUtc(), 1),
      endDate: addDays(todayUtc(), 2),
    });

    await vi.waitFor(
      async () => {
        const row = (await events()).find(
          (e) => e.idempotencyKey === `${loanId}:requested`,
        );
        expect(row?.status).toBe("delivered");
      },
      { timeout: 15_000, interval: 250 },
    );
  });

  test("n8n rejects a forged event and acknowledges a redelivered one", async () => {
    const body = JSON.stringify({
      eventId: `e2e-duplicate-check-${Date.now()}`,
      type: "loan.returned",
      occurredAt: new Date().toISOString(),
      recipient: { name: "Bob", email: "bob@example.com" },
      otherParty: { name: "Alice" },
      tool: { name: "Wheelbarrow" },
      loan: { id: "x", startDate: todayUtc(), endDate: todayUtc() },
    });
    const post = async (secret: string) => {
      const { timestamp, signature } = await sign(secret, {
        method: "POST",
        path: "/webhook/lendloop-loan-events",
        body,
      });
      return fetch(WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-LendLoop-Timestamp": timestamp,
          "X-LendLoop-Signature": signature,
        },
        body,
      });
    };

    expect((await post("not-the-secret")).status).toBe(401);

    const first = await post(CONVEX_TO_N8N_SECRET);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      ok: true,
      eventId: JSON.parse(body).eventId,
    });

    const again = await post(CONVEX_TO_N8N_SECRET);
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
  });

  test("an event that failed in n8n is processed again on retry, not acked as a duplicate", async () => {
    const eventId = `e2e-retry-check-${Date.now()}`;
    const post = async (type: string) => {
      const body = JSON.stringify({
        eventId,
        type,
        occurredAt: new Date().toISOString(),
        recipient: { name: "Bob", email: "bob@example.com" },
        otherParty: { name: "Alice" },
        tool: { name: "Wheelbarrow" },
        loan: { id: "x", startDate: todayUtc(), endDate: todayUtc() },
      });
      const { timestamp, signature } = await sign(CONVEX_TO_N8N_SECRET, {
        method: "POST",
        path: "/webhook/lendloop-loan-events",
        body,
      });
      return fetch(WEBHOOK, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-LendLoop-Timestamp": timestamp,
          "X-LendLoop-Signature": signature,
        },
        body,
      });
    };

    // Compose throws on an unknown type, standing in for any mid-run failure.
    expect((await post("loan.unknown")).status).toBe(500);
    const retry = await post("loan.approved");
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true, eventId });
  });
});

describe("n8n -> Convex overdue reminders", () => {
  test("the daily run reminds overdue borrowers once and writes the result back", async () => {
    const alice = await signIn(t, "Alice Khan", "alice@example.com");
    const bob = await signIn(t, "Bob Lee", "bob@example.com");
    const toolId = await alice.as.mutation(api.tools.create, {
      name: "Carpet cleaner",
      category: "cleaning",
      condition: "fair",
      description: "",
    });
    const loanId = await t.run((ctx) =>
      ctx.db.insert("loans", {
        toolId,
        lenderId: alice.userId,
        borrowerId: bob.userId,
        startDate: addDays(todayUtc(), -4),
        endDate: addDays(todayUtc(), -2),
        status: "approved",
      }),
    );
    // A second overdue loan whose reminder can't be sent (no address on file):
    // its failure is recorded too, and doesn't stop the first one.
    const noEmailLoanId = await t.run(async (ctx) => {
      const ghost = await ctx.db.insert("users", {
        tokenIdentifier: "clerk|ghost",
        name: "Ghost",
        email: "",
        role: "user",
        trustedLender: false,
      });
      const ladder = await ctx.db.insert("tools", {
        ownerId: alice.userId,
        name: "Ladder",
        category: "hand_tools",
        condition: "good",
        description: "",
      });
      return ctx.db.insert("loans", {
        toolId: ladder,
        lenderId: alice.userId,
        borrowerId: ghost,
        startDate: addDays(todayUtc(), -3),
        endDate: addDays(todayUtc(), -1),
        status: "approved",
      });
    });

    const run = async () => {
      const { stdout } = await promisify(exec)(
        `${N8N_CLI} execute --id=LendLoopOverdueRem`,
        {
          timeout: 120_000,
          // Don't leak vitest's NODE_ENV=test & co. into the n8n CLI.
          env: cleanEnv(),
        },
      );
      // The CLI exits 0 even when the run fails, so check what it printed.
      expect(stdout, stdout).not.toMatch(/Execution error/);
    };

    await run();
    const reminders = async () =>
      (await events()).filter(
        (e) => e.loanId === loanId && e.kind === "overdue_reminder",
      );
    expect(await reminders()).toMatchObject([
      {
        detail: todayUtc(),
        status: "delivered",
        idempotencyKey: `${loanId}:${todayUtc()}`,
      },
    ]);

    const failed = (await events()).filter((e) => e.loanId === noEmailLoanId);
    expect(failed).toMatchObject([
      { kind: "overdue_reminder", status: "failed", lastError: "no borrower email" },
    ]);

    // A second run the same day skips the delivered one and only retries the
    // failed one, updating its row rather than adding another.
    await run();
    expect(await reminders()).toHaveLength(1);
    expect((await events()).filter((e) => e.loanId === noEmailLoanId)).toHaveLength(1);

    const [loan] = await bob.as.query(api.loans.myRequests, {});
    expect(loan.activity[0]).toMatchObject({
      kind: "overdue_reminder",
      status: "delivered",
    });
  }, 300_000);
});
