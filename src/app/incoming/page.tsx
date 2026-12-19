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
import { todayUtc } from "@/lib/labels";

export default function IncomingPage() {
  return (
    <RequireUser>
      <Incoming />
    </RequireUser>
  );
}

function Incoming() {
  const loans = useQuery(api.loans.incoming);

  if (loans === undefined) return <Loading />;

  // Things that need the lender's attention first.
  const waiting = loans.filter((l) => l.status === "requested");
  const out = loans.filter((l) => l.status === "approved");
  const past = loans.filter(
    (l) => l.status !== "requested" && l.status !== "approved",
  );

  return (
    <>
      <PageHeader title="Incoming requests" />
      {loans.length === 0 ? (
        <Empty>No one has asked to borrow your tools yet.</Empty>
      ) : (
        <div className="space-y-8">
          <Section
            title="Waiting for you"
            loans={waiting}
            empty="Nothing to decide right now."
          />
          <Section
            title="Lent out"
            loans={out}
            empty="Nothing is out on loan."
          />
          {past.length > 0 && <Section title="History" loans={past} />}
        </div>
      )}
    </>
  );
}

function Section({
  title,
  loans,
  empty,
}: {
  title: string;
  loans: LoanView[];
  empty?: string;
}) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-stone-500">
        {title}
      </h2>
      {loans.length === 0 ? (
        <p className="text-sm text-stone-500">{empty}</p>
      ) : (
        <ul className="space-y-3">
          {loans.map((loan) => (
            <LoanCard
              key={loan._id}
              loan={loan}
              perspective="lender"
              actions={<Actions loan={loan} />}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function Actions({ loan }: { loan: LoanView }) {
  const approve = useMutationState(useMutation(api.loans.approve));
  const decline = useMutationState(useMutation(api.loans.decline));
  const returned = useMutationState(useMutation(api.loans.markReturned));
  const pending = approve.pending || decline.pending || returned.pending;
  const error = approve.error ?? decline.error ?? returned.error;
  const args = { loanId: loan._id };

  let buttons = null;
  if (loan.status === "requested") {
    buttons = (
      <>
        <button
          className="btn-primary"
          disabled={pending}
          onClick={() => approve.run(args)}
        >
          Approve
        </button>
        <button
          className="btn-secondary"
          disabled={pending}
          onClick={() => decline.run(args)}
        >
          Decline
        </button>
      </>
    );
  } else if (loan.status === "approved" && loan.startDate > todayUtc()) {
    // Not handed over yet: the owner can still call it off.
    buttons = (
      <button
        className="btn-secondary"
        disabled={pending}
        onClick={() => decline.run(args)}
      >
        Cancel booking
      </button>
    );
  } else if (loan.status === "approved") {
    buttons = (
      <button
        className="btn-secondary"
        disabled={pending}
        onClick={() => returned.run(args)}
      >
        Mark returned
      </button>
    );
  }
  if (!buttons) return null;

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">{buttons}</div>
      <ErrorText error={error} />
    </div>
  );
}
