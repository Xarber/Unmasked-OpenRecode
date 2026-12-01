// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import type { Tokens } from '@xcenter-id/server';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { authService, UserRow } from './auth.js';
import type { Db } from './db.js';
import { fail, hash } from './security.js';

export const nativeOpenPath = '/account/native/open';
interface Approval {
  user: UserRow;
  tokens: Tokens;
  expiresAt: number;
}

export function registerXCenterNative(
  app: FastifyInstance,
  db: Db,
  webOrigin: string,
  issue: (
    user: UserRow,
    device: string,
    reply: FastifyReply,
    tokens: Tokens,
    expiresAt: number,
  ) => ReturnType<ReturnType<typeof authService>['issue']>,
) {
  const approvals = new Map<string, Approval>();
  const timer = setInterval(() => {
    for (const [id, approval] of approvals) {
      if (approval.expiresAt <= Date.now()) approvals.delete(id);
    }
  }, 60_000).unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    approvals.clear();
  });

  app.post(
    '/auth/xcenter/native/start',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { challenge } = z
        .object({ challenge: z.string().regex(/^[0-9a-f]{64}$/) })
        .parse(req.body);
      const id = randomUUID();
      await db.transaction(async (tx) => {
        await tx.query('DELETE FROM xcenter_native_handoffs WHERE expires_at<=now()');
        await tx.query(
          "INSERT INTO xcenter_native_handoffs(id,verifier_hash,expires_at) VALUES($1,$2,now()+interval '5 minutes')",
          [id, challenge],
        );
      });
      reply.header('Cache-Control', 'no-store');
      return { id, url: new URL('/api' + nativeOpenPath + '/' + id, webOrigin).href };
    },
  );

  app.post('/auth/xcenter/native/redeem', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id, verifier } = z
      .object({
        id: z.uuid(),
        verifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
      })
      .parse(req.body);
    const parameters = [id, hash(verifier)];
    const [pending] = await db.query(
      'SELECT id FROM xcenter_native_handoffs WHERE id=$1 AND verifier_hash=$2 AND expires_at>now()',
      parameters,
    );
    if (!pending) return fail(404, 'Sign-in attempt expired');
    const approval = approvals.get(id);
    if (!approval) return reply.code(202).send({ pending: true });
    const [claimed] = await db.query(
      'DELETE FROM xcenter_native_handoffs WHERE id=$1 AND verifier_hash=$2 AND expires_at>now() RETURNING id',
      parameters,
    );
    if (!claimed) return fail(404, 'Sign-in attempt expired');
    approvals.delete(id);
    const lifetime = Math.floor((approval.expiresAt - Date.now()) / 1000);
    if (lifetime < 1) return fail(404, 'Sign-in attempt expired');
    return issue(approval.user, 'X-Center ID · Native', reply, approval.tokens, approval.expiresAt);
  });

  return (id: string, user: UserRow, tokens: Tokens, expiresAt: number) => {
    approvals.set(id, { user, tokens, expiresAt });
  };
}
