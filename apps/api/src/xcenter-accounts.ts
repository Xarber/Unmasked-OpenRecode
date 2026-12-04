// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from 'node:crypto';
import { issuer } from '@xcenter-id/server';
import type { UserInfo } from '@xcenter-id/client';
import { z } from 'zod';
import type { Db } from './db.js';
import type { UserRow } from './auth.js';

const signupClaims = z.object({
  email: z
    .email()
    .max(254)
    .transform((email) => email.toLowerCase()),
  email_verified: z.literal(true),
  age_range: z.enum(['child', 'teen', 'adult']),
});

export async function findXCenterAccount(db: Db, subject: string) {
  const [user] = await db.query<UserRow>(
    'SELECT u.* FROM users u JOIN xcenter_identities i ON i.user_id=u.id WHERE i.issuer=$1 AND i.subject=$2 AND u.verified',
    [issuer, subject],
  );
  return user;
}

export async function provisionXCenterAccount(db: Db, identity: UserInfo) {
  const claims = signupClaims.safeParse(identity);
  if (!claims.success) return undefined;
  const { email, age_range: age } = claims.data;
  return db.transaction(async (tx) => {
    const id = randomUUID();
    const username = 'member_' + id.replaceAll('-', '').slice(0, 16);
    const [user] = await tx.query<UserRow>(
      `INSERT INTO users(id,email,username,display_name,password_hash,age_band,verified)
       VALUES($1,$2,$3,'New member','',$4,true) ON CONFLICT DO NOTHING RETURNING *`,
      [id, email, username, age === 'adult' ? 'adult' : 'minor'],
    );
    // A collision never links an email match. Only an already established subject is eligible.
    if (!user) return findXCenterAccount(tx, identity.sub);
    const [link] = await tx.query(
      'INSERT INTO xcenter_identities(issuer,subject,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id',
      [issuer, identity.sub, id],
    );
    if (link) return user;
    await tx.query('DELETE FROM users WHERE id=$1', [id]);
    return findXCenterAccount(tx, identity.sub);
  });
}

const issuerHandle = z
  .string()
  .regex(/^[a-z0-9._-]{3,24}$/)
  .refine((value) => !value.startsWith('.') && !value.endsWith('.') && !value.includes('..'));

export async function syncConversationIdentity(db: Db, userId: string, identity: UserInfo) {
  const given = [identity.given_name, identity.family_name]
    .filter((value): value is string => typeof value === 'string' && !!value.trim())
    .map((value) => value.trim())
    .join(' ');
  const displayName = z
    .string()
    .trim()
    .min(1)
    .max(254)
    .safeParse(given || identity.name);
  const handle = issuerHandle.safeParse(identity.preferred_username);
  const parameters = [userId, issuer, identity.sub, displayName.success ? displayName.data : null];
  // The stable owner is issuer + subject, never the mutable username.
  const updateName = () =>
    db.query<UserRow>(
      `UPDATE users u SET display_name=COALESCE($4, u.display_name)
     WHERE u.id=$1 AND EXISTS(SELECT 1 FROM xcenter_identities i
       WHERE i.user_id=u.id AND i.issuer=$2 AND i.subject=$3)
     RETURNING u.*`,
      parameters,
    );
  let updated: UserRow | undefined;
  if (handle.success) {
    try {
      [updated] = await db.query<UserRow>(
        `UPDATE users u SET display_name=COALESCE($4,u.display_name),
         username=CASE WHEN EXISTS(SELECT 1 FROM users other WHERE other.username=$5 AND other.id<>u.id)
           THEN u.username ELSE $5 END
         WHERE u.id=$1 AND EXISTS(SELECT 1 FROM xcenter_identities i
           WHERE i.user_id=u.id AND i.issuer=$2 AND i.subject=$3)
         RETURNING u.*`,
        [...parameters, handle.data],
      );
    } catch (error) {
      // Another account may have acquired the handle between the check and the update.
      if ((error as { code?: string }).code !== '23505') throw error;
      [updated] = await updateName();
    }
  } else {
    [updated] = await updateName();
  }
  return updated;
}
