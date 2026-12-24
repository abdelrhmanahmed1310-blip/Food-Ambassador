"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sparkles } from "lucide-react";

/** Open the assistant about the page you are on (ADR-306). */
export function AskHereLink({ base, label }: { base: string; label: string }) {
  const pathname = usePathname() ?? base;
  const from = pathname.startsWith(base) ? pathname.slice(base.length).replace(/^\//, "") : "";
  // On the assistant itself, nothing to point back to.
  if (from === "assistant" || from.startsWith("assistant/")) return null;
  return (
    <Link
      href={`${base}/assistant?from=${encodeURIComponent(from)}`}
      className="hover:bg-surface-muted rounded-md p-2"
      aria-label={label}
      title={label}
      data-testid="ask-here"
    >
      <Sparkles aria-hidden="true" className="size-5" />
    </Link>
  );
}
