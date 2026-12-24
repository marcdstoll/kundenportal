"use client";

// Such-Fenster wie in Notion: ⌘K / Strg+K oder Knopf in der Seitenleiste.
// Links die Trefferliste, rechts (ab Tablet-Breite) die Vorschau des markierten Projekts.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { searchCustomers, searchProjects, type SearchHit, type SearchOptions } from "@/app/search-actions";
import { STATUSES, STATUS_LABELS, FORMAT_LABELS, statusColor } from "@/lib/status";
import { RichText } from "./rich-text";
import { formatDate } from "./ui";

type Customer = { id: string; name: string };

const SORTS: { id: SearchOptions["sort"]; label: string }[] = [
  { id: "best", label: "Beste Treffer" },
  { id: "updated", label: "Zuletzt geändert" },
  { id: "publish", label: "Veröffentlichung" },
];

function SearchIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} aria-hidden>
      <circle cx="9" cy="9" r="6" />
      <path d="m13.5 13.5 4 4" strokeLinecap="round" />
    </svg>
  );
}

// Suchwörter im Text hervorheben
function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="rounded-sm bg-transparent font-semibold text-text">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

// Ausschnitt rund um den ersten Treffer im Inhalt (nur wenn der Titel nicht passt)
function snippet(hit: SearchHit, words: string[]) {
  if (words.length === 0) return null;
  const title = hit.title.toLowerCase();
  if (words.every((w) => title.includes(w.toLowerCase()))) return null;
  for (const source of [hit.content, hit.specialNotes]) {
    const flat = source.replace(/\s+/g, " ");
    const lower = flat.toLowerCase();
    const at = Math.min(...words.map((w) => lower.indexOf(w.toLowerCase())).filter((i) => i >= 0));
    if (Number.isFinite(at)) {
      const start = Math.max(0, at - 50);
      return (start > 0 ? "…" : "") + flat.slice(start, start + 160) + (start + 160 < flat.length ? "…" : "");
    }
  }
  return null;
}

function Dropdown<T extends string>({
  label,
  active,
  options,
  value,
  onChange,
}: {
  label: string;
  active: boolean;
  options: { id: T; label: string; color?: string }[];
  value: T | null;
  onChange: (v: T | null) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-raised ${
          active ? "text-accent" : "text-muted"
        }`}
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
            className="absolute left-0 top-full z-20 mt-1 max-h-72 w-56 overflow-y-auto rounded-lg border border-line bg-surface p-1.5 shadow-xl"
          >
            {options.map((o) => (
              <button
                key={o.id}
                type="button"
                role="option"
                aria-selected={value === o.id}
                onClick={() => {
                  onChange(value === o.id ? null : o.id);
                  setOpen(false);
                }}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-raised"
              >
                {o.color && <span className="size-2 shrink-0 rounded-full" style={{ background: o.color }} />}
                <span className="flex-1 truncate">{o.label}</span>
                {value === o.id && <span className="text-xs text-muted">✓</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const noop = () => () => {};

export function SearchButton({ jobHref, isCustomer }: { jobHref: string; isCustomer: boolean }) {
  const [open, setOpen] = useState(false);
  const mac = useSyncExternalStore(
    noop,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => true,
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-sm text-muted transition-colors hover:bg-raised/60 hover:text-text"
      >
        <SearchIcon />
        <span className="flex-1 text-left">Suchen</span>
        <kbd className="rounded border border-line px-1.5 text-[11px]">{mac ? "⌘K" : "Strg K"}</kbd>
      </button>
      {open &&
        createPortal(
          <SearchDialog jobHref={jobHref} isCustomer={isCustomer} onClose={() => setOpen(false)} />,
          document.body,
        )}
    </>
  );
}

function SearchDialog({ jobHref, isCustomer, onClose }: { jobHref: string; isCustomer: boolean; onClose: () => void }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [titleOnly, setTitleOnly] = useState(false);
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [sort, setSort] = useState<SearchOptions["sort"]>("best");
  const [result, setResult] = useState<{ key: string; hits: SearchHit[] }>({ key: "", hits: [] });
  const [active, setActive] = useState(0);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const request = useRef(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!isCustomer) searchCustomers().then(setCustomers, () => {});
  }, [isCustomer]);

  // Suche mit kurzer Verzögerung; ältere Antworten werden verworfen
  const key = JSON.stringify([q, titleOnly, customerId, status, sort]);
  const hits = result.hits;
  const loading = result.key !== key;
  useEffect(() => {
    const id = ++request.current;
    const t = setTimeout(
      () => {
        const done = (res: SearchHit[]) => {
          if (id !== request.current) return;
          setResult({ key, hits: res });
          setActive(0);
        };
        searchProjects({ q, titleOnly, customerId, status, sort }).then(done, () => done([]));
      },
      q ? 180 : 0,
    );
    return () => clearTimeout(t);
  }, [key, q, titleOnly, customerId, status, sort]);

  // Markierten Treffer sichtbar halten
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const open = useCallback(
    (hit: SearchHit, newTab = false) => {
      const href = jobHref.replace("JOBID", hit.id);
      if (newTab) window.open(href, "_blank");
      else {
        onClose();
        router.push(href);
      }
    },
    [jobHref, onClose, router],
  );

  const words = q.trim().split(/\s+/).filter(Boolean);
  const current = hits[active];

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && current) {
      e.preventDefault();
      open(current, e.metaKey || e.ctrlKey);
    }
  }

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-black/40 p-3 pt-[8vh] md:p-6 md:pt-[10vh]" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal
        aria-label="Projekte suchen"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
        className="flex h-[min(640px,84vh)] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <SearchIcon className="size-5 text-muted" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Projekte suchen …"
            aria-label="Suchbegriff"
            maxLength={100}
            className="flex-1 bg-transparent text-lg outline-none placeholder:text-muted"
            style={{ outline: "none" }}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="rounded-md px-2 py-1 text-muted transition-colors hover:bg-raised hover:text-text"
          >
            ✕
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-1.5">
          <button
            type="button"
            onClick={() => setTitleOnly((t) => !t)}
            aria-pressed={titleOnly}
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm transition-colors hover:bg-raised ${
              titleOnly ? "text-accent" : "text-muted"
            }`}
          >
            <span className="text-xs font-semibold">Aa</span> Nur Titel
          </button>
          {!isCustomer && customers.length > 0 && (
            <Dropdown
              label={customers.find((c) => c.id === customerId)?.name ?? "Kunde"}
              active={!!customerId}
              options={customers.map((c) => ({ id: c.id, label: c.name }))}
              value={customerId}
              onChange={setCustomerId}
            />
          )}
          <Dropdown
            label={status ? (STATUS_LABELS[status] ?? status) : "Status"}
            active={!!status}
            options={STATUSES.map((s) => ({ id: s as string, label: STATUS_LABELS[s] ?? s, color: statusColor(s) }))}
            value={status}
            onChange={setStatus}
          />
          <div className="ml-auto">
            <Dropdown
              label={SORTS.find((s) => s.id === sort)!.label}
              active={false}
              options={SORTS}
              value={sort}
              onChange={(v) => setSort(v ?? "best")}
            />
          </div>
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col md:max-w-[58%] md:border-r md:border-line">
            <p className="px-4 pb-1 pt-3 text-xs text-muted">
              {q ? `Treffer (${hits.length}${hits.length === 40 ? "+" : ""})` : "Zuletzt geändert"}
            </p>
            <ul ref={list} className={`min-h-0 flex-1 overflow-y-auto px-2 pb-2 ${loading ? "opacity-60" : ""}`}>
              {hits.map((hit, i) => {
                const snip = snippet(hit, words);
                return (
                  <li key={hit.id} data-index={i}>
                    <button
                      type="button"
                      onMouseMove={() => i !== active && setActive(i)}
                      onClick={(e) => open(hit, e.metaKey || e.ctrlKey)}
                      className={`flex w-full gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                        i === active ? "bg-raised" : ""
                      }`}
                    >
                      <span
                        className="mt-1.5 size-2 shrink-0 rounded-full"
                        style={{ background: statusColor(hit.status) }}
                        title={STATUS_LABELS[hit.status] ?? hit.status}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px]">
                          <Highlight text={hit.title} words={words} />
                        </span>
                        <span className="block truncate text-xs text-muted">
                          {[
                            isCustomer ? null : hit.customerName,
                            STATUS_LABELS[hit.status] ?? hit.status,
                            hit.publishDate ? formatDate(hit.publishDate) : null,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                        {snip && (
                          <span className="mt-0.5 line-clamp-2 text-xs text-muted">
                            <Highlight text={snip} words={words} />
                          </span>
                        )}
                      </span>
                    </button>
                  </li>
                );
              })}
              {!loading && hits.length === 0 && (
                <li className="px-3 py-6 text-sm text-muted">Keine Projekte gefunden.</li>
              )}
            </ul>
          </div>

          {current && (
            <div className="hidden min-w-0 flex-1 overflow-y-auto p-5 md:block">
              <p className="truncate text-xs text-muted">
                {[isCustomer ? null : current.customerName, FORMAT_LABELS[current.format] ?? current.format]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <h2 className="mt-1 text-xl font-semibold">{current.title}</h2>
              <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted">Status</dt>
                <dd className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: statusColor(current.status) }} />
                  {STATUS_LABELS[current.status] ?? current.status}
                </dd>
                <dt className="text-muted">Veröffentlichung</dt>
                <dd>{current.publishDate ? formatDate(current.publishDate) : "–"}</dd>
                {!isCustomer && (
                  <>
                    <dt className="text-muted">Cutter</dt>
                    <dd>{current.cutters.length ? current.cutters.join(", ") : "–"}</dd>
                  </>
                )}
              </dl>
              {current.content && (
                <section className="mt-4">
                  <h3 className="mb-1 text-sm font-medium">Inhalt</h3>
                  <RichText text={current.content} className="text-sm text-muted" />
                </section>
              )}
              {current.specialNotes && (
                <section className="mt-4">
                  <h3 className="mb-1 text-sm font-medium">Besonderheiten</h3>
                  <RichText text={current.specialNotes} className="text-sm text-muted" />
                </section>
              )}
              <button
                type="button"
                onClick={() => open(current)}
                className="mt-5 rounded-md border border-line px-3 py-1.5 text-sm transition-colors hover:bg-raised"
              >
                Projekt öffnen
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
