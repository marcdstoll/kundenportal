"use client";

import { useOptimistic, useState, useTransition } from "react";
import { saveViewFilter } from "@/app/filter-actions";
import type { FilterView } from "@/lib/view-filters";
import { keepInViewport } from "@/lib/popover";

export type FilterOption = { id: string; label: string; color?: string; square?: boolean };

// Dropdown mit Mehrfachauswahl (Format, Status, Person …) – leer = alle.
// Die Auswahl wird pro Nutzer und Ansicht unter dem Schlüssel `field` gespeichert.
export function MultiFilter({
  view,
  field,
  options,
  selected,
  allLabel,
  plural,
}: {
  view: FilterView;
  field: string;
  options: FilterOption[];
  selected: string[];
  allLabel: string;
  plural: string;
}) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [picked, setPicked] = useOptimistic(selected);
  const all = picked.length === 0 || picked.length === options.length;

  function apply(next: string[]) {
    const none = next.length === 0 || next.length === options.length;
    startTransition(async () => {
      setPicked(none ? [] : next);
      await saveViewFilter(view, { [field]: none ? "" : next.join(",") });
    });
  }
  const toggle = (id: string) =>
    apply(all ? [id] : picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);

  const label = all
    ? allLabel
    : picked.length === 1
      ? (options.find((o) => o.id === picked[0])?.label ?? `1 ${plural}`)
      : `${picked.length} ${plural}`;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`inline-flex items-center gap-2 rounded-md border px-3 py-1 text-sm transition-colors hover:bg-raised ${
          all ? "border-line text-muted" : "border-accent text-text"
        } ${pending ? "opacity-60" : ""}`}
      >
        {label}
        <span aria-hidden className="text-xs">
          ▾
        </span>
      </button>

      {open && (
        <>
          <span className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div
            role="listbox"
            aria-multiselectable
            aria-label={allLabel}
            ref={keepInViewport}
            onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
            className="absolute left-0 top-full z-20 mt-1 max-h-80 w-60 overflow-y-auto rounded-lg border border-line bg-surface p-1.5 shadow-xl"
          >
            <button
              type="button"
              onClick={() => apply([])}
              className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-raised"
            >
              {allLabel}
              {all && <span className="text-xs text-muted">✓</span>}
            </button>
            <div className="my-1 border-t border-line" />
            {options.map((o) => (
              <label
                key={o.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-raised"
              >
                <input
                  type="checkbox"
                  className="size-4 accent-[var(--accent)]"
                  checked={!all && picked.includes(o.id)}
                  onChange={() => toggle(o.id)}
                />
                {o.color && (
                  <span
                    className={`size-2 shrink-0 ${o.square ? "rounded-[3px]" : "rounded-full"}`}
                    style={{ background: o.color }}
                  />
                )}
                <span className="truncate">{o.label}</span>
              </label>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
