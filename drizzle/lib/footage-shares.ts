import { and, asc, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { customers, jobs } from "@/db/schema";
import { createShare } from "@/lib/frameio";

// Footage-Link als öffentlicher Frame.io-Share auf den Projektordner (wie der Review-Link: ohne Passwort,
// ohne Ablauf, Download erlaubt, ohne Kommentare). Teile/Duplikate teilen sich den Ordner und damit den Share.

type Job = typeof jobs.$inferSelect;

export async function ensureFootageShare(job: Job): Promise<string | null> {
  if (job.footageShareUrl) return job.footageShareUrl;
  if (!job.frameioFolderId) return null;
  try {
    // Anderer Teil mit demselben Ordner hat schon einen Share → übernehmen
    const [sibling] = await db
      .select({ id: jobs.footageShareId, url: jobs.footageShareUrl })
      .from(jobs)
      .where(and(eq(jobs.frameioFolderId, job.frameioFolderId), isNotNull(jobs.footageShareUrl), ne(jobs.id, job.id)))
      .limit(1);
    let share = sibling?.url && sibling.id && sibling.id !== FAILED ? { id: sibling.id, url: sibling.url } : null;
    if (!share) {
      const [c] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, job.customerId));
      share = await createShare(job.frameioFolderId, `${c?.name ?? ""} – ${job.title} (Footage)`, { comments: false });
    }
    await db
      .update(jobs)
      .set({ footageShareId: share.id, footageShareUrl: share.url })
      .where(eq(jobs.frameioFolderId, job.frameioFolderId));
    return share.url;
  } catch (e) {
    console.error("[Frame.io] Footage-Share nicht angelegt:", e);
    return null;
  }
}

// Bestehende Projekte nachrüsten – Frame.io erlaubt 10 Shares pro Minute, daher in kleinen Portionen.
// Fehlgeschlagene werden markiert (footage_share_id = FAILED) und übersprungen; retryFailed versucht sie erneut.
export const FOOTAGE_BATCH = 8;
const FAILED = "fehler";
const missing = and(
  isNotNull(jobs.frameioFolderId),
  isNull(jobs.footageShareUrl),
  ne(jobs.status, "storniert"),
  ne(jobs.status, "entwurf"),
);
export async function backfillFootageShares(limit = FOOTAGE_BATCH, retryFailed = false) {
  if (retryFailed) await db.update(jobs).set({ footageShareId: null }).where(and(missing, eq(jobs.footageShareId, FAILED)));
  const pending = await db
    .select()
    .from(jobs)
    .where(and(missing, isNull(jobs.footageShareId)))
    .orderBy(asc(jobs.createdAt));
  let done = 0;
  let failed = 0;
  const seen = new Set<string>();
  for (const job of pending) {
    if (done + failed >= limit) break;
    // Teile mit demselben Ordner bekommen den Share in einem Rutsch
    if (seen.has(job.frameioFolderId!)) continue;
    seen.add(job.frameioFolderId!);
    const url = await ensureFootageShare(job);
    if (!url) {
      await db.update(jobs).set({ footageShareId: FAILED }).where(eq(jobs.id, job.id));
      failed++;
      continue;
    }
    done++;
  }
  return { done, failed, remaining: await countMissingFootageShares(true) };
}

// Noch ohne Share (onlyPending: ohne die als fehlgeschlagen markierten)
export async function countMissingFootageShares(onlyPending = false) {
  const rows = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(onlyPending ? and(missing, isNull(jobs.footageShareId)) : missing);
  return rows.length;
}
