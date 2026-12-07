"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { setRawRetention } from "@/app/admin-actions";
import { inputField } from "./ui";

// Rohmaterial X Tage nach „Online“ löschen – je Kunde, Standard 90, oder nie
export function RawRetentionField({ customerId, days }: { customerId: string; days: number | null }) {
  const router = useRouter();
  const [value, setValue] = useState(days === null ? "" : String(days));
  const [never, setNever] = useState(days === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: number | null) {
    if (next === days) return;
    setBusy(true);
    setError(null);
    const res = await setRawRetention(customerId, next);
    setBusy(false);
    if (!res.ok) setError(res.error);
    router.refresh();
  }

  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="number"
          min={1}
          max={3650}
          aria-label="Tage nach Online"
          className={`${inputField.replace("w-full", "")} w-24`}
          value={never ? "" : value}
          disabled={never || busy}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value && save(Number(value))}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (value) save(Number(value));
            }
          }}
        />
        <span className="text-muted">Tage nach Online</span>
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={never}
          disabled={busy}
          onChange={(e) => {
            setNever(e.target.checked);
            if (e.target.checked) save(null);
            else {
              const d = Number(value) || 90;
              setValue(String(d));
              save(d);
            }
          }}
        />
        Nie löschen
      </label>
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
