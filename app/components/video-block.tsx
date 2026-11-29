"use client";

import { useEffect, useRef, useState } from "react";
import { reportVideoIssue } from "@/app/actions";
import { buttonSecondary } from "./ui";

// Frisch hochgeladene Videos verarbeitet Frame.io noch eine Weile – so lange gibt es keinen Abspiel-Link.
// Der Player fragt dann 2 Minuten lang alle 5 Sekunden erneut nach, danach „Erneut versuchen“.
const RETRY_EVERY_MS = 5_000;
const RETRY_FOR_MS = 2 * 60_000;
const MEDIA_ERRORS: Record<number, string> = { 1: "abgebrochen", 2: "Netzwerk", 3: "Dekodierung", 4: "Format/Quelle" };

// Player + Download für das fertige Video. Der Link kommt direkt von Frame.io und wird
// nur nach Rechteprüfung erzeugt (/api/files/…).
export function VideoBlock({ fileId, name }: { fileId: string; name: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<"ok" | "retrying" | "failed">("ok");
  const since = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const src = `/api/files/${fileId}?mode=play${attempt ? `&r=${attempt}` : ""}`;

  // Quelle von Hand setzen: beim Schließen bzw. Ausblenden des Projekts wird das Laden sofort abgebrochen
  // (sonst laden versteckte Vorschauen im Hintergrund weiter und bremsen die aktuelle aus)
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    since.current ??= Date.now();
    video.src = src;
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [src]);

  function onError() {
    const video = ref.current;
    // Fehler durch das eigene Abbrechen ignorieren
    if (!video || !video.getAttribute("src") || timer.current) return;
    const started = since.current ?? Date.now();
    if (Date.now() - started < RETRY_FOR_MS) {
      setState("retrying");
      timer.current = setTimeout(() => {
        timer.current = null;
        setAttempt((a) => a + 1);
      }, RETRY_EVERY_MS);
      return;
    }
    setState("failed");
    const code = video.error?.code ?? 0;
    // Grund ins Server-Log: Antwort des Portals (Link ok / noch in Verarbeitung / Fehler) + Fehler des Players
    fetch(`/api/files/${fileId}?mode=play&r=check`, { redirect: "manual" })
      .then((r) => (r.type === "opaqueredirect" ? "Link ok" : `Antwort ${r.status}`))
      .catch(() => "keine Antwort")
      .then((answer) => reportVideoIssue(fileId, `${answer}, Player: ${MEDIA_ERRORS[code] ?? code}`))
      .catch(() => {});
  }

  function retry() {
    since.current = Date.now();
    setState("retrying");
    setAttempt((a) => a + 1);
  }

  return (
    <div className="space-y-2">
      <div className="relative">
        <video
          ref={ref}
          controls
          preload="metadata"
          playsInline
          onError={onError}
          onLoadedMetadata={() => setState("ok")}
          onSuspend={() => setState((s) => (s === "retrying" && !timer.current ? "ok" : s))}
          className="aspect-video w-full rounded-lg border border-line bg-black"
        />
        {state === "retrying" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-lg bg-black/40">
            <span
              aria-label="Video lädt"
              role="status"
              className="size-8 animate-spin rounded-full border-2 border-white/30 border-t-white"
            />
          </div>
        )}
        {state === "failed" && (
          <div className="absolute inset-0 flex items-center justify-center rounded-lg bg-black/60">
            <button type="button" onClick={retry} className={buttonSecondary}>
              Erneut versuchen
            </button>
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3 text-sm">
        <span className="truncate text-muted">{name}</span>
        <a
          href={`/api/files/${fileId}?mode=download`}
          className="shrink-0 rounded-md bg-accent px-3 py-1.5 font-medium text-accent-ink transition-opacity hover:opacity-90"
        >
          Herunterladen
        </a>
      </div>
    </div>
  );
}
