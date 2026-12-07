import Link from "next/link";
import { DeadlineBadge } from "@/app/components/deadline-badge";

// Eine Zeile in „Aufgaben“ (Projekt in Kundenabnahme oder ToDo)
export function TaskRow({
  kind,
  href,
  title,
  color,
  isNew,
  warning,
  date,
  meta,
}: {
  kind: "job" | "todo";
  href: string;
  title: string;
  color: string;
  isNew: boolean;
  warning: string | null;
  date: string | null;
  meta: React.ReactNode;
}) {
  return (
    <li data-testid="task-row" data-kind={kind}>
      <Link
        href={href}
        scroll={false}
        className="group flex items-center gap-3 px-4 py-3 transition-colors hover:bg-raised/50"
      >
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: color }} />
        <span className="min-w-0 flex-1 space-y-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium group-hover:underline">{title}</span>
            {isNew && (
              <span
                className="rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-white"
                style={{ background: "var(--rec)" }}
              >
                Neu
              </span>
            )}
            <DeadlineBadge label={warning} date={date} />
          </span>
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">{meta}</span>
        </span>
        <span className="shrink-0 text-sm text-accent">{kind === "job" ? "Ansehen" : "Öffnen"} →</span>
      </Link>
    </li>
  );
}
