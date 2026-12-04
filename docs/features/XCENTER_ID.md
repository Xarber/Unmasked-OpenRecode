# X-Center ID for Unmasked

The registered production callback is `https://unmasked.xcenter.it/api/account/callback`. Nginx removes the `/api` prefix, and Fastify handles `/account/callback`. Enable the integration by providing `XCENTER_CLIENT_ID`, `XCENTER_CLIENT_SECRET` and `XCENTER_REDIRECT_URI` only to the API. The deployment credential is available in the owner’s Keychain. Give the production API the protected environment values directly. Keep them out of browser and native builds.

Use the official Node SDK 0.7.0 from source revision `57c4930abe34003dfb74923ec823ef6245a985ce`. The provider’s install guide uses source tarballs for Node. The committed packages follow that process and npm checks their integrity at install. See the [hosted SDK guide](https://id.xcenter.it/docs/sdk/install) and [SDK source](https://github.com/Xarber/xcenter-id-sdk/tree/57c4930abe34003dfb74923ec823ef6245a985ce).

## Web account linking and sign-in

Unmasked keeps a stable account because message ownership, contact consent and a cross-device inbox depend on it. An existing verified user confirms their Unmasked password once to link X-Center ID. The issuer’s pairwise subject is linked to the existing Unmasked UUID. An email or username match cannot attach an account. The callback atomically consumes a short-lived attempt bound to the initiating browser cookie. The SDK validates the OIDC code, state, nonce, PKCE and subject. The API issues a separate Unmasked session. When the deployment provides `XCENTER_SESSION_KEY`, the SDK requests `offline_access` on web and native sign-in and opens the issuer’s consent screen. The issuer owns the Stay signed in choice. A returned issuer refresh token is the only evidence of consent. If declined, the product session expires with the access token, the web uses a session cookie and native does not persist its product refresh token.


## Persistent sessions

For consenting users, the server encrypts the provider credential pair using a deployment-held AES-256-GCM key. Ciphertext is bound to the issuer, client registration and product session. The database row cascades on session revocation. A single database claim is committed before attempting rotation, and the replacement pair and 14-day idle deadline are saved in one transaction. Rejected or uncertain rotations end the local session and require new authorization. Socket reconnection and idle validation do not renew issuer credentials. The key must be recoverable independently from the database backup.

## Passwordless deployment mode

Set `AUTH_MODE=xcenter` for a new deployment that uses X-Center ID for account creation, sign-in and credential recovery. The API still requires PostgreSQL and HTTPS. SMTP is only required by legacy mode. Password registration, verification, login and reset routes are unavailable in X-Center ID mode. Existing accounts must be linked in legacy mode before switching. Startup refuses an X-Center ID-only configuration if it finds an unlinked account.

A new account is created only after the validated issuer profile supplies a verified email and an age band. The issuer and pairwise subject remain the identity key. An email collision leaves both accounts untouched. New profiles use a generated handle and neutral display name so that a user's X-Center profile name never appears automatically in Unmasked conversations. The user can change both in Settings. Child and teen bands get Unmasked's restricted minor settings. The age band is self-declared through the issuer. No birth date is collected.

Native sign-in uses the proof-bound backend handoff. iOS presents the system authentication session and dismisses it once redemption succeeds. Android opens an isolated system browser tab and the user returns to the app after approval. The callback never issues a browser session for native approval. Only the initiating app can redeem the short-lived session. Native device and physical FIDO2 checks remain pending.

Settings opens with the official X-Center ID Account Overview. The sign-in scope includes `profile`. The app imports the consented given name, surname, username and protected avatar from the issuer into that private view, using the existing delegated session. The card reads from X-Center ID and never copies a person’s issuer name or photo to the app’s separate conversation identity. The API validates the issuer subject against the account link, keeps both responses out of caches, and never gives the client an issuer token.

Open **Manage account & data** on the card to access **Sync settings**. Unmasked loads the hosted appearance preference on sign-in or reconnection. A change from Appearance saves the preference to the user’s private X-Center ID app container when permission and connectivity are available. The card also supports reloading or removing the hosted setting. Revision checks detect changes written by another device. In Connections, the friends action still shows only discoverable, already-linked adults and excludes blocks in either direction.

## Service data and migration

`npm run xcenter:check-storage` performs a read-only check using `XCENTER_CLIENT_ID` and the separate `XCENTER_DATABASE_KEY` issued to an administrator-verified registration. The OAuth secret is only for code exchange. The check neither provisions storage nor moves data.

The hosted record contract provides bounded JSON and per-record compare-and-swap. It does not document a multi-record transaction, foreign keys or indexed cross-record queries. Unmasked currently uses those for reciprocal contact acceptance, group roles, membership and block checks, message retry ownership, redaction and exported account data. A direct copy to independent records would lose those guarantees. Full replacement requires a reviewed data model that provides equivalent atomic behavior, a verified private service namespace, reconciliation and a demonstrated rollback. Keep PostgreSQL as the system of record while these are pending. See the [data model](../DATA_MODEL.md) and [hosted storage contract](https://id.xcenter.it/docs#hosted-data).

## Verification status

The live issuer accepted the exact authorization request and redirected to its sign-in interaction. Fastify tests use a synthetic issuer exchange. The public preview returned 503 on the callback before deployment. Live callback exchange, browser application behavior, native browser handoff and physical FIDO2 usability remain unverified. Passwordless provisioning is covered by local fixture tests. Persistent opt-in renewal is implemented and covered by fixture tests. A real user consent and rotation journey, wider automatic settings sync and full service-data migration remain open. Publishing the current web slice requires staging against a working transactional API and an authenticated end-to-end test account.
