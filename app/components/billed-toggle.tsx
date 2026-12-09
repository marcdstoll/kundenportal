"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { setBilled, setBilledMany } from "@/app/actions";
import { useJobSelection } from "./job-selection";

const LABELS = { cutter: "Cutter abgerechnet", kunde: "Kunde abgerechnet" } as const;

// Checkbox "Cutter abgerechnet" bzw. "Kunde abgerechnet" – nur Admins können sie ändern
export function BilledToggle({
  jobId,
  billed,
  editable,
  which = "cutter",
}: {
  jobId: string;
  billed: boolean;
  editable: boolean;
  which?: "cutter" | "kunde";
}) {
  const router = useRouter();
  const [value, setValue] = useState(billed);
  const [busy, setBusy] = useState(false);
  const sel = useJobSelection();
  const override = sel?.overrides.get(`${jobId}:${which}`);
  // Sammeländerung: angezeigten Wert erst freigeben, wenn die neu geladenen Daten ihn bestätigen (kein Flackern)
  useEffect(() => {
    if (override !== undefined && override === billed) sel?.setOverrides([jobId], which, null);
  }, [override, billed, sel, jobId, which]);

  return (
    <input
      type="checkbox"
      aria-label={LABELS[which]}
      title={LABELS[which]}
      className="size-4 accent-[var(--accent)] disabled:opacity-60"
      checked={override ?? value}
      disabled={!editable || busy}
      onChange={async (e) => {
        const next = e.target.checked;
        // Zeile gehört zu einer Mehrfachauswahl → alle ausgewählten Projekte bekommen denselben Wert
        const group = sel && sel.selected.has(jobId) && sel.selected.size > 1 ? sel.ordered() : null;
        setValue(next);
        setBusy(true);
        if (group) sel!.setOverrides(group, which, next);
        const res = group ? await setBilledMany(group, next, which) : await setBilled(jobId, next, which);
        setBusy(false);
        if (group && !res.ok) sel!.setOverrides(group, which, null);
        if (!res.ok) setValue(!next);
        router.refresh();
      }}
    />
  );
}
