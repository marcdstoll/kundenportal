import type { JobView } from "@/lib/queries";
import type { FilterView } from "@/lib/view-filters";
import { FORMATS, STATUSES, STATUS_LABELS, statusColor } from "@/lib/status";
import { personColor } from "@/lib/colors";
import { FORMAT_COLORS } from "./ui";
import { MultiFilter, type FilterOption } from "./multi-filter";
import { TitleSearch } from "./title-search";
import { titleMatches } from "@/lib/title-search";

// Filter für „Nach Clients“ / „Nach Cutter“: Format, Status und die jeweils andere Person
// (bei Clients nach Cutter, bei Cutter nach Kunde). Gespeichert pro Nutzer: f = Formate, u = Status, x = Personen.
// Leer = alle; gespeicherte Werte, die es in der aktuellen Liste nicht gibt, werden ignoriert.

const NO_CUTTER = "-";
type PersonKind = "cutter" | "kunde";

const list = (v: string | undefined, allowed: FilterOption[]) => {
  const ids = new Set(allowed.map((o) => o.id));
  return (v ?? "").split(",").filter((x) => ids.has(x));
};

function personOptions(jobs: JobView[], kind: PersonKind): FilterOption[] {
  const map = new Map<string, string>();
  let noCutter = false;
  for (const j of jobs) {
    if (kind === "kunde") map.set(j.customerId, j.customerName);
    else {
      if (j.cutters.length === 0) noCutter = true;
      for (const c of j.cutters) map.set(c.id, c.name);
    }
  }
  const out: FilterOption[] = [...map]
    .sort((a, b) => a[1].localeCompare(b[1], "de"))
    .map(([id, name]) => ({ id, label: name, color: personColor(id, name) }));
  if (noCutter) out.push({ id: NO_CUTTER, label: "Ohne Cutter" });
  return out;
}

const FORMAT_OPTIONS: FilterOption[] = FORMATS.map((f) => ({
  id: f.value,
  label: f.label,
  color: FORMAT_COLORS[f.value],
  square: true,
}));

export function tableFilters(jobs: JobView[], saved: Record<string, string>, kind: PersonKind, q = "") {
  const statusOptions: FilterOption[] = STATUSES.filter((s) => jobs.some((j) => j.status === s)).map((s) => ({
    id: s,
    label: STATUS_LABELS[s] ?? s,
    color: statusColor(s),
  }));
  const people = personOptions(jobs, kind);
  const formats = list(saved.f, FORMAT_OPTIONS);
  const statuses = list(saved.u, statusOptions);
  const persons = list(saved.x, people);

  const filtered = jobs.filter(
    (j) =>
      titleMatches(j.title, q) &&
      (formats.length === 0 || formats.includes(j.format)) &&
      (statuses.length === 0 || statuses.includes(j.status)) &&
      (persons.length === 0 ||
        (kind === "kunde"
          ? persons.includes(j.customerId)
          : j.cutters.length === 0
            ? persons.includes(NO_CUTTER)
            : j.cutters.some((c) => persons.includes(c.id)))),
  );

  return {
    jobs: filtered,
    active: !!q || formats.length + statuses.length + persons.length > 0,
    render: (view: FilterView) => (
      <div className="flex flex-wrap items-center gap-2" aria-label="Filter">
        <TitleSearch current={q} />
        <MultiFilter view={view} field="f" options={FORMAT_OPTIONS} selected={formats} allLabel="Alle Formate" plural="Formate" />
        <MultiFilter view={view} field="u" options={statusOptions} selected={statuses} allLabel="Alle Status" plural="Status" />
        {people.length > 0 && (
          <MultiFilter
            view={view}
            field="x"
            options={people}
            selected={persons}
            allLabel={kind === "kunde" ? "Alle Kunden" : "Alle Cutter"}
            plural={kind === "kunde" ? "Kunden" : "Cutter"}
          />
        )}
      </div>
    ),
  };
}
