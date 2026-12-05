import type { NinIdentity } from '../adapters/dojah.js';

function tokens(value: string): string[] {
  return value
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z\s-]/g, ' ')
    .split(/[\s-]+/).filter((t) => t.length > 1);
}

/**
 * The Verispon account name must match the NIN record: the NIN surname plus
 * the NIN first or middle name must both appear in the account name, in any
 * order ("Okafor Ada" and "Ada Chiamaka Okafor" both match Ada/Chiamaka/Okafor).
 */
export function namesMatch(accountName: string, identity: NinIdentity): boolean {
  const account = new Set(tokens(accountName));
  const surname = tokens(identity.lastName);
  const given = [...tokens(identity.firstName), ...tokens(identity.middleName)];
  return surname.length > 0 && surname.every((t) => account.has(t)) && given.some((t) => account.has(t));
}

export type NinOutcome = 'VERIFIED' | 'NAME_MISMATCH' | 'DOB_MISMATCH';

export function checkIdentity(accountName: string, dateOfBirth: string, identity: NinIdentity): NinOutcome {
  if (!identity.dateOfBirth || identity.dateOfBirth !== dateOfBirth) return 'DOB_MISMATCH';
  return namesMatch(accountName, identity) ? 'VERIFIED' : 'NAME_MISMATCH';
}
