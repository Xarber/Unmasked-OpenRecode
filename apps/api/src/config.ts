// SPDX-License-Identifier: AGPL-3.0-only
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3001),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().optional(),
  DATA_DIR: z.string().default('.data/unmasked'),
  WEB_ORIGIN: z.url().default('http://localhost:8081'),
  SMTP_URL: z.string().optional(),
  AUTH_MODE: z.enum(['legacy', 'xcenter']).optional(),
  XCENTER_CLIENT_ID: z.string().optional(),
  XCENTER_CLIENT_SECRET: z.string().optional(),
  XCENTER_SESSION_KEY: z.union([z.literal(''), z.string().regex(/^[0-9a-f]{64}$/)]).optional(),
  XCENTER_REDIRECT_URI: z.string().optional(),
  MAIL_FROM: z.string().default('Unmasked <noreply@example.invalid>'),
});
export function config({ requireIdentity = true } = {}) {
  const c = schema.parse(process.env);
  if (
    c.NODE_ENV === 'production' &&
    (!c.DATABASE_URL ||
      !c.WEB_ORIGIN.startsWith('https://') ||
      (c.AUTH_MODE !== 'xcenter' && !c.SMTP_URL))
  )
    throw new Error('Production requires PostgreSQL and HTTPS. Legacy accounts also require SMTP.');
  if (
    requireIdentity &&
    c.AUTH_MODE === 'xcenter' &&
    (!c.XCENTER_CLIENT_ID || !c.XCENTER_CLIENT_SECRET || !c.XCENTER_REDIRECT_URI)
  )
    throw new Error('X-Center ID mode requires the confidential registration and HTTPS callback');
  c.DATA_DIR = resolve(fileURLToPath(new URL('../../../', import.meta.url)), c.DATA_DIR);
  return c;
}
export type Config = ReturnType<typeof config>;
