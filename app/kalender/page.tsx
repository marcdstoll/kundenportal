import { redirect } from "next/navigation";
import { and, eq, isNotNull } from "drizzle-orm";
import { jobs as jobsTable } from "@/db/schema";
import { getCurrentUser, resolveCustomerView } from "@/lib/session";
import { filterClientsFor, loadJobs, loadViewFilters } from "@/lib/queries";
import { calendarLockReason } from "@/lib/calendar-lock";
import { ClientFormatChips, ClientFormatFilter } from "@/app/components/client-format-filter";
import { decodeMatrix, matrixShows } from "@/lib/client-format-filter";
import { both, jobScope } from "@/lib/access";
import { PageHeader, ViewAsBanner } from "@/app/components/shell";
import { Calendar, monthKey, parseMonth } from "@/app/components/calendar";
import { CustomerJobDrawer, JobDrawer } from "@/app/components/job-drawer";
import { TitleSearch } from "@/app/components/title-search";
import { searchQuery, titleMatches } from "@/lib/title-search";

export default function KalenderPage({ searchParams }: PageProps<"/kalender">) {
  return <Content searchParams={searchParams} />;
}

async function Content({ searchParams }: { searchParams: PageProps<"/kalender">["searchParams"] }) {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  const params = await searchParams;
  const asParam = typeof params.as === "string" ? params.as : undefined;
  const month = parseMonth(typeof params.m === "string" ? params.m : undefined);
  const openJob = typeof params.job === "string" ? params.job : null;
  const q = searchQuery(params);

  // Kunden (und Admins in der Kundenansicht) sehen nur die eigenen Projekte
  const customerView =
    me.role === "kunde" || (me.role === "admin" && asParam) ? await resolveCustomerView(me, asParam) : null;
  const customerId = customerView?.customer.id ?? null;

  // Staff: gemeinsamer Multifilter Kunde × Format mit dem Board; Kunden (und die Kundenansicht) ohne Filter
  const [filterClients, saved] = customerId
    ? [[], {}]
    : await Promise.all([filterClientsFor(me), loadViewFilters(me.id, "board")]);
  const matrix = decodeMatrix(saved, filterClients.map((c) => c.id));

  const filter = customerId
    ? and(isNotNull(jobsTable.publishDate), eq(jobsTable.customerId, customerId))
    : isNotNull(jobsTable.publishDate);
  const jobs = (await loadJobs(me.role === "cutter" ? both(await jobScope(me), filter) : filter)).filter(
    (j) => (customerId || matrixShows(matrix, j)) && titleMatches(j.title, q),
  );

  const lockReason = calendarLockReason(me);

  const query = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    if (customerView?.viewAs) p.set("as", customerView.viewAs.id);
    p.set("m", monthKey(month));
    if (q) p.set("q", q);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `/kalender?${p}`;
  };

  return (
    <>
      <ViewAsBanner viewAs={customerView?.viewAs ?? null} />
      <PageHeader title="Kalender">
        <div className="flex flex-wrap items-center gap-2">
          <TitleSearch current={q} />
          {filterClients.length > 0 && <ClientFormatFilter clients={filterClients} matrix={matrix} />}
        </div>
      </PageHeader>
      <div className="-mt-2 px-4 pb-4 empty:hidden sm:px-6 md:px-10">
        {filterClients.length > 0 && <ClientFormatChips clients={filterClients} matrix={matrix} />}
      </div>
      <div className="space-y-3 px-4 pb-10 sm:px-6 md:px-10">
        <Calendar
          month={month}
          jobs={jobs}
          showClient={!customerId}
          lockReason={lockReason}
          hrefFor={(id) => query({ job: id })}
          monthHref={(key) => query({ m: key })}
        />
      </div>
      {openJob &&
        (customerId ? (
          <CustomerJobDrawer
            jobId={openJob}
            closeHref={query({})}
            customerId={customerId}
            viewerId={me.id}
            viewerRole={me.role}
          />
        ) : (
          <JobDrawer jobId={openJob} closeHref={query({})} me={me} />
        ))}
    </>
  );
}
