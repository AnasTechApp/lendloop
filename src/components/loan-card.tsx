"use client";

import type { ReactNode } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { formatRange, STATUS_LABELS, timeAgo } from "@/lib/labels";
import type { LoanStatus } from "../../convex/lib/validators";
import { StatusBadge } from "./ui";

export type LoanView = FunctionReturnType<typeof api.loans.myRequests>[number];

export function LoanCard({
  loan,
  perspective,
  actions,
}: {
  loan: LoanView;
  perspective: "borrower" | "lender" | "admin";
  actions?: ReactNode;
}) {
  const counterpart =
    perspective === "borrower"
      ? `from ${loan.lender.name}${loan.lender.trusted ? " (trusted lender)" : ""}`
      : perspective === "lender"
        ? `for ${loan.borrower.name}`
        : `${loan.borrower.name} ← ${loan.lender.name}`;

  return (
    <li className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="font-medium">{loan.tool.name}</h3>
            <StatusBadge status={loan.status} overdue={loan.overdue} />
          </div>
          <p className="mt-0.5 text-sm text-stone-600">
            {formatRange(loan.startDate, loan.endDate)} · {counterpart}
            {loan.overdue && (
              <span className="text-red-700">
                {" "}
                · {loan.daysOverdue} {loan.daysOverdue === 1 ? "day" : "days"}{" "}
                late
              </span>
            )}
          </p>
          {loan.message && (
            <p className="mt-2 border-l-2 border-stone-200 pl-2 text-sm text-stone-700">
              “{loan.message}”
            </p>
          )}
        </div>
        {actions && <div className="flex gap-2">{actions}</div>}
      </div>
      <Activity items={loan.activity} />
    </li>
  );
}

function describe(item: LoanView["activity"][number]): string {
  if (item.kind === "overdue_reminder") {
    return item.status === "delivered"
      ? "Overdue reminder sent"
      : "Overdue reminder failed";
  }
  const what = `${STATUS_LABELS[item.detail as LoanStatus] ?? item.detail} notification`;
  switch (item.status) {
    case "delivered":
      return `${what} sent`;
    case "pending":
      return `${what} queued`;
    case "failed":
      return `${what} failed after retries`;
    case "skipped":
      return `${what} skipped (automation not configured)`;
  }
}

function Activity({ items }: { items: LoanView["activity"] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-3 space-y-0.5 border-t border-stone-100 pt-2 text-xs text-stone-500">
      {items.slice(0, 4).map((item) => (
        <li
          key={`${item.kind}:${item.detail}`}
          className={item.status === "failed" ? "text-red-700" : undefined}
        >
          {describe(item)} · {timeAgo(item.at)}
        </li>
      ))}
    </ul>
  );
}
