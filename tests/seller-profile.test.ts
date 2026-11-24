import { describe, expect, it } from 'vitest';
import { displayName, toSellerProfile, type SellerProfileRow } from '../src/routes/seller-profile-routes.js';

const row: SellerProfileRow = {
  reference: 'VSP-4821',
  name: 'Ada Chioma Okafor',
  phone_verified: true,
  email_verified: false,
  member_since: '2026-10-01T00:00:00Z',
  completed: '8',
  disputed: '1',
  refunded: '2',
};

describe('seller profile', () => {
  it('shortens the name to first name and last initial', () => {
    expect(displayName('Ada Chioma Okafor')).toBe('Ada O.');
    expect(displayName('Tunde')).toBe('Tunde');
    expect(displayName('  ')).toBe('Verispon seller');
  });

  it('computes the dispute rate over settled deals and earns the badge', () => {
    const profile = toSellerProfile(row);
    expect(profile.completed_deals).toBe(8);
    expect(profile.dispute_rate).toBe(0.1);
    expect(profile.badge).toBe('PROTECTED');
    expect(profile).not.toHaveProperty('phone');
    expect(profile).not.toHaveProperty('email');
  });

  it('gives a new seller no rate and no badge', () => {
    const profile = toSellerProfile({ ...row, completed: '0', disputed: '0', refunded: '0' });
    expect(profile.dispute_rate).toBeNull();
    expect(profile.badge).toBe('NEW');
  });

  it('withholds the badge from an unverified phone', () => {
    expect(toSellerProfile({ ...row, phone_verified: false }).badge).toBe('NEW');
  });
});
