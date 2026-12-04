// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { database, migrate } from '../src/db.js';
import { hash, passwordHash } from '../src/security.js';
import { syncConversationIdentity } from '../src/xcenter-accounts.js';
import type { Config } from '../src/config.js';

const origin = 'https://unmasked.example';
const callback = `${origin}/api/account/callback`;
const password = 'Unmasked linking test password';
const config: Config = {
  NODE_ENV: 'test',
  HOST: '127.0.0.1',
  PORT: 0,
  WEB_ORIGIN: origin,
  DATA_DIR: '',
  MAIL_FROM: 'test@example.invalid',
  XCENTER_CLIENT_ID: 'xid-fixture',
  XCENTER_CLIENT_SECRET: 'synthetic-fixture',
  XCENTER_REDIRECT_URI: callback,
};

test('registered callback binds the browser, links an existing account, and consumes the attempt once', async (t) => {
  const db = await database();
  await migrate(db);
  const original = randomUUID();
  await db.query(
    'INSERT INTO users(id,email,username,display_name,password_hash,age_band,verified) VALUES($1,$2,$3,$3,$4,$5,true)',
    [original, 'fixture@example.invalid', 'fixture', await passwordHash(password), 'adult'],
  );
  let exchanges = 0;
  const { app } = await createApp(
    db,
    { ...config, XCENTER_SESSION_KEY: '8b'.repeat(32) },
    async (options) => {
      assert.equal(options.redirectUri, callback);
      assert.ok(options.scopes?.includes('offline_access') && options.scopes.includes('profile'));
      assert.ok(options.scopes?.includes('app_data') && options.scopes.includes('friends'));
      return {
        async begin() {
          const state = randomUUID();
          const url = new URL('https://id.xcenter.it/auth');
          url.searchParams.set('state', state);
          return {
            url,
            transaction: {
              state,
              nonce: 'test-nonce',
              verifier: 'test-verifier',
              expiresAt: Date.now() + 60_000,
            },
          };
        },
        async refresh() {
          throw Error('A declined grant cannot renew');
        },
        async complete(url, transaction) {
          const parsed = new URL(url);
          assert.equal(parsed.origin + parsed.pathname, callback);
          assert.equal(parsed.searchParams.get('state'), transaction.state);
          exchanges++;
          return {
            tokens: { access_token: 'mock', expires_in: 60, token_type: 'Bearer' },
            identity: { sub: 'same-registration-subject', email: 'different@example.invalid' },
          };
        },
      };
    },
  );
  try {
    const signedIn = await app.inject({
      url: '/auth/login',
      method: 'POST',
      payload: { email: 'fixture@example.invalid', password, device: 'test' },
    });
    assert.equal(signedIn.statusCode, 200);
    const authorization = `Bearer ${signedIn.json().accessToken}`;
    const denied = await app.inject({
      url: '/auth/xcenter/start',
      method: 'POST',
      headers: { authorization },
      payload: { mode: 'link', password: 'wrong' },
    });
    assert.equal(denied.statusCode, 403);
    async function start(payload: object) {
      const response = await app.inject({
        url: '/auth/xcenter/start',
        method: 'POST',
        headers: { authorization },
        payload,
      });
      assert.equal(response.statusCode, 200, response.body);
      const state = new URL(response.json().authorizationUrl).searchParams.get('state');
      const cookie = response.cookies.find((value) => value.name === 'xcenter_login');
      assert.equal(cookie?.path, '/api/account/callback');
      assert.ok(cookie?.secure && cookie.httpOnly);
      return {
        url: `/account/callback?code=fixture&state=${state}`,
        cookies: { xcenter_login: cookie.value },
      };
    }
    const link = await start({ mode: 'link', password });
    assert.match(
      String(
        (await app.inject({ url: link.url, cookies: { xcenter_login: 'wrong' } })).headers.location,
      ),
      /expired$/,
    );
    assert.equal(exchanges, 0);
    const linked = await app.inject(link);
    assert.match(String(linked.headers.location), /settings\?xcenter=linked$/);
    assert.match(String((await app.inject(link)).headers.location), /expired$/);
    assert.equal(exchanges, 1);
    const signIn = await start({ mode: 'signin' });
    const session = await app.inject(signIn);
    assert.match(String(session.headers.location), /\?xcenter=signed-in$/);
    const refresh = session.cookies.find((cookie) => cookie.name === 'refresh');
    assert.equal(refresh?.maxAge, undefined);
    assert.ok(refresh?.httpOnly);
    const resumed = await app.inject({
      url: '/auth/refresh',
      method: 'POST',
      cookies: { refresh: refresh.value },
    });
    assert.equal(resumed.json().profile.id, original);
    assert.equal(resumed.json().persistent, false);
    assert.deepEqual(await db.query('SELECT session_id FROM xcenter_session_grants'), []);
    const managed = await app.inject({
      url: '/xcenter/account',
      headers: { authorization: `Bearer ${resumed.json().accessToken}` },
    });
    assert.deepEqual(managed.json(), { linked: true, signedInWithXCenter: true });
    const headers = { authorization: `Bearer ${resumed.json().accessToken}` };
    const appearancePath = '/xcenter/settings/appearance';
    await db.query("UPDATE users SET bio='Keep this bio',status='Keep this status' WHERE id=$1", [
      original,
    ]);
    const previousInvite = await app.inject({
      url: '/connections/invitation',
      method: 'POST',
      headers,
    });
    assert.equal(previousInvite.statusCode, 200);
    const invitation = new URL(previousInvite.json().url).searchParams.get('invitation');
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(new URL(url).origin, 'https://id.xcenter.it');
      const sent = new Headers(init.headers);
      assert.equal(sent.get('Authorization'), 'Bearer mock');
      if (new URL(url).pathname === '/me') {
        return Response.json({
          sub: 'same-registration-subject',
          given_name: 'Sample',
          family_name: 'Person',
          preferred_username: 'provider_sample',
          picture: 'https://id.xcenter.it/v1/profile/avatar',
        });
      }
      if (new URL(url).pathname === '/v1/profile/avatar') {
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { 'Content-Type': 'image/png' },
        });
      }
      if (new URL(url).pathname === '/v1/profile/friends') {
        return Response.json({
          friends: [
            { username: 'fixture', sub: 'same-registration-subject' },
            { username: 'unlinked' },
          ],
        });
      }
      assert.equal(new URL(url).pathname, '/v1/apps/xid-fixture/data/settings/appearance');
      if (init.method === 'GET') return Response.json({}, { status: 404 });
      if (sent.get('If-Match') !== '"0"') return Response.json({}, { status: 412 });
      assert.deepEqual(JSON.parse(String(init.body)), { data: { theme: 'dark' }, public: false });
      return Response.json({ revision: 1 });
    });
    const privateProfile = await app.inject({ url: '/xcenter/profile', headers });
    assert.equal(privateProfile.headers['cache-control'], 'private, no-store');
    assert.deepEqual(privateProfile.json(), {
      clientId: 'xid-fixture',
      givenName: 'Sample',
      surname: 'Person',
      username: 'provider_sample',
      verified: false,
      hasPhoto: true,
    });
    const photo = await app.inject({ url: '/xcenter/profile/photo', headers });
    assert.equal(photo.headers['cache-control'], 'private, no-store');
    assert.deepEqual(photo.json(), { data: 'data:image/png;base64,AQID' });
    assert.equal((await app.inject({ url: '/xcenter/profile' })).statusCode, 401);
    const localProfile = await app.inject({ url: '/users/me', headers });
    assert.equal(localProfile.json().username, 'fixture');
    const synced = await app.inject({ url: '/xcenter/profile/sync', method: 'POST', headers });
    assert.equal(synced.statusCode, 200);
    assert.equal(synced.json().id, original);
    assert.equal(synced.json().username, 'provider_sample');
    assert.equal(synced.json().displayName, 'Sample Person');
    assert.equal(synced.json().bio, 'Keep this bio');
    assert.equal(synced.json().status, 'Keep this status');
    assert.equal(
      (
        await app.inject({
          url: '/users/me',
          method: 'PATCH',
          headers,
          payload: { username: 'new_local' },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          url: '/users/me',
          method: 'PATCH',
          headers,
          payload: { bio: 'Edited bio', status: 'Edited check-in' },
        })
      ).statusCode,
      200,
    );
    const [saved] = await db.query<{ id: string; username: string; bio: string; status: string }>(
      'SELECT id,username,bio,status FROM users WHERE id=$1',
      [original],
    );
    assert.deepEqual(saved, {
      id: original,
      username: 'provider_sample',
      bio: 'Edited bio',
      status: 'Edited check-in',
    });
    const friend = randomUUID();
    await db.query(
      "INSERT INTO users(id,email,username,display_name,password_hash,age_band,verified) VALUES($1,'friend@example.invalid','new.friend','Friend',$2,'adult',true)",
      [friend, await passwordHash(password)],
    );
    const friendLogin = await app.inject({
      url: '/auth/login',
      method: 'POST',
      payload: { email: 'friend@example.invalid', password },
    });
    const friendHeaders = { authorization: 'Bearer ' + friendLogin.json().accessToken };
    assert.equal(
      (
        await app.inject({
          url: '/connections/requests',
          method: 'POST',
          headers: friendHeaders,
          payload: { username: 'fixture', invitation },
        })
      ).statusCode,
      201,
    );
    const [request] = await db.query<{ recipient_id: string }>(
      'SELECT recipient_id FROM requests WHERE sender_id=$1',
      [friend],
    );
    assert.equal(request?.recipient_id, original);
    // A colliding handle remains assigned to its original account and never redirects identity.
    const collision = await syncConversationIdentity(db, original, {
      sub: 'same-registration-subject',
      name: 'Updated Name',
      preferred_username: 'new.friend',
    });
    assert.equal(collision?.username, 'provider_sample');
    assert.equal(collision?.display_name, 'Updated Name');
    const missing = await syncConversationIdentity(db, original, {
      sub: 'same-registration-subject',
    });
    assert.equal(missing?.display_name, 'Updated Name');
    assert.equal(
      await syncConversationIdentity(db, original, { sub: 'wrong-subject', name: 'Attacker' }),
      undefined,
    );
    const changed = await syncConversationIdentity(db, original, {
      sub: 'same-registration-subject',
      preferred_username: 'sample.new',
    });
    assert.equal(changed?.username, 'sample.new');

    const loaded = await app.inject({ url: appearancePath, headers });
    assert.deepEqual(loaded.json(), { theme: null, revision: 0 });
    const save = await app.inject({
      url: appearancePath,
      method: 'PUT',
      headers,
      payload: { theme: 'dark', revision: 0 },
    });
    assert.deepEqual(save.json(), { theme: 'dark', revision: 1 });
    const stale = await app.inject({
      url: appearancePath,
      method: 'PUT',
      headers,
      payload: { theme: 'light', revision: 5 },
    });
    assert.equal(stale.statusCode, 409);
    const friends = await app.inject({ url: '/xcenter/friends', headers });
    assert.deepEqual(friends.json(), []);
    const passwordSession = await app.inject({ url: appearancePath, headers: { authorization } });
    assert.equal(passwordSession.statusCode, 403);
  } finally {
    await app.close();
    await db.close();
  }
});

test('passwordless mode provisions by verified subject and preserves existing account ownership', async () => {
  const db = await database();
  await migrate(db);
  const passwordless: Config = { ...config, AUTH_MODE: 'xcenter' };
  const synthetic = {
    sub: 'new-subject',
    preferred_username: 'new.member',
    given_name: 'New',
    family_name: 'Friend',
    email: 'new@example.invalid',
    email_verified: true,
    age_range: 'teen' as const,
  };
  const oauth: NonNullable<Parameters<typeof createApp>[2]> = async (options) => {
    assert.ok(options.scopes?.includes('age_range') && options.scopes.includes('email'));
    return {
      async begin() {
        const state = randomUUID();
        const url = new URL('https://id.xcenter.it/auth');
        url.searchParams.set('state', state);
        return {
          url,
          transaction: {
            state,
            nonce: 'fixture',
            verifier: 'fixture',
            expiresAt: Date.now() + 60_000,
          },
        };
      },
      async complete() {
        return {
          tokens: { access_token: 'fixture', expires_in: 60, token_type: 'Bearer' },
          identity: { ...synthetic },
        };
      },
    };
  };
  const { app } = await createApp(db, passwordless, oauth);
  try {
    assert.equal((await app.inject({ url: '/auth/xcenter/status' })).json().passwordless, true);
    for (const action of ['login', 'register', 'verify', 'resend', 'forgot', 'reset']) {
      assert.equal(
        (await app.inject({ method: 'POST', url: '/auth/' + action, payload: {} })).statusCode,
        404,
      );
    }
    async function signIn() {
      const started = await app.inject({
        method: 'POST',
        url: '/auth/xcenter/start',
        payload: { mode: 'signin' },
      });
      assert.equal(started.statusCode, 200);
      const state = new URL(started.json().authorizationUrl).searchParams.get('state');
      const browser = started.cookies.find((cookie) => cookie.name === 'xcenter_login');
      assert.ok(browser);
      return app.inject({
        url: '/account/callback?code=fixture&state=' + state,
        cookies: { xcenter_login: browser.value },
      });
    }
    synthetic.email_verified = false;
    assert.match(String((await signIn()).headers.location), /profile-required$/);
    assert.deepEqual(await db.query('SELECT id FROM users'), []);

    synthetic.email_verified = true;
    const first = await signIn();
    assert.match(String(first.headers.location), /signed-in$/);
    const [saved] = await db.query<{
      id: string;
      age_band: string;
      discoverable: boolean;
      password_hash: string;
    }>('SELECT id,age_band,discoverable,password_hash FROM users');
    assert.ok(saved);
    assert.equal(saved.age_band, 'minor');
    assert.equal(saved.discoverable, false);
    assert.equal(saved.password_hash, '');

    synthetic.sub = 'unrelated-subject';
    assert.match(String((await signIn()).headers.location), /profile-required$/);
    synthetic.sub = 'new-subject';
    synthetic.email = 'changed@example.invalid';
    assert.match(String((await signIn()).headers.location), /signed-in$/);
    assert.deepEqual(await db.query('SELECT id FROM users'), [{ id: saved.id }]);
    const verifier = 'a'.repeat(43);
    const nativeStart = await app.inject({
      method: 'POST',
      url: '/auth/xcenter/native/start',
      payload: { challenge: hash(verifier) },
    });
    assert.equal(nativeStart.statusCode, 200);
    const { id, url } = nativeStart.json();
    const redemption = (proof: string) =>
      app.inject({
        method: 'POST',
        url: '/auth/xcenter/native/redeem',
        payload: { id, verifier: proof },
      });
    assert.equal((await redemption(verifier)).statusCode, 202);
    assert.equal((await redemption('b'.repeat(43))).statusCode, 404);
    const openPath = new URL(url).pathname.replace(/^\/api/, '');
    const launched = await app.inject({ url: openPath });
    assert.equal(launched.statusCode, 302);
    assert.equal((await app.inject({ url: openPath })).statusCode, 404);
    const browserCookie = launched.cookies.find((cookie) => cookie.name === 'xcenter_login');
    assert.ok(browserCookie);
    const state = new URL(String(launched.headers.location)).searchParams.get('state');
    const approved = await app.inject({
      url: '/account/callback?code=fixture&state=' + state,
      cookies: { xcenter_login: browserCookie.value },
    });
    assert.equal(approved.statusCode, 200);
    assert.equal(
      approved.cookies.some((cookie) => cookie.name === 'refresh'),
      false,
    );
    const results = await Promise.all([redemption(verifier), redemption(verifier)]);
    assert.deepEqual(results.map((res) => res.statusCode).sort(), [200, 404]);
    assert.equal(results.find((res) => res.statusCode === 200)?.json().profile.id, saved.id);
    assert.equal((await redemption(verifier)).statusCode, 404);

    await db.query(
      "INSERT INTO users(id,email,username,display_name,password_hash,age_band) VALUES($1,'existing@example.invalid','existing','Existing','hash','adult')",
      [randomUUID()],
    );
    await assert.rejects(createApp(db, passwordless, oauth), /Link existing Unmasked accounts/);
  } finally {
    await app.close();
    await db.close();
  }
});

test('Stay signed in stores consented grants encrypted and rotates each issuer token once', async () => {
  const db = await database();
  await migrate(db);
  const optedIn: Config = { ...config, AUTH_MODE: 'xcenter', XCENTER_SESSION_KEY: '9a'.repeat(32) };
  const presented: string[] = [];
  const oauth: NonNullable<Parameters<typeof createApp>[2]> = async ({ scopes }) => {
    assert.ok(scopes?.includes('offline_access'));
    return {
      async begin() {
        const state = randomUUID();
        const url = new URL('https://id.xcenter.it/auth');
        url.searchParams.set('state', state);
        return {
          url,
          transaction: {
            state,
            nonce: 'fixture',
            verifier: 'fixture',
            expiresAt: Date.now() + 60_000,
          },
        };
      },
      async complete() {
        return {
          tokens: {
            access_token: 'issuer-access-first',
            refresh_token: 'issuer-refresh-first',
            expires_in: 600,
            token_type: 'Bearer',
          },
          identity: {
            sub: 'persistent-subject',
            email: 'persistent@example.invalid',
            email_verified: true,
            age_range: 'adult',
          },
        };
      },
      async refresh(token) {
        presented.push(token);
        if (token !== 'issuer-refresh-first') throw Error('Rejected grant');
        return {
          access_token: 'issuer-access-next',
          refresh_token: 'issuer-refresh-next',
          expires_in: 600,
          token_type: 'Bearer',
        };
      },
    };
  };
  let runtime = await createApp(db, optedIn, oauth);
  try {
    const start = await runtime.app.inject({
      method: 'POST',
      url: '/auth/xcenter/start',
      payload: { mode: 'signin' },
    });
    const state = new URL(start.json().authorizationUrl).searchParams.get('state');
    const browser = start.cookies.find((cookie) => cookie.name === 'xcenter_login');
    assert.ok(browser);
    const callback = await runtime.app.inject({
      url: '/account/callback?code=fixture&state=' + state,
      cookies: { xcenter_login: browser.value },
    });
    const cookie = callback.cookies.find((value) => value.name === 'refresh');
    assert.equal(cookie?.maxAge, 14 * 24 * 60 * 60);
    assert.ok(cookie?.httpOnly);
    const [grant] = await db.query<{ credentials: string; session_id: string }>(
      'SELECT credentials,session_id FROM xcenter_session_grants',
    );
    assert.ok(grant && !grant.credentials.includes('issuer-'));
    assert.notEqual(cookie.value, 'issuer-refresh-first');
    await runtime.app.close();
    runtime = await createApp(db, optedIn, oauth);
    const resumed = await runtime.app.inject({
      method: 'POST',
      url: '/auth/refresh',
      cookies: { refresh: cookie.value },
    });
    assert.equal(resumed.statusCode, 200);
    assert.equal(resumed.json().persistent, true);
    assert.equal(resumed.json().refreshToken, undefined);

    await db.query(
      "UPDATE xcenter_session_grants SET access_expires_at = now() + interval '20 seconds'",
    );
    const headers = { authorization: `Bearer ${resumed.json().accessToken}` };
    const results = await Promise.all(
      ['/users/me', '/xcenter/account'].map((url) => runtime.app.inject({ url, headers })),
    );
    assert.deepEqual(
      results.map((result) => result.statusCode),
      [200, 200],
    );
    assert.deepEqual(presented, ['issuer-refresh-first']);

    await db.query(
      "UPDATE xcenter_session_grants SET access_expires_at = now() - interval '1 second'",
    );
    assert.equal((await runtime.app.inject({ url: '/users/me', headers })).statusCode, 401);
    assert.deepEqual(presented, ['issuer-refresh-first', 'issuer-refresh-next']);
    assert.deepEqual(await db.query('SELECT id FROM sessions'), []);
    assert.deepEqual(await db.query('SELECT session_id FROM xcenter_session_grants'), []);
  } finally {
    await runtime.app.close();
    await db.close();
  }
});
