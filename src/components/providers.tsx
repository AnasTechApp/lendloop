"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useAuth } from "@clerk/nextjs";
import {
  ConvexReactClient,
  useConvexAuth,
  useMutation,
  useQuery,
} from "convex/react";
import { ConvexProviderWithClerk } from "convex/react-clerk";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import { errorMessage } from "@/lib/use-mutation-state";

const convexUrl = process.env.NEXT_PUBLIC_CONVEX_URL;
if (!convexUrl) {
  throw new Error(
    "NEXT_PUBLIC_CONVEX_URL is not set. Run `npx convex dev` once to create it.",
  );
}
const convex = new ConvexReactClient(convexUrl);

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ConvexProviderWithClerk client={convex} useAuth={useAuth}>
      <CurrentUserProvider>{children}</CurrentUserProvider>
    </ConvexProviderWithClerk>
  );
}

type Me = NonNullable<FunctionReturnType<typeof api.users.me>>;
type CurrentUser =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "error"; message: string }
  | { status: "signed-in"; user: Me };

const CurrentUserContext = createContext<CurrentUser>({ status: "loading" });

/**
 * Makes sure there's a `users` row for the Clerk user before any page that
 * needs one renders, and exposes it (with role) to the rest of the app.
 */
function CurrentUserProvider({ children }: { children: ReactNode }) {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const store = useMutation(api.users.store);
  // `me` is reactive: it returns null until `store` has created the row, then updates.
  const me = useQuery(api.users.me, isAuthenticated ? {} : "skip");
  const [syncError, setSyncError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAuthenticated) return;
    store({}).then(
      () => setSyncError(null),
      (err) => {
        console.error("Failed to sync user", err);
        setSyncError(errorMessage(err));
      },
    );
  }, [isAuthenticated, store]);

  let value: CurrentUser;
  if (isAuthenticated && !me && syncError) value = { status: "error", message: syncError };
  else if (isLoading || (isAuthenticated && !me)) value = { status: "loading" };
  else if (!isAuthenticated) value = { status: "signed-out" };
  else value = { status: "signed-in", user: me! };

  return (
    <CurrentUserContext.Provider value={value}>
      {children}
    </CurrentUserContext.Provider>
  );
}

export const useCurrentUser = () => useContext(CurrentUserContext);
