// @vitest-environment node
/**
 * Unit tests for the n8n side of the integration. The Code nodes are pulled
 * straight out of the exported workflow JSON and run with a minimal stand-in
 * for n8n's globals, so what's tested is exactly what gets imported.
 *
 * The important property: signatures made by Convex verify in n8n and vice
 * versa. Both sides are checked against convex/lib/signing.ts.
 */
import { createRequire } from "node:module";
import { createContext, runInContext } from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, test } from "vitest";
import { sign, verify } from "../convex/lib/signing";

const require = createRequire(import.meta.url);
const dir = join(__dirname, "workflows");

type Node = {
  name: string;
  type: string;
  parameters: Record<string, unknown>;
  retryOnFail?: boolean;
  maxTries?: number;
  onError?: string;
};
type Workflow = {
  id: string;
  name: string;
  nodes: Node[];
  settings: Record<string, string>;
};

const workflows: Record<string, Workflow> = Object.fromEntries(
  readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => [
      f.replace(".json", ""),
      JSON.parse(readFileSync(join(dir, f), "utf8")),
    ]),
);

function codeOf(workflow: string, node: string): string {
  const found = workflows[workflow].nodes.find((n) => n.name === node);
  if (!found) throw new Error(`No node "${node}" in ${workflow}`);
  return found.parameters.jsCode as string;
}

type Item = {
  json: Record<string, unknown>;
  binary?: Record<string, { data: string }>;
};

/**
 * Runs a Code node ("run once for all items") the way n8n would: in a fresh
 * context with only the globals n8n's task runner provides. Notably there is
 * no `URL` there, which a plain `new Function` in Node would hide.
 */
async function runCode(
  js: string,
  items: Item[],
  ctx: {
    env?: Record<string, string>;
    staticData?: Record<string, unknown>;
  } = {},
): Promise<Item[]> {
  const sandbox = createContext({ Buffer, console });
  const fn = runInContext(
    `(async function ($input, $env, $getWorkflowStaticData, require) {\n${js}\n})`,
    sandbox,
  );
  const helpers = {
    getBinaryDataBuffer: async (index: number, prop: string) =>
      Buffer.from(items[index].binary![prop].data, "base64"),
  };
  const $input = { first: () => items[0], all: () => items };
  const staticData = ctx.staticData ?? {};
  return fn.call({ helpers }, $input, ctx.env ?? {}, () => staticData, require);
}

const CONVEX_TO_N8N = "convex-to-n8n-test-secret";
const N8N_TO_CONVEX = "n8n-to-convex-test-secret";
const WEBHOOK_URL = "https://n8n.example.com/webhook/lendloop-loan-events";

const event = {
  eventId: "k17abc",
  type: "loan.approved",
  occurredAt: "2027-01-10T09:00:00.000Z",
  recipient: { name: "Bob", email: "bob@example.com" },
  otherParty: { name: "Alice" },
  tool: { name: "Ladder" },
  loan: { id: "loan123", startDate: "2027-01-12", endDate: "2027-01-14" },
};

/** What the Webhook node hands to the next node for a Convex delivery. */
async function webhookItem(
  opts: { body?: string; secret?: string; timestamp?: number } = {},
) {
  const body = opts.body ?? JSON.stringify(event);
  const { timestamp, signature } = await sign(opts.secret ?? CONVEX_TO_N8N, {
    method: "POST",
    path: "/webhook/lendloop-loan-events",
    body,
    timestamp: opts.timestamp,
  });
  return {
    json: {
      headers: {
        "x-lendloop-timestamp": timestamp,
        "x-lendloop-signature": signature,
      },
      body: JSON.parse(body),
      webhookUrl: WEBHOOK_URL,
    },
    binary: { data: { data: Buffer.from(body).toString("base64") } },
  };
}

describe("workflow configuration", () => {
  test("every workflow except the handler routes failures to the error workflow", () => {
    const handler = workflows["error-handler"];
    for (const [file, wf] of Object.entries(workflows)) {
      if (file === "error-handler") continue;
      expect(wf.settings.errorWorkflow, file).toBe(handler.id);
    }
  });

  test("a failed write-back doesn't stop the others, but still fails the run", async () => {
    const wf = workflows["overdue-reminders"];
    const record = wf.nodes.find((n) => n.name === "Record reminder in Convex");
    expect(record?.onError).toBe("continueRegularOutput");

    const check = codeOf("overdue-reminders", "Check write-backs");
    await expect(runCode(check, [{ json: { ok: true } }, { json: { ok: true } }])).resolves.toEqual([
      { json: { recorded: 2 } },
    ]);
    await expect(
      runCode(check, [{ json: { ok: true } }, { json: { error: { message: "timeout" } } }]),
    ).rejects.toThrow("1 of 2 reminder write-backs failed: timeout");
  });

  test("calls to Convex retry before giving up", () => {
    const http = workflows["overdue-reminders"].nodes.filter(
      (n) => n.type === "n8n-nodes-base.httpRequest",
    );
    expect(http).toHaveLength(2);
    for (const node of http) {
      expect(node.retryOnFail, node.name).toBe(true);
      expect(node.maxTries, node.name).toBeGreaterThanOrEqual(3);
    }
  });

  test("no secrets are stored in the exported JSON", () => {
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      const text = readFileSync(join(dir, file), "utf8");
      expect(text, file).not.toMatch(
        /-----BEGIN|sk_(live|test)_|pk_(live|test)_|Bearer\s+\w/,
      );
      expect(text, file).not.toMatch(/"credentials"/);
      // Secrets are only ever read from the environment, never assigned a literal.
      expect(text, file).not.toMatch(
        /secret\\?["']?\s*[:=]\s*\\?["'][^"'$]{6,}/i,
      );
      if (/SECRET/.test(text)) expect(text, file).toMatch(/\$env\.\w+_SECRET/);
    }
  });
});

describe("loan event webhook: Verify signature", () => {
  const js = codeOf("loan-event-notifications", "Verify signature");
  const env = { CONVEX_TO_N8N_SECRET: CONVEX_TO_N8N };
  let staticData: Record<string, unknown>;
  beforeEach(() => (staticData = {}));

  test("accepts an event signed by Convex", async () => {
    const [out] = await runCode(js, [await webhookItem()], { env, staticData });
    expect(out.json).toEqual({ valid: true, duplicate: false, event });
  });

  test("only treats an event as a duplicate once it was actually sent", async () => {
    // First attempt verified but then failed before sending: a retry must go through.
    await runCode(js, [await webhookItem()], { env, staticData });
    const [retry] = await runCode(js, [await webhookItem()], { env, staticData });
    expect(retry.json).toMatchObject({ valid: true, duplicate: false });

    await runCode(
      codeOf("loan-event-notifications", "Remember event"),
      [{ json: { delivered: true, eventId: event.eventId } }],
      { staticData },
    );
    const [again] = await runCode(js, [await webhookItem()], { env, staticData });
    expect(again.json).toMatchObject({ valid: true, duplicate: true });
  });

  test.each([
    ["signed with the wrong secret", () => webhookItem({ secret: "wrong" })],
    [
      "too old",
      () => webhookItem({ timestamp: Math.floor(Date.now() / 1000) - 3600 }),
    ],
    [
      "body changed after signing",
      async () => {
        const item = await webhookItem();
        const tampered = JSON.stringify({
          ...event,
          recipient: { name: "Eve", email: "eve@x.io" },
        });
        item.binary.data.data = Buffer.from(tampered).toString("base64");
        return item;
      },
    ],
    [
      "missing headers",
      async () => {
        const item = await webhookItem();
        item.json.headers = {} as typeof item.json.headers;
        return item;
      },
    ],
  ])("rejects an event %s", async (_label, make) => {
    const [out] = await runCode(js, [await make()], { env, staticData });
    expect(out.json.valid).toBe(false);
  });

  test("fails loudly if the secret isn't configured", async () => {
    await expect(
      runCode(js, [await webhookItem()], { env: {} }),
    ).rejects.toThrow(/CONVEX_TO_N8N_SECRET/);
  });
});

describe("loan event webhook: Compose message", () => {
  const js = codeOf("loan-event-notifications", "Compose message");

  test.each([
    "loan.requested",
    "loan.approved",
    "loan.declined",
    "loan.cancelled",
    "loan.returned",
  ])(
    "writes a message for %s addressed to the recipient only",
    async (type) => {
      const [out] = await runCode(js, [
        { json: { event: { ...event, type } } },
      ]);
      expect(out.json).toMatchObject({
        to: "bob@example.com",
        eventId: "k17abc",
      });
      expect(out.json.subject).toEqual(expect.any(String));
      expect(out.json.text).toContain("Hi Bob");
    },
  );

  test("refuses event types it doesn't know", async () => {
    await expect(
      runCode(js, [{ json: { event: { ...event, type: "loan.exploded" } } }]),
    ).rejects.toThrow(/Unknown loan event type/);
  });
});

describe("overdue reminders", () => {
  const env = {
    CONVEX_SITE_URL: "https://happy-fox-123.convex.site/",
    N8N_TO_CONVEX_SECRET: N8N_TO_CONVEX,
  };

  test("the overdue-loans request is signed the way Convex expects", async () => {
    const [out] = await runCode(
      codeOf("overdue-reminders", "Sign request"),
      [{ json: {} }],
      { env },
    );
    expect(out.json.url).toBe(
      "https://happy-fox-123.convex.site/n8n/overdue-loans",
    );
    const check = await verify(N8N_TO_CONVEX, {
      method: "GET",
      path: "/n8n/overdue-loans",
      body: "",
      timestamp: out.json.timestamp as string,
      signature: out.json.signature as string,
    });
    expect(check).toEqual({ ok: true });
  });

  test("fetch -> split -> remind -> sign produces write-backs Convex accepts", async () => {
    const overdue = {
      date: "2027-01-20",
      loans: [
        {
          loanId: "loanA",
          borrower: { name: "Bob", email: "bob@example.com" },
          tool: { name: "Ladder" },
          endDate: "2027-01-18",
          daysOverdue: 2,
        },
        {
          loanId: "loanB",
          borrower: { name: "Cara", email: "" },
          tool: { name: "Tent" },
          endDate: "2027-01-19",
          daysOverdue: 1,
        },
      ],
    };

    const split = await runCode(
      codeOf("overdue-reminders", "One item per loan"),
      [{ json: overdue }],
    );
    expect(split.map((i) => i.json.reminderDate)).toEqual([
      "2027-01-20",
      "2027-01-20",
    ]);

    const reminded = await runCode(
      codeOf("overdue-reminders", "Send reminder (mock)"),
      split,
    );
    expect(reminded.map((i) => i.json.status)).toEqual(["sent", "failed"]);

    const signed = await runCode(
      codeOf("overdue-reminders", "Sign write-back"),
      reminded,
      { env },
    );
    expect(signed).toHaveLength(2);
    for (const { json } of signed) {
      expect(json.url).toBe("https://happy-fox-123.convex.site/n8n/reminders");
      const check = await verify(N8N_TO_CONVEX, {
        method: "POST",
        path: "/n8n/reminders",
        body: json.body as string,
        timestamp: json.timestamp as string,
        signature: json.signature as string,
      });
      expect(check).toEqual({ ok: true });
    }
    expect(JSON.parse(signed[0].json.body as string)).toEqual({
      loanId: "loanA",
      reminderDate: "2027-01-20",
      status: "sent",
    });
    expect(JSON.parse(signed[1].json.body as string)).toMatchObject({
      loanId: "loanB",
      status: "failed",
      error: "no borrower email",
    });
  });
});
