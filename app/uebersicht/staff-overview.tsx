import Link from "next/link";
import { and, eq, inArray, isNotNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { jobs as jobsTable, todoAssignees, todos } from "@/db/schema";
import { jobScope } from "@/lib/access";
import {
  clientLogos,
  filterClientsFor,
  loadJobs,
  loadJobsOfCutter,
  loadViewFilters,
  unreadByJob,
  type JobView,
} from "@/lib/queries";
import { decodeMatrix, matrixShows } from "@/lib/client-format-filter";
import { ClientFormatChips, ClientFormatFilter } from "@/app/components/client-format-filter";
import { calendarLockReason } from "@/lib/calendar-lock";
import { jobDeadlineWarning, todayVienna, todoDeadlineWarning } from "@/lib/deadline";
import { PRIORITY_COLORS } from "@/lib/ideas";
import { STATUS_LABELS, statusColor } from "@/lib/status";
import { AutoRefresh } from "@/app/components/auto-refresh";
import { Calendar, parseMonth } from "@/app/components/calendar";
import { Kanban } from "@/app/components/kanban";
import { JobDrawer } from "@/app/components/job-drawer";
import { Avatar, FormatTag, buttonPrimary, formatDate } from "@/app/components/ui";
import { PriorityChip } from "@/app/todos/todo-ui";
import { Sections } from "./overview-ui";
import { TaskRow } from "./task-row";

const SECTION_IDS = ["kalender", "projekte"];

type Me = { id: string; name: string; role: string; customerId?: string | null };

// Übersicht für Cutter und Admins (Startseite nach dem Login) – aufgebaut wie die Kunden-Übersicht:
// „Aufgaben“ = offene ToDos + Projekte, bei denen man selbst dran ist; aufklappbar Kalender und eigene Projekte.
export async function StaffOverview({ me, params }: { me: Me; params: Record<string, string | string[] | undefined> }) {
  const month = parseMonth(typeof params.m === "string" ? params.m : undefined);
  const openJob = typeof params.job === "string" ? params.job : null;
  const query = (extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    if (typeof params.m === "string") p.set("m", params.m);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    const q = p.toString();
    return q ? `/uebersicht?${q}` : "/uebersicht";
  };
  const isAdmin = me.role === "admin";

  const [mine, adminJobs, calendarJobs, unread, saved, logos, todoRows, filterClients] = await Promise.all([
    loadJobsOfCutter(me.id),
    // Admins: Projekte, die auf ihre Entscheidung warten (Review, Stornierungsanfrage)
    isAdmin
      ? loadJobs(or(eq(jobsTable.status, "feedback"), isNotNull(jobsTable.cancelRequestedAt)))
      : Promise.resolve([] as JobView[]),
    loadJobs(and(isNotNull(jobsTable.publishDate), ne(jobsTable.status, "entwurf"), await jobScope(me))),
    unreadByJob(me.id),
    loadViewFilters(me.id, "uebersicht"),
    clientLogos(),
    db
      .select({ id: todos.id, title: todos.title, priority: todos.priority, status: todos.status, deadline: todos.deadline })
      .from(todos)
      .innerJoin(todoAssignees, eq(todoAssignees.todoId, todos.id))
      .where(and(eq(todos.status, "offen"), inArray(todoAssignees.userId, [me.id]))),
    filterClientsFor(me),
  ]);
  // Filter der Aufgaben: Kunde × Format wie beim Board (eigene Auswahl), dazu ToDos an/aus
  const matrix = decodeMatrix(saved, filterClients.map((c) => c.id));
  const showTodos = saved.t !== "0";

  // Projekte, bei denen man dran ist: eigene in Warteschlange / In Arbeit, bei Admins zusätzlich Review + Stornierungen
  const actionable = new Map<string, { job: JobView; label: string; color: string }>();
  for (const job of mine) {
    if (job.status === "warteschlange" || job.status === "in_arbeit") {
      actionable.set(job.id, { job, label: STATUS_LABELS[job.status], color: statusColor(job.status) });
    }
  }
  for (const job of adminJobs) {
    if (job.status === "storniert") continue;
    actionable.set(
      job.id,
      job.cancelRequestedAt
        ? { job, label: "Stornierung angefragt", color: "var(--danger)" }
        : { job, label: STATUS_LABELS[job.status], color: statusColor(job.status) },
    );
  }

  const today = todayVienna();
  const tasks = [
    ...[...actionable.values()]
      .filter((a) => matrixShows(matrix, a.job))
      .map((a) => ({ kind: "job" as const, date: a.job.publishDate, ...a })),
    ...(showTodos ? todoRows : []).map((todo) => ({ kind: "todo" as const, date: todo.deadline, todo })),
  ].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const initialOpen = (saved.o ?? "").split(",").filter((s) => SECTION_IDS.includes(s));
  const myActive = mine.filter((j) => j.status !== "storniert");

  return (
    <>
      <AutoRefresh seconds={30} />
      <div className="space-y-8 px-4 pb-10 pt-8 sm:px-6 md:px-10">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex items-center gap-3">
            <Avatar name={me.name} id={me.id} size="lg" />
            <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{me.name}</h1>
          </div>
          <Link href="/neu" className={buttonPrimary}>
            Projekt anlegen
          </Link>
        </header>

        <section className="space-y-3" aria-labelledby="aufgaben">
          <div className="max-w-3xl rounded-xl border border-line bg-surface">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2">
              <h2 id="aufgaben" className="flex items-center gap-2 py-1 text-sm font-medium">
                Aufgaben
                <span className="rounded-full bg-raised px-2 py-px text-xs text-muted">{tasks.length}</span>
              </h2>
              <div className="ml-auto">
                <ClientFormatFilter clients={filterClients} matrix={matrix} view="uebersicht" todos={showTodos} />
              </div>
              <div className="w-full empty:hidden">
                <ClientFormatChips clients={filterClients} matrix={matrix} view="uebersicht" todos={showTodos} />
              </div>
            </div>
            {tasks.length === 0 ? (
              <p className="px-4 py-5 text-sm text-muted">Gerade gibt es nichts zu tun.</p>
            ) : (
              <ul className="divide-y divide-line overflow-hidden rounded-b-xl" aria-label="Aufgaben">
                {tasks.map((t) =>
                  t.kind === "job" ? (
                    <TaskRow
                      key={t.job.id}
                      kind="job"
                      href={query({ job: t.job.id })}
                      title={t.job.title}
                      color={t.color}
                      isNew={!!unread.jobs.get(t.job.id)}
                      warning={jobDeadlineWarning(t.job.publishDate, t.job.status, today)}
                      date={t.job.publishDate}
                      meta={
                        <>
                          <span className="font-medium" style={{ color: t.color }}>
                            {t.label}
                          </span>
                          <span className="text-text">{t.job.customerName}</span>
                          <FormatTag format={t.job.format} />
                          {t.job.publishDate && <span>Veröffentlichung {formatDate(t.job.publishDate)}</span>}
                        </>
                      }
                    />
                  ) : (
                    <TaskRow
                      key={t.todo.id}
                      kind="todo"
                      href={`/todos?t=${t.todo.id}`}
                      title={t.todo.title}
                      color={PRIORITY_COLORS[t.todo.priority] ?? "var(--muted)"}
                      isNew={!!unread.todos.get(t.todo.id)}
                      warning={todoDeadlineWarning(t.todo.deadline, t.todo.status, today)}
                      date={t.todo.deadline}
                      meta={
                        <>
                          <span className="font-medium text-text">Aufgabe</span>
                          <PriorityChip priority={t.todo.priority} />
                          {t.todo.deadline && <span>Deadline {formatDate(t.todo.deadline)}</span>}
                        </>
                      }
                    />
                  ),
                )}
              </ul>
            )}
          </div>
        </section>

        <Sections
          initialOpen={initialOpen}
          sections={[
            {
              id: "kalender",
              title: "Kalender",
              href: "/kalender",
              hrefLabel: "Kalender öffnen",
              content: (
                <Calendar
                  month={month}
                  jobs={calendarJobs}
                  showClient
                  lockReason={calendarLockReason(me)}
                  hrefFor={(id) => query({ job: id })}
                  monthHref={(key) => query({ m: key })}
                />
              ),
            },
            {
              id: "projekte",
              title: "Meine Projekte",
              href: "/nach-cutter",
              hrefLabel: "Alle öffnen",
              content:
                myActive.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-line p-6 text-sm text-muted">
                    Keine Projekte zugeordnet.
                  </p>
                ) : (
                  <Kanban
                    jobs={myActive}
                    meId={me.id}
                    unread={unread.jobs}
                    logos={logos}
                    hrefFor={(id) => query({ job: id })}
                  />
                ),
            },
          ]}
        />
      </div>

      {openJob && <JobDrawer jobId={openJob} closeHref={query()} me={me} />}
    </>
  );
}
