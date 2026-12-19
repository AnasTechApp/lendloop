"use client";

import { useCallback, useState } from "react";
import { ConvexError } from "convex/values";

/** Friendly text for any error thrown by a Convex function call. */
export function errorMessage(err: unknown): string {
  if (err instanceof ConvexError) {
    const data = err.data as { message?: string } | string;
    return typeof data === "string"
      ? data
      : (data.message ?? "Something went wrong.");
  }
  return "Something went wrong. Please try again.";
}

/**
 * Wraps a mutation call with pending/error state so every button and form
 * handles failures the same way.
 */
export function useMutationState<Args extends unknown[], R>(
  fn: (...args: Args) => Promise<R>,
) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (...args: Args): Promise<{ ok: true; value: R } | { ok: false }> => {
      setPending(true);
      setError(null);
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        if (!(err instanceof ConvexError)) console.error(err);
        setError(errorMessage(err));
        return { ok: false };
      } finally {
        setPending(false);
      }
    },
    [fn],
  );

  return { run, pending, error, clearError: () => setError(null) };
}
