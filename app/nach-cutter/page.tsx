import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { listUsers, loadJobsOfCutter, loadViewFilters, clientLogos } from "@/lib/queries";
import { PageHeader } from "@/app/components/shell";
import { JobTable, PersonTabs, parseSort } from "@/app/components/job-table";
import { JobDrawer } from "@/app/components/job-drawer";
import { tableFilters } from "@/app/components/table-filters";
import { searchQuery } from "@/lib/title-search";
import { ActiveToggle } from "@/app/components/active-toggle";

export default function NachCutterPage({ searchParams }: PageProps<"/nach-cutter">) {
  return <Content searchParams={searchParams} />;
}

async function Content({ searchParams }: { searchParams: PageProps<"/nach-cutter">["searchParams"] }) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (me.role === "kunde") redirect("/uebersicht");

  const params = await searchParams;
  const logos = await clientLogos();
  // Cutter sehen nur sich selbst ("Meine Projekte"), Admins alle
  const isCutter = me.role === "cutter";
  const cutters = isCutter
    ? [
        {
          id: me.id,
          name: me.name,
          role: me.role,
          email: me.email,
          active: me.active,
        },
      ]
    : await listUsers("cutter", "admin");
  // Standard: man selbst (falls Cutter), sonst der erste Cutter
  // Gewählte Person und Sortierung sind pro Nutzer gespeichert
  const saved = await loadViewFilters(me.id, "nach-cutter");
  const requested = saved.c ?? null;
  const activeId =
    cutters.find((c) => c.id === requested)?.id ??
    (me.role === "cutter" ? me.id : null) ??
    cutters.find((c) => c.role === "cutter")?.id ??
    cutters[0]?.id ??
    null;
  const openJob = typeof params.job === "string" ? params.job : null;
  const q = searchQuery(params);

  const allJobs = activeId ? await loadJobsOfCutter(activeId) : [];
  const filter = tableFilters(allJobs, saved, "kunde", q);
  const sort = parseSort(saved.s, saved.d);
  const base = "/nach-cutter";

  return (
    <>
      <PageHeader title={isCutter ? "Meine Projekte" : "Projekte nach Cutter"}>
        {isCutter && (
          <label className="flex items-center gap-2 text-sm text-muted">
            <ActiveToggle userId={me.id} active={me.active ?? true} editable />
            Verfügbar für neue Projekte
          </label>
        )}
      </PageHeader>
      <div className="space-y-4 px-4 pb-10 sm:px-6 md:px-10">
        {!isCutter && <PersonTabs logos={logos} people={cutters} activeId={activeId} view="nach-cutter" />}
        {allJobs.length > 0 && filter.render("nach-cutter")}
        <JobTable
          key={activeId ?? ""}
          logos={logos}
          jobs={filter.jobs}
          emptyText={filter.active ? "Keine Projekte für diesen Filter." : undefined}
          isAdmin={me.role === "admin"}
          meId={me.id}
          sort={sort}
          view="nach-cutter"
          hrefFor={(id) => `${base}?${new URLSearchParams(q ? { job: id, q } : { job: id })}`}
        />
      </div>
      {openJob && <JobDrawer jobId={openJob} closeHref={q ? `${base}?${new URLSearchParams({ q })}` : base} me={me} />}
    </>
  );
}
