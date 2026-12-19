"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/labels";
import { useMutationState } from "@/lib/use-mutation-state";
import { LoanCard } from "@/components/loan-card";
import {
  Empty,
  ErrorText,
  Loading,
  PageHeader,
  RequireUser,
} from "@/components/ui";

type Tab = "loans" | "listings" | "users";

export default function AdminPage() {
  return (
    <RequireUser admin>
      <Admin />
    </RequireUser>
  );
}

function Admin() {
  const [tab, setTab] = useState<Tab>("loans");
  return (
    <>
      <PageHeader title="Admin">
        <div
          className="flex gap-1 rounded-lg bg-stone-200/60 p-1 text-sm"
          role="tablist"
        >
          {(["loans", "listings", "users"] as const).map((t) => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={`rounded-md px-3 py-1 capitalize ${
                tab === t ? "bg-white font-medium shadow-xs" : "text-stone-600"
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </PageHeader>
      {tab === "loans" && <AllLoans />}
      {tab === "listings" && <AllListings />}
      {tab === "users" && <Users />}
    </>
  );
}

function AllLoans() {
  const loans = useQuery(api.loans.listForAdmin);
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) return <Empty>No loans yet.</Empty>;
  return (
    <ul className="space-y-3">
      {loans.map((loan) => (
        <LoanCard key={loan._id} loan={loan} perspective="admin" />
      ))}
    </ul>
  );
}

function AllListings() {
  const tools = useQuery(api.tools.listForAdmin);
  if (tools === undefined) return <Loading />;
  if (tools.length === 0) return <Empty>No listings.</Empty>;
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-stone-200 text-xs text-stone-500">
          <tr>
            <th className="px-4 py-2 font-medium">Tool</th>
            <th className="px-4 py-2 font-medium">Category</th>
            <th className="px-4 py-2 font-medium">Owner</th>
            <th className="px-4 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {tools.map((tool) => (
            <ListingRow key={tool._id} tool={tool} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ListingRow({
  tool,
}: {
  tool: FunctionReturnType<typeof api.tools.listForAdmin>[number];
}) {
  const remove = useMutationState(useMutation(api.tools.remove));
  return (
    <tr>
      <td className="px-4 py-2 font-medium">{tool.name}</td>
      <td className="px-4 py-2">{CATEGORY_LABELS[tool.category]}</td>
      <td className="px-4 py-2">
        {tool.ownerName}{" "}
        <span className="text-stone-500">{tool.ownerEmail}</span>
      </td>
      <td className="px-4 py-2 text-right">
        <button
          className="btn-danger"
          disabled={remove.pending}
          onClick={() => {
            if (
              confirm(
                `Remove "${tool.name}"? Open requests for it will be declined.`,
              )
            ) {
              void remove.run({ toolId: tool._id });
            }
          }}
        >
          Remove
        </button>
        <ErrorText error={remove.error} />
      </td>
    </tr>
  );
}

function Users() {
  const users = useQuery(api.users.listForAdmin);
  if (users === undefined) return <Loading />;
  return (
    <div className="card overflow-x-auto p-0">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-stone-200 text-xs text-stone-500">
          <tr>
            <th className="px-4 py-2 font-medium">Name</th>
            <th className="px-4 py-2 font-medium">Email</th>
            <th className="px-4 py-2 font-medium">Role</th>
            <th className="px-4 py-2 font-medium">Trusted lender</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-stone-100">
          {users.map((user) => (
            <UserRow key={user._id} user={user} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UserRow({
  user,
}: {
  user: FunctionReturnType<typeof api.users.listForAdmin>[number];
}) {
  const setTrusted = useMutationState(useMutation(api.users.setTrustedLender));
  return (
    <tr>
      <td className="px-4 py-2">{user.name}</td>
      <td className="px-4 py-2 text-stone-600">{user.email}</td>
      <td className="px-4 py-2 capitalize">{user.role}</td>
      <td className="px-4 py-2">
        <label className="inline-flex items-center gap-2">
          <input
            type="checkbox"
            checked={user.trustedLender}
            disabled={setTrusted.pending}
            onChange={(e) =>
              setTrusted.run({ userId: user._id, trusted: e.target.checked })
            }
          />
          <span className="text-stone-600">
            {user.trustedLender ? "Trusted" : "—"}
          </span>
        </label>
        <ErrorText error={setTrusted.error} />
      </td>
    </tr>
  );
}
