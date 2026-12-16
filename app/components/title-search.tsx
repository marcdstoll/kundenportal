"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";

// Suche nach Projekttitel (Teilwort, Groß-/Kleinschreibung egal) – steht als ?q= in der Adresse
export function TitleSearch({ current }: { current: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(current);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(timer.current), []);

  function update(next: string) {
    setValue(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const p = new URLSearchParams(window.location.search);
      if (next.trim()) p.set("q", next.trim());
      else p.delete("q");
      const qs = p.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    }, 250);
  }

  return (
    <input
      type="search"
      value={value}
      onChange={(e) => update(e.target.value)}
      onKeyDown={(e) => e.key === "Escape" && value && (e.stopPropagation(), update(""))}
      placeholder="Titel suchen …"
      aria-label="Titel suchen"
      maxLength={100}
      className={`h-[30px] w-48 rounded-md border bg-surface px-3 text-sm outline-none transition-colors placeholder:text-muted focus:border-accent ${
        current ? "border-accent" : "border-line"
      }`}
    />
  );
}
