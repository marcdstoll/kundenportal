"use client";

// Mehrfachauswahl in den Tabellen „Nach Cutter“ / „Nach Clients“ (nur Admins):
// Klick auf eine Zeile = auswählen, Strg/⌘-Klick = hinzufügen/entfernen, Shift-Klick = Bereich.
// Ein Abrechnungs-Haken in einer ausgewählten Zeile gilt dann für alle ausgewählten Zeilen (siehe BilledToggle).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { addCutterMany, removeCutterMany } from "@/app/actions";
import { personColor } from "@/lib/colors";

type Person = { id: string; name: string };

type Which = "cutter" | "kunde";

type Selection = {
  selected: Set<string>;
  // Wert, der nach einer Sammeländerung bis zum Neuladen angezeigt wird ("jobId:which" → Wert)
  overrides: Map<string, boolean>;
  setOverrides: (ids: string[], which: Which, value: boolean | null) => void;
  click: (jobId: string, mode: "single" | "toggle" | "range") => void;
  // Ausgewählte IDs in der Reihenfolge der Tabelle
  ordered: () => string[];
};

const Ctx = createContext<Selection | null>(null);
export const useJobSelection = () => useContext(Ctx);

export function JobSelection({
  children,
  staff,
  cutterMap,
}: {
  children: React.ReactNode;
  staff: Person[];
  cutterMap: Record<string, Person[]>;
}) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [overrides, setOverrideMap] = useState<Map<string, boolean>>(new Map());
  const anchor = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const rowIds = useCallback(
    () => [...(box.current?.querySelectorAll<HTMLElement>("tr[data-job-id]") ?? [])].map((r) => r.dataset.jobId!),
    [],
  );

  const click = useCallback(
    (jobId: string, mode: "single" | "toggle" | "range") => {
      setSelected((prev) => {
        if (mode === "range" && anchor.current && anchor.current !== jobId) {
          const ids = rowIds();
          const a = ids.indexOf(anchor.current);
          const b = ids.indexOf(jobId);
          if (a >= 0 && b >= 0) {
            const next = new Set(prev);
            for (const id of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(id);
            return next;
          }
        }
        anchor.current = jobId;
        if (mode === "toggle") {
          const next = new Set(prev);
          if (next.has(jobId)) next.delete(jobId);
          else next.add(jobId);
          return next;
        }
        if (mode === "range") return new Set([...prev, jobId]);
        return prev.size === 1 && prev.has(jobId) ? new Set() : new Set([jobId]);
      });
    },
    [rowIds],
  );

  const setOverrides = useCallback((ids: string[], which: Which, value: boolean | null) => {
    setOverrideMap((prev) => {
      const next = new Map(prev);
      for (const id of ids) {
        if (value === null) next.delete(`${id}:${which}`);
        else next.set(`${id}:${which}`, value);
      }
      return next;
    });
  }, []);

  // Esc oder Klick außerhalb der Tabelle hebt die Auswahl auf
  useEffect(() => {
    if (selected.size === 0) return;
    const clear = () => {
      setSelected(new Set());
      anchor.current = null;
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && clear();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) clear();
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [selected.size]);

  // Nur Projekte, die gerade in der Tabelle stehen (nach Filterwechsel)
  const visible = [...selected].filter((id) => id in cutterMap);

  const clear = useCallback(() => {
    setSelected(new Set());
    anchor.current = null;
  }, []);

  const value = useMemo<Selection>(
    () => ({
      selected,
      overrides,
      setOverrides,
      click,
      ordered: () => rowIds().filter((id) => selected.has(id)),
    }),
    [selected, overrides, setOverrides, click, rowIds],
  );

  return (
    <Ctx.Provider value={value}>
      <div ref={box}>
        {children}
        {visible.length > 0 && (
          <SelectionBar
            ids={visible}
            staff={staff}
            cutterMap={cutterMap}
            onClear={clear}
          />
        )}
      </div>
    </Ctx.Provider>
  );
}

export function SelectableRow({ jobId, href, children }: { jobId: string; href: string; children: React.ReactNode }) {
  const sel = useJobSelection();
  const on = !!sel?.selected.has(jobId);
  return (
    <tr
      data-job-id={jobId}
      data-href={href}
      aria-selected={sel ? on : undefined}
      className={`transition-colors ${on ? "" : "hover:bg-surface/60"}`}
      style={on ? { background: "color-mix(in oklab, var(--accent) 14%, transparent)" } : undefined}
      // Shift-Klick soll keinen Text markieren
      onMouseDown={sel ? (e) => e.shiftKey && e.preventDefault() : undefined}
      onClick={
        sel
          ? (e) => {
              const t = e.target as HTMLElement;
              if (t.closest("input, button, label, select, textarea")) return;
              const onLink = !!t.closest("a");
              if (e.shiftKey) {
                e.preventDefault();
                sel.click(jobId, "range");
              } else if (e.metaKey || e.ctrlKey) {
                if (onLink) return; // Strg/⌘-Klick auf den Namen öffnet weiterhin einen neuen Tab
                sel.click(jobId, "toggle");
              } else if (!onLink) {
                sel.click(jobId, "single");
              }
            }
          : undefined
      }
    >
      {children}
    </tr>
  );
}

export function SelectionCount() {
  const sel = useJobSelection();
  if (!sel || sel.selected.size === 0) return null;
  return <> · {sel.selected.size} ausgewählt</>;
}

// Leiste unten am Bildschirm, solange Projekte ausgewählt sind: Cutter bei allen hinzufügen/entfernen
function SelectionBar({
  ids,
  staff,
  cutterMap,
  onClear,
}: {
  ids: string[];
  staff: Person[];
  cutterMap: Record<string, Person[]>;
  onClear: () => void;
}) {
  const router = useRouter();
  const [menu, setMenu] = useState<"add" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onAll = (id: string) => ids.every((j) => cutterMap[j]?.some((c) => c.id === id));
  const present = new Map<string, Person>();
  for (const j of ids) for (const c of cutterMap[j] ?? []) present.set(c.id, c);
  const addable = staff.filter((p) => !onAll(p.id));
  const removable = [...present.values()].sort((a, b) => a.name.localeCompare(b.name, "de"));

  async function apply(kind: "add" | "remove", cutterId: string) {
    setMenu(null);
    setBusy(true);
    setError(null);
    const res = kind === "add" ? await addCutterMany(ids, cutterId) : await removeCutterMany(ids, cutterId);
    setBusy(false);
    if (!res.ok) setError(res.error);
    else if (res.data.skipped > 0) setError(`${res.data.skipped} übersprungen (Stornierung angefragt)`);
    router.refresh();
  }

  const options = menu === "add" ? addable : menu === "remove" ? removable : [];
  const button =
    "inline-flex items-center gap-1.5 rounded-md border border-line px-3 py-1 text-sm transition-colors hover:bg-raised disabled:opacity-50";

  return (
    <div
      role="toolbar"
      aria-label="Ausgewählte Projekte"
      className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 shadow-xl"
      onKeyDown={(e) => {
        if (e.key === "Escape" && menu) {
          e.stopPropagation();
          setMenu(null);
        }
      }}
    >
      <span className="px-1 text-sm">{ids.length} ausgewählt</span>
      <div className="relative">
        <button
          type="button"
          className={button}
          disabled={busy || addable.length === 0}
          aria-expanded={menu === "add"}
          onClick={() => setMenu(menu === "add" ? null : "add")}
        >
          Cutter hinzufügen <span aria-hidden className="text-xs">▾</span>
        </button>
      </div>
      <div className="relative">
        <button
          type="button"
          className={button}
          disabled={busy || removable.length === 0}
          aria-expanded={menu === "remove"}
          onClick={() => setMenu(menu === "remove" ? null : "remove")}
        >
          Cutter entfernen <span aria-hidden className="text-xs">▾</span>
        </button>
      </div>
      {error && <span className="max-w-56 text-xs text-danger">{error}</span>}
      <button
        type="button"
        onClick={onClear}
        aria-label="Auswahl aufheben"
        className="rounded-md px-2 py-1 text-muted transition-colors hover:bg-raised hover:text-text"
      >
        ✕
      </button>

      {menu && (
        <div
          role="menu"
          aria-label={menu === "add" ? "Cutter hinzufügen" : "Cutter entfernen"}
          className="absolute bottom-full left-0 mb-2 max-h-72 w-full overflow-y-auto rounded-lg border border-line bg-surface p-1.5 shadow-xl"
        >
          {options.map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              onClick={() => apply(menu, p.id)}
              className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-raised"
            >
              <span className="size-2 shrink-0 rounded-full" style={{ background: personColor(p.id, p.name) }} />
              <span className="truncate">{p.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
