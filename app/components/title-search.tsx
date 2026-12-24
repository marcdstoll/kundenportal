"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { searchProjects, type SearchHit } from "@/app/search-actions";
import { STATUS_LABELS, statusColor } from "@/lib/status";
import { formatDate } from "./ui";

// Suchfeld in Board, Kalender, Nach Cutter und Nach Clients.
// Filtert die Ansicht nach Titel (?q= in der Adresse) und zeigt darunter eine Trefferliste über alle
// sichtbaren Projekte (Titel, Inhalt, Besonderheiten – auch was gerade ausgefiltert ist).
// Ein Treffer öffnet das Projekt rechts in der normalen Seitenleiste; die Liste bleibt daneben stehen.

const DRAWER_WIDTH = 512; // max-w-lg der Projekt-Seitenleiste
const PANEL_WIDTH = 420;

function Highlight({ text, words }: { text: string; words: string[] }) {
  if (words.length === 0) return <>{text}</>;
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 === 1 ? (
          <mark key={i} className="bg-transparent font-semibold text-text">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

// Ausschnitt rund um den Treffer im Inhalt – nur wenn der Titel nicht passt
function snippet(hit: SearchHit, words: string[]) {
  const title = hit.title.toLowerCase();
  if (words.every((w) => title.includes(w.toLowerCase()))) return null;
  for (const source of [hit.content, hit.specialNotes]) {
    const flat = source.replace(/\s+/g, " ");
    const lower = flat.toLowerCase();
    const at = Math.min(...words.map((w) => lower.indexOf(w.toLowerCase())).filter((i) => i >= 0));
    if (Number.isFinite(at)) {
      const start = Math.max(0, at - 40);
      return (start > 0 ? "…" : "") + flat.slice(start, start + 140) + (start + 140 < flat.length ? "…" : "");
    }
  }
  return null;
}

export function TitleSearch({ current }: { current: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(current);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ q: string; hits: SearchHit[] }>({ q: "", hits: [] });
  const [active, setActive] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const request = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const q = value.trim();
  const words = q.split(/\s+/).filter(Boolean);
  const loading = result.q !== q;
  const hits = result.hits;
  const showPanel = open && q.length > 0;

  useEffect(() => () => clearTimeout(timer.current), []);

  // Trefferliste laden (kurz verzögert, ältere Antworten verwerfen)
  useEffect(() => {
    if (!q) return;
    const id = ++request.current;
    const t = setTimeout(() => {
      const done = (res: SearchHit[]) => {
        if (id !== request.current) return;
        setResult({ q, hits: res });
        setActive(0);
      };
      searchProjects({ q, titleOnly: false, customerId: null, status: null, sort: "best" }).then(done, () => done([]));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  // Position: unter dem Suchfeld, aber nie unter der Projekt-Seitenleiste rechts
  const place = useCallback(() => {
    const r = input.current?.getBoundingClientRect();
    if (!r) return;
    const vw = window.innerWidth;
    const width = Math.min(PANEL_WIDTH, vw - 16);
    const maxLeft = vw >= 1024 ? vw - DRAWER_WIDTH - width - 12 : vw - width - 8;
    setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, maxLeft)), width });
  }, []);

  useEffect(() => {
    if (!showPanel) return;
    const frame = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    // Klick außerhalb von Suchfeld, Liste und Projekt-Seitenleiste schließt die Liste
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (input.current?.contains(t) || panel.current?.contains(t) || t.closest("aside")) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      document.removeEventListener("mousedown", onDown);
    };
  }, [showPanel, place]);

  function navigate(change: (p: URLSearchParams) => void) {
    const p = new URLSearchParams(window.location.search);
    change(p);
    const qs = p.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  function update(next: string) {
    setValue(next);
    setOpen(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      navigate((p) => {
        if (next.trim()) p.set("q", next.trim());
        else p.delete("q");
      });
    }, 250);
  }

  function openHit(hit: SearchHit) {
    setSelected(hit.id);
    navigate((p) => p.set("job", hit.id));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      if (showPanel) {
        e.stopPropagation();
        setOpen(false);
      } else if (value) update("");
    } else if (showPanel && e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, hits.length - 1));
    } else if (showPanel && e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && showPanel && hits[active]) {
      e.preventDefault();
      openHit(hits[active]);
    }
  }

  useEffect(() => {
    panel.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <>
      <input
        ref={input}
        type="search"
        value={value}
        onChange={(e) => update(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Suchen …"
        aria-label="Projekte suchen"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls="search-results"
        maxLength={100}
        className={`h-[30px] w-48 rounded-md border bg-surface px-3 text-sm outline-none transition-colors placeholder:text-muted focus:border-accent ${
          current ? "border-accent" : "border-line"
        }`}
      />
      {showPanel && pos && (
        <div
          ref={panel}
          id="search-results"
          role="listbox"
          aria-label="Suchergebnisse"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
          className="fixed z-[45] flex max-h-[min(560px,75vh)] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-2xl"
        >
          <p className="flex items-center justify-between px-3 pb-1 pt-2.5 text-xs text-muted">
            <span>
              {loading && hits.length === 0 ? "Suche …" : `Treffer (${hits.length}${hits.length === 40 ? "+" : ""})`}
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Liste schließen"
              className="rounded px-1.5 hover:bg-raised hover:text-text"
            >
              ✕
            </button>
          </p>
          <ul className={`min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5 ${loading ? "opacity-60" : ""}`}>
            {hits.map((hit, i) => {
              const snip = snippet(hit, words);
              return (
                <li key={hit.id} data-index={i}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected === hit.id}
                    onMouseMove={() => i !== active && setActive(i)}
                    onClick={() => openHit(hit)}
                    className={`flex w-full gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                      i === active ? "bg-raised" : ""
                    } ${selected === hit.id ? "ring-1 ring-accent" : ""}`}
                  >
                    <span
                      className="mt-1.5 size-2 shrink-0 rounded-full"
                      style={{ background: statusColor(hit.status) }}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">
                        <Highlight text={hit.title} words={words} />
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {[hit.customerName, STATUS_LABELS[hit.status] ?? hit.status, hit.publishDate && formatDate(hit.publishDate)]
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
            {!loading && hits.length === 0 && <li className="px-3 py-4 text-sm text-muted">Keine Projekte gefunden.</li>}
          </ul>
        </div>
      )}
    </>
  );
}
