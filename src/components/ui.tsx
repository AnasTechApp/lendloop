"use client";

import type { ReactNode } from "react";
import { SignInButton } from "@clerk/nextjs";
import type { LoanStatus } from "../../convex/lib/validators";
import { STATUS_LABELS } from "@/lib/labels";
import { useCurrentUser } from "./providers";

const STATUS_STYLES: Record<LoanStatus, string> = {
  requested: "bg-amber-50 text-amber-800 ring-amber-200",
  approved: "bg-brand-50 text-brand-700 ring-brand-100",
  declined: "bg-stone-100 text-stone-600 ring-stone-200",
  cancelled: "bg-stone-100 text-stone-600 ring-stone-200",
  returned: "bg-sky-50 text-sky-800 ring-sky-200",
};

export function StatusBadge({
  status,
  overdue,
}: {
  status: LoanStatus;
  overdue?: boolean;
}) {
  if (overdue) {
    return (
      <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 ring-1 ring-red-200">
        Overdue
      </span>
    );
  }
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${STATUS_STYLES[status]}`}
    >
      {STATUS_LABELS[status]}
    </span>
  );
}

export function PageHeader({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-dashed border-stone-300 p-8 text-center text-sm text-stone-500">
      {children}
    </p>
  );
}

export function ErrorText({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-red-700">
      {error}
    </p>
  );
}

export function Loading() {
  return <p className="text-sm text-stone-500">Loading…</p>;
}

/**
 * Client-side gate for signed-in pages. The proxy already redirects signed-out
 * visitors; this covers the moment between Clerk loading and the Convex user
 * row existing, and the admin check.
 */
export function RequireUser({
  admin = false,
  children,
}: {
  admin?: boolean;
  children: ReactNode;
}) {
  const current = useCurrentUser();
  if (current.status === "loading") return <Loading />;
  if (current.status === "error") {
    return <Empty>We couldn&apos;t load your account: {current.message}</Empty>;
  }
  if (current.status === "signed-out") {
    return (
      <Empty>
        You need to be signed in to see this.{" "}
        <SignInButton mode="modal">
          <button className="font-medium text-brand-700 underline">
            Sign in
          </button>
        </SignInButton>
      </Empty>
    );
  }
  if (admin && current.user.role !== "admin")
    return <Empty>This page is for admins.</Empty>;
  return <>{children}</>;
}
