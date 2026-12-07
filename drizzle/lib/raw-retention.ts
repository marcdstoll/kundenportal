import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, jobFiles, jobs } from "@/db/schema";
import { deleteFile } from "@/lib/frameio";
import { logJob } from "@/lib/job-log";

// Rohmaterial automatisch löschen: X Tage nach „Online“ (X je Kunde, Standard 90, null = nie).
// Teile/Duplikate teilen sich das Material – gelöscht wird erst, wenn ALLE Teile online und lange genug online sind.
// Frame.io erlaubt 100 Datei-Löschungen pro Minute (für alle Nutzer zusammen) → pro Durchlauf (alle 15 Min.) höchstens
// so viele; ein großes Projekt wird über mehrere Durchläufe fertig.
const MAX_FILES_PER_RUN = 80;

const due = sql`${jobs.onlineAt} + make_interval(days => ${customers.rawRetentionDays}) < now()`;

export async function cleanupRawMaterial() {
  const candidates = await db
    .select({ id: jobs.id, rawFolderId: jobs.rawFolderId })
    .from(jobs)
    .innerJoin(customers, eq(customers.id, jobs.customerId))
    .where(
      and(
        eq(jobs.status, "online"),
        isNotNull(jobs.onlineAt),
        isNull(jobs.rawDeletedAt),
        isNotNull(customers.rawRetentionDays),
        due,
      ),
    )
    .orderBy(asc(jobs.onlineAt))
    .limit(50);

  let budget = MAX_FILES_PER_RUN;
  let deleted = 0;
  let errors = 0;
  const done = new Set<string>();
  for (const c of candidates) {
    if (budget <= 0 || done.has(c.id)) continue;
    // Alle Teile, die sich das Material teilen
    const family = c.rawFolderId
      ? await db
          .select({ id: jobs.id, ok: sql<boolean>`${jobs.status} = 'online' and ${jobs.onlineAt} is not null and ${due}` })
          .from(jobs)
          .innerJoin(customers, eq(customers.id, jobs.customerId))
          .where(eq(jobs.rawFolderId, c.rawFolderId))
      : [{ id: c.id, ok: true }];
    family.forEach((f) => done.add(f.id));
    if (!family.every((f) => f.ok)) continue;
    const ids = family.map((f) => f.id);

    const files = await db
      .select({ id: jobFiles.id, frameioFileId: jobFiles.frameioFileId })
      .from(jobFiles)
      .where(and(inArray(jobFiles.jobId, ids), eq(jobFiles.kind, "roh")));
    let failed = false;
    for (const f of files.slice(0, budget)) {
      budget--;
      try {
        if (f.frameioFileId) await deleteFile(f.frameioFileId);
        await db.delete(jobFiles).where(eq(jobFiles.id, f.id));
        deleted++;
      } catch (e) {
        failed = true;
        errors++;
        console.error("[Rohmaterial] Löschen fehlgeschlagen:", f.frameioFileId, e);
      }
    }
    // Erst als erledigt markieren, wenn wirklich nichts mehr übrig ist
    if (!failed) {
      const [left] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(jobFiles)
        .where(and(inArray(jobFiles.jobId, ids), eq(jobFiles.kind, "roh")));
      if (left.n === 0) {
        await db.update(jobs).set({ rawDeletedAt: new Date() }).where(inArray(jobs.id, ids));
        for (const id of ids) await logJob(id, "Rohmaterial automatisch gelöscht", null, null);
      }
    }
  }
  return { deleted, errors };
}
