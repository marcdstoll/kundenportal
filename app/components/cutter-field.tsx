"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { addCutter, removeCutter, type Result } from "@/app/actions";
import { NameSelect } from "./name-select";

// Cutter direkt in der Kopfzeile des Projekts setzen (@Name). Entfernen dürfen nur Admins.
export function CutterField({
  jobId,
  cutterIds,
  staff,
  isAdmin,
}: {
  jobId: string;
  cutterIds: string[];
  staff: { id: string; name: string }[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<Result>) {
    setBusy(true);
    setError(null);
    const res = await action();
    setBusy(false);
    if (!res.ok) setError(res.error);
    router.refresh();
  }

  return (
    <div className="space-y-1">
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
