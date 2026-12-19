/**
 * HMAC-SHA256 request signing shared by both directions of the n8n integration.
 *
 *   signature = hex(HMAC_SHA256(secret, `${timestamp}.${METHOD}.${path}.${body}`))
 *
 * Sent as `X-LendLoop-Timestamp` (unix seconds) and
 * `X-LendLoop-Signature: v1=<hex>`. Method and path are part of the signed
 * string so a captured signature can't be replayed against another endpoint,
 * and the timestamp bounds how long it can be replayed against the same one.
 *
 * Uses Web Crypto so it runs in both the Convex runtime and Node. The n8n Code
 * nodes implement the same scheme with node:crypto; tests check both agree.
 */

export const SIGNATURE_HEADER = "X-LendLoop-Signature";
export const TIMESTAMP_HEADER = "X-LendLoop-Timestamp";
export const SIGNATURE_VERSION = "v1";
export const MAX_CLOCK_SKEW_SECONDS = 300;

const encoder = new TextEncoder();

export function canonicalString(
  timestamp: string,
  method: string,
  path: string,
  body: string,
): string {
  return `${timestamp}.${method.toUpperCase()}.${path}.${body}`;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function sign(
  secret: string,
  req: { method: string; path: string; body: string; timestamp?: number },
): Promise<{ timestamp: string; signature: string }> {
  const timestamp = String(req.timestamp ?? Math.floor(Date.now() / 1000));
  const hex = await hmacHex(secret, canonicalString(timestamp, req.method, req.path, req.body));
  return { timestamp, signature: `${SIGNATURE_VERSION}=${hex}` };
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verify(
  secret: string,
  req: {
    method: string;
    path: string;
    body: string;
    timestamp: string | null;
    signature: string | null;
    now?: number;
  },
): Promise<VerifyResult> {
  if (!req.timestamp || !req.signature) return { ok: false, reason: "missing signature headers" };
  if (!/^\d+$/.test(req.timestamp)) return { ok: false, reason: "malformed timestamp" };

  const nowSeconds = Math.floor((req.now ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(req.timestamp)) > MAX_CLOCK_SKEW_SECONDS) {
    return { ok: false, reason: "timestamp outside allowed window" };
  }

  const [version, provided] = req.signature.split("=", 2);
  if (version !== SIGNATURE_VERSION || !provided) {
    return { ok: false, reason: "unsupported signature version" };
  }

  const expected = await hmacHex(
    secret,
    canonicalString(req.timestamp, req.method, req.path, req.body),
  );
  return timingSafeEqual(expected, provided.toLowerCase())
    ? { ok: true }
    : { ok: false, reason: "signature mismatch" };
}
