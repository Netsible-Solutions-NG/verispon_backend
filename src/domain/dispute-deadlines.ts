/**
 * Published dispute targets (see /dispute-rules on the website).
 * DECISION_HOURS is the promise made to both parties; SLA_WARNING_HOURS is the
 * internal point at which the admin queue flags a dispute as at risk.
 */
export const DISPUTE_DECISION_HOURS = 72;
export const DISPUTE_SLA_WARNING_HOURS = 48;

const HOUR_MS = 60 * 60 * 1000;

export function disputeDecisionDueAt(openedAt: Date): Date {
  return new Date(openedAt.getTime() + DISPUTE_DECISION_HOURS * HOUR_MS);
}

export function disputeAgeHours(openedAt: Date, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - openedAt.getTime()) / HOUR_MS));
}

export function disputeSlaStatus(openedAt: Date, now: Date = new Date()): 'on_track' | 'at_risk' | 'overdue' {
  const age = (now.getTime() - openedAt.getTime()) / HOUR_MS;
  if (age >= DISPUTE_DECISION_HOURS) return 'overdue';
  if (age >= DISPUTE_SLA_WARNING_HOURS) return 'at_risk';
  return 'on_track';
}

interface SnapshotPhoto { evidence_id: string; description: string | null; uploaded_at: string }

/**
 * The client view of terms_snapshot. Storage keys stay server-side; photos
 * are served through the evidence route, which already checks party access.
 */
export function presentLockedTerms(
  transactionId: string,
  snapshot: Record<string, unknown> | null,
  lockedAt: Date | null,
): Record<string, unknown> | null {
  if (!snapshot || !lockedAt) return null;
  const photos = Array.isArray(snapshot.condition_photos) ? snapshot.condition_photos as SnapshotPhoto[] : [];
  const kobo = (value: unknown) => (value === null || value === undefined ? null : Number(value));
  return {
    locked_at: lockedAt.toISOString(),
    title: snapshot.title ?? null,
    description: snapshot.description ?? null,
    amount_kobo: kobo(snapshot.amount_kobo),
    buyer_fee_kobo: kobo(snapshot.buyer_fee_kobo),
    seller_fee_kobo: kobo(snapshot.seller_fee_kobo),
    buyer_total_kobo: kobo(snapshot.buyer_total_kobo),
    dispatch_days: snapshot.dispatch_days ?? null,
    delivery_method: snapshot.delivery_method ?? null,
    pickup_address: snapshot.pickup_address ?? null,
    destination_address: snapshot.destination_address ?? null,
    delivery_window: snapshot.delivery_window ?? null,
    delivery_fees_kobo: kobo(snapshot.delivery_fees_kobo),
    condition_photos: photos.map((photo) => ({
      evidence_id: photo.evidence_id,
      description: photo.description ?? null,
      uploaded_at: photo.uploaded_at,
      url: `/api/evidence/${transactionId}/${photo.evidence_id}`,
    })),
  };
}
