import { eq } from "drizzle-orm";
import { db } from "@/db";
import { frameioConnection } from "@/db/schema";

const IMS = "https://ims-na1.adobelogin.com/ims";
const SCOPES = "openid email profile offline_access additional_info.roles";
const API = process.env.FRAMEIO_API_URL ?? "https://api.frame.io/v4";

// Name des Frame.io-Projekts, in dem die Aufträge landen
const PROJECT_NAME = "Kundenportal";

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
};

// ---------- Anmeldung bei Adobe ----------

// Adresse der Adobe-Anmeldeseite
export function getAuthorizeUrl(state: string) {
  const params = new URLSearchParams({
    client_id: process.env.FRAMEIO_CLIENT_ID!,
    redirect_uri: process.env.FRAMEIO_REDIRECT_URI!,
    scope: SCOPES,
    response_type: "code",
    state,
  });
  return `${IMS}/authorize/v2?${params}`;
}

async function requestToken(body: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(`${IMS}/token/v3`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.FRAMEIO_CLIENT_ID!,
      client_secret: process.env.FRAMEIO_CLIENT_SECRET!,
      ...body,
    }),
  });
  if (!res.ok) throw new Error(`Adobe-Token-Fehler ${res.status}: ${await res.text()}`);
  return res.json();
}

async function saveTokens(t: TokenResponse, oldRefreshToken?: string) {
  // Adobe liefert die Laufzeit in Sekunden; falls Millisekunden, umrechnen
  const seconds = t.expires_in > 1_000_000 ? t.expires_in / 1000 : t.expires_in;
  const values = {
    id: "default",
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? oldRefreshToken!,
    expiresAt: new Date(Date.now() + (seconds - 60) * 1000),
    updatedAt: new Date(),
  };
  await db.insert(frameioConnection).values(values).onConflictDoUpdate({ target: frameioConnection.id, set: values });
}

// Einmal-Code von Adobe gegen Zugangsschlüssel tauschen
export async function connectWithCode(code: string) {
  await saveTokens(await requestToken({ grant_type: "authorization_code", code }));
}

// Wurde Frame.io schon einmal verbunden?
export async function isConnected() {
  const [conn] = await db.select({ id: frameioConnection.id }).from(frameioConnection).where(eq(frameioConnection.id, "default"));
  return !!conn;
}

// Gültigen Zugangsschlüssel holen, rechtzeitig vor Ablauf erneuern.
// Es erneuert immer nur eine Anfrage, alle anderen warten auf deren Ergebnis (sonst können sich
// gleichzeitige Erneuerungen gegenseitig ungültig machen).
const RENEW_EARLY_MS = 5 * 60 * 1000;
let renewing: Promise<string> | null = null;

async function loadConnection() {
  const [conn] = await db.select().from(frameioConnection).where(eq(frameioConnection.id, "default"));
  if (!conn) throw new Error("Frame.io ist noch nicht verbunden.");
  return conn;
}

// rejected: Schlüssel, den Frame.io gerade abgelehnt hat → auf jeden Fall erneuern (außer es ist schon passiert)
async function getAccessToken(rejected?: string) {
  const conn = await loadConnection();
  const fresh = (c: typeof conn) =>
    rejected ? c.accessToken !== rejected : c.expiresAt.getTime() - RENEW_EARLY_MS > Date.now();
  if (fresh(conn)) return conn.accessToken;

  renewing ??= (async () => {
    try {
      // Erst nachsehen, ob eine andere Anfrage inzwischen schon erneuert hat
      const current = await loadConnection();
      if (fresh(current)) return current.accessToken;
      const t = await requestToken({ grant_type: "refresh_token", refresh_token: current.refreshToken });
      await saveTokens(t, current.refreshToken);
      return t.access_token;
    } finally {
      renewing = null;
    }
  })();
  return renewing;
}

// ---------- Allgemeine API-Anfrage ----------

// Frame.io begrenzt die Anfragen pro Konto (alle Portal-Nutzer teilen sich das Limit). Bremst Frame.io (429),
// wird gewartet und erneut versucht statt abzubrechen – insgesamt höchstens so lange:
const MAX_RATE_WAIT_MS = 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Wartezeit nach 429: Retry-After, sonst die Zeit, bis wieder eine Anfrage frei ist, sonst ansteigend
function rateWait(res: Response, attempt: number) {
  const after = res.headers.get("retry-after");
  if (after) {
    const sec = Number(after);
    const ms = Number.isFinite(sec) ? sec * 1000 : Date.parse(after) - Date.now();
    if (ms > 0) return ms;
  }
  const limit = Number(res.headers.get("x-ratelimit-limit"));
  const windowMs = Number(res.headers.get("x-ratelimit-window"));
  const perRequest = limit > 0 && windowMs > 0 ? windowMs / limit : 0;
  return Math.max(perRequest, 1000 * 2 ** Math.min(attempt, 4));
}

export async function frameio(path: string, init: RequestInit = {}) {
  const method = (init.method ?? "GET").toUpperCase();
  let waited = 0;
  let rejected: string | undefined;
  for (let attempt = 0; ; attempt++) {
    const token = await getAccessToken(rejected);
    const res = await fetch(`${API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        // Content-Type nur, wenn wirklich etwas mitgeschickt wird (z. B. nicht beim Löschen)
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string>),
      },
    });

    if (res.status === 429 && waited < MAX_RATE_WAIT_MS) {
      // Antwort lesen statt abbrechen (Next.js' fetch hängt sonst beim Abbrechen)
      await res.text().catch(() => "");
      // Etwas Streuung, damit wartende Anfragen nicht alle gleichzeitig wiederkommen
      const ms = Math.min(rateWait(res, attempt), MAX_RATE_WAIT_MS - waited) + Math.random() * 500;
      console.warn(`[Frame.io] Limit erreicht bei ${method} ${path} – warte ${Math.round(ms / 1000)} s`);
      await sleep(ms);
      waited += ms;
      continue;
    }
    // Schlüssel abgelehnt (z. B. vorzeitig ungültig) → einmal erneuern und wiederholen
    if (res.status === 401 && !rejected) {
      await res.text().catch(() => "");
      rejected = token;
      continue;
    }
    // Kurzzeitige Störung bei Frame.io: Lesen bis zu zweimal wiederholen
    if (method === "GET" && [502, 503, 504].includes(res.status) && attempt < 2) {
      await res.text().catch(() => "");
      await sleep(1000 * (attempt + 1));
      continue;
    }

    if (!res.ok) throw new FrameioError(res.status, `Frame.io-Fehler ${res.status} bei ${path}: ${await res.text()}`);
    // Manche Antworten (z. B. nach dem Löschen) haben keinen Inhalt
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}

export class FrameioError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// ---------- Projekt, Ordner, Uploads ----------

type Target = { accountId: string; projectId: string; rootFolderId: string };
let cachedTarget: Target | null = null;

// Konto und Hauptordner des Projekts "Kundenportal" ermitteln (wird zwischengespeichert)
async function getTarget(): Promise<Target> {
  if (cachedTarget) return cachedTarget;

  const accounts = await frameio("/accounts");
  for (const account of accounts.data) {
    const workspaces = await frameio(`/accounts/${account.id}/workspaces`);
    for (const workspace of workspaces.data) {
      const projects = await frameio(`/accounts/${account.id}/workspaces/${workspace.id}/projects?page_size=100`);
      const project = projects.data.find((p: { name: string }) => p.name === PROJECT_NAME);
      if (project) {
        cachedTarget = { accountId: account.id, projectId: project.id, rootFolderId: project.root_folder_id };
        return cachedTarget;
      }
    }
  }
  throw new Error(`Frame.io-Projekt "${PROJECT_NAME}" nicht gefunden.`);
}

// Ordner in einem anderen Ordner anlegen
export async function createFolder(parentId: string, name: string) {
  const { accountId } = await getTarget();
  const res = await frameio(`/accounts/${accountId}/folders/${parentId}/folders`, {
    method: "POST",
    body: JSON.stringify({ data: { name } }),
  });
  return { id: res.data.id as string, url: res.data.view_url as string };
}

// Öffentlicher Share-Link (für Kunden ohne Frame.io-Zugang) auf einen Ordner oder eine Datei:
// ohne Passwort und Ablaufdatum, Kommentare und Download erlaubt. Neue Dateien im Ordner erscheinen automatisch.
export async function createShare(assetId: string, name: string, opts: { comments?: boolean } = {}) {
  const { accountId, projectId } = await getTarget();
  const res = await frameio(`/accounts/${accountId}/projects/${projectId}/shares`, {
    method: "POST",
    body: JSON.stringify({
      data: {
        type: "asset",
        name: name.replace(/\s+/g, " ").trim().slice(0, 200) || "Review",
        access: "public",
        asset_ids: [assetId],
        commenting_enabled: opts.comments ?? true,
        downloading_enabled: true,
        passphrase: null,
        expiration: null,
      },
    }),
  });
  const url = res.data.short_url as string | null;
  if (!url) throw new Error("Frame.io hat keinen Share-Link geliefert.");
  return { id: res.data.id as string, url };
}

// Ordner direkt im Hauptordner des Projekts anlegen (z. B. "Registrierung")
export async function createRootFolder(name: string) {
  const { rootFolderId } = await getTarget();
  return createFolder(rootFolderId, name);
}

// Projektordner mit Unterordner "Raw" für die Dateien des Kunden anlegen
export async function createJobFolder(name: string) {
  const { rootFolderId } = await getTarget();
  const folder = await createFolder(rootFolderId, name);
  const raw = await createFolder(folder.id, "Raw");
  return { id: folder.id, url: folder.url, rawId: raw.id };
}

export type UploadPart = { size: number; url: string };

// Leere Datei in Frame.io anlegen und die Upload-Links dafür holen
export async function createUpload(folderId: string, name: string, size: number) {
  const { accountId } = await getTarget();
  const res = await frameio(`/accounts/${accountId}/folders/${folderId}/files/local_upload`, {
    method: "POST",
    body: JSON.stringify({ data: { name, file_size: size } }),
  });
  return {
    fileId: res.data.id as string,
    viewUrl: res.data.view_url as string,
    mediaType: res.data.media_type as string,
    parts: res.data.upload_urls as UploadPart[],
  };
}

// Zeitlich begrenzte Links zur Datei. Download = Original; Abspielen = von Frame.io umgerechnete Fassung
// (H.264, läuft in jedem Browser), solange es die noch nicht gibt das Original; dazu das Vorschaubild.
// Die Links gelten bis zu 24 h. Downloads holen immer einen frischen Link (Empfehlung von Frame.io);
// Abspielen, Ansehen und Vorschaubilder werden 10 Min. zwischengespeichert, damit Listen Frame.io nicht belasten.
export type FileLinks = {
  downloadUrl: string | null;
  inlineUrl: string | null;
  playUrl: string | null;
  thumbUrl: string | null;
  transcoded: boolean;
};
export type LinkPurpose = "play" | "download" | "thumb" | "inline";
const LINK_CACHE_MS = 10 * 60 * 1000;
const linkCache = new Map<string, { links: FileLinks; at: number }>();

const usable = (l: FileLinks, purpose: LinkPurpose) =>
  purpose === "play" ? l.transcoded : purpose === "thumb" ? !!l.thumbUrl : purpose === "inline" ? !!l.inlineUrl : false;

// Frame.io liefert je Fassung unterschiedliche Felder: original → download_url/inline_url,
// high_quality (beste umgerechnete Fassung) → download_url, thumbnail → url/download_url.
// Ein <video> spielt auch Links mit „Content-Disposition: attachment“ ab.
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

async function fetchLinks(fileId: string, include: string) {
  const { accountId } = await getTarget();
  const res = await frameio(`/accounts/${accountId}/files/${fileId}?include=${include}`);
  return (res?.data?.media_links ?? {}) as Record<string, Record<string, unknown> | null | undefined>;
}

export async function getFileLinks(fileId: string, purpose: LinkPurpose = "download"): Promise<FileLinks> {
  const key = purpose === "thumb" ? `${fileId}:thumb` : fileId;
  const hit = linkCache.get(key);
  if (hit && Date.now() - hit.at < LINK_CACHE_MS && usable(hit.links, purpose)) return hit.links;

  let links: FileLinks;
  if (purpose === "thumb") {
    // Vorschaubild separat abfragen, damit die Links fürs Abspielen/Herunterladen unberührt bleiben
    const m = await fetchLinks(fileId, "media_links.thumbnail");
    links = {
      downloadUrl: null,
      inlineUrl: null,
      playUrl: null,
      thumbUrl: str(m.thumbnail?.url) ?? str(m.thumbnail?.download_url),
      transcoded: false,
    };
  } else {
    let m;
    try {
      m = await fetchLinks(fileId, "media_links.original,media_links.high_quality");
    } catch (e) {
      // Falls Frame.io die umgerechnete Fassung hier nicht anbietet: nur das Original
      if (!(e instanceof FrameioError) || ![400, 422].includes(e.status)) throw e;
      m = await fetchLinks(fileId, "media_links.original");
    }
    const hq = str(m.high_quality?.inline_url) ?? str(m.high_quality?.url) ?? str(m.high_quality?.download_url);
    const originalInline = str(m.original?.inline_url);
    const originalDownload = str(m.original?.download_url);
    links = {
      downloadUrl: originalDownload,
      inlineUrl: originalInline ?? originalDownload,
      playUrl: hq ?? originalInline ?? originalDownload,
      thumbUrl: null,
      transcoded: !!hq,
    };
    if (!links.playUrl) {
      // Zur Fehlersuche: welche Fassungen Frame.io geliefert hat (ohne Links)
      const shape = Object.fromEntries(
        Object.entries(m).map(([k, v]) => [k, v ? Object.keys(v).filter((f) => str(v[f])) : null]),
      );
      console.warn(`[Frame.io] Keine Links für Datei ${fileId}:`, JSON.stringify(shape));
    }
  }
  if (links.playUrl || links.thumbUrl || links.inlineUrl) {
    if (linkCache.size > 2000) {
      for (const [k, v] of linkCache) if (Date.now() - v.at >= LINK_CACHE_MS) linkCache.delete(k);
    }
    linkCache.set(key, { links, at: Date.now() });
  }
  return links;
}

// Datei in einen anderen Ordner verschieben (z. B. von "ToBeReviewed" nach "Online")
export async function moveFile(fileId: string, folderId: string) {
  const { accountId } = await getTarget();
  await frameio(`/accounts/${accountId}/files/${fileId}/move`, {
    method: "PATCH",
    body: JSON.stringify({ data: { parent_id: folderId } }),
  });
}

// Datei bzw. Ordner (samt Inhalt) in Frame.io löschen.
// Schon weg (404) gilt als erledigt; andere Fehler werden weitergereicht, damit das Portal sie anzeigt.
export async function deleteFile(fileId: string) {
  const { accountId } = await getTarget();
  try {
    await frameio(`/accounts/${accountId}/files/${fileId}`, { method: "DELETE" });
    console.log(`[Frame.io] Datei gelöscht: ${fileId}`);
  } catch (e) {
    if (e instanceof FrameioError && e.status === 404) return;
    throw e;
  }
}

export async function deleteFolder(folderId: string) {
  const { accountId } = await getTarget();
  try {
    await frameio(`/accounts/${accountId}/folders/${folderId}`, { method: "DELETE" });
    console.log(`[Frame.io] Ordner gelöscht: ${folderId}`);
  } catch (e) {
    if (e instanceof FrameioError && e.status === 404) return;
    throw e;
  }
}

// Ordner umbenennen (z. B. "ToBeReviewed" → "Online", sobald das Video veröffentlicht ist)
export async function renameFolder(folderId: string, name: string) {
  const { accountId } = await getTarget();
  await frameio(`/accounts/${accountId}/folders/${folderId}`, {
    method: "PATCH",
    body: JSON.stringify({ data: { name } }),
  });
}
