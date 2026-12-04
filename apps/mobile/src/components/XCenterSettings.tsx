// SPDX-License-Identifier: AGPL-3.0-only
import React, { useEffect, useState } from 'react';
import { AccountOverview } from '@authnjs/expo/account-overview';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useApp } from '../provider';
import { Button, Card, Field, Label, SectionHeading } from '../ui';
import { startXCenterLogin, xcenterWebAvailable } from '../xcenterLogin';

type IssuerProfile = {
  clientId: string;
  name?: string;
  givenName?: string;
  surname?: string;
  username?: string;
  email?: string;
  verified: boolean;
  hasPhoto: boolean;
};

type Appearance = { theme: string | null; revision: number };
const appearancePath = '/xcenter/settings/appearance';

export function XCenterSettings() {
  const app = useApp();
  const [password, setPassword] = useState('');
  const [linking, setLinking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Appearance>();
  const account = useQuery({
    queryKey: ['xcenter-account', app.user?.id],
    queryFn: () => api<{ linked: boolean; signedInWithXCenter: boolean }>('/xcenter/account'),

    retry: false,
  });
  const issuer = useQuery({
    queryKey: ['xcenter-profile', app.user?.id],
    queryFn: () => api<IssuerProfile>('/xcenter/profile'),
    enabled: account.data?.signedInWithXCenter === true,
    retry: false,
  });
  const image = useQuery({
    queryKey: ['xcenter-profile-photo', app.user?.id],
    queryFn: () => api<{ data: string }>('/xcenter/profile/photo'),
    enabled: issuer.data?.hasPhoto === true,
    retry: false,
  });
  useEffect(() => {
    if (!account.data?.signedInWithXCenter) return;
    let active = true;
    void api<Appearance>(appearancePath)
      .then((value) => {
        if (active) setSaved(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account.data?.signedInWithXCenter, app.user?.id]);
  if (!account.data) return null;
  const { linked, signedInWithXCenter } = account.data;
  async function action(run: () => Promise<void>) {
    setBusy(true);
    try {
      await run();
    } catch (error) {
      app.setNotice((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card>
      {issuer.data ? (
        <AccountOverview
          profile={{
            name:
              [issuer.data.givenName, issuer.data.surname].filter(Boolean).join(' ') ||
              issuer.data.name ||
              issuer.data.username ||
              'X-Center ID',
            username: issuer.data.username ?? '',
            email: issuer.data.email,
            photo: image.data ? { uri: image.data.data } : undefined,
            verified: issuer.data.verified,
          }}
          clientId={issuer.data.clientId}
          onSignOut={app.signOut}
          settings={
            <>
              <SectionHeading title="Sync settings" icon="cloud-outline" />
              <Label muted>Your saved appearance loads automatically when you sign in.</Label>
              <Button
                title="Load saved appearance"
                icon="cloud-download-outline"
                disabled={busy}
                onPress={() =>
                  void action(async () => setSaved(await api<Appearance>(appearancePath)))
                }
              />
              {saved && (
                <>
                  <Label muted>
                    {saved.theme ? `Saved appearance: ${saved.theme}` : 'No appearance saved yet.'}
                  </Label>
                  {saved.theme && (
                    <Button
                      title="Use saved appearance"
                      secondary
                      onPress={() => app.setTheme(saved.theme!)}
                    />
                  )}
                  <Button
                    title="Save this device’s appearance"
                    icon="cloud-upload-outline"
                    disabled={busy}
                    onPress={() =>
                      void action(async () => {
                        setSaved(
                          await api<Appearance>(appearancePath, 'PUT', {
                            theme: app.theme,
                            revision: saved.revision,
                          }),
                        );
                        app.setNotice('Appearance saved to X-Center ID.');
                      })
                    }
                  />
                  {saved.revision > 0 && (
                    <Button
                      title="Remove saved appearance"
                      secondary
                      disabled={busy}
                      onPress={() =>
                        void action(async () => {
                          await api(appearancePath, 'DELETE', { revision: saved.revision });
                          setSaved(undefined);
                          app.setNotice('Saved appearance removed from X-Center ID.');
                        })
                      }
                    />
                  )}
                </>
              )}
            </>
          }
        />
      ) : (
        <>
          <SectionHeading title="X-Center ID" icon="key-outline" />
          {signedInWithXCenter && (
            <Label muted>
              {issuer.isError
                ? 'Could not load your X-Center ID profile.'
                : 'Loading your X-Center ID profile…'}
            </Label>
          )}
          {issuer.isError && (
            <Button title="Retry profile" secondary onPress={() => void issuer.refetch()} />
          )}
        </>
      )}
      {issuer.data?.username && issuer.data.username !== app.user?.username && (
        <Label muted>
          Your conversation username has not matched X-Center ID yet. If it is already taken in
          Unmasked, your previous username remains active.
        </Label>
      )}
      {xcenterWebAvailable &&
        !linked &&
        (linking ? (
          <>
            <Field
              label="Current Unmasked password"
              secureTextEntry
              value={password}
              onChangeText={setPassword}
            />
            <Button
              title="Continue to X-Center ID"
              icon="arrow-forward"
              disabled={busy || !password}
              onPress={() =>
                void action(async () => {
                  await startXCenterLogin({ mode: 'link', password });
                  setPassword('');
                })
              }
            />
            <Button
              title="Cancel"
              secondary
              onPress={() => {
                setPassword('');
                setLinking(false);
              }}
            />
          </>
        ) : (
          <Button title="Link X-Center ID" icon="link-outline" onPress={() => setLinking(true)} />
        ))}
      {xcenterWebAvailable && linked && !signedInWithXCenter && (
        <Button
          title="Sign in with X-Center ID"
          icon="key-outline"
          disabled={busy}
          onPress={() => void action(() => startXCenterLogin({ mode: 'signin' }))}
        />
      )}
    </Card>
  );
}
