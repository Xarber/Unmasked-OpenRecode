// SPDX-License-Identifier: AGPL-3.0-only
import * as Crypto from 'expo-crypto';
import { dismissAuthSession, openAuthSessionAsync, openBrowserAsync } from 'expo-web-browser';
import { Platform } from 'react-native';
import { API, type AuthResult } from './api';

export const xcenterNativeAvailable = Platform.OS === 'ios' || Platform.OS === 'android';

async function post(path: string, payload: object, signal: AbortSignal) {
  return fetch(`${API}/auth/xcenter/native/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}

export async function signInWithXCenterNative(
  signal: AbortSignal,
): Promise<AuthResult | undefined> {
  const product = new URL(API);
  if (
    !xcenterNativeAvailable ||
    product.protocol !== 'https:' ||
    product.username ||
    product.password
  ) {
    throw new Error('X-Center ID requires an HTTPS Unmasked server.');
  }
  const bytes = await Crypto.getRandomBytesAsync(32);
  const verifier = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const challenge = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier);
  const work = new AbortController();
  const cancel = () => work.abort();
  const deadline = Date.now() + 300_000;
  signal.addEventListener('abort', cancel, { once: true });
  if (signal.aborted) cancel();
  const timeout = setTimeout(cancel, 300_000);
  let browserOpen = false;
  try {
    const started = await post('start', { challenge }, work.signal);
    if (!started.ok) throw new Error('Could not start X-Center ID sign-in.');
    const { id, url } = (await started.json()) as { id: string; url: string };
    const launch = new URL(url);
    if (
      launch.origin !== product.origin ||
      launch.pathname !== '/api/account/native/open/' + id ||
      launch.username ||
      launch.password ||
      launch.search ||
      launch.hash
    ) {
      throw new Error('Unexpected X-Center ID sign-in destination.');
    }

    async function redeem() {
      while (!work.signal.aborted) {
        const response = await post('redeem', { id, verifier }, work.signal);
        if (response.status === 200) return (await response.json()) as AuthResult;
        if (response.status !== 202) throw new Error('Sign-in expired. Start a new sign-in.');
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }

    if (Platform.OS === 'ios') {
      browserOpen = true;
      const browser = openAuthSessionAsync(launch.href, null)
        .then(() => undefined)
        .finally(() => {
          browserOpen = false;
        });
      return await Promise.race([browser, redeem()]);
    }
    const opened = await openBrowserAsync(launch.href);
    if (opened.type === 'cancel' || opened.type === 'dismiss') return undefined;
    return await redeem();
  } catch (error) {
    if (!work.signal.aborted) throw error;
    if (Date.now() >= deadline && !signal.aborted) throw new Error('Sign-in timed out. Try again.');
  } finally {
    cancel();
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    if (browserOpen) dismissAuthSession();
  }
}
