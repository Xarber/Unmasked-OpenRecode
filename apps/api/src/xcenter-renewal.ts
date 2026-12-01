// SPDX-License-Identifier: AGPL-3.0-only
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Tokens } from '@xcenter-id/server';
import type { Db } from './db.js';
import { fail } from './security.js';

export const issuerIdleSeconds = 14 * 24 * 60 * 60;
interface Credentials {
  access: string;
  refresh: string;
}
interface GrantRow {
  credentials: string;
  access_expires_at: Date;
  claimed_at: Date | null;
}

export function xcenterRenewal(
  db: Db,
  key: Buffer,
  namespace: string,
  refresh: (token: string) => Promise<Tokens>,
  revoke: (sessionId: string) => void,
) {
  function encrypt(id: string, value: Credentials) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(namespace + ':' + id));
    return Buffer.concat([
      iv,
      cipher.update(JSON.stringify(value)),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64url');
  }
  function decrypt(id: string, encoded: string): Credentials {
    const value = Buffer.from(encoded, 'base64url');
    const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
    decipher.setAAD(Buffer.from(namespace + ':' + id));
    decipher.setAuthTag(value.subarray(-16));
    return JSON.parse(
      Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString(),
    );
  }

  return {
    async save(tx: Db, id: string, access: string, refreshToken: string, accessExpiry: number) {
      await tx.query(
        'INSERT INTO xcenter_session_grants(session_id,credentials,access_expires_at) VALUES($1,$2,to_timestamp($3))',
        [id, encrypt(id, { access, refresh: refreshToken }), accessExpiry / 1000],
      );
    },
    async access(id: string, active = true): Promise<string | undefined> {
      if (!active) {
        const [grant] = await db.query<GrantRow>(
          'SELECT access_expires_at FROM xcenter_session_grants WHERE session_id=$1',
          [id],
        );
        if (grant && new Date(grant.access_expires_at).getTime() <= Date.now()) {
          return fail(401, 'Open Unmasked to renew your session');
        }
        return undefined;
      }
      // A claim is committed before the exchange. A crash or uncertain reply cannot reuse a rotated token.
      const [claimed] = await db.query<GrantRow>(
        `UPDATE xcenter_session_grants SET claimed_at=now()
         WHERE session_id=$1 AND claimed_at IS NULL AND access_expires_at<=now()+interval '60 seconds'
         AND EXISTS(SELECT 1 FROM sessions WHERE id=$1 AND expires_at>now())
         RETURNING credentials,access_expires_at,claimed_at`,
        [id],
      );
      if (!claimed) {
        const [grant] = await db.query<GrantRow>(
          'SELECT * FROM xcenter_session_grants WHERE session_id=$1',
          [id],
        );
        if (!grant) return undefined;
        if (new Date(grant.access_expires_at).getTime() > Date.now())
          return decrypt(id, grant.credentials).access;
        if (!grant.claimed_at || Date.now() - new Date(grant.claimed_at).getTime() < 30_000) {
          return fail(503, 'Sign-in renewal is in progress');
        }
        const [expired] = await db.query(
          "DELETE FROM sessions WHERE id=$1 AND EXISTS(SELECT 1 FROM xcenter_session_grants WHERE session_id=$1 AND access_expires_at<=now() AND claimed_at<=now()-interval '30 seconds') RETURNING id",
          [id],
        );
        if (!expired) return fail(503, 'Sign-in renewal is in progress');
        revoke(id);
        return fail(401, 'Sign in with X-Center ID again');
      }

      try {
        const updated = await refresh(decrypt(id, claimed.credentials).refresh);
        const seconds = Math.min(600, Math.floor(updated.expires_in ?? 0));
        if (
          !updated.access_token ||
          !updated.refresh_token ||
          !Number.isFinite(seconds) ||
          seconds < 1
        )
          throw new Error('Invalid renewal');
        const refreshToken = updated.refresh_token;
        const saved = await db.transaction(async (tx) => {
          const [session] = await tx.query(
            "UPDATE sessions SET expires_at=now()+$2::integer*interval '1 second' WHERE id=$1 AND expires_at>now() RETURNING id",
            [id, issuerIdleSeconds],
          );
          if (!session) return false;
          const [grant] = await tx.query(
            "UPDATE xcenter_session_grants SET credentials=$2,access_expires_at=now()+$3::integer*interval '1 second',claimed_at=NULL WHERE session_id=$1 RETURNING session_id",
            [id, encrypt(id, { access: updated.access_token, refresh: refreshToken }), seconds],
          );
          return !!grant;
        });
        if (saved) return updated.access_token;
      } catch {
        // Once the issuer may have consumed the token, require a new authorization.
      }
      await db.query('DELETE FROM sessions WHERE id=$1', [id]);
      revoke(id);
      return fail(401, 'Sign in with X-Center ID again');
    },
  };
}
