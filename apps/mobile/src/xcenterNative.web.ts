// SPDX-License-Identifier: AGPL-3.0-only
import type { AuthResult } from './api';

export const xcenterNativeAvailable = false;
export async function signInWithXCenterNative(
  _signal: AbortSignal,
): Promise<AuthResult | undefined> {
  return undefined;
}
