# Active Unmasked tasks

Resume in this order. Skip blocked tasks until the named dependency changes. Preserve completed entries and record new requests at the end.

## Usage checkpoint · 2026-11-26

UADS §0 paused new work at 05:20 CET. Weekly usage remaining was 47%, below the 55% minimum with six days and nine hours until the reset on 2026-12-02 at 15:33 CET. No weekly reset was available. Five-hour usage remaining was 37%, with a reset at 09:58 CET on 2026-11-26. Recheck both windows before resuming. With the same remaining usage, the weekly minimum drops to 35% just after 15:33 CET on 2026-11-26.

Next runnable action: inventory the existing Unmasked database and authentication paths for UM-09, then check the exact app registration and compare the provider's data and passwordless capabilities against the inventory. UM-09 is a prerequisite for production account and messaging cutover. Finish independent implementation and preparation before starting any new application build (§8). Resume UM-05 verification alongside the migration when a build is eligible.

Checkpoint verification: Node 24 locked dependency install, TypeScript, ESLint, 17 automated tests and structural UADS validation passed. No new app build or deployment was started. Latest onboarding browser and device behavior and screenshot export remain open.

| Order / ID | Priority | Request and implementation reference | Status | Evidence or next action |
| --- | --- | --- | --- | --- |
| 1 / UM-01 | High | Check and repair native builds. Native matrix at fddb821. | Verified | Run 43592487910 produced four bundles. All downloaded SHA-256 digests matched. Device iOS arm64, simulator arm64/x86_64 and all four Android ABIs confirmed. Android artifacts are debug. |
| 2 / UM-02 | High | Verify installed native runtime and signed Android distribution. | Blocked | Requires compatible device or emulator access and the authorized persistent Android signing identity. |
| 3 / UM-03 | High | Deploy working accounts and messages on X-Center. | Implemented | Public web/API deployed at ef747f8. HTTPS, database, account routes, and Socket.IO verified. Live authenticated account and messaging journeys remain pending. |
| 4 / UM-04 | High | Apply current UADS quality and continuation requirements. | Implemented | Bootstrap at 9660ef7 passed Checks 43665225676. Sections 51–52 are recorded here. Coverage, accessibility, and production operational evidence remain outstanding. |
| 5 / UM-05 | Normal | First-launch onboarding, replay, isolated sample data and screenshot rendering. | In Progress | Shared introduction and read-only sample conversation at `1c449a2`. Verify the latest browser and native behavior, add the capture/export workflow, and capture missing platform screenshots. |
| 6 / UM-06 | Normal | Developer Server Switcher. | Queued | Define endpoint-specific credential and cache isolation before enabling overrides. |
| 7 / UM-07 | Normal | Live release discovery and installation experience. | Queued | Add download discovery and distinguish empty from unavailable metadata. Activation of alternative distribution depends on authorized releases. |
| 8 / UM-08 | Normal | Release receipts, screenshot maintenance and distribution synchronization. | Queued | Validate release artifacts and metadata before enabling publication. Requires authorized native channels. |
| 9 / UM-09 | High | Integrate X-Center ID for Settings sync, friends and service data. Replace the existing app database completely. | In Progress | Official SDK 0.7.0 and exact callback `/api/account/callback` implemented. Issuer accepted authorization setup and local callback regression passed. Passwordless account provisioning now passes fixture tests. Verify full staged sign-in and delegated permissions, wire the Expo system authentication browser and session pickup to the tested native backend, obtain the separate verified service key, and preserve existing relational guarantees before any data cutover. [Migration details](features/XCENTER_ID.md). |
| 10 / UM-10 | High | Create and verify the X-Center ID callback backend. | Implemented | Public callback guard and live browser redirect to the issuer verified at ef747f8. The authenticated callback exchange remains pending. |

## Usage checkpoint · 2026-11-27

UADS §0 paused new work with 6% remaining in the five-hour window (reset at 18:16 CET on 2026-11-27). Weekly usage remaining was 43% (reset at 12:07 CET on 2026-12-03). Changes at `ac1341a` are on `testing`. The isolated X-Center runtime passed the callback guard and live authorization initiation. The public route still serves preview HTTP 503.

After rechecking both usage windows, stage the normal web/API combination with an isolated account and validate the authenticated provider callback and scoped data actions. The production stack still requires the previously deferred SMTP setup or a verified passwordless provisioning and recovery path. Service-data migration requires the separate verified-app database key and a storage design that preserves the current transactional guarantees.

## Usage checkpoint · 2026-11-30

UADS §0 pauses new work at 8% remaining in the five-hour window, resetting at 22:30 CET on November 30. The weekly window had 28% remaining, with a December 3 reset within 72 hours. Passwordless provisioning (`e3daf22`) and native backend pickup (`9e99ad5`) passed source and fixture checks and were pushed to `testing`. The live issuer accepted the callback and the expanded scopes. Public HTTPS still serves the preview, and both appliance SSH routes timed out.

Next runnable action after rechecking usage: connect Expo to the native browser launch and proof-bound redemption, using the supported iOS authentication session and Android system browser. Then recheck X-Center SSH and stage the web/API on PostgreSQL for a real account and security-key sign-in. Keep provider credentials in protected storage. The managed service database still requires its separate verified-app key and a transaction-preserving migration design.

## Deployment batch · 2026-12-01

The requested deployment and accounts API check take priority. SSH recovered and the public preview returned HTTP 503 for all account routes. Native browser pickup and the production proxy, persistence and artifact plan are part of this batch. The smallest required build is the web production export plus the dedicated API container against the committed candidate. Physical-device checks, service-data migration requiring the separate grant, and unrelated release-channel work remain independent of this web cutover.

Deployment confirmed at `ef747f8`. Continue with live passkey sign-in and delegated data verification when an isolated account can complete the issuer prompt, and native device verification when artifacts and devices are available. Evaluate storage pressure and schedule failure-isolated backups before wider rollout.

UADS §0 five-hour checkpoint: 9% remaining, reset December 2 at 02:54 CET. Weekly checkpoint skipped per user instruction. Production remains live at ef747f8. Resume with authenticated sign-in verification and database backup scheduling. The workspace audit and native runtime checks still block a native release.

## Stay signed in · 2026-12-01

| Order / ID | Priority | Request | Status | Evidence or next action |
| --- | --- | --- | --- | --- |
| 11 / UM-11 | High | Request the issuer’s Stay signed in permission for web and native. | Implemented | Deployed at `34dc403`. The two live authorization paths request `offline_access` and the issuer accepts the request. Encrypted rotation, rejection and restart behaviour passed on fixtures. Complete live consent and native device verification with an authenticated test account. |

The production backup timer is enabled, and its initial dump restored successfully in a temporary PostgreSQL container. Move encrypted backups to a failure-isolated destination and document independent key recovery before wider rollout.

## Account Overview · 2026-12-04

| Order / ID | Priority | Request | Status | Evidence or next action |
| --- | --- | --- | --- | --- |
| 12 / UM-12 | High | Display the issuer profile in Account Overview and open sync settings from it. | Verified (web) | Deployed at `2679a99`. The real signed-in browser loaded the provider name, username and photo; Manage account & data opened Sync settings and loaded the hosted appearance record. Native device testing and the full storage migration remain tracked separately. |

| Order / ID | Priority | Request | Status | Evidence or next action |
| --- | --- | --- | --- | --- |
| 13 / UM-13 | High | Make the conversation display name and username follow X-Center ID. Keep About you and Check-in in Conversation profile. | Implemented | Deployed at `bb7c1c2`. The signed-in browser showed matching name and read-only identity fields; About you and Check-in remained editable. Browser masking prevented direct username comparison. API fixture tests cover exact handle matching, stable ownership, collisions, old invitations and private-field edits. Conversation-list navigation verified; an existing message thread and native device runtime still require verification. |

Five-hour usage checkpoint on December 4: 3% remaining. The account card and sync controls are deployed at 2679a99. No conversation identity changes have been applied. Resume UM-13 after the five-hour reset on 2026-12-04 at 18:13 CET.
