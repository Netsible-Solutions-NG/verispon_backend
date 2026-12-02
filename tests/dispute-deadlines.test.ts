import { describe, expect, it } from 'vitest';
import { disputeAgeHours, disputeDecisionDueAt, disputeSlaStatus, presentLockedTerms } from '../src/domain/dispute-deadlines.js';

const opened = new Date('2026-12-01T10:00:00Z');
const at = (hours: number) => new Date(opened.getTime() + hours * 3_600_000);

describe('dispute deadlines', () => {
  it('is due 72 hours after opening', () => {
    expect(disputeDecisionDueAt(opened).toISOString()).toBe('2026-12-04T10:00:00.000Z');
  });

  it('flags at 48h and overdue at 72h', () => {
    expect(disputeSlaStatus(opened, at(47.9))).toBe('on_track');
    expect(disputeSlaStatus(opened, at(48))).toBe('at_risk');
    expect(disputeSlaStatus(opened, at(72))).toBe('overdue');
    expect(disputeAgeHours(opened, at(49.5))).toBe(49);
  });
});

describe('presentLockedTerms', () => {
  it('returns null until payment locks the terms', () => {
    expect(presentLockedTerms('t1', null, null)).toBeNull();
  });

  it('serves photos via the evidence route and never exposes storage keys', () => {
    const view = presentLockedTerms('t1', {
      title: 'iPhone 13', amount_kobo: '50000000', buyer_fee_kobo: '1000000', delivery_fees_kobo: null,
      condition_photos: [{ evidence_id: 'e1', storage_key: 'secret/key', description: 'front', uploaded_at: '2026-12-01T09:00:00Z' }],
    }, opened)!;
    expect(view.amount_kobo).toBe(50_000_000);
    expect(view.delivery_fees_kobo).toBeNull();
    expect(view.condition_photos).toEqual([{ evidence_id: 'e1', description: 'front', uploaded_at: '2026-12-01T09:00:00Z', url: '/api/evidence/t1/e1' }]);
    expect(JSON.stringify(view)).not.toContain('secret/key');
  });
});
