"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { ToolCategory } from "../../../convex/lib/validators";
import {
  CATEGORY_LABELS,
  CONDITION_LABELS,
  TOOL_CATEGORIES,
  formatDay,
  todayUtc,
} from "@/lib/labels";
import { useMutationState } from "@/lib/use-mutation-state";
import {
  Empty,
  ErrorText,
  Loading,
  PageHeader,
  RequireUser,
} from "@/components/ui";

type Tool = FunctionReturnType<typeof api.tools.list>[number];

export default function ToolsPage() {
  return (
    <RequireUser>
      <Browse />
    </RequireUser>
  );
}

function Browse() {
  const [category, setCategory] = useState<ToolCategory | undefined>();
  const tools = useQuery(api.tools.list, { category });

  return (
    <>
      <PageHeader title="Browse tools" />
      <div
        className="mb-5 flex flex-wrap gap-1.5"
        role="group"
        aria-label="Filter by category"
      >
        <FilterChip active={!category} onClick={() => setCategory(undefined)}>
          All
        </FilterChip>
        {TOOL_CATEGORIES.map((c) => (
          <FilterChip
            key={c}
            active={category === c}
            onClick={() => setCategory(c)}
          >
            {CATEGORY_LABELS[c]}
          </FilterChip>
        ))}
      </div>

      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>
          {category ? "No tools in this category yet." : "Nothing has been listed yet."}
        </Empty>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {tools.map((tool) => (
            <ToolCard key={tool._id} tool={tool} />
          ))}
        </ul>
      )}
    </>
  );
}

function FilterChip(props: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`rounded-full border px-3 py-1 text-sm ${
        props.active
          ? "border-brand-600 bg-brand-600 text-white"
          : "border-stone-300 bg-white text-stone-700 hover:bg-stone-100"
      }`}
    >
      {props.children}
    </button>
  );
}

function ToolCard({ tool }: { tool: Tool }) {
  const [requesting, setRequesting] = useState(false);

  return (
    <li className="card flex flex-col gap-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-medium">{tool.name}</h3>
          <p className="text-xs text-stone-500">
            {CATEGORY_LABELS[tool.category]} ·{" "}
            {CONDITION_LABELS[tool.condition]}
          </p>
        </div>
        {tool.available ? (
          <span className="text-xs font-medium text-brand-700">Available</span>
        ) : (
          <span className="text-xs text-stone-500">
            {tool.overdue || !tool.availableFrom
              ? "Out on loan"
              : `Out until ${formatDay(tool.availableFrom)}`}
          </span>
        )}
      </div>
      {tool.description && (
        <p className="text-sm text-stone-700">{tool.description}</p>
      )}
      <div className="mt-auto flex items-center justify-between pt-2 text-sm">
        <span className="text-stone-600">
          {tool.isMine ? "Your listing" : `Lent by ${tool.ownerName}`}
          {tool.ownerTrusted && !tool.isMine && (
            <span className="ml-1.5 rounded bg-brand-50 px-1.5 py-0.5 text-xs text-brand-700">
              Trusted lender
            </span>
          )}
        </span>
        {!tool.isMine && !requesting && (
          <button className="btn-secondary" onClick={() => setRequesting(true)}>
            Request
          </button>
        )}
      </div>
      {requesting && (
        <RequestForm toolId={tool._id} onDone={() => setRequesting(false)} />
      )}
    </li>
  );
}

function RequestForm({
  toolId,
  onDone,
}: {
  toolId: Tool["_id"];
  onDone: () => void;
}) {
  const request = useMutationState(useMutation(api.loans.request));
  const [startDate, setStart] = useState(todayUtc());
  const [endDate, setEnd] = useState(todayUtc());
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState(false);

  if (sent) {
    return (
      <p className="rounded-md bg-brand-50 p-3 text-sm text-brand-700">
        Request sent. You&apos;ll see it under My requests.
      </p>
    );
  }

  return (
    <form
      className="space-y-3 border-t border-stone-100 pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const result = await request.run({
          toolId,
          startDate,
          endDate,
          message: message || undefined,
        });
        if (result.ok) setSent(true);
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="label">From</span>
          <input
            type="date"
            className="input"
            required
            min={todayUtc()}
            value={startDate}
            onChange={(e) => {
              setStart(e.target.value);
              if (e.target.value > endDate) setEnd(e.target.value);
            }}
          />
        </label>
        <label>
          <span className="label">Until</span>
          <input
            type="date"
            className="input"
            required
            min={startDate}
            value={endDate}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      <label className="block">
        <span className="label">Note for the owner (optional)</span>
        <input
          className="input"
          maxLength={300}
          placeholder="What's it for? When could you pick it up?"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
      </label>
      <ErrorText error={request.error} />
      <div className="flex gap-2">
        <button className="btn-primary" disabled={request.pending}>
          {request.pending ? "Sending…" : "Send request"}
        </button>
        <button type="button" className="btn-secondary" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
