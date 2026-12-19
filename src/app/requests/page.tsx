"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { useMutationState } from "@/lib/use-mutation-state";
import { LoanCard, type LoanView } from "@/components/loan-card";
import {
  Empty,
  ErrorText,
  Loading,
  PageHeader,
  RequireUser,
} from "@/components/ui";

export default function RequestsPage() {
  return (
    <RequireUser>
      <MyRequests />
    </RequireUser>
  );
}

function MyRequests() {
  const loans = useQuery(api.loans.myRequests);

  return (
    <>
      <PageHeader title="My requests" />
      {loans === undefined ? (
        <Loading />
      ) : loans.length === 0 ? (
        <Empty>You haven&apos;t asked to borrow anything yet.</Empty>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <LoanCard
              key={loan._id}
              loan={loan}
              perspective="borrower"
              actions={<CancelButton loan={loan} />}
            />
          ))}
        </ul>
      )}
    </>
  );
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

function CancelButton({ loan }: { loan: LoanView }) {
  const cancel = useMutationState(useMutation(api.loans.cancel));
  // Mirrors the server rule; the server has the final say either way.
  const cancellable =
    loan.status === "requested" ||
    (loan.status === "approved" && loan.startDate > todayUtc());
  if (!cancellable) return null;

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        className="btn-secondary"
        disabled={cancel.pending}
        onClick={() => cancel.run({ loanId: loan._id })}
      >
        {loan.status === "requested" ? "Withdraw request" : "Cancel booking"}
      </button>
      <ErrorText error={cancel.error} />
    </div>
  );
}
