import { describe, expect, it, vi } from 'vitest';
import { normaliseDate, DojahAdapter, NinNotFoundError } from '../src/adapters/dojah.js';
import { checkIdentity, namesMatch } from '../src/domain/nin-match.js';
import { ninHash } from '../src/routes/identity-routes.js';

const identity = { firstName: 'ADA', middleName: 'Chiamaka', lastName: 'OKAFOR', dateOfBirth: '1994-03-07' };

describe('NIN name matching', () => {
  it('matches surname plus a given name in any order and case', () => {
    expect(namesMatch('Ada Okafor', identity)).toBe(true);
    expect(namesMatch('okafor chiamaka', identity)).toBe(true);
    expect(namesMatch('Ada Chiamaka Okafor', identity)).toBe(true);
  });
  it('rejects a missing surname or a different person', () => {
    expect(namesMatch('Ada Bello', identity)).toBe(false);
    expect(namesMatch('Okafor', identity)).toBe(false);
    expect(namesMatch('Emeka Okafor', identity)).toBe(false);
  });
  it('requires the date of birth to match first', () => {
    expect(checkIdentity('Ada Okafor', '1994-03-07', identity)).toBe('VERIFIED');
    expect(checkIdentity('Ada Okafor', '1994-07-03', identity)).toBe('DOB_MISMATCH');
    expect(checkIdentity('Ada Bello', '1994-03-07', identity)).toBe('NAME_MISMATCH');
    expect(checkIdentity('Ada Okafor', '1994-03-07', { ...identity, dateOfBirth: null })).toBe('DOB_MISMATCH');
  });
});

describe('Dojah adapter', () => {
  it('normalises both Dojah date formats', () => {
    expect(normaliseDate('1994-03-07')).toBe('1994-03-07');
    expect(normaliseDate('07-03-1994')).toBe('1994-03-07');
    expect(normaliseDate('junk')).toBeNull();
  });

  it('sends AppId and the secret key, and maps the entity', async () => {
    process.env.DOJAH_APP_ID = 'app';
    process.env.DOJAH_SECRET_KEY = 'secret';
    vi.resetModules();
    const { DojahAdapter: Fresh } = await import('../src/adapters/dojah.js');
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      entity: { first_name: 'Ada', middle_name: 'C', last_name: 'Okafor', date_of_birth: '07-03-1994' },
    }), { status: 200 }));
    const result = await new Fresh(fetcher as unknown as typeof fetch).lookupNin('12345678901');
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toContain('/api/v1/kyc/nin?nin=12345678901');
    expect(init.headers).toMatchObject({ AppId: 'app', Authorization: 'secret' });
    expect(result).toEqual({ firstName: 'Ada', middleName: 'C', lastName: 'Okafor', dateOfBirth: '1994-03-07' });

    fetcher.mockResolvedValue(new Response('{}', { status: 404 }));
    const { NinNotFoundError: FreshNotFound } = await import('../src/adapters/dojah.js');
    await expect(new Fresh(fetcher as unknown as typeof fetch).lookupNin('12345678901')).rejects.toBeInstanceOf(FreshNotFound);
    delete process.env.DOJAH_APP_ID;
    delete process.env.DOJAH_SECRET_KEY;
  });

  it('refuses to call Dojah when it is not configured', async () => {
    const saved = [process.env.DOJAH_APP_ID, process.env.DOJAH_SECRET_KEY];
    process.env.DOJAH_APP_ID = '';
    process.env.DOJAH_SECRET_KEY = '';
    vi.resetModules();
    const fresh = await import('../src/adapters/dojah.js');
    const fetcher = vi.fn();
    const adapter = new fresh.DojahAdapter(fetcher as unknown as typeof fetch);
    expect(adapter.configured).toBe(false);
    await expect(adapter.lookupNin('12345678901')).rejects.toBeInstanceOf(fresh.DojahNotConfiguredError);
    expect(fetcher).not.toHaveBeenCalled();
    process.env.DOJAH_APP_ID = saved[0] ?? '';
    process.env.DOJAH_SECRET_KEY = saved[1] ?? '';
    expect(DojahAdapter).toBeDefined();
    expect(NinNotFoundError).toBeDefined();
  });
});

describe('NIN hash', () => {
  it('is stable and never contains the NIN', () => {
    expect(ninHash('12345678901')).toBe(ninHash('12345678901'));
    expect(ninHash('12345678901')).not.toContain('12345678901');
    expect(ninHash('12345678901')).not.toBe(ninHash('12345678902'));
  });
});
