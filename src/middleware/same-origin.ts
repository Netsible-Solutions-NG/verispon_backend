import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';

export function requireSameOrigin(request: Request, response: Response, next: NextFunction): void {
  const origin = request.get('origin');
  const allowed = origin === config.WEB_ORIGIN || (config.ADMIN_ORIGIN !== undefined && origin === config.ADMIN_ORIGIN);
  if (!allowed) {
    response.status(403).json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Request origin is not allowed' } });
    return;
  }
  next();
}