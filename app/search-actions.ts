"use server";

import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { customers, jobCutters, jobs, user } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { jobScope } from "@/lib/access";
import { filterClientsFor } from "@/lib/queries";

// Projektsuche im Such-Fenster (⌘K): Titel und – wenn nicht „Nur Titel“ – Inhalt und Besonderheiten.
// Mehrere Wörter: jedes muss vorkommen. Leere Suche = zuletzt geänderte Projekte.

export type SearchHit = {
  id: string;
  title: string;
  customerId: string;
  customerName: string;
  status: string;
  format: string;
  publishDate: string | null;
  updatedAt: string;
  content: string;
  specialNotes: string;
  cutters: string[];
};

export type SearchOptions = {
  q: string;
  titleOnly: boolean;
  customerId: string | null;
  status: string | null;
  sort: "best" | "updated" | "publish";
};

const LIMIT = 40;
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export async function searchProjects(opts: SearchOptions): Promise<SearchHit[]> {
  const me = await requireUser();
  const scope = await jobScope(me);
  const words = opts.q.trim().slice(0, 100).split(/\s+/).filter(Boolean).slice(0, 6);
  const fields = opts.titleOnly ? [jobs.title] : [jobs.title, jobs.content, jobs.specialNotes];

  const where: (SQL | undefined)[] = [scope];
  for (const w of words) {
    const pattern = `%${escapeLike(w)}%`;
    where.push(or(...fields.map((f) => ilike(f, pattern))));
  }
  if (opts.customerId && me.role !== "kunde") where.push(eq(jobs.customerId, opts.customerId));
  if (opts.status) where.push(eq(jobs.status, opts.status));

  // Beste Treffer: Titel beginnt mit dem Suchtext > Titel enthält ihn > nur im Inhalt; dann zuletzt geändert
  const q = opts.q.trim().slice(0, 100);
  const rank = q
    ? sql`case when ${jobs.title} ilike ${escapeLike(q) + "%"} then 0 when ${jobs.title} ilike ${"%" + escapeLike(q) + "%"} then 1 else 2 end`
    : sql`0`;
  const order =
    opts.sort === "publish"
      ? [sql`${jobs.publishDate} asc nulls last`, desc(jobs.updatedAt)]
      : opts.sort === "updated" || !q
        ? [desc(jobs.updatedAt)]
        : [asc(rank), desc(jobs.updatedAt)];

  const rows = await db
    .select({
      id: jobs.id,
      title: jobs.title,
      customerId: jobs.customerId,
      customerName: customers.name,
      status: jobs.status,
      format: jobs.format,
      publishDate: jobs.publishDate,
      updatedAt: jobs.updatedAt,
      content: jobs.content,
      specialNotes: jobs.specialNotes,
    })
    .from(jobs)
    .innerJoin(customers, eq(customers.id, jobs.customerId))
    .where(and(...where))
    .orderBy(...order)
    .limit(LIMIT);

  const ids = rows.map((r) => r.id);
  const cutterRows = ids.length
    ? await db
        .select({ jobId: jobCutters.jobId, name: user.name })
        .from(jobCutters)
        .innerJoin(user, eq(user.id, jobCutters.userId))
        .where(inArray(jobCutters.jobId, ids))
    : [];

  return rows.map((r) => ({
    ...r,
    publishDate: r.publishDate ?? null,
    updatedAt: r.updatedAt.toISOString(),
    content: r.content.slice(0, 2000),
    specialNotes: r.specialNotes.slice(0, 1000),
    cutters: cutterRows.filter((c) => c.jobId === r.id).map((c) => c.name),
  }));
}

// Kunden für den Filter im Such-Fenster (Kunden selbst bekommen keinen Filter)
export async function searchCustomers() {
  const me = await requireUser();
  if (me.role === "kunde") return [];
  return (await filterClientsFor(me)).map((c) => ({ id: c.id, name: c.name }));
}
