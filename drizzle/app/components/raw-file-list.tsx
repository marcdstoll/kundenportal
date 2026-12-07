"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DeleteFileButton, NewMarker } from "./project-actions";
import { formatDateTime, formatSize } from "./ui";

// Rohmaterial-Liste mit kleinen Vorschaubildern (von Frame.io) und großer Vorschau zum Durchblättern.
// Vorschaubilder laden erst beim Aufklappen und nur für sichtbare Zeilen (loading="lazy").

export type RawFile = {
  id: string;
  name: string;
  size: number;
  createdAt: Date | string;
  uploaderName: string | null;
  late: boolean;
};

type Kind = "video" | "image" | "audio" | "other";
const kindOf = (name: string): Kind => {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (["mp4", "mov", "wmv", "m4v", "avi", "mkv", "webm", "mxf", "mts"].includes(ext)) return "video";
  if (["jpg", "jpeg", "png", "gif", "webp", "heic", "tif", "tiff"].includes(ext)) return "image";
  if (["mp3", "wav", "m4a", "aac", "aif", "aiff", "flac"].includes(ext)) return "audio";
  return "other";
};
const ICON: Record<Kind, string> = { video: "▶", image: "▦", audio: "♪", other: "▤" };

export function RawFileList({
  files,
  unread,
  canDownload,
  canDelete,
}: {
  files: RawFile[];
  unread: string[];
  canDownload: boolean;
  canDelete: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  if (files.length === 0) return <p className="text-sm text-muted">Noch keine Dateien.</p>;
  const total = files.reduce((sum, f) => sum + f.size, 0);
  const isUnread = new Set(unread);

  return (
    <>
      {/* Standardmäßig zugeklappt – bei vielen Dateien bleibt das Panel übersichtlich */}
      <details
        className="group rounded-lg border border-line text-sm"
        data-testid="file-list"
        onToggle={(e) => setOpen(e.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 select-none [&::-webkit-details-marker]:hidden">
          <span aria-hidden className="text-xs text-muted transition-transform group-open:rotate-90">
            ▶
          </span>
          <span className="flex-1">
            {files.length} {files.length === 1 ? "Datei" : "Dateien"}
            <span className="text-muted"> · {formatSize(total)}</span>
          </span>
          <NewMarker show={files.some((f) => isUnread.has(f.id))} />
        </summary>
        <ul className="divide-y divide-line border-t border-line">
          {files.map((f, i) => (
            <li key={f.id} className="flex items-center gap-3 px-3 py-2">
              <button
                type="button"
                onClick={() => setViewing(i)}
                aria-label={`Vorschau „${f.name}“`}
                className="relative h-9 w-16 shrink-0 overflow-hidden rounded bg-raised ring-accent transition hover:ring-2"
              >
                {open && <Thumb file={f} />}
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setViewing(i)} className="truncate text-left hover:underline">
                    {f.name}
                  </button>
                  <NewMarker show={isUnread.has(f.id)} />
                </div>
                <p className="text-xs text-muted">
                  {formatDateTime(f.createdAt)}
                  {f.uploaderName ? ` · ${f.uploaderName}` : ""}
                  {f.late ? " · nachgereicht" : ""}
                </p>
              </div>
              <span className="shrink-0 text-xs text-muted">{formatSize(f.size)}</span>
              {canDownload && (
                <a href={`/api/files/${f.id}?mode=download`} className="shrink-0 text-xs text-accent hover:underline">
                  Laden
                </a>
              )}
              {canDelete && <DeleteFileButton fileId={f.id} name={f.name} />}
            </li>
          ))}
        </ul>
      </details>
      {viewing !== null && files[viewing] && (
        <Lightbox files={files} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} canDownload={canDownload} />
      )}
    </>
  );
}

// Kleines Vorschaubild; ohne Bild (Audio, noch in Verarbeitung) ein Symbol
function Thumb({ file }: { file: RawFile }) {
  const kind = kindOf(file.name);
  const [failed, setFailed] = useState(kind === "audio" || kind === "other");
  return (
    <>
      {!failed && (
        // eslint-disable-next-line @next/next/no-img-element -- kurzlebiger Frame.io-Link über die eigene API
        <img
          src={`/api/files/${file.id}?mode=thumb`}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      )}
      <span
        aria-hidden
        className={`absolute inset-0 flex items-center justify-center text-xs ${
          failed ? "text-muted" : "text-white [text-shadow:0_1px_2px_rgb(0_0_0/0.8)]"
        } ${!failed && kind !== "video" ? "hidden" : ""}`}
      >
        {ICON[kind]}
      </span>
    </>
  );
}

// Große Vorschau über dem Panel: ← → bzw. Wischen zum Blättern, Esc schließt
function Lightbox({
  files,
  index,
  onIndex,
  onClose,
  canDownload,
}: {
  files: RawFile[];
  index: number;
  onIndex: (i: number) => void;
  onClose: () => void;
  canDownload: boolean;
}) {
  const file = files[index];
  const kind = kindOf(file.name);
  const touchX = useRef<number | null>(null);
  const prev = useCallback(() => index > 0 && onIndex(index - 1), [index, onIndex]);
  const next = useCallback(() => index < files.length - 1 && onIndex(index + 1), [index, files.length, onIndex]);

  // Vor allen anderen Tastenkürzeln (Panel schließt sonst ebenfalls mit Esc)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && ["INPUT", "TEXTAREA"].includes(e.target.tagName);
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowLeft" && !typing) prev();
      else if (e.key === "ArrowRight" && !typing) next();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, prev, next]);

  // Nächstes Bild schon vorab laden
  useEffect(() => {
    const n = files[index + 1];
    if (n && kindOf(n.name) === "image") new Image().src = `/api/files/${n.id}?mode=inline`;
  }, [files, index]);

  const navBtn =
    "absolute top-1/2 z-10 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-xl text-white transition hover:bg-black/75 disabled:opacity-0";

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={file.name}
      className="fixed inset-0 z-[70] flex flex-col bg-black/95 text-white"
      onTouchStart={(e) => {
        touchX.current = e.touches[0].clientX;
      }}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        touchX.current = null;
        if (dx > 50) prev();
        else if (dx < -50) next();
      }}
    >
      <div className="flex items-center gap-3 px-4 py-3 text-sm">
        <span className="min-w-0 flex-1 truncate">
          {file.name} <span className="text-white/60">· {formatSize(file.size)}</span>
        </span>
        <span className="shrink-0 tabular-nums text-white/60">
          {index + 1} / {files.length}
        </span>
        {canDownload && (
          <a
            href={`/api/files/${file.id}?mode=download`}
            className="shrink-0 rounded-md bg-white/10 px-3 py-1.5 transition hover:bg-white/20"
          >
            Herunterladen
          </a>
        )}
        <button
          type="button"
          onClick={onClose}
          aria-label="Schließen"
          className="shrink-0 rounded-md px-2 py-1 text-lg transition hover:bg-white/10"
        >
          ✕
        </button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-4 sm:px-16" onClick={onClose}>
        <button type="button" aria-label="Vorherige" onClick={(e) => {
            e.stopPropagation();
            prev();
          }} disabled={index === 0} className={`${navBtn} left-3`}>
          ‹
        </button>
        <div className="flex max-h-full max-w-full items-center justify-center" onClick={(e) => e.stopPropagation()}>
          {kind === "video" && (
            <video
              key={file.id}
              src={`/api/files/${file.id}?mode=play`}
              controls
              autoPlay
              playsInline
              className="max-h-[calc(100vh-7rem)] max-w-full rounded-lg bg-black"
            />
          )}
          {kind === "image" && (
            // eslint-disable-next-line @next/next/no-img-element -- kurzlebiger Frame.io-Link über die eigene API
            <img
              key={file.id}
              src={`/api/files/${file.id}?mode=inline`}
              alt={file.name}
              className="max-h-[calc(100vh-7rem)] max-w-full rounded-lg object-contain"
            />
          )}
          {kind === "audio" && (
            <div className="flex w-[min(28rem,90vw)] flex-col items-center gap-4 rounded-xl bg-white/5 p-8">
              <span aria-hidden className="text-5xl">
                ♪
              </span>
              <audio key={file.id} src={`/api/files/${file.id}?mode=inline`} controls autoPlay className="w-full" />
            </div>
          )}
          {kind === "other" && <p className="text-white/70">Keine Vorschau verfügbar.</p>}
        </div>
        <button
          type="button"
          aria-label="Nächste"
          onClick={(e) => {
            e.stopPropagation();
            next();
          }}
          disabled={index === files.length - 1}
          className={`${navBtn} right-3`}
        >
          ›
        </button>
      </div>
    </div>
  );
}
