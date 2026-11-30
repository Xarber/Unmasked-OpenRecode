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
