/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { expect } from "vitest";
import { ConvexError } from "convex/values";
import schema from "./schema";
import { api } from "./_generated/api";

export const modules = import.meta.glob("./**/*.*s");

export function setup() {
  return convexTest(schema, modules);
}

export type T = ReturnType<typeof setup>;

/** Signs a user in (as Clerk would) and runs the same `store` call the app makes. */
export async function signIn(t: T, name: string, email: string) {
  const as = t.withIdentity({
    name,
    email,
    emailVerified: true,
    tokenIdentifier: `clerk|${email}`,
  });
  const userId = await as.mutation(api.users.store, {});
  return { as, userId };
}

export async function expectError(
  promise: Promise<unknown>,
  code: string,
  message?: RegExp,
) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, "expected the call to fail").toBeInstanceOf(ConvexError);
  const data = (err as ConvexError<{ code: string; message: string }>).data;
  expect(data.code).toBe(code);
  if (message) expect(data.message).toMatch(message);
}
