"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { SignInButton, UserButton } from "@clerk/nextjs";
import { useCurrentUser } from "./providers";

const NAV = [
  { href: "/tools", label: "Browse" },
  { href: "/listings", label: "My listings" },
  { href: "/requests", label: "My requests" },
  { href: "/incoming", label: "Incoming" },
];

export function Header() {
  const current = useCurrentUser();
  const pathname = usePathname();
  const links =
    current.status === "signed-in" && current.user.role === "admin"
      ? [...NAV, { href: "/admin", label: "Admin" }]
      : NAV;

  return (
    <header className="border-b border-stone-200 bg-white">
      <div className="mx-auto flex h-14 max-w-5xl items-center gap-6 px-4">
        <Link href="/" className="font-semibold text-brand-700">
          LendLoop
        </Link>

        {current.status === "signed-in" && (
          <nav className="flex gap-1 overflow-x-auto text-sm">
            {links.map((link) => {
              const active = pathname.startsWith(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 ${
                    active
                      ? "bg-brand-50 font-medium text-brand-700"
                      : "text-stone-600 hover:text-stone-900"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
          </nav>
        )}

        <div className="ml-auto">
          {current.status === "signed-out" && (
            <SignInButton mode="modal">
              <button className="btn-primary">Sign in</button>
            </SignInButton>
          )}
          {current.status === "signed-in" && <UserButton />}
        </div>
      </div>
    </header>
  );
}
