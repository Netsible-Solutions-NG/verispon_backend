import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config.js', () => ({
  config: { WEB_ORIGIN: 'https://verispon.app', ADMIN_ORIGIN: 'https://admin.verispon.app' },
}));

const { requireSameOrigin } = await import('../src/middleware/same-origin.js');

function run(origin: string | undefined) {
  const request = { get: () => origin } as never;
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  const next = vi.fn();
  requireSameOrigin(request, response as never, next);
  return { next, response };
}

describe('requireSameOrigin', () => {
  it('accepts the web and admin origins', () => {
    expect(run('https://verispon.app').next).toHaveBeenCalled();
    expect(run('https://admin.verispon.app').next).toHaveBeenCalled();
  });

  it('rejects anything else, including a missing origin', () => {
    for (const origin of ['https://evil.example', 'https://admin.verispon.app.evil.example', undefined]) {
      const { next, response } = run(origin);
      expect(next).not.toHaveBeenCalled();
      expect(response.status).toHaveBeenCalledWith(403);
    }
  });
});
