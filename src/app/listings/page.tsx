"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import type {
  ToolCategory,
  ToolCondition,
} from "../../../convex/lib/validators";
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  TOOL_CATEGORIES,
  TOOL_CONDITIONS,
} from "@/lib/labels";
import { useMutationState } from "@/lib/use-mutation-state";
import {
  Empty,
  ErrorText,
  Loading,
  PageHeader,
  RequireUser,
} from "@/components/ui";

type Listing = FunctionReturnType<typeof api.tools.mine>[number];
type ToolFields = {
  name: string;
  category: ToolCategory;
  condition: ToolCondition;
  description: string;
};

const EMPTY: ToolFields = {
  name: "",
  category: "power_tools",
  condition: "good",
  description: "",
};

export default function ListingsPage() {
  return (
    <RequireUser>
      <MyListings />
    </RequireUser>
  );
}

function MyListings() {
  const listings = useQuery(api.tools.mine);
  const [adding, setAdding] = useState(false);

  return (
    <>
      <PageHeader title="My listings">
        {!adding && (
          <button className="btn-primary" onClick={() => setAdding(true)}>
            List a tool
          </button>
        )}
      </PageHeader>

      {adding && (
        <div className="card mb-6">
          <h2 className="mb-3 font-medium">New listing</h2>
          <CreateForm onDone={() => setAdding(false)} />
        </div>
      )}

      {listings === undefined ? (
        <Loading />
      ) : listings.length === 0 ? (
        !adding && <Empty>You haven&apos;t listed anything yet.</Empty>
      ) : (
        <ul className="space-y-3">
          {listings.map((tool) => (
            <ListingRow key={tool._id} tool={tool} />
          ))}
        </ul>
      )}
    </>
  );
}

function CreateForm({ onDone }: { onDone: () => void }) {
  const create = useMutationState(useMutation(api.tools.create));
  return (
    <ToolForm
      initial={EMPTY}
      submitLabel="List tool"
      pending={create.pending}
      error={create.error}
      onCancel={onDone}
      onSubmit={async (fields) => {
        if ((await create.run(fields)).ok) onDone();
      }}
    />
  );
}

function ListingRow({ tool }: { tool: Listing }) {
  const [editing, setEditing] = useState(false);
  const update = useMutationState(useMutation(api.tools.update));

  if (editing) {
    return (
      <li className="card">
        <ToolForm
          initial={tool}
          submitLabel="Save changes"
          pending={update.pending}
          error={update.error}
          onCancel={() => setEditing(false)}
          onSubmit={async (fields) => {
            if ((await update.run({ toolId: tool._id, ...fields })).ok)
              setEditing(false);
          }}
        />
      </li>
    );
  }

  return (
    <li className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{tool.name}</h3>
          <p className="text-xs text-stone-500">
            {CATEGORY_LABELS[tool.category]} ·{" "}
            {CONDITION_LABELS[tool.condition]} ·{" "}
            {tool.available ? "At home" : "Out on loan"}
            {tool.pendingRequests > 0 && (
              <span className="text-amber-700">
                {" "}
                · {tool.pendingRequests} pending{" "}
                {tool.pendingRequests === 1 ? "request" : "requests"}
              </span>
            )}
          </p>
          {tool.description && (
            <p className="mt-1 text-sm text-stone-700">{tool.description}</p>
          )}
        </div>
        <div className="flex gap-2">
          <button className="btn-secondary" onClick={() => setEditing(true)}>
            Edit
          </button>
          <DeleteButton toolId={tool._id} />
        </div>
      </div>
    </li>
  );
}

function DeleteButton({ toolId }: { toolId: Id<"tools"> }) {
  const remove = useMutationState(useMutation(api.tools.remove));
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-2">
        {confirming ? (
          <>
            <button
              className="btn-danger"
              disabled={remove.pending}
              onClick={async () => {
                if (!(await remove.run({ toolId })).ok) setConfirming(false);
              }}
            >
              Confirm delete
            </button>
            <button
              className="btn-secondary"
              onClick={() => setConfirming(false)}
            >
              Keep
            </button>
          </>
        ) : (
          <button className="btn-danger" onClick={() => setConfirming(true)}>
            Delete
          </button>
        )}
      </div>
      <ErrorText error={remove.error} />
    </div>
  );
}

function ToolForm({
  initial,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: ToolFields;
  submitLabel: string;
  pending: boolean;
  error: string | null;
  onSubmit: (fields: ToolFields) => void;
  onCancel: () => void;
}) {
  const [fields, setFields] = useState<ToolFields>({
    name: initial.name,
    category: initial.category,
    condition: initial.condition,
    description: initial.description,
  });
  const set = <K extends keyof ToolFields>(key: K, value: ToolFields[K]) =>
    setFields((f) => ({ ...f, [key]: value }));

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(fields);
      }}
    >
      <label className="block">
        <span className="label">Name</span>
        <input
          className="input"
          required
          maxLength={80}
          placeholder="e.g. Cordless drill"
          value={fields.name}
          onChange={(e) => set("name", e.target.value)}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          <span className="label">Category</span>
          <select
            className="input"
            value={fields.category}
            onChange={(e) => set("category", e.target.value as ToolCategory)}
          >
            {TOOL_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Condition</span>
          <select
            className="input"
            value={fields.condition}
            onChange={(e) => set("condition", e.target.value as ToolCondition)}
          >
            {TOOL_CONDITIONS.map((c) => (
              <option key={c} value={c}>
                {CONDITION_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="block">
        <span className="label">Short description</span>
        <textarea
          className="input"
          rows={2}
          maxLength={500}
          placeholder="Anything a borrower should know"
          value={fields.description}
          onChange={(e) => set("description", e.target.value)}
        />
      </label>
      <ErrorText error={error} />
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
