import { describe, expect, test } from "vitest";
import { canonicalString, sign, verify } from "../lib/signing";

const secret = "s3cret";
const req = { method: "POST", path: "/n8n/reminders", body: '{"a":1}' };

describe("request signing", () => {
  test("matches a known HMAC-SHA256 vector", async () => {
    // echo -n '1700000000.POST./n8n/reminders.{"a":1}' | openssl dgst -sha256 -hmac s3cret
    const { signature } = await sign(secret, {
      ...req,
      timestamp: 1_700_000_000,
    });
    expect(canonicalString("1700000000", "post", req.path, req.body)).toBe(
      '1700000000.POST./n8n/reminders.{"a":1}',
    );
    expect(signature).toMatch(/^v1=[0-9a-f]{64}$/);
    expect(signature).toBe(
      "v1=563e503d893c4d10460562b337c0437d86923419d49cebd67048adaacd6dc835",
    );
  });

  test("round-trips and rejects tampering", async () => {
    const now = Date.now();
    const { timestamp, signature } = await sign(secret, {
      ...req,
      timestamp: (now / 1000) | 0,
    });
    const base = { ...req, timestamp, signature, now };

    expect(await verify(secret, base)).toEqual({ ok: true });
    expect(await verify("other", base)).toMatchObject({ ok: false });
    expect(await verify(secret, { ...base, body: '{"a":2}' })).toMatchObject({
      ok: false,
    });
    expect(
      await verify(secret, { ...base, path: "/n8n/overdue-loans" }),
    ).toMatchObject({ ok: false });
    expect(
      await verify(secret, {
        ...base,
        signature: signature.replace("v1", "v2"),
      }),
    ).toEqual({
      ok: false,
      reason: "unsupported signature version",
    });
    expect(await verify(secret, { ...base, now: now + 301_000 })).toEqual({
      ok: false,
      reason: "timestamp outside allowed window",
    });
    expect(await verify(secret, { ...base, signature: null })).toMatchObject({
      ok: false,
    });
  });
});
