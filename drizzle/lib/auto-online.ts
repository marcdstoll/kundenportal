import { and, asc, eq, isNotNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { jobs } from "@/db/schema";
import { todayVienna } from "@/lib/deadline";
import { logJob, statusChange } from "@/lib/job-log";
import { nameReviewFolder } from "@/lib/review-folder";

// Frame.io erlaubt nur 10 Ordner-Umbenennungen pro Minute (für alle Nutzer zusammen) →
// pro Durchlauf (alle 15 Min.) höchstens so viele, der Rest folgt beim nächsten Durchlauf
const MAX_PER_RUN = 8;

// Ready to post und Veröffentlichungsdatum vorbei (ab dem Tag danach) → automatisch Online
export async function autoOnline() {
  const due = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.status, "ready_to_post"), isNotNull(jobs.publishDate), lt(jobs.publishDate, todayVienna())))
    .orderBy(asc(jobs.publishDate))
    .limit(MAX_PER_RUN);
  let moved = 0;
  for (const { id } of due) {
    const updated = await db
      .update(jobs)
      .set({ status: "online", onlineAt: new Date(), updatedAt: new Date() })
      .where(and(eq(jobs.id, id), eq(jobs.status, "ready_to_post")))
      .returning({ id: jobs.id });
    if (!updated.length) continue;
    await logJob(id, "Automatisch online", statusChange("ready_to_post", "online"));
    await nameReviewFolder(id, true);
    moved++;
  }
  if (moved) console.log(`[Auto-Online] ${moved} Projekt(e) auf Online gesetzt`);
  return moved;
}
