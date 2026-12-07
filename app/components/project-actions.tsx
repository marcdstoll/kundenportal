"use client";

// Interaktive Bausteine im Projekt-Panel (laufen im Browser).
// Jeder ruft eine Server Action auf; die Seite aktualisiert sich danach von selbst (refresh() im Server).

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  addComment,
  deleteComment,
  editComment,
  decideCancel,
  deleteJob,
  deleteJobFile,
  duplicateJob,
  markJobRead,
  requestCancel,
  clientApprove,
  clientRequestChanges,
  type Result,
} from "@/app/actions";
import { ACCEPT, ALLOWED_LABEL, filterAllowed } from "@/lib/file-types";
import { startNachreichen, useUploads } from "@/lib/upload-manager";
import { UploadOverview } from "./upload-tree";
import { DROP_ACTIVE, useFileDrop } from "@/lib/file-drop";
import { Avatar, buttonPrimary, buttonSecondary, inputField } from "./ui";
import { MentionInput, type MentionInputHandle } from "./mention-input";
import { encodeMentions, toEditable, type MentionPerson } from "@/lib/mentions";
import { ConfirmDialog } from "./confirm-dialog";
import { RichText } from "./rich-text";
import { FormatField } from "@/app/components/format-field";

function ErrorText({ error }: { error: string | null }) {
  return error ? <p className="text-sm text-danger">{error}</p> : null;
}

// Beim Öffnen des Projekts: Inbox-Einträge dazu als gelesen markieren.
// Bewusst im Browser (useEffect) – so zählt nur wirklich geöffnet, nicht schon das Vorladen eines Links.
export function MarkRead({ jobId }: { jobId: string }) {
  useEffect(() => {
    markJobRead(jobId);
  }, [jobId]);
  return null;
}

// ---------- Material nachreichen ----------
// Läuft über den Upload-Manager: geht beim Schließen des Projekts oder Seitenwechsel nicht verloren.

export function AddFiles({
  jobId,
  title,
  label = "Material nachreichen",
}: {
  jobId: string;
  title: string;
  label?: string;
}) {
  const [inputKey, setInputKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const running = useUploads().some(
    (v) => v.jobId === jobId && v.kind === "nachreichen" && (v.status === "laeuft" || v.status === "wartet"),
  );

  // Aus „Auswählen“ oder per Drag & Drop – unerlaubte Dateien still aussortieren, Hinweis nur, wenn nichts übrig bleibt
  const pick = (picked: File[]) => {
    const { allowed } = filterAllowed(picked);
    setError(picked.length > 0 && allowed.length === 0 ? `Dieser Dateityp wird nicht unterstützt.` : null);
    if (allowed.length) startNachreichen(jobId, title, allowed);
    setInputKey((k) => k + 1);
  };
  const drop = useFileDrop(pick);

  return (
    <div className="space-y-2">
      <label
        {...drop.props}
        className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-line px-3 py-2.5 text-sm transition-colors hover:bg-raised/50 ${drop.active ? DROP_ACTIVE : ""}`}
      >
        <span aria-hidden>＋</span>
        {running ? "Weitere Dateien hinzufügen" : label}
        <input
          key={inputKey}
          type="file"
          multiple
          accept={ACCEPT}
          className="sr-only"
          onChange={(e) => pick(Array.from(e.target.files ?? []))}
        />
      </label>
      <p className="text-xs text-muted">Erlaubt: {ALLOWED_LABEL}</p>
      <UploadOverview jobId={jobId} kind="nachreichen" />
      <ErrorText error={error} />
    </div>
  );
}

// ---------- Löschen ----------

export function DeleteFileButton({ fileId, name }: { fileId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        title={`„${name}“ löschen`}
        aria-label={`„${name}“ löschen`}
        onClick={() => {
          setError(null);
          setOpen(true);
        }}
        className="shrink-0 rounded px-1.5 text-muted hover:bg-danger/10 hover:text-danger"
      >
        ✕
      </button>
      <ConfirmDialog
        open={open}
        title="Datei löschen?"
        message={
          <>
            „<b className="text-text">{name}</b>“ wird endgültig gelöscht.
          </>
        }
        confirmLabel="Löschen"
        busy={busy}
        error={error}
        onCancel={() => setOpen(false)}
        onConfirm={async () => {
          setBusy(true);
          const res = await deleteJobFile(fileId);
          setBusy(false);
          if (!res.ok) return setError(res.error);
          setOpen(false);
          router.refresh();
        }}
      />
    </>
  );
}

// Rückfrage „Projekt löschen?“ – genutzt vom Knopf im Projekt-Panel und vom Rechtsklick-Menü
export function DeleteJobDialog({
  open,
  jobId,
  title,
  onCancel,
  onDeleted,
}: {
  open: boolean;
  jobId: string;
  title: string;
  onCancel: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <ConfirmDialog
      open={open}
      title="Projekt löschen?"
      message={
        <>
          Bist du sicher? „<b className="text-text">{title}</b>“ wird endgültig gelöscht, mit allen dazugehörigen Dateien. Das lässt sich nicht rückgängig machen.
        </>
      }
      confirmLabel="Endgültig löschen"
      busy={busy}
      error={error}
      onCancel={() => {
        setError(null);
        onCancel();
      }}
      onConfirm={async () => {
        setBusy(true);
        setError(null);
        const res = await deleteJob(jobId);
        setBusy(false);
        if (!res.ok) return setError(res.error);
        onDeleted();
      }}
    />
  );
}

export function DeleteJobButton({ jobId, title, afterHref }: { jobId: string; title: string; afterHref: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full rounded-md border border-danger/40 px-3 py-2 text-sm text-danger transition-colors hover:bg-danger/10"
      >
        Projekt löschen
      </button>
      <DeleteJobDialog
        open={open}
        jobId={jobId}
        title={title}
        onCancel={() => setOpen(false)}
        onDeleted={() => {
          setOpen(false);
          router.push(afterHref);
        }}
      />
    </>
  );
}

// ---------- Kommentare ----------

export function CommentForm({
  jobId,
  people,
  showEmail,
}: {
  jobId: string;
  people: MentionPerson[];
  showEmail?: boolean;
}) {
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState<MentionPerson[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<MentionInputHandle>(null);

  async function send() {
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    const res = await addComment(jobId, encodeMentions(text, mentions));
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setText("");
    setMentions([]);
    ref.current?.focus();
  }

  return (
    <div className="space-y-2">
      <MentionInput
        ref={ref}
        value={text}
        mentions={mentions}
        people={people}
        showEmail={showEmail}
        placeholder={people.length ? "Kommentar schreiben … (@ erwähnt jemanden)" : "Kommentar schreiben …"}
        disabled={busy}
        onChange={(value, next) => {
          setText(value);
          setMentions(next);
        }}
      />
      <div className="flex items-center justify-between gap-3">
        <ErrorText error={error} />
        <button type="button" disabled={busy || !text.trim()} onClick={send} className={`${buttonPrimary} ml-auto`}>
          Senden
        </button>
      </div>
    </div>
  );
}

export type JobCommentView = {
  id: string;
  body: string; // mit Erwähnungs-Tokens
  author: string;
  avatarName: string;
  avatarId: string | null;
  role: string | null;
  createdAt: string;
  editedAt: string | null;
  canEdit: boolean;
  canDelete: boolean;
};

// Ein Kommentar im Verlauf – mit Bearbeiten (Verfasser) und Löschen (Verfasser oder Admin)
export function JobComment({
  comment: c,
  meId,
  people,
  showEmail,
}: {
  comment: JobCommentView;
  meId: string;
  people: MentionPerson[];
  showEmail?: boolean;
}) {
  const editable = toEditable(c.body);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(editable.text);
  const [draftMentions, setDraftMentions] = useState<MentionPerson[]>(editable.mentions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  return (
    <li className="flex gap-2.5" data-testid="job-comment">
      <Avatar name={c.avatarName} id={c.avatarId} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-xs text-muted">
          <span className="font-medium text-text">{c.author}</span>
          {c.role && ` · ${c.role}`} · {c.createdAt}
          {c.editedAt && (
            <span className="italic" title={`Bearbeitet am ${c.editedAt}`}>
              {" "}
              · bearbeitet
            </span>
          )}
        </p>
        {editing ? (
          <div className="space-y-2 pt-1">
            <MentionInput
              rows={3}
              value={draft}
              mentions={draftMentions}
              people={people}
              showEmail={showEmail}
              disabled={busy}
              autoFocus
              onChange={(value, next) => {
                setDraft(value);
                setDraftMentions(next);
              }}
            />
            <ErrorText error={error} />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className={buttonSecondary}
                disabled={busy}
                onClick={() => {
                  setDraft(editable.text);
                  setDraftMentions(editable.mentions);
                  setError(null);
                  setEditing(false);
                }}
              >
                Abbrechen
              </button>
              <button
                type="button"
                className={buttonPrimary}
                disabled={busy || !draft.trim()}
                onClick={async () => {
                  setBusy(true);
                  setError(null);
                  const res = await editComment(c.id, encodeMentions(draft, draftMentions));
                  setBusy(false);
                  if (!res.ok) return setError(res.error);
                  setEditing(false);
                }}
              >
                Speichern
              </button>
            </div>
          </div>
        ) : (
          <RichText text={c.body} meId={meId} className="text-sm" />
        )}
        {!editing && (c.canEdit || c.canDelete) && (
          <div className="flex gap-3 pt-0.5 text-xs">
            {c.canEdit && (
              <button type="button" className="text-muted hover:text-text" onClick={() => setEditing(true)}>
                Bearbeiten
              </button>
            )}
            {c.canDelete && (
              <button
                type="button"
                className="text-muted hover:text-danger"
                onClick={() => {
                  setError(null);
                  setConfirm(true);
                }}
              >
                Löschen
              </button>
            )}
          </div>
        )}
      </div>
      <ConfirmDialog
        open={confirm}
        title="Kommentar löschen?"
        message="Der Kommentar wird endgültig entfernt – auch aus der Inbox der anderen."
        confirmLabel="Löschen"
        busy={busy}
        error={error}
        onCancel={() => setConfirm(false)}
        onConfirm={async () => {
          setBusy(true);
          const res = await deleteComment(c.id);
          setBusy(false);
          if (!res.ok) return setError(res.error);
          setConfirm(false);
        }}
      />
    </li>
  );
}

// ---------- Duplizieren ----------

export function DuplicateForm({ jobId, suggestion, hrefFor }: { jobId: string; suggestion: string; hrefFor: string }) {
  const router = useRouter();
  const [title, setTitle] = useState(suggestion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    const res: Result<{ jobId: string; title: string }> = await duplicateJob(jobId, title);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    // Zum neuen Projekt springen (hrefFor enthält "JOBID" als Platzhalter)
    router.push(hrefFor.replace("JOBID", res.data.jobId), { scroll: false });
  }

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          className={inputField}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          disabled={busy}
          aria-label="Titel des Duplikats"
        />
        <button type="button" disabled={busy || !title.trim()} onClick={run} className={`${buttonSecondary} shrink-0`}>
          Duplizieren
        </button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}

// ---------- Stornierung ----------

export function CancelRequestForm({ jobId }: { jobId: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-sm text-muted underline-offset-2 hover:text-danger hover:underline"
      >
        Stornierung anfragen …
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-danger/30 p-3">
      <p className="text-sm">
        Das Projekt ist schon in Arbeit und kann nicht mehr gelöscht werden. Du kannst eine Stornierung anfragen – der
        Cutter pausiert sofort, und unser Team meldet sich mit einer Entscheidung.
      </p>
      <textarea
        rows={2}
        className={inputField}
        placeholder="Grund (optional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        disabled={busy}
      />
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => setOpen(false)} disabled={busy} className={buttonSecondary}>
          Abbrechen
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const res = await requestCancel(jobId, reason);
            setBusy(false);
            if (!res.ok) setError(res.error);
          }}
          className="rounded-md bg-danger px-3 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          Stornierung anfragen
        </button>
      </div>
      <ErrorText error={error} />
    </div>
  );
}

export function CancelDecision({ jobId }: { jobId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  async function decide(approve: boolean) {
    setBusy(true);
    setError(null);
    const res = await decideCancel(jobId, approve);
    setBusy(false);
    if (!res.ok) setError(res.error);
    else setConfirming(false);
  }
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <button type="button" disabled={busy} onClick={() => decide(false)} className={buttonSecondary}>
          Ablehnen – weitermachen
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setConfirming(true)}
          className="rounded-md bg-danger px-3 py-2 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          Stornieren
        </button>
      </div>
      {!confirming && <ErrorText error={error} />}
      <ConfirmDialog
        open={confirming}
        title="Projekt stornieren?"
        message="Das Projekt wird storniert. Kunde und Cutter werden informiert."
        confirmLabel="Stornieren"
        busy={busy}
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => decide(true)}
      />
    </div>
  );
}

// "Neu"-Markierung, die stehen bleibt, solange das Projekt offen ist.
// Hintergrund: Beim Öffnen wird alles als gelesen gespeichert und der Server liefert danach "nicht neu" –
// der Zustand hier merkt sich den Wert vom Öffnen, damit man sieht, WAS neu war.
export function NewMarker({ show }: { show: boolean }) {
  const [wasNew] = useState(show);
  if (!wasNew && !show) return null;
  return (
    <span
      className="shrink-0 rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-white"
      style={{ background: "var(--rec)" }}
    >
      Neu
    </span>
  );
}

// Kunde entscheidet: freigeben oder Änderungen wünschen
export function ClientDecision({ jobId }: { jobId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setBusy(true);
    setError(null);
    const res = await clientApprove(jobId);
    setBusy(false);
    if (!res.ok) setError(res.error);
  }

  // Zurückschicken – Kommentar optional (wird als Kommentar gespeichert, damit der Cutter ihn sieht)
  async function sendBackToCutter() {
    setBusy(true);
    setError(null);
    const res = await clientRequestChanges(jobId, text);
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setOpen(false);
    setText("");
  }

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className={buttonSecondary}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
          disabled={busy}
        >
          Zurückschicken
        </button>
        <button type="button" className={buttonPrimary} onClick={approve} disabled={busy}>
          Video freigeben
        </button>
      </div>
      {!open && <ErrorText error={error} />}
      {open && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/55" onClick={() => !busy && setOpen(false)} />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="send-back-title"
            className="relative w-full max-w-md space-y-4 rounded-xl border border-line bg-surface p-5 shadow-2xl"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !busy) {
                e.stopPropagation();
                setOpen(false);
              }
            }}
          >
            <h2 id="send-back-title" className="text-base font-semibold">
              Video zurückschicken
            </h2>
            <FormatField>
              <textarea
                autoFocus
                rows={4}
                className={inputField}
                placeholder="Kommentar (optional)"
                aria-label="Kommentar (optional)"
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={busy}
              />
            </FormatField>
            <ErrorText error={error} />
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonSecondary} onClick={() => setOpen(false)} disabled={busy}>
                Abbrechen
              </button>
              <button type="button" className={buttonPrimary} onClick={sendBackToCutter} disabled={busy}>
                {busy ? "Einen Moment …" : "Zurückschicken"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
