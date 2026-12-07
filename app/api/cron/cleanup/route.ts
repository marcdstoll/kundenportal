import { NextRequest, NextResponse } from "next/server";
import { autoOnline } from "@/lib/auto-online";
import { cleanupStaleUploads } from "@/lib/cleanup";
import { cleanupRawMaterial } from "@/lib/raw-retention";

// Wird regelmäßig von Coolify aufgerufen (Scheduled Task, alle 15 Minuten).
// Geschützt über die Umgebungsvariable CRON_SECRET: Aufruf mit "Authorization: Bearer <CRON_SECRET>".
export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("CRON_SECRET ist nicht gesetzt", { status: 503 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("Nicht erlaubt", { status: 401 });
  const cleaned = await cleanupStaleUploads();
  const online = await autoOnline();
  const raw = await cleanupRawMaterial();
  if (raw.deleted || raw.errors) console.log("[Rohmaterial]", raw);
  return NextResponse.json({ ...cleaned, autoOnline: online, rawMaterial: raw });
}
