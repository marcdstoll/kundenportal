"use client";

// Mehrfachauswahl in den Tabellen „Nach Cutter“ / „Nach Clients“ (nur Admins):
// Klick auf eine Zeile = auswählen, Strg/⌘-Klick = hinzufügen/entfernen, Shift-Klick = Bereich.
// Ein Abrechnungs-Haken in einer ausgewählten Zeile gilt dann für alle ausgewählten Zeilen (siehe BilledToggle).

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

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

export function JobSelection({ children }: { children: React.ReactNode }) {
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
      <div ref={box}>{children}</div>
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
