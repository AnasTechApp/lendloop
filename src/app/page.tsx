"use client";

import Link from "next/link";
import { useQuery } from "convex/react";
import { SignInButton } from "@clerk/nextjs";
import { api } from "../../convex/_generated/api";
import { CATEGORY_LABELS } from "@/lib/labels";
import { useCurrentUser } from "@/components/providers";
import { Empty, Loading } from "@/components/ui";

export default function HomePage() {
  const tools = useQuery(api.tools.listPublic);
  const current = useCurrentUser();

  return (
    <div className="space-y-10">
      <section className="rounded-xl bg-brand-50 px-6 py-10 sm:px-10">
        <h1 className="text-3xl font-semibold tracking-tight text-stone-900 sm:text-4xl">
          Borrow what you need. Lend what you don&apos;t.
        </h1>
        <p className="mt-3 max-w-xl text-stone-600">
          LendLoop is a lending board for your street. List the tools sitting in
          your shed, ask a neighbour for the ones you need for a weekend.
        </p>
        <div className="mt-6">
          {current.status === "signed-in" ? (
            <Link href="/tools" className="btn-primary">
              Browse tools
            </Link>
          ) : (
            <SignInButton mode="modal">
              <button
                className="btn-primary"
                disabled={current.status === "loading"}
              >
                Sign in to lend or borrow
              </button>
            </SignInButton>
          )}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Available on LendLoop</h2>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>Nothing listed yet. Be the first.</Empty>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((tool, i) => (
              // The public list carries no ids on purpose, so index keys it is.
              <li
                key={i}
                className="card flex items-center justify-between py-3"
              >
                <span className="font-medium">{tool.name}</span>
                <span className="text-xs text-stone-500">
                  {CATEGORY_LABELS[tool.category]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
