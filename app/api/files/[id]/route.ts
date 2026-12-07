import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { jobFiles, jobs } from "@/db/schema";
import { auth } from "@/lib/auth";
import { getFileLinks } from "@/lib/frameio";
import { CUSTOMER_VIDEO_STATUSES } from "@/lib/status";
import { canSeeJob } from "@/lib/access";
import { viewerOf } from "@/lib/session";

// Leitet zu einem kurzlebigen Frame.io-Link weiter, nachdem die Berechtigung geprüft wurde.
// ?mode=download → Originaldatei herunterladen, ?mode=play → im Player abspielen (umgerechnete Fassung, sonst Original),
// ?mode=inline → Original im Browser anzeigen (Bilder, Audio), ?mode=thumb → Vorschaubild
export async function GET(req: NextRequest, ctx: RouteContext<"/api/files/[id]">) {
  const session = await auth.api.getSession({ headers: req.headers });
  if (!session) return new Response("Nicht angemeldet", { status: 401 });

  const { id } = await ctx.params;
  const [row] = await db
    .select({ file: jobFiles, job: jobs })
    .from(jobFiles)
    .innerJoin(jobs, eq(jobFiles.jobId, jobs.id))
    .where(eq(jobFiles.id, id));
  if (!row) return new Response("Datei nicht gefunden", { status: 404 });

  const me = await viewerOf(session);
  const role = me.role;
  // Kunden: eigene Rohdateien immer, das fertige Video erst ab "Ready to post".
  // Cutter: nur Projekte freigegebener Kunden. Admins: alles.
  const customerMayView = row.file.kind === "roh" || CUSTOMER_VIDEO_STATUSES.includes(row.job.status);
  let allowed = (await canSeeJob(me, row.job)) && (role !== "kunde" || customerMayView);
  // Rohmaterial gehört allen Teilen (Duplikaten) mit demselben Raw-Ordner
  if (!allowed && row.file.kind === "roh" && row.job.rawFolderId) {
    const family = await db.select().from(jobs).where(eq(jobs.rawFolderId, row.job.rawFolderId));
    for (const part of family) if (await canSeeJob(me, part)) allowed = true;
  }
  if (!allowed) return new Response("Keine Berechtigung", { status: 403 });

  try {
    const mode = req.nextUrl.searchParams.get("mode");
    const purpose = mode === "play" || mode === "thumb" || mode === "inline" ? mode : "download";
    const links = await getFileLinks(row.file.frameioFileId, purpose);
    const target = {
      play: links.playUrl,
      thumb: links.thumbUrl,
      inline: links.inlineUrl,
      download: links.downloadUrl,
    }[purpose];
    if (!target) {
      if (purpose === "thumb") return new Response(null, { status: 404 });
      return new Response("Die Datei wird noch verarbeitet. Bitte gleich nochmal versuchen.", { status: 409 });
    }
    const res = NextResponse.redirect(target);
    // Vorschaubilder: Browser darf die Weiterleitung kurz merken (kein neuer Frame.io-Abruf beim Scrollen)
    if (purpose === "thumb") res.headers.set("Cache-Control", "private, max-age=300");
    return res;
  } catch (e) {
    console.error(e);
    return new Response("Datei ist gerade nicht erreichbar.", { status: 502 });
  }
}
