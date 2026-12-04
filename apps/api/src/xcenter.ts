// SPDX-License-Identifier: AGPL-3.0-only
import {
  createXCenterOIDC,
  issuer,
  type LoginTransaction,
  type ServerConfigOptions,
  type Tokens,
} from '@xcenter-id/server';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { authService, UserRow } from './auth.js';
import type { Config } from './config.js';
import type { Db } from './db.js';
import {
  findXCenterAccount,
  provisionXCenterAccount,
  syncConversationIdentity,
} from './xcenter-accounts.js';
import { nativeOpenPath, registerXCenterNative } from './xcenter-native.js';
import { registerXCenterData } from './xcenter-data.js';
import { issuerIdleSeconds, xcenterRenewal } from './xcenter-renewal.js';
import { fail, hash, token, verifyPassword } from './security.js';

const callbackPath = '/account/callback';
const browserCookie = 'xcenter_login';
const attemptLifetime = 600;
export type XCenterOAuth = Pick<
  Awaited<ReturnType<typeof createXCenterOIDC>>,
  'begin' | 'complete'
> &
  Partial<Pick<Awaited<ReturnType<typeof createXCenterOIDC>>, 'refresh'>>;

export function xcenterRegistration(config: Config) {
  const {
    XCENTER_CLIENT_ID: clientId,
    XCENTER_CLIENT_SECRET: clientSecret,
    XCENTER_REDIRECT_URI: redirectUri,
  } = config;
  if (!clientId && !clientSecret && !redirectUri) return;
  if (!clientId || !clientSecret || !redirectUri)
    throw new Error('Incomplete X-Center ID registration settings');
  const callback = new URL(redirectUri);
  if (
    callback.protocol !== 'https:' ||
    callback.origin !== new URL(config.WEB_ORIGIN).origin ||
    callback.pathname !== '/api' + callbackPath ||
    callback.search ||
    callback.hash ||
    callback.username ||
    callback.password
  ) {
    throw new Error(
      'X-Center ID callback must be an exact HTTPS endpoint on the Unmasked web origin',
    );
  }
  return { clientId, clientSecret, redirectUri: callback.href };
}

export async function registerXCenter(
  app: FastifyInstance,
  db: Db,
  config: Config,
  auth: ReturnType<typeof authService>,
  createOAuth: (options: ServerConfigOptions) => Promise<XCenterOAuth> = createXCenterOIDC,
) {
  const registration = xcenterRegistration(config);
  const passwordless = config.AUTH_MODE === 'xcenter';
  if (!registration) {
    if (passwordless) throw new Error('X-Center ID mode requires a configured registration');
    return;
  }
  if (
    passwordless &&
    (
      await db.query(
        'SELECT 1 FROM users u WHERE NOT EXISTS(SELECT 1 FROM xcenter_identities i WHERE i.user_id=u.id AND i.issuer=$1) LIMIT 1',
        [issuer],
      )
    ).length
  ) {
    throw new Error('Link existing Unmasked accounts before enabling X-Center ID-only sign-in');
  }
  const scopes: NonNullable<ServerConfigOptions['scopes']> = [
    'openid',
    'profile',
    'app_data',
    'friends',
  ];
  if (passwordless) scopes.push('email', 'age_range');
  if (config.XCENTER_SESSION_KEY) scopes.push('offline_access');
  const oauth = await createOAuth({ ...registration, file: false, scopes });
  if (config.XCENTER_SESSION_KEY && !oauth.refresh)
    throw new Error('SDK renewal is required for persistent sessions');
  const renewal =
    config.XCENTER_SESSION_KEY && oauth.refresh
      ? xcenterRenewal(
          db,
          Buffer.from(config.XCENTER_SESSION_KEY, 'hex'),
          issuer + ':' + registration.clientId,
          oauth.refresh,
          auth.revoke,
        )
      : undefined;
  if (renewal) auth.setIssuerRenewal(renewal.access);
  const storeGrant = registerXCenterData(app, db, auth, registration.clientId, renewal?.access);
  async function issueProvider(
    user: UserRow,
    device: string,
    reply: FastifyReply,
    tokens: Tokens,
    accessExpiry: number,
  ) {
    const lifetime = Math.ceil((accessExpiry - Date.now()) / 1000);
    if (lifetime < 1) return fail(401, 'X-Center ID sign-in expired');
    const persistent = !!(renewal && tokens.refresh_token);
    const session = await auth.issue(
      user,
      device,
      reply,
      persistent ? issuerIdleSeconds : lifetime,
      persistent
        ? (tx, id) =>
            renewal!.save(tx, id, tokens.access_token, tokens.refresh_token!, accessExpiry)
        : undefined,
      persistent,
    );
    if (!persistent) storeGrant(session.sessionId, tokens.access_token, lifetime);
    return session;
  }
  const approveNative = registerXCenterNative(app, db, config.WEB_ORIGIN, issueProvider);
  const cookieOptions = {
    httpOnly: true,
    secure: true,
    sameSite: 'lax' as const,
    path: new URL(registration.redirectUri).pathname,
  };
  const result = (mode: 'link' | 'signin', status: string) => {
    const page = new URL(mode === 'link' ? '/settings' : '/', config.WEB_ORIGIN);
    page.searchParams.set('xcenter', status);
    return page.href;
  };

  async function begin(reply: FastifyReply, sessionId: string | null, nativeId: string | null) {
    const { url, transaction } = await oauth.begin();
    const browser = token();
    await db.transaction(async (tx) => {
      await tx.query('DELETE FROM xcenter_login_attempts WHERE expires_at<=now()');
      await tx.query(
        'INSERT INTO xcenter_login_attempts(state_hash,browser_hash,transaction,link_session,expires_at,native_handoff) VALUES($1,$2,$3,$4,to_timestamp($5),$6)',
        [
          hash(transaction.state),
          hash(browser),
          JSON.stringify(transaction),
          sessionId,
          transaction.expiresAt / 1000,
          nativeId,
        ],
      );
    });
    reply.setCookie(browserCookie, browser, { ...cookieOptions, maxAge: attemptLifetime });
    return url.href;
  }

  app.get(nativeOpenPath + '/:id', async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const [attempt] = await db.query(
      'UPDATE xcenter_native_handoffs SET opened=true WHERE id=$1 AND NOT opened AND expires_at>now() RETURNING id',
      [id],
    );
    if (!attempt) return fail(404, 'Sign-in attempt expired');
    return reply.redirect(await begin(reply, null, id));
  });

  app.get('/auth/xcenter/status', async (_req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return { available: true, passwordless };
  });

  app.post(
    '/auth/xcenter/start',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const intent = z
        .discriminatedUnion('mode', [
          z.object({ mode: z.literal('signin') }),
          z.object({ mode: z.literal('link'), password: z.string().min(1).max(128) }),
        ])
        .parse(req.body);
      let sessionId: string | null = null;
      if (intent.mode === 'link') {
        if (passwordless) fail(403, 'Unmasked uses X-Center ID sign-in');
        const session = await auth.requireSession(req);
        const [user] = await db.query<UserRow>('SELECT * FROM users WHERE id=$1', [
          session.user_id,
        ]);
        if (!user?.verified || !(await verifyPassword(intent.password, user.password_hash))) {
          fail(403, 'Confirm your current Unmasked password to link your account');
        }
        sessionId = session.id;
      }
      const url = await begin(reply, sessionId, null);
      reply.header('Cache-Control', 'no-store');
      return { authorizationUrl: url };
    },
  );

  app.get(callbackPath, async (req, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const browser = req.cookies[browserCookie];
    const query = z.object({ state: z.string().min(1).max(200) }).safeParse(req.query);
    if (!browser || !query.success) return reply.redirect(result('signin', 'expired'));
    const [attempt] = await db.query<{
      transaction: LoginTransaction;
      link_session: string | null;
      native_handoff: string | null;
    }>(
      'DELETE FROM xcenter_login_attempts WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now() RETURNING transaction,link_session,native_handoff',
      [hash(query.data.state), hash(browser)],
    );
    if (!attempt) return reply.redirect(result('signin', 'expired'));
    reply.clearCookie(browserCookie, cookieOptions);
    const mode = attempt.link_session ? 'link' : 'signin';
    const callback = new URL(registration.redirectUri);
    callback.search = req.url.slice(req.url.indexOf('?'));
    if (callback.searchParams.get('error') === 'access_denied')
      return reply.redirect(result(mode, 'cancelled'));
    let completed: Awaited<ReturnType<XCenterOAuth['complete']>>;
    try {
      completed = await oauth.complete(callback, attempt.transaction);
    } catch {
      return reply.redirect(result(mode, 'failed'));
    }
    const { identity, tokens } = completed;
    if (!identity.sub || identity.sub.length > 255) return reply.redirect(result(mode, 'failed'));
    if (attempt.link_session) {
      const [link] = await db.query<{ user_id: string }>(
        'INSERT INTO xcenter_identities(issuer,subject,user_id) SELECT $1,$2,user_id FROM sessions WHERE id=$3 AND expires_at>now() ON CONFLICT DO NOTHING RETURNING user_id',
        [issuer, identity.sub, attempt.link_session],
      );
      if (link) await syncConversationIdentity(db, link.user_id, identity);
      return reply.redirect(result('link', link ? 'linked' : 'unavailable'));
    }
    // A provider refresh token is the only evidence that persistence was granted.
    const lifetime = Math.min(600, Math.floor(tokens.expires_in ?? 0));
    if (!tokens.access_token || !Number.isFinite(lifetime) || lifetime < 1)
      return reply.redirect(result(mode, 'failed'));
    const linked = await findXCenterAccount(db, identity.sub);
    const user = linked ?? (passwordless ? await provisionXCenterAccount(db, identity) : undefined);
    if (!user)
      return reply.redirect(result('signin', passwordless ? 'profile-required' : 'unlinked'));
    const synced = await syncConversationIdentity(db, user.id, identity);
    if (!synced) return reply.redirect(result(mode, 'failed'));
    const accessExpiry = Date.now() + lifetime * 1000;
    if (attempt.native_handoff) {
      approveNative(attempt.native_handoff, synced, tokens, accessExpiry);
      return reply
        .type('text/plain; charset=utf-8')
        .send('Signed in to Unmasked. You can return to the app.');
    }
    await issueProvider(synced, 'X-Center ID · Web', reply, tokens, accessExpiry);
    return reply.redirect(result('signin', 'signed-in'));
  });
}
