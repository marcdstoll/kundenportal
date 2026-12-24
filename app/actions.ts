"use server";

import { randomUUID } from "crypto";
import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { refresh } from "next/cache";
import { db } from "@/db";
import { customers, jobComments, jobCutters, jobFiles, jobs, notifications, user } from "@/db/schema";
import { FrameioError, createFolder, createJobFolder, createUpload, deleteFile, deleteFolder, renameFolder } from "@/lib/frameio";
import { requireUser } from "@/lib/session";
import { memberIds, mentionCandidates, nextPartTitle } from "@/lib/queries";
import { isPrivateComment, keepAllowedMentions, mentionIds, toPlain } from "@/lib/mentions";
import { canSeeJob, clientIdsOfCutter } from "@/lib/access";
import { CUSTOMER_DATE_STATUSES, FORMATS, STATUSES, VIDEO_LENGTHS } from "@/lib/status";
import { isAllowedFile, ALLOWED_LABEL } from "@/lib/file-types";
import { stripMarkdown } from "@/lib/rich-text";
import { ensureReviewShare } from "@/lib/review-shares";
import { backToTodoIfNoCutter } from "@/lib/cutterless";
import { todayVienna } from "@/lib/deadline";
import { nameReviewFolder } from "@/lib/review-folder";
import { ensureFootageShare } from "@/lib/footage-shares";
import { logJob, statusChange } from "@/lib/job-log";

// ---------- Hilfsfunktionen ----------

// Ergebnis einer Aktion: entweder ok mit Daten oder ein Fehlertext für die Oberfläche
export type Result<T = null> = { ok: true; data: T } | { ok: false; error: string };

async function run<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (e) {
    console.error(e);
    return { ok: false, error: e instanceof Error ? e.message : "Unbekannter Fehler" };
  }
}

async function getJob(jobId: string) {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error("Projekt nicht gefunden.");
  return job;
}

async function isCutterOf(jobId: string, userId: string) {
  const [row] = await db
    .select()
    .from(jobCutters)
    .where(and(eq(jobCutters.jobId, jobId), eq(jobCutters.userId, userId)));
  return !!row;
}

// Darf dieser Nutzer am Projekt arbeiten? (zugeordneter Cutter oder Admin)
async function requireCutterOf(jobId: string) {
  const me = await requireUser("cutter", "admin");
  if (me.role !== "admin" && !(await isCutterOf(jobId, me.id))) {
    throw new Error("Nur die zugeordneten Cutter können das.");
  }
  return me;
}

// Status nur ändern, wenn das Projekt noch im erwarteten Status ist
// action: Eintrag in der Projekt-Historie (Wortlaut des Workflow-Schritts)
async function changeStatus(
  jobId: string,
  from: string,
  to: string,
  extra: Partial<typeof jobs.$inferInsert> = {},
  action?: string,
) {
  const updated = await db
    .update(jobs)
    .set({
      status: to,
      updatedAt: new Date(),
      // Online seit … (für das automatische Löschen des Rohmaterials)
      ...(to === "online" && from !== "online" ? { onlineAt: new Date() } : {}),
      ...(from === "online" && to !== "online" ? { onlineAt: null } : {}),
      ...extra,
    })
    .where(and(eq(jobs.id, jobId), eq(jobs.status, from)))
    .returning({ id: jobs.id });
  if (updated.length === 0) {
    throw new Error("Das Projekt wurde inzwischen geändert. Bitte Seite neu laden.");
  }
  if (action) await logJob(jobId, action, statusChange(from, to));
}

async function userName(id: string) {
  return (await db.select({ name: user.name }).from(user).where(eq(user.id, id)))[0]?.name ?? null;
}

async function addCutterRow(jobId: string, userId: string) {
  await db.insert(jobCutters).values({ jobId, userId }).onConflictDoNothing();
}

type Job = typeof jobs.$inferSelect;
type Me = Awaited<ReturnType<typeof requireUser>>;

// Darf dieser Nutzer das Projekt sehen? Kunden nur ihre eigenen, Cutter nur freigegebene Kunden (lib/access.ts)
async function assertCanSee(me: Me, job: Job) {
  if (!(await canSeeJob(me, job))) throw new Error("Keine Berechtigung.");
}

// Solange eine Stornierung angefragt ist, ruht die Arbeit am Projekt
function assertNotPaused(job: Job) {
  if (job.cancelRequestedAt) {
    throw new Error("Stornierung angefragt – die Arbeit ist pausiert, bis ein Admin entschieden hat.");
  }
}

async function cutterIdsOf(jobId: string) {
  const rows = await db.select({ id: jobCutters.userId }).from(jobCutters).where(eq(jobCutters.jobId, jobId));
  return rows.map((r) => r.id);
}

async function adminIds() {
  const rows = await db.select({ id: user.id }).from(user).where(eq(user.role, "admin"));
  return rows.map((r) => r.id);
}

// Inbox-Einträge erzeugen. Wer bekommt was?
// - "file" (nachgereicht): Kunde + zugeordnete Cutter (gibt es noch keinen Cutter, die Admins)
// - "comment": Kunde + zugeordnete Cutter, nie Admins
// - "status": genau die übergebenen Empfänger
// - "storno_request": Cutter + alle Admins (Admins entscheiden)
// - "storno_decision": Kunde + Cutter
// Wer die Aktion selbst ausgelöst hat, bekommt nichts.
async function notify(
  job: Job,
  actor: { id: string },
  type: "file" | "comment" | "storno_request" | "storno_decision" | "status",
  text: string,
  fileId?: string,
  skip: Set<string> = new Set(),
  // nur bei "status": wer genau benachrichtigt wird
  to?: string[],
) {
  const cutters = await cutterIdsOf(job.id);
  // „Kunde“ = alle Nutzer des Kunden (Firma)
  const customer = await memberIds(job.customerId);
  let recipients: string[];
  if (to) recipients = to.flatMap((id) => (id === job.customerId ? customer : [id]));
  else if (type === "storno_request") recipients = [...cutters, ...(await adminIds())];
  else if (type === "storno_decision") recipients = [...customer, ...cutters];
  // Kommentare: nur Kunde und zuständige Cutter – Admins nie (auch nicht, solange kein Cutter zugeordnet ist)
  else if (type === "comment") recipients = [...customer, ...cutters];
  else recipients = [...customer, ...(cutters.length > 0 ? cutters : await adminIds())];

  const unique = [...new Set(recipients)].filter((id) => id !== actor.id && !skip.has(id));
  unique.forEach((id) => skip.add(id));
  if (unique.length === 0) return;
  await db
    .insert(notifications)
    .values(
      unique.map((userId) => ({
        id: randomUUID(),
        userId,
        jobId: job.id,
        type,
        text,
        actorId: actor.id,
        fileId: fileId ?? null,
      })),
    );
}

// Teilen sich mehrere Projekte (Duplikate) denselben Frame.io-Ordner?
async function folderShared(job: Job) {
  if (!job.frameioFolderId) return false;
  const others = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.frameioFolderId, job.frameioFolderId), ne(jobs.id, job.id)));
  return others.length > 0;
}

// Original + Duplikate ("Teil 2" …) teilen sich den Raw-Ordner und damit das Rohmaterial
async function familyOf(job: Job): Promise<Job[]> {
  if (!job.rawFolderId) return [job];
  return db.select().from(jobs).where(eq(jobs.rawFolderId, job.rawFolderId));
}

// Frame.io-Fehler beim Löschen verständlich an die Oberfläche geben
function deleteError(e: unknown): never {
  console.error("Löschen in Frame.io fehlgeschlagen:", e);
  const code = e instanceof FrameioError ? ` (Fehler ${e.status})` : "";
  throw new Error(`Das Löschen hat nicht geklappt${code}. Es wurde nichts gelöscht – bitte später nochmal versuchen.`);
}

// ---------- Client: Projekt anlegen und hochladen ----------

export type NewJobInput = {
  title: string;
  format: string;
  platforms: string[]; // mehrere möglich, z. B. Instagram + TikTok
  videoLength: string;
  content: string;
  specialNotes: string;
  internalNotes?: string; // nur Admins/Cutter: Besonderheiten intern (Kunden sehen sie nie)
  customerId?: string; // nur Admins/Cutter: Projekt für einen Client anlegen
  cutterIds?: string[]; // nur Admins: Cutter direkt zuordnen → Projekt landet in der Warteschlange
};

// Schritt 1: Projekt als Entwurf anlegen, inkl. Ordner in Frame.io
export async function createJob(input: NewJobInput) {
  return run(async () => {
    const me = await requireUser("kunde", "cutter", "admin");
    const platforms = [...new Set(input.platforms.map((p) => p.trim()).filter(Boolean))];
    if (platforms.length === 0) throw new Error("Bitte mindestens eine Plattform auswählen.");

    const required = [input.title, input.content, input.specialNotes].map((v) => v.trim());
    if (required.some((v) => v.length === 0)) {
      throw new Error("Bitte alle Pflichtfelder ausfüllen.");
    }
    if (!FORMATS.some((f) => f.value === input.format)) {
      throw new Error("Bitte ein Format auswählen.");
    }
    // Videolänge: feste Kategorie je Format
    const lengths = VIDEO_LENGTHS[input.format] ?? [];
    if (lengths.length > 0 && !lengths.includes(input.videoLength)) throw new Error("Bitte eine Videolänge auswählen.");
    if (lengths.length === 0) input.videoLength = "";

    // Für wen ist das Projekt? Kunden-Nutzer immer für ihren Kunden, Admins und Cutter für einen Client
    const customerId = me.role === "kunde" ? me.customerId : input.customerId;
    if (!customerId) throw new Error(me.role === "kunde" ? "Kein Kunde zugeordnet." : "Bitte einen Client auswählen.");
    const [customer] = await db
      .select({ id: customers.id, name: customers.name })
      .from(customers)
      .where(eq(customers.id, customerId));
    if (!customer) throw new Error("Client nicht gefunden.");
    if (me.role === "cutter" && !(await clientIdsOfCutter(me.id)).includes(customer.id)) {
      throw new Error("Dieser Kunde ist für dich nicht freigegeben.");
    }

    // Admins können schon beim Anlegen Cutter zuordnen (nur echte Cutter/Admins)
    const wanted = me.role === "admin" ? [...new Set(input.cutterIds ?? [])].slice(0, 10) : [];
    const cutterIds = wanted.length
      ? (await db.select({ id: user.id, role: user.role }).from(user).where(inArray(user.id, wanted)))
          .filter((u) => u.role === "cutter" || u.role === "admin")
          .map((u) => u.id)
      : [];

    const internalNotes = me.role === "kunde" ? "" : (input.internalNotes ?? "").trim();
    if (internalNotes.length > 10000) throw new Error("Der Text ist zu lang.");

    const folder = await createJobFolder(`${customer.name} – ${input.title.trim()}`);
    const id = randomUUID();
    await db.insert(jobs).values({
      id,
      customerId: customer.id,
      title: input.title.trim(),
      format: input.format,
      platform: platforms.join(", "),
      videoLength: input.videoLength.trim(),
      content: input.content.trim(),
      specialNotes: input.specialNotes.trim(),
      internalNotes: internalNotes || null,
      status: "entwurf",
      createdBy: me.id,
      frameioFolderId: folder.id,
      frameioFolderUrl: folder.url,
      rawFolderId: folder.rawId,
    });
    for (const c of cutterIds) await addCutterRow(id, c);
    await logJob(id, "Projekt angelegt", null, me.id);
    return { jobId: id };
  });
}

// Upload-Links für eine Datei holen
// "roh": Rohmaterial – vom Kunden oder Staff, in jedem Status (danach gilt es als "nachgereicht")
// "fertig": fertiges Video (vom zugeordneten Cutter, während "Wird jetzt gemacht" oder als neue Version bei "Wartet auf Feedback")
export async function requestUpload(jobId: string, kind: "roh" | "fertig", file: { name: string; size: number }) {
  return run(async () => {
    const me = await requireUser();
    const job = await getJob(jobId);

    if (kind === "roh") {
      await assertCanSee(me, job);
      if (job.status === "storniert") throw new Error("Das Projekt ist storniert.");
      if (!isAllowedFile(file.name)) throw new Error(`Dieser Dateityp wird nicht unterstützt (erlaubt: ${ALLOWED_LABEL}).`);
    } else {
      await requireCutterOf(jobId);
      assertNotPaused(job);
      if (job.status !== "in_arbeit" && job.status !== "feedback") {
        throw new Error("Hochladen geht nur, solange das Projekt in Arbeit ist oder auf Feedback wartet.");
      }
    }

    // Rohmaterial → Ordner "Raw", fertige Videos → Ordner "ToBeReviewed" (wird bei Bedarf angelegt)
    let folderId = job.rawFolderId ?? job.frameioFolderId!;
    if (kind === "fertig") {
      folderId = job.reviewFolderId ?? "";
      if (!folderId) {
        // Duplikate ("Teil 2") teilen sich den Projektordner – jedes bekommt seinen eigenen Review-Ordner
        const name = job.parentJobId || (await folderShared(job)) ? `ToBeReviewed – ${job.title}` : "ToBeReviewed";
        const created = await createFolder(job.frameioFolderId!, name);
        folderId = created.id;
        await db.update(jobs).set({ reviewFolderId: folderId }).where(eq(jobs.id, jobId));
      }
    }
    const upload = await createUpload(folderId, file.name, file.size);
    await db.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, jobId)); // Lebenszeichen
    const id = randomUUID();
    await db.insert(jobFiles).values({
      id,
      jobId,
      kind,
      name: file.name,
      size: file.size,
      frameioFileId: upload.fileId,
      frameioUrl: upload.viewUrl,
      uploadedBy: me.id,
      late: kind === "roh" && job.status !== "entwurf",
    });
    return { fileRowId: id, mediaType: upload.mediaType, parts: upload.parts };
  });
}

// Datei als vollständig hochgeladen markieren
export async function confirmUpload(fileRowId: string) {
  return run(async () => {
    const me = await requireUser();
    const [file] = await db.select().from(jobFiles).where(eq(jobFiles.id, fileRowId));
    if (!file) throw new Error("Datei nicht gefunden.");
    const job = await getJob(file.jobId);
    await assertCanSee(me, job);
    if (file.uploadedBy && file.uploadedBy !== me.id && me.role !== "admin") throw new Error("Keine Berechtigung.");
    await db.update(jobFiles).set({ uploaded: true }).where(eq(jobFiles.id, fileRowId));
    if (file.late && file.kind === "roh") await logJob(job.id, "Material nachgereicht", file.name, me.id);
    if (file.late && file.kind === "roh") {
      // Rohmaterial gilt für alle Teile (Duplikate) – Beteiligte aller Teile informieren, jede Person nur einmal
      const notified = new Set<string>();
      for (const part of await familyOf(job)) {
        await notify(part, me, "file", `${me.name} hat „${file.name}“ nachgereicht`, file.id, notified);
      }
      refresh();
    } else if (file.late) {
      await notify(job, me, "file", `${me.name} hat „${file.name}“ nachgereicht`, file.id);
      refresh();
    }
    return null;
  });
}

// Schritt 3: Projekt abschicken → erscheint bei den Cuttern in "To Dos"
// (bzw. direkt in der "Warteschlange", wenn ein Admin schon Cutter zugeordnet hat)
export async function submitJob(jobId: string) {
  return run(async () => {
    const me = await requireUser();
    const job = await getJob(jobId);
    if (job.customerId !== me.customerId && me.role === "kunde") throw new Error("Keine Berechtigung.");
    const files = await db
      .select({ id: jobFiles.id })
      .from(jobFiles)
      .where(and(eq(jobFiles.jobId, jobId), eq(jobFiles.kind, "roh"), eq(jobFiles.uploaded, true)));
    // Kunden müssen Material mitschicken; Staff darf ohne Dateien anlegen (z. B. Material liegt schon in Frame.io)
    if (files.length === 0 && me.role === "kunde") throw new Error("Bitte mindestens eine Datei hochladen.");
    const assigned = (await cutterIdsOf(jobId)).length > 0;
    await changeStatus(jobId, "entwurf", assigned ? "warteschlange" : "todo", { submittedAt: new Date() }, "Projekt abgeschickt");
    await ensureFootageShare(job);
    refresh();
    return null;
  });
}

// ---------- Upload-Vorgänge: Lebenszeichen & Verwerfen ----------
// Solange im Browser ein Upload läuft, meldet er sich alle paar Minuten. Bleibt das 30 Minuten aus
// (Tab geschlossen, neu geladen, Rechner aus), räumt lib/cleanup.ts den Entwurf bzw. halbe Dateien weg.

export async function uploadHeartbeat(jobIds: string[]) {
  return run(async () => {
    const me = await requireUser();
    for (const jobId of jobIds.slice(0, 20)) {
      const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
      if (job && (await canSeeJob(me, job))) {
        await db.update(jobs).set({ updatedAt: new Date() }).where(eq(jobs.id, jobId));
      }
    }
    return null;
  });
}

// Upload-Vorgang verwerfen:
// - neues Projekt (noch Entwurf): Projekt samt Frame.io-Ordner und Dateien löschen
// - nachgereichtes Material: nur die eigenen, nicht fertig hochgeladenen Dateien entfernen
export async function discardUpload(jobId: string) {
  return run(async () => {
    const me = await requireUser();
    const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
    if (!job) return null; // schon weg (z. B. automatisch aufgeräumt)
    await assertCanSee(me, job);
    if (job.status === "entwurf") {
      if (job.frameioFolderId && !(await folderShared(job))) await deleteFolder(job.frameioFolderId).catch(deleteError);
      await db.delete(jobs).where(eq(jobs.id, jobId));
    } else {
      const pending = await db
        .select()
        .from(jobFiles)
        .where(and(eq(jobFiles.jobId, jobId), eq(jobFiles.uploaded, false), eq(jobFiles.uploadedBy, me.id)));
      for (const f of pending) {
        await deleteFile(f.frameioFileId).catch((e) => console.error("Halbe Datei nicht gelöscht:", e));
        await db.delete(jobFiles).where(eq(jobFiles.id, f.id));
      }
    }
    refresh();
    return null;
  });
}

// ---------- Cutter ----------

// To Dos → Wird jetzt gemacht: Projekt übernehmen und sofort loslegen
export async function claimJob(jobId: string) {
  return run(async () => {
    const me = await requireUser("cutter", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    assertNotPaused(job);
    await changeStatus(jobId, "todo", "in_arbeit", {}, "Jetzt starten");
    await addCutterRow(jobId, me.id);
    refresh();
    return null;
  });
}

// To Dos → Warteschlange: Projekt für sich reservieren, später starten
export async function reserveJob(jobId: string) {
  return run(async () => {
    const me = await requireUser("cutter", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    assertNotPaused(job);
    await changeStatus(jobId, "todo", "warteschlange", {}, "Reservieren");
    await addCutterRow(jobId, me.id);
    refresh();
    return null;
  });
}

// Warteschlange → Wird jetzt gemacht (nur zugeordnete Cutter oder Admins)
export async function startJob(jobId: string) {
  return run(async () => {
    await requireCutterOf(jobId);
    assertNotPaused(await getJob(jobId));
    await changeStatus(jobId, "warteschlange", "in_arbeit", {}, "Jetzt starten");
    refresh();
    return null;
  });
}

// Wird jetzt gemacht → zurück in die Warteschlange (Cutter bleibt zugeordnet)
export async function unstartJob(jobId: string) {
  return run(async () => {
    await requireCutterOf(jobId);
    await changeStatus(jobId, "in_arbeit", "warteschlange", {}, "Zurück in Warteschlange");
    refresh();
    return null;
  });
}

// Wird jetzt gemacht → Wartet auf Feedback
// Mit Link: Cutter fügt einen vorhandenen Review-Link ein.
// Ohne Link: der Link des zuletzt in der App hochgeladenen Videos wird genommen.
// Bei „Wartet auf Feedback“: neue Version nachgereicht – Status bleibt, Review-Link wird aktualisiert.
export async function submitForReview(jobId: string, reviewUrl?: string) {
  return run(async () => {
    const me = await requireCutterOf(jobId);
    const job = await getJob(jobId);
    assertNotPaused(job);
    let url = reviewUrl?.trim();
    if (!url) url = (await ensureReviewShare(job)) ?? undefined;
    if (!url) {
      const [latest] = await db
        .select({ url: jobFiles.frameioUrl })
        .from(jobFiles)
        .where(and(eq(jobFiles.jobId, jobId), eq(jobFiles.kind, "fertig"), eq(jobFiles.uploaded, true)))
        .orderBy(desc(jobFiles.createdAt))
        .limit(1);
      url = latest?.url ?? undefined;
    }
    if (!url || !/^https?:\/\//.test(url)) {
      throw new Error("Bitte das Video hochladen oder einen gültigen Review-Link einfügen.");
    }
    if (job.status === "feedback") {
      await db.update(jobs).set({ reviewUrl: url, updatedAt: new Date() }).where(eq(jobs.id, jobId));
      await logJob(jobId, "Neue Version eingereicht", null);
      await notify(job, me, "status", `${me.name} hat eine neue Version von „${job.title}“ hochgeladen`, undefined, new Set(), await adminIds());
    } else {
      await changeStatus(jobId, "in_arbeit", "feedback", { reviewUrl: url }, "Zur Review eingereicht");
    }
    refresh();
    return null;
  });
}

// Wartet auf Feedback → zurück in Arbeit: der Cutter nimmt seine Einreichung zurück (Review-Link bleibt)
export async function takeBackReview(jobId: string) {
  return run(async () => {
    const me = await requireCutterOf(jobId);
    const job = await getJob(jobId);
    await changeStatus(jobId, "feedback", "in_arbeit", {}, "Zurückgenommen");
    await notify(job, me, "status", `${me.name} hat „${job.title}“ zurückgenommen`, undefined, new Set(), await adminIds());
    refresh();
    return null;
  });
}

// Weiteren Cutter zum Projekt hinzufügen (Admin oder bereits zugeordneter Cutter).
// Ein To-do mit zugeordnetem Cutter wandert direkt in die Warteschlange.
export async function addCutter(jobId: string, cutterId: string) {
  return run(async () => {
    await requireCutterOf(jobId);
    const [c] = await db.select({ role: user.role }).from(user).where(eq(user.id, cutterId));
    if (!c || (c.role !== "cutter" && c.role !== "admin")) throw new Error("Kein Cutter.");
    const job = await getJob(jobId);
    if (job.status === "todo") assertNotPaused(job);
    await addCutterRow(jobId, cutterId);
    await logJob(jobId, "Cutter hinzugefügt", await userName(cutterId));
    if (job.status === "todo") await changeStatus(jobId, "todo", "warteschlange", {}, "Cutter zugewiesen");
    refresh();
    return null;
  });
}

// Eigene Verfügbarkeit umschalten (Admins dürfen das für alle)
export async function setActive(userId: string, active: boolean) {
  return run(async () => {
    const me = await requireUser("cutter", "admin");
    if (me.role !== "admin" && me.id !== userId) {
      throw new Error("Du kannst nur deine eigene Verfügbarkeit ändern.");
    }
    await db.update(user).set({ active }).where(eq(user.id, userId));
    refresh();
    return null;
  });
}

// Review-Link nachträglich ändern (Admin oder zugeordneter Cutter)
export async function updateReviewUrl(jobId: string, reviewUrl: string) {
  return run(async () => {
    await requireCutterOf(jobId);
    const url = reviewUrl.trim();
    if (url && !/^https?:\/\//.test(url)) throw new Error("Bitte einen gültigen Link einfügen.");
    await db
      .update(jobs)
      .set({ reviewUrl: url || null })
      .where(eq(jobs.id, jobId));
    await logJob(jobId, url ? "Review-Link geändert" : "Review-Link entfernt", url || null);
    refresh();
    return null;
  });
}

// ---------- Admin ----------

// Wartet auf Feedback → zurück in die Warteschlange des Cutters (Feedback steht als Kommentar in Frame.io)
export async function sendBack(jobId: string) {
  return run(async () => {
    await requireUser("admin");
    await changeStatus(jobId, "feedback", "warteschlange", {}, "Zurück in Warteschlange");
    refresh();
    return null;
  });
}

// Wartet auf Feedback → Ready to post
export async function markReady(jobId: string) {
  return run(async () => {
    await requireUser("admin");
    await changeStatus(jobId, "feedback", "ready_to_post", {}, "Ready to post");
    refresh();
    return null;
  });
}

// Wartet auf Feedback → an den Kunden zur Abnahme (Kunde sieht dann Video und Review-Link)
export async function sendToClient(jobId: string) {
  return run(async () => {
    const me = await requireUser("admin");
    const job = await getJob(jobId);
    // Kunde ohne Nutzer: niemand kann abnehmen → direkt Ready to post
    if ((await memberIds(job.customerId)).length === 0) {
      await changeStatus(jobId, "feedback", "ready_to_post", {}, "Ready to post");
      refresh();
      return null;
    }
    await changeStatus(jobId, "feedback", "feedback_client", {}, "An Kunden schicken");
    await notify(job, me, "status", `Dein Video „${job.title}“ ist fertig – bitte ansehen und freigeben`, undefined, new Set(), [
      job.customerId,
    ]);
    refresh();
    return null;
  });
}

// Kunden-Feedback: Kunde (oder Admin) gibt frei → Ready to post
export async function clientApprove(jobId: string) {
  return run(async () => {
    const me = await requireUser();
    const job = await getJob(jobId);
    if (me.role === "cutter") throw new Error("Keine Berechtigung.");
    if (me.role === "kunde" && job.customerId !== me.customerId) throw new Error("Keine Berechtigung.");
    await changeStatus(jobId, "feedback_client", "ready_to_post", {}, me.role === "kunde" ? "Video freigeben" : "Ready to post");
    const to = [...(await cutterIdsOf(jobId)), ...(await adminIds()), job.customerId];
    await notify(job, me, "status", `${me.name} hat „${job.title}“ freigegeben`, undefined, new Set(), to);
    refresh();
    return null;
  });
}

// Kunden-Feedback: Kunde (oder Admin) schickt zurück → Warteschlange des Cutters.
// Der Änderungswunsch wird als Kommentar gespeichert.
export async function clientRequestChanges(jobId: string, note: string) {
  return run(async () => {
    const me = await requireUser();
    const job = await getJob(jobId);
    if (me.role === "cutter") throw new Error("Keine Berechtigung.");
    if (me.role === "kunde" && job.customerId !== me.customerId) throw new Error("Keine Berechtigung.");
    const text = note.trim();
    if (text.length > 5000) throw new Error("Der Text ist zu lang (max. 5000 Zeichen).");
    await changeStatus(
      jobId,
      "feedback_client",
      "warteschlange",
      {},
      me.role === "kunde" ? "Zurückschicken" : "Zurück in Warteschlange",
    );
    if (text) await db.insert(jobComments).values({ id: randomUUID(), jobId, authorId: me.id, body: text });
    const preview = text.length > 80 ? `${text.slice(0, 80)} …` : text;
    const to = [...(await cutterIdsOf(jobId)), ...(await adminIds()), job.customerId];
    await notify(
      job,
      me,
      "status",
      `${me.name} möchte Änderungen an „${job.title}“${preview ? `: „${preview}“` : ""}`,
      undefined,
      new Set(),
      to,
    );
    refresh();
    return null;
  });
}

// Ready to post → Online
export async function markOnline(jobId: string) {
  return run(async () => {
    await requireUser("admin");
    // Online gehen ohne Datum = heute veröffentlicht
    const job = await getJob(jobId);
    await changeStatus(
      jobId,
      "ready_to_post",
      "online",
      job.publishDate ? {} : { publishDate: todayVienna() },
      "Als online markieren",
    );
    await nameReviewFolder(jobId, true);
    refresh();
    return null;
  });
}

// Briefing nachträglich bearbeiten (in jedem Status): Admins und der Cutter, der das Projekt angelegt hat.
// Neuer Titel → Frame.io-Ordner wird mit umbenannt (nicht bei Ordnern, die sich Teile wie „Teil 2“ teilen).
export type JobDetailsInput = {
  title: string;
  content: string;
  specialNotes: string;
  internalNotes?: string; // fehlt (Kunden, Kundenansicht) → bleibt unverändert
  platforms: string[];
  videoLength: string;
  materialLink: string;
};
export async function updateJobDetails(jobId: string, input: JobDetailsInput) {
  return run(async () => {
    const me = await requireUser("kunde", "cutter", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    if (me.role !== "admin" && job.createdBy !== me.id) {
      throw new Error("Bearbeiten können nur Admins und wer das Projekt angelegt hat.");
    }
    if (me.role === "kunde" && job.status === "online") {
      throw new Error("Das Projekt ist online und kann nicht mehr bearbeitet werden.");
    }
    const title = input.title.trim();
    const content = input.content.trim();
    const specialNotes = input.specialNotes.trim();
    if (!title || !content || !specialNotes) throw new Error("Bitte Titel, Inhalt und Besonderheiten ausfüllen.");
    if (title.length > 200) throw new Error("Der Titel ist zu lang (max. 200 Zeichen).");
    // Besonderheiten intern: Kunden sehen und ändern sie nie
    const internalNotes =
      me.role === "kunde" || input.internalNotes === undefined ? (job.internalNotes ?? "") : input.internalNotes.trim();
    if (content.length > 10000 || specialNotes.length > 10000 || internalNotes.length > 10000) {
      throw new Error("Der Text ist zu lang.");
    }
    const platforms = [...new Set(input.platforms.map((p) => p.trim()).filter(Boolean))];
    if (platforms.length === 0) throw new Error("Bitte mindestens eine Plattform auswählen.");
    const lengths = VIDEO_LENGTHS[job.format] ?? [];
    // Ehemalige Clipping-Projekte haben keine Länge – leer lassen ist dort weiter erlaubt
    const keepsEmptyLength = input.videoLength === "" && !job.videoLength;
    if (lengths.length > 0 && !keepsEmptyLength && !lengths.includes(input.videoLength)) {
      throw new Error("Bitte eine Videolänge auswählen.");
    }
    let materialLink = input.materialLink.trim();
    if (materialLink.length > 500) throw new Error("Der Link ist zu lang.");
    if (materialLink && !/^https?:\/\//i.test(materialLink)) materialLink = `https://${materialLink}`;
    if (materialLink && !URL.canParse(materialLink)) throw new Error("Bitte einen gültigen Link eingeben.");

    await db
      .update(jobs)
      .set({
        title,
        content,
        specialNotes,
        internalNotes: internalNotes || null,
        platform: platforms.join(", "),
        videoLength: lengths.length > 0 ? input.videoLength : "",
        materialLink: materialLink || null,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, jobId));

    const changed = [
      title !== job.title && "Titel",
      platforms.join(", ") !== job.platform && "Plattformen",
      (lengths.length > 0 ? input.videoLength : "") !== (job.videoLength ?? "") && "Videolänge",
      content !== job.content && "Inhalt",
      specialNotes !== job.specialNotes && "Besonderheiten",
      (internalNotes || null) !== (job.internalNotes || null) && "Besonderheiten intern",
      (materialLink || null) !== job.materialLink && "Material-Link",
    ].filter(Boolean);
    if (changed.length) await logJob(jobId, "Briefing bearbeitet", changed.join(", "), me.id);

    if (title !== job.title && job.frameioFolderId && !(await folderShared(job))) {
      const [c] = await db.select({ name: customers.name }).from(customers).where(eq(customers.id, job.customerId));
      await renameFolder(job.frameioFolderId, `${c?.name ?? ""} – ${title}`).catch((e) =>
        console.error("[Frame.io] Ordner nicht umbenannt:", e),
      );
    }
    refresh();
    return null;
  });
}

// Status frei setzen (z. B. Storniert)
export async function setStatus(jobId: string, status: string) {
  return run(async () => {
    await requireUser("admin");
    if (!(STATUSES as readonly string[]).includes(status)) throw new Error("Unbekannter Status.");
    const before = await getJob(jobId);
    const goesOnline = status === "online" && before.status !== "online";
    await db
      .update(jobs)
      .set({
        status,
        ...(goesOnline && !before.publishDate ? { publishDate: todayVienna() } : {}),
        ...(goesOnline ? { onlineAt: new Date() } : {}),
        ...(status !== "online" && before.status === "online" ? { onlineAt: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, jobId));
    if (status !== before.status) await logJob(jobId, "Status geändert", statusChange(before.status, status));
    if (goesOnline) await nameReviewFolder(jobId, true);
    if (status !== "online" && before.status === "online") await nameReviewFolder(jobId, false);
    refresh();
    return null;
  });
}

export async function setFormat(jobId: string, format: string) {
  return run(async () => {
    await requireUser("admin");
    if (!FORMATS.some((f) => f.value === format)) throw new Error("Unbekanntes Format.");
    const before = await getJob(jobId);
    await db.update(jobs).set({ format, updatedAt: new Date() }).where(eq(jobs.id, jobId));
    const label = (v: string) => FORMATS.find((f) => f.value === v)?.label ?? v;
    if (before.format !== format) await logJob(jobId, "Format geändert", `${label(before.format)} → ${label(format)}`);
    refresh();
    return null;
  });
}

// Abgerechnet (Cutter) an/aus
// which: "cutter" = Leistung des Cutters abgerechnet, "kunde" = gegenüber dem Kunden abgerechnet
export async function setBilled(jobId: string, value: boolean, which: "cutter" | "kunde" = "cutter") {
  return run(async () => {
    await requireUser("admin");
    await db
      .update(jobs)
      .set(which === "kunde" ? { billedCustomer: value } : { billed: value })
      .where(eq(jobs.id, jobId));
    await logJob(jobId, "Abgerechnet", `${which === "kunde" ? "Kunde" : "Cutter"}: ${value ? "Ja" : "Nein"}`);
    refresh();
    return null;
  });
}

// Abrechnung für mehrere Projekte auf einmal (Mehrfachauswahl in den Tabellen)
export async function setBilledMany(jobIds: string[], value: boolean, which: "cutter" | "kunde" = "cutter") {
  return run(async () => {
    await requireUser("admin");
    const ids = [...new Set(jobIds)].slice(0, 1000);
    if (ids.length === 0) return null;
    const column = which === "kunde" ? jobs.billedCustomer : jobs.billed;
    const changed = await db
      .update(jobs)
      .set(which === "kunde" ? { billedCustomer: value } : { billed: value })
      .where(and(inArray(jobs.id, ids), ne(column, value)))
      .returning({ id: jobs.id });
    for (const { id } of changed) {
      await logJob(id, "Abgerechnet", `${which === "kunde" ? "Kunde" : "Cutter"}: ${value ? "Ja" : "Nein"}`);
    }
    refresh();
    return null;
  });
}

// Mehrfachauswahl in den Tabellen: einen Cutter bei mehreren Projekten auf einmal hinzufügen/entfernen.
// Projekte mit angefragter Stornierung im To-do werden beim Hinzufügen übersprungen (wie beim einzelnen Zuweisen).
export async function addCutterMany(jobIds: string[], cutterId: string) {
  return run(async () => {
    await requireUser("admin");
    const [c] = await db.select({ role: user.role }).from(user).where(eq(user.id, cutterId));
    if (!c || (c.role !== "cutter" && c.role !== "admin")) throw new Error("Kein Cutter.");
    const ids = [...new Set(jobIds)].slice(0, 500);
    if (ids.length === 0) return { skipped: 0 };
    const [rows, existing, name] = await Promise.all([
      db.select().from(jobs).where(inArray(jobs.id, ids)),
      db
        .select({ jobId: jobCutters.jobId })
        .from(jobCutters)
        .where(and(inArray(jobCutters.jobId, ids), eq(jobCutters.userId, cutterId))),
      userName(cutterId),
    ]);
    const has = new Set(existing.map((e) => e.jobId));
    let skipped = 0;
    for (const job of rows) {
      if (has.has(job.id)) continue;
      if (job.status === "todo" && job.cancelRequestedAt) {
        skipped++;
        continue;
      }
      await addCutterRow(job.id, cutterId);
      await logJob(job.id, "Cutter hinzugefügt", name);
      if (job.status === "todo") await changeStatus(job.id, "todo", "warteschlange", {}, "Cutter zugewiesen");
    }
    refresh();
    return { skipped };
  });
}

export async function removeCutterMany(jobIds: string[], cutterId: string) {
  return run(async () => {
    await requireUser("admin");
    const ids = [...new Set(jobIds)].slice(0, 500);
    if (ids.length === 0) return { skipped: 0 };
    const removed = await db
      .delete(jobCutters)
      .where(and(inArray(jobCutters.jobId, ids), eq(jobCutters.userId, cutterId)))
      .returning({ jobId: jobCutters.jobId });
    const name = await userName(cutterId);
    for (const { jobId } of removed) await logJob(jobId, "Cutter entfernt", name);
    await backToTodoIfNoCutter(removed.map((r) => r.jobId));
    refresh();
    return { skipped: 0 };
  });
}

export async function removeCutter(jobId: string, cutterId: string) {
  return run(async () => {
    await requireUser("admin");
    await db.delete(jobCutters).where(and(eq(jobCutters.jobId, jobId), eq(jobCutters.userId, cutterId)));
    await logJob(jobId, "Cutter entfernt", await userName(cutterId));
    await backToTodoIfNoCutter([jobId]);
    refresh();
    return null;
  });
}

// ---------- Admin oder Kunde ----------

// Veröffentlichungsdatum setzen ("YYYY-MM-DD" oder leer zum Entfernen)
export async function setPublishDate(jobId: string, date: string) {
  return run(async () => {
    const me = await requireUser("kunde", "admin");
    const job = await getJob(jobId);
    if (me.role !== "admin" && job.customerId !== me.customerId) throw new Error("Keine Berechtigung.");
    // Admins planen frei; Kunden tragen ihr Datum ein, sobald das Video freigegeben ist
    if (me.role !== "admin" && !CUSTOMER_DATE_STATUSES.includes(job.status)) {
      throw new Error("Ein Datum kann erst ab „Ready to post“ eingetragen werden.");
    }
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Ungültiges Datum.");
    await db
      .update(jobs)
      .set({ publishDate: date || null })
      .where(eq(jobs.id, jobId));
    if ((job.publishDate ?? "") !== date) {
      await logJob(jobId, "Veröffentlichung geändert", date ? date.split("-").reverse().join(".") : "entfernt");
    }
    refresh();
    return null;
  });
}

// ---------- Kommentare & Inbox ----------

// Inbox-Texte, die ein Kommentar erzeugt (zum Anpassen/Entfernen beim Bearbeiten/Löschen)
function preview(body: string) {
  const text = stripMarkdown(toPlain(body));
  return text.length > 80 ? `${text.slice(0, 80)} …` : text;
}
function commentNotice(authorName: string, body: string) {
  return `${authorName}: „${preview(body)}“`;
}
function mentionNotice(authorName: string, body: string) {
  return `${authorName} hat dich erwähnt: „${preview(body)}“`;
}

// Erwähnungen prüfen: nur Personen, die man in diesem Projekt erwähnen darf (sonst bleibt es normaler Text)
async function cleanMentions(job: Job, me: { id: string; role: string }, body: string) {
  const allowed = new Set((await mentionCandidates(job, me)).map((p) => p.id));
  const text = keepAllowedMentions(body, allowed);
  return { text, ids: mentionIds(text).filter((id) => id !== me.id) };
}

async function notifyMentions(job: Job, me: { id: string; name: string }, ids: string[], body: string) {
  if (ids.length === 0) return;
  await db.insert(notifications).values(
    ids.map((userId) => ({
      id: randomUUID(),
      userId,
      jobId: job.id,
      type: "mention",
      text: mentionNotice(me.name, body),
      actorId: me.id,
    })),
  );
}

function checkCommentText(body: string) {
  const plain = toPlain(body).trim();
  if (!plain) throw new Error("Bitte einen Kommentar eingeben.");
  if (plain.length > 5000) throw new Error("Der Kommentar ist zu lang (max. 5000 Zeichen).");
}

// Kommentar am Projekt schreiben – landet bei den Beteiligten in der Inbox.
// Mit @ erwähnte Personen bekommen eine eigene Meldung („… hat dich erwähnt“), auch Admins.
export async function addComment(jobId: string, body: string) {
  return run(async () => {
    const me = await requireUser();
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    checkCommentText(body);
    const { text, ids } = await cleanMentions(job, me, body.trim());
    await db.insert(jobComments).values({ id: randomUUID(), jobId, authorId: me.id, body: text });
    await notifyMentions(job, me, ids, text);
    // Mit Erwähnung ist der Kommentar privat → keine allgemeine Kommentar-Meldung
    if (!isPrivateComment(text)) await notify(job, me, "comment", commentNotice(me.name, text), undefined, new Set(ids));
    refresh();
    return null;
  });
}

async function getComment(commentId: string) {
  const [c] = await db.select().from(jobComments).where(eq(jobComments.id, commentId));
  if (!c) throw new Error("Kommentar nicht gefunden.");
  return c;
}

// Inbox-Meldungen eines Kommentars (normale + Erwähnungen) finden
function noticesOf(jobId: string, authorId: string, authorName: string, body: string, type: "comment" | "mention") {
  return and(
    eq(notifications.jobId, jobId),
    eq(notifications.type, type),
    eq(notifications.actorId, authorId),
    eq(notifications.text, type === "comment" ? commentNotice(authorName, body) : mentionNotice(authorName, body)),
  );
}

// Eigenen Kommentar bearbeiten – wird mit „bearbeitet“ gekennzeichnet.
// Neu Erwähnte werden benachrichtigt, entfernte Erwähnungen verschwinden aus deren Inbox.
export async function editComment(commentId: string, body: string) {
  return run(async () => {
    const me = await requireUser();
    const c = await getComment(commentId);
    if (c.authorId !== me.id) throw new Error("Nur der Verfasser kann den Kommentar bearbeiten.");
    const job = await getJob(c.jobId);
    await assertCanSee(me, job);
    checkCommentText(body);
    const { text, ids } = await cleanMentions(job, me, body.trim());
    if (text === c.body) return null;
    await db.update(jobComments).set({ body: text, editedAt: new Date() }).where(eq(jobComments.id, commentId));

    const before = new Set(mentionIds(c.body));
    const added = ids.filter((id) => !before.has(id));
    const removed = [...before].filter((id) => !ids.includes(id));
    // Bestehende Meldungen zeigen den neuen Text – wird der Kommentar privat, verschwinden die allgemeinen Meldungen
    if (isPrivateComment(text)) {
      await db.delete(notifications).where(noticesOf(c.jobId, me.id, me.name, c.body, "comment"));
    } else {
      await db
        .update(notifications)
        .set({ text: commentNotice(me.name, text) })
        .where(noticesOf(c.jobId, me.id, me.name, c.body, "comment"));
      if (isPrivateComment(c.body)) await notify(job, me, "comment", commentNotice(me.name, text), undefined, new Set(ids));
    }
    if (removed.length) {
      await db
        .delete(notifications)
        .where(and(noticesOf(c.jobId, me.id, me.name, c.body, "mention"), inArray(notifications.userId, removed)));
    }
    await db
      .update(notifications)
      .set({ text: mentionNotice(me.name, text) })
      .where(noticesOf(c.jobId, me.id, me.name, c.body, "mention"));
    await notifyMentions(job, me, added, text);
    refresh();
    return null;
  });
}

// Kommentar löschen – der Verfasser selbst oder ein Admin
export async function deleteComment(commentId: string) {
  return run(async () => {
    const me = await requireUser();
    const c = await getComment(commentId);
    if (c.authorId !== me.id && me.role !== "admin") throw new Error("Keine Berechtigung.");
    await assertCanSee(me, await getJob(c.jobId));
    await db.delete(jobComments).where(eq(jobComments.id, commentId));
    // Zugehörige Inbox-Einträge (normale + Erwähnungen) mit entfernen
    if (c.authorId) {
      const [author] = await db.select({ name: user.name }).from(user).where(eq(user.id, c.authorId));
      if (author) {
        await db
          .delete(notifications)
          .where(
            or(
              noticesOf(c.jobId, c.authorId, author.name, c.body, "comment"),
              noticesOf(c.jobId, c.authorId, author.name, c.body, "mention"),
            ),
          );
      }
    }
    refresh();
    return null;
  });
}

// Projekt geöffnet → alle Benachrichtigungen dazu als gelesen markieren
export async function markJobRead(jobId: string) {
  return run(async () => {
    const me = await requireUser();
    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, me.id), eq(notifications.jobId, jobId), isNull(notifications.readAt)))
      .returning({ id: notifications.id });
    if (updated.length > 0) refresh();
    return null;
  });
}

export async function markAllRead() {
  return run(async () => {
    const me = await requireUser();
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, me.id), isNull(notifications.readAt)));
    refresh();
    return null;
  });
}

// ---------- Duplizieren ("Teil 2") ----------

// Neues Projekt mit gleichem Briefing und Rohmaterial – jeder Clip einzeln abrechenbar
export async function duplicateJob(jobId: string, title?: string) {
  return run(async () => {
    const me = await requireUser("cutter", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    if (job.status === "entwurf") throw new Error("Das Projekt wird noch hochgeladen.");
    const newTitle = (title ?? "").trim() || (await nextPartTitle(job));
    const id = randomUUID();
    await db.insert(jobs).values({
      id,
      customerId: job.customerId,
      title: newTitle,
      format: job.format,
      platform: job.platform,
      videoLength: job.videoLength,
      content: job.content,
      specialNotes: job.specialNotes,
      internalNotes: job.internalNotes,
      status: "todo",
      // gleicher Frame.io-Ordner und gleiches Rohmaterial, eigener Review-Ordner beim ersten Upload
      frameioFolderId: job.frameioFolderId,
      frameioFolderUrl: job.frameioFolderUrl,
      footageShareId: job.footageShareId,
      footageShareUrl: job.footageShareUrl,
      rawFolderId: job.rawFolderId,
      onlineFolderId: job.onlineFolderId,
      parentJobId: job.parentJobId ?? job.id,
      submittedAt: new Date(),
      createdBy: me.id
    });
    // Rohmaterial wird nicht kopiert: alle Teile zeigen die Dateien aus dem gemeinsamen Raw-Ordner (lib/queries.ts)
    await logJob(id, "Projekt dupliziert", `aus „${job.title}“`, me.id);
    await logJob(jobId, "Weiterer Teil angelegt", `„${newTitle}“`, me.id);
    refresh();
    return { jobId: id, title: newTitle };
  });
}

// ---------- Löschen (nur in To-do) & Stornierung ----------

const DELETABLE = ["entwurf", "todo"];
const CANCELLABLE = ["warteschlange", "in_arbeit", "feedback", "feedback_client"];

// Ganzes Projekt löschen – inkl. Ordner in Frame.io (außer ein Duplikat nutzt ihn noch)
// Projekt löschen: Kunden nur in „To Dos“ (danach Stornierung anfragen), Admins in jedem Status.
// Frame.io: der Projektordner samt Inhalt wird gelöscht – teilt er sich ihn mit anderen Teilen („Teil 2“),
// bleibt er stehen und nur der eigene Review-Ordner dieses Teils verschwindet.
export async function deleteJob(jobId: string) {
  return run(async () => {
    const me = await requireUser("kunde", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    if (me.role !== "admin" && !DELETABLE.includes(job.status)) {
      throw new Error("Löschen geht nur in „To Dos“. Danach kannst du eine Stornierung anfragen.");
    }
    if (job.frameioFolderId && !(await folderShared(job))) {
      await deleteFolder(job.frameioFolderId).catch(deleteError);
    } else {
      // Ordner wird von anderen Teilen weiter genutzt: dort nachgereichtes Rohmaterial einem anderen Teil zuordnen
      const sibling = (await familyOf(job)).find((j) => j.id !== job.id);
      if (sibling) {
        await db
          .update(jobFiles)
          .set({ jobId: sibling.id })
          .where(and(eq(jobFiles.jobId, jobId), eq(jobFiles.kind, "roh")));
      }
      if (job.reviewFolderId) {
        const sharedReview = await db
          .select({ id: jobs.id })
          .from(jobs)
          .where(and(eq(jobs.reviewFolderId, job.reviewFolderId), ne(jobs.id, job.id)));
        if (sharedReview.length === 0) await deleteFolder(job.reviewFolderId).catch(deleteError);
      }
    }
    await db.delete(jobs).where(eq(jobs.id, jobId));
    refresh();
    return null;
  });
}

// Einzelne Rohdatei löschen (Kunden nur solange kein Teil in Bearbeitung ist, Admins jederzeit) – verschwindet bei Original und Duplikaten
export async function deleteJobFile(fileRowId: string) {
  return run(async () => {
    const me = await requireUser("kunde", "admin");
    const [file] = await db.select().from(jobFiles).where(eq(jobFiles.id, fileRowId));
    if (!file) throw new Error("Datei nicht gefunden.");
    const job = await getJob(file.jobId);
    await assertCanSee(me, job);
    if (file.kind !== "roh") throw new Error("Nur Rohmaterial kann gelöscht werden.");
    const family = await familyOf(job);
    // Admins dürfen jederzeit löschen
    const busy = me.role === "admin" ? undefined : family.find((j) => !DELETABLE.includes(j.status));
    if (busy) {
      throw new Error(
        family.length === 1
          ? "Dateien lassen sich nur in „To Dos“ löschen."
          : `„${busy.title}“ nutzt dieses Material schon – löschen geht nicht mehr.`,
      );
    }
    await deleteFile(file.frameioFileId).catch(deleteError);
    // Alle Einträge dieser Datei entfernen (auch ältere Kopien bei Duplikaten)
    await db.delete(jobFiles).where(
      and(
        eq(jobFiles.frameioFileId, file.frameioFileId),
        inArray(
          jobFiles.jobId,
          family.map((j) => j.id),
        ),
      ),
    );
    await logJob(file.jobId, "Datei gelöscht", file.name, me.id);
    refresh();
    return null;
  });
}

// Kunde fragt Stornierung an → Cutter wird informiert, Arbeit pausiert, Admins entscheiden
export async function requestCancel(jobId: string, reason: string) {
  return run(async () => {
    const me = await requireUser("kunde", "admin");
    const job = await getJob(jobId);
    await assertCanSee(me, job);
    if (!CANCELLABLE.includes(job.status)) throw new Error("In diesem Status kann keine Stornierung angefragt werden.");
    if (job.cancelRequestedAt) throw new Error("Eine Stornierung ist bereits angefragt.");
    const why = reason.trim();
    await db
      .update(jobs)
      .set({ cancelRequestedAt: new Date(), cancelRequestedBy: me.id, cancelReason: why || null, updatedAt: new Date() })
      .where(eq(jobs.id, jobId));
    await logJob(jobId, "Stornierung angefragt", why || null, me.id);
    await notify(
      job,
      me,
      "storno_request",
      `${me.name} möchte „${job.title}“ stornieren – Arbeit bitte pausieren${why ? `. Grund: ${why}` : ""}`,
    );
    refresh();
    return null;
  });
}

// Admin entscheidet: stornieren oder weitermachen
export async function decideCancel(jobId: string, approve: boolean) {
  return run(async () => {
    const me = await requireUser("admin");
    const job = await getJob(jobId);
    if (!job.cancelRequestedAt) throw new Error("Es liegt keine Storno-Anfrage vor.");
    await db
      .update(jobs)
      .set({
        status: approve ? "storniert" : job.status,
        cancelRequestedAt: null,
        cancelRequestedBy: null,
        updatedAt: new Date(),
      })
      .where(eq(jobs.id, jobId));
    await logJob(
      jobId,
      approve ? "Stornierung bestätigt" : "Stornierung abgelehnt",
      approve ? statusChange(job.status, "storniert") : null,
      me.id,
    );
    await notify(
      job,
      me,
      "storno_decision",
      approve ? `„${job.title}“ wurde storniert.` : `Stornierung von „${job.title}“ abgelehnt – die Arbeit geht weiter.`,
    );
    refresh();
    return null;
  });
}

// Vorschau lädt auch nach 2 Min. nicht: Grund ins Server-Log schreiben (Fehlersuche)
export async function reportVideoIssue(fileId: string, detail: string) {
  return run(async () => {
    const me = await requireUser();
    const clean = (s: string, max: number) => String(s).replace(/[\r\n\t]+/g, " ").slice(0, max);
    console.warn(`[Vorschau] Datei ${clean(fileId, 64)} lädt nicht – ${clean(detail, 200)} – ${me.name} (${me.role})`);
    return null;
  });
}
