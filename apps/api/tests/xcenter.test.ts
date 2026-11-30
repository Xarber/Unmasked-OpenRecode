// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { database, migrate } from '../src/db.js';
import { hash, passwordHash } from '../src/security.js';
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
  const { app } = await createApp(db, config, async (options) => {
    assert.equal(options.redirectUri, callback);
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
  });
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
    assert.equal(refresh?.maxAge, 60);
    assert.ok(refresh?.httpOnly);
    const resumed = await app.inject({
      url: '/auth/refresh',
      method: 'POST',
      cookies: { refresh: refresh.value },
    });
    assert.equal(resumed.json().profile.id, original);
    const managed = await app.inject({
      url: '/xcenter/account',
      headers: { authorization: `Bearer ${resumed.json().accessToken}` },
    });
    assert.deepEqual(managed.json(), { linked: true, signedInWithXCenter: true });
    const headers = { authorization: `Bearer ${resumed.json().accessToken}` };
    const appearancePath = '/xcenter/settings/appearance';
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      assert.equal(new URL(url).origin, 'https://id.xcenter.it');
      const sent = new Headers(init.headers);
      assert.equal(sent.get('Authorization'), 'Bearer mock');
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
