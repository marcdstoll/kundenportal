"use server";

import { requireUser } from "@/lib/session";
import { backfillReviewShares } from "@/lib/review-shares";
import { backfillFootageShares } from "@/lib/footage-shares";

// Einstellungen: Review-Links bestehender Projekte durch Share-Links ersetzen (eine Portion pro Aufruf)
export async function runReviewShareBatch(retryFailed: boolean) {
  await requireUser("admin");
  return backfillReviewShares(undefined, retryFailed);
}

// Einstellungen: Footage-Links bestehender Projekte als Share-Links anlegen (eine Portion pro Aufruf)
export async function runFootageShareBatch(retryFailed: boolean) {
  await requireUser("admin");
  return backfillFootageShares(undefined, retryFailed);
}
