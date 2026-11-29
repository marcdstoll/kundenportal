"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { addCutter, removeCutter, type Result } from "@/app/actions";
import { NameSelect } from "./name-select";
import { Person } from "./ui";

// Cutter in der Kopfzeile des Projekts: Anzeige wie gewohnt (Avatar + Name), Klick öffnet die @-Eingabe.
// Entfernen dürfen nur Admins.
export function CutterField({
  jobId,
  cutters,
  staff,
  isAdmin,
}: {
  jobId: string;
  cutters: { id: string; name: string }[];
  staff: { id: string; name: string }[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const cutterIds = cutters.map((c) => c.id);

  // Beim Öffnen und nach jeder Änderung (Feld war kurz gesperrt) wieder in die Eingabe
  useEffect(() => {
    if (editing && !busy) box.current?.querySelector("input")?.focus();
  }, [editing, busy]);

  async function run(action: () => Promise<Result>) {
    setBusy(true);
    setError(null);
    const res = await action();
    setBusy(false);
    if (!res.ok) setError(res.error);
    router.refresh();
  }

  if (!editing) {
    return (
      <div className="space-y-1">
        <button
          type="button"
          aria-label="Cutter bearbeiten"
          onClick={() => setEditing(true)}
          className="-mx-1 -my-0.5 flex min-h-7 w-[calc(100%+0.5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-raised"
        >
          {cutters.length === 0 ? (
            <span className="text-muted">Noch niemand</span>
          ) : (
            cutters.map((c) => <Person key={c.id} name={c.name} id={c.id} />)
          )}
        </button>
        {error && <p className="text-xs text-danger">{error}</p>}
      </div>
    );
  }

  return (
    <div
      ref={box}
      className="space-y-1"
      // Fokus verlässt das Feld → zurück zur Anzeige
      onBlur={(e) => {
        if (!busy && !e.currentTarget.contains(e.relatedTarget as Node | null)) setEditing(false);
      }}
    >
      <NameSelect
        label="Cutter"
        options={staff.map((s) => ({ value: s.id, label: s.name }))}
        value={cutterIds}
        locked={isAdmin ? [] : cutterIds}
        placeholder="@Cutter …"
        disabled={busy}
        onChange={(next) => {
          const added = next.find((id) => !cutterIds.includes(id));
          const removed = cutterIds.find((id) => !next.includes(id));
          if (added) run(() => addCutter(jobId, added));
          else if (removed) run(() => removeCutter(jobId, removed));
        }}
      />
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
