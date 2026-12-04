// SPDX-License-Identifier: AGPL-3.0-only
import { createUserClient, issuer, XCenterError } from '@xcenter-id/client';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { syncConversationIdentity } from './xcenter-accounts.js';
import { profile, type authService } from './auth.js';
import type { Db } from './db.js';
import { fail } from './security.js';

const appearance = z.object({ theme: z.enum(['system', 'light', 'dark']) });
const profileText = z.string().trim().min(1).max(254).optional();
const profileClaims = z.object({
  sub: z.string(),
  name: profileText,
  given_name: profileText,
  family_name: profileText,
  preferred_username: profileText,
  email: z.email().max(254).optional(),
  xcenter_verified: z.boolean().optional(),
  picture: z.string().max(2048).optional(),
});
const collection = 'settings';
const recordId = 'appearance';
const requestTimeout = () => AbortSignal.timeout(8000);
type Grant = { token: string; expiresAt: number };

// Short grants stay in the API process and are never persisted or sent to a client.
export function registerXCenterData(
  app: FastifyInstance,
  db: Db,
  auth: ReturnType<typeof authService>,
  clientId: string,
  renewableAccess?: (id: string) => Promise<string | undefined>,
) {
  const grants = new Map<string, Grant>();
  const purge = () => {
    for (const [id, grant] of grants) if (grant.expiresAt <= Date.now()) grants.delete(id);
  };
  const timer = setInterval(purge, 60_000).unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    grants.clear();
  });

  const current = async (req: FastifyRequest) => {
    const session = await auth.requireSession(req, false);
    const grant = grants.get(session.id);
    const token =
      (await renewableAccess?.(session.id)) ??
      (grant && grant.expiresAt > Date.now() ? grant.token : undefined);
    if (!token) return fail(403, 'Sign in with X-Center ID to use this feature');
    return {
      session,
      user: createUserClient({ clientId, getAccessToken: () => token }),
    };
  };
  const hosted = async <T>(operation: () => Promise<T>) => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof XCenterError) {
        if (error.status === 401 || error.status === 403)
          return fail(403, 'Grant this permission in X-Center ID and sign in again');
        if (error.status === 409 || error.status === 412)
          return fail(409, 'Settings changed elsewhere. Load them again before saving.');
        if (error.status === 429)
          return fail(429, 'X-Center ID is busy. Please try again shortly.');
      }
      return fail(502, 'X-Center ID is temporarily unavailable');
    }
  };

  app.get('/xcenter/account', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const session = await auth.requireSession(req, false);
    const linked = await db.query(
      'SELECT 1 FROM xcenter_identities WHERE user_id=$1 AND issuer=$2',
      [session.user_id, issuer],
    );
    const grant = grants.get(session.id);
    return {
      linked: linked.length > 0,
      signedInWithXCenter:
        !!(await renewableAccess?.(session.id)) || (!!grant && grant.expiresAt > Date.now()),
    };
  });

  app.get('/xcenter/profile', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { user, session } = await current(req);
    return hosted(async () => {
      const [link] = await db.query<{ subject: string }>(
        'SELECT subject FROM xcenter_identities WHERE user_id=$1 AND issuer=$2',
        [session.user_id, issuer],
      );
      const profile = profileClaims.parse(await user.userInfo({ signal: requestTimeout() }));
      if (!link || profile.sub !== link.subject) throw new Error('Unexpected issuer subject');
      return {
        clientId,
        name: profile.name,
        givenName: profile.given_name,
        surname: profile.family_name,
        username: profile.preferred_username,
        email: profile.email,
        verified: profile.xcenter_verified === true,
        hasPhoto: !!profile.picture,
      };
    });
  });
  app.post('/xcenter/profile/sync', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { user, session } = await current(req);
    return hosted(async () => {
      const identity = profileClaims.parse(await user.userInfo({ signal: requestTimeout() }));
      const result = await syncConversationIdentity(db, session.user_id, identity);
      if (!result) throw new Error('Unexpected issuer subject');
      return profile(result);
    });
  });
  app.get('/xcenter/profile/photo', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { user } = await current(req);
    return hosted(async () => {
      const image = await user.avatar({ signal: requestTimeout() });
      const type = image.headers.get('content-type')?.split(';')[0];
      if (
        !type ||
        !['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type) ||
        !image.body
      ) {
        await image.body?.cancel();
        return reply.code(404).send({ message: 'Profile photo unavailable' });
      }
      const reader = image.body.getReader();
      const buffers: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024 * 1024)
            return reply.code(413).send({ message: 'Profile photo is too large' });
          buffers.push(value);
        }
      } finally {
        await reader.cancel();
      }
      return { data: 'data:' + type + ';base64,' + Buffer.concat(buffers).toString('base64') };
    });
  });

  app.get('/xcenter/settings/appearance', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { user } = await current(req);
    return hosted(async () => {
      try {
        const record = await user.records.get(collection, recordId, { signal: requestTimeout() });
        if (record.public || record.shared)
          throw new Error('Unexpected appearance record ownership');
        return { ...appearance.parse(record.data), revision: record.revision };
      } catch (error) {
        if (error instanceof XCenterError && error.status === 404)
          return { theme: null, revision: 0 };
        throw error;
      }
    });
  });
  app.put('/xcenter/settings/appearance', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { user } = await current(req);
    const { theme, revision } = appearance
      .extend({ revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) })
      .parse(req.body);
    const record = await hosted(() =>
      user.records.put(
        collection,
        recordId,
        { data: { theme }, public: false },
        { revision, signal: requestTimeout() },
      ),
    );
    return { theme, revision: record.revision };
  });
  app.delete('/xcenter/settings/appearance', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { user } = await current(req);
    const { revision } = z
      .object({ revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) })
      .parse(req.body);
    return hosted(() =>
      user.records.delete(collection, recordId, { revision, signal: requestTimeout() }),
    );
  });
  app.get('/xcenter/friends', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { session, user } = await current(req);
    const { friends } = await hosted(() => user.friends({ signal: requestTimeout() }));
    const subjects = friends.flatMap(({ sub }) => (sub ? [sub] : []));
    return db.query<{ id: string; username: string; displayName: string }>(
      `SELECT u.id,u.username,u.display_name AS "displayName"
       FROM xcenter_identities i JOIN users u ON u.id=i.user_id JOIN users me ON me.id=$3
       WHERE i.issuer=$1 AND i.subject=ANY($2::text[]) AND u.id<>me.id AND u.verified
       AND u.discoverable AND u.age_band='adult' AND me.age_band='adult'
       AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user_id=me.id AND other_id=u.id) OR (user_id=u.id AND other_id=me.id))
       ORDER BY u.username`,
      [issuer, subjects, session.user_id],
    );
  });

  return (sessionId: string, token: string, lifetime: number) => {
    grants.set(sessionId, { token, expiresAt: Date.now() + lifetime * 1000 });
  };
}
