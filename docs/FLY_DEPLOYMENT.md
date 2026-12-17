# Fly deployment (`credentis`)

Deploy from the repo root with `sh scripts/fly-deploy.sh`. It stages vclogin, refuses any Fly account other than the expected one, and deploys one machine with the `credentis_data` volume mounted at `/data`.

Data on the volume:

| Path | Contents |
| --- | --- |
| `/data/persistence.db` | Platform, organisation and user records (SQLite) |
| `/data/tenants.db` | Tenant registry |
| `/data/askar/data/wallet/shared-controller-agent/sqlite.db` | Askar wallet: root agent profile plus one profile per tenant |
| `/data/postgres` | Hydra only |
| `/data/credo.log` | API log, appended. Empty it in place with `: > /data/credo.log` |

## Mobile web and Android release

The Fly script builds the mobile web app at `/app`; it does not deploy the separate portal.
After it has staged `deploy/fly/mobile-web`, build the APK from `credo-ui/mobile`:

```sh
NEXT_PUBLIC_API_URL=https://ldk-ifacilities-api.onrender.com bash ./build-mobile.sh
```

2026-12-02 — The next LDK iFacilities APK talks to `https://ldk-ifacilities-api.onrender.com`. Copies already on phones still talk to Fly. An invite opened in that older app is not on Fly, so the app says the link has expired. The invite on the live site stays open for 7 days. This build has not been made yet.

The script increments the Android version and writes the signed APK to `credo-ui/mobile/dist`.
For an undistributed rebuild of the same version, set `SKIP_VERSION_BUMP=1`.
Verify the APK's version and signing certificate before sharing it.

2026-12-04 — Android 1.0.55 (56) is the updater shell, signed with the same key. Phones that already have it take later copies from the API, not the Play Store. One install of that build is still by hand. After it, screens publish with `WEB_ONLY=1` and `MOBILE_RELEASE_TOKEN`, and a newer APK shows **Update the app** for one Android confirm. The token stays in the Render dashboard.

2026-12-06 — Phone screens 1.0.59 are published for Android 1.0.55 (56). They record the invoice made in the accounts software and name the step a job is on. Open with another app is in the phone project and needs the next native install; 1.0.55 does not include that chooser.

2026-12-07 — Phone screens 1.0.61 are published for Android 1.0.55 (56). A field worker sees their own jobs on Home. Giving a job out or moving it says what happened, and the office sees who does it at the top of the job. The worker's step is Confirm arrival or Start the job.

2026-12-07 — Android 1.0.56 (57) is published, signed with the same key. It is the install that can open a PDF in Word, Copilot, Drive, or another app. Opening a file stays inside the app; Open with another app is the button on that viewer and the fallback when the file cannot be shown. A phone still on 1.0.54 needs that file copied on once.

2026-12-07 — Screen updates stay automatic on Android 1.0.55. Phone screens 1.0.64 are published for that install (1.0.63 before it). The 1.0.56 install is not required for them, so the app does not ask to install it. The install sheet opens only when the published screens will not run on the phone. APK downloads go directly into the app cache root because Android's downloader does not create nested directories. Settings → Automatic updates is on by default and checks while the app is open. A finished update says Updated.

2026-12-07 — Phone screens 1.0.66 are published for Android 1.0.55 (56). An incomplete PDF says it is not a complete PDF, a locked one says it is locked with a password, and any other file that cannot be drawn says it could not be shown here. A purchase order whose code was already read shows that code as the QR image. The 1.0.56 install stays optional.

2026-12-07 — Phone screens 1.0.67 are published for Android 1.0.55 (56). Who does a job is at the top of the job, with "Not assigned" to take someone off; the office can email the invoice with the photos, documents and the original PO; a new job can be PPM, Litter picking, High level cleaning or Cleaning and carry files; the join page starts on the invited number's country; and People says an invite already sent still works after a phone or email is edited. The 1.0.56 install stays optional.

2026-12-07 — Phone screens 1.0.68 are published for Android 1.0.55 (56), built from commit 40f7e4a. When the Jobs list leaves out a step file over 256 KB, the opened job is loaded in full, so one large photo no longer says it could not be shown here. The 1.0.56 install stays optional.

2026-12-08 — Phone screens 1.0.75 are published for Android 1.0.55 (56) after both Render services went live on 979eae0 (1.0.68 on 2026-12-07 was built from 40f7e4a: a job opened from the Jobs list that left out a step file over 256 KB is loaded in full). Every job's billing has a visible "+ Add client invoice" (or "Edit client invoice") that starts from Xero; a new job has an optional Client invoice block with the External invoice ref and the invoice PDF; Email the invoice says what is missing when there is no invoice yet; and when a status chip finds nothing among the newest jobs the list says "choose Show more jobs". The 1.0.56 install stays optional.


2026-12-07 — Render builds. Seven Render builds failed between 22 November and 7 December: the API once (d60f0a1) and the portal six times (f1b4717, 94a5c0c, 16d9ce0, 573f49c, a4a5d23, 8b17cd8). Each was a type error the local build did not show. The commit used a change that was still only in the working tree, such as the purchase order `qrText` field, or a shared screen imported a server file the portal image does not copy (`mailClock`). The next commit fixed each one, and both services run 6597aa3. Before a push, run `scripts/render-build-check.sh` (or name a commit). It builds only committed files: the API with `yarn build`, and the portal with only what `deploy/render/Dockerfile.portal` copies. It shows the same errors Render showed for a4a5d23 and 94a5c0c. Use Node 24.22.3, the image's version. The chain tests in a clean checkout need test values for `CONTACT_HASH_PEPPER`, `PIN_SALT` and `PII_ENCRYPTION_KEY`; the local `.env` supplies them.

2026-12-09 — Job files in Firebase Storage. Photos, signatures and PDFs of jobs leave the database for the Firebase Storage bucket of the LDK service account. Set `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY` and `FIREBASE_STORAGE_BUCKET` on the API (the same names and values as the LDK camera service). `render.yaml` sets `FILE_STORE=firebase` and `FILE_STORE_PREFIX=sgk/`. Until the four Firebase values are set, files stay in the database and the log says so once. Migration 182 queues every job and step saved with more than 64 KB, whichever service wrote it, including every job already there. A background drain moves each inline file over 16 KB to the bucket, under `<prefix>runs/<organisation>/<job>/<sha256>.<ext>`. It leaves `stored:<type>,<key>` in its place. The PO and email files of a job (`job_intake_attachments`, migration 184) move the same way once their PO code has been read, under `<prefix>intake/<organisation>/<intake>/<sha256>.<ext>`; the row keeps its `storage_key` and an empty content, and the open file route reads the bytes back from the bucket. A newer save always wins, because the row is written only if nobody changed it meanwhile. The open job (`GET /workflows/runs/{id}`), the job's file route, the client's job status page and the payment timeline turn references back into files. The job list leaves them out, as it does for large inline files. Check the bucket with `FILE_STORE=firebase npx ts-node --transpile-only scripts/file-store-check.ts`. It writes, reads and deletes one object and prints no secret. The Render disk still holds the SQLite databases, the Askar wallets, phone releases and the older file tables (mail, staff documents, request files, logos), so `numInstances` stays 1. The disk can come off, and autoscaling can be turned on, only after those move to Postgres and one background worker runs the timers.

The 1.0.38 (39) Android release includes the shared sample-receipt/sharing onboarding
guide and eight original 1080×1080, 60 fps vector animations. The same guide is included
in the portal source; deploying Fly's `/app` does not publish the separate portal.
WhatsApp header assets retain their filenames and now render at 1600×836.
Build and verify the upgrade certificate with `bash ./build-and-sign-apk.sh`.

2026-10-27 — Android 1.0.46 (47), signed with the same upgrade certificate, is in `credo-ui/mobile/dist/credentis-1.0.46-47.apk`. It adds the country-code dropdown with national flags on every phone field, and slower side entrances on the sign-up guide. The same phone screens are on Fly at `/app`. This deploy does not publish the separate portal.

2026-10-30 — Android 1.0.49 (50), signed with the same upgrade certificate, is in `credo-ui/mobile/dist/credentis-1.0.49-50.apk`. It points at `https://credentis.fly.dev`. The same phone screens are on Fly at `/app`, including the inbox request path: a short step summary, a switch you confirm, then the decision inside the organisation. This deploy does not publish the separate portal.

2026-11-01 — Android 1.0.50 (51), signed with the same upgrade certificate, is in `credo-ui/mobile/dist/credentis-1.0.50-51.apk`. It points at `https://credentis.fly.dev`. The same phone screens are on Fly at `/app`. This release names the people on a job, waits to mark a job's payment reconciled until the client invoice is paid, and uses plain words on Network, Manage records, and the money question. This deploy does not publish the separate portal.

The login screen centers its content on a full-height surface, without a browser-style card.
Its initial height stays stable across keyboard-only resizes so closing the keyboard cannot
move Sign in under a tap. Width/orientation changes update the layout; short screens scroll.
Phone/biometric sign-in is shown only for an enrolled, supported device with a remembered wallet.

Android now installs the official `@capacitor/splash-screen` plugin (Capacitor 7).
The plugin owns native splash installation; `MainActivity` must not also install it.
The launch theme supplies a shield/check vector and light/dark background colors.
The mounted app hides the native splash on the next frame, with a five-second automatic
fallback if startup fails. That fallback is not a minimum branding delay.
After a static build, run `npx cap sync android` and confirm SplashScreen is in the plugin list.

### Trusted-device sign-in

- First sign in with your existing account PIN and accept the PlatformIdentityVC.
  Open **Settings > Sign-in and security** in the Android app and confirm your current PIN to turn on sign-in with this phone.
- If registration already created the account before a response failed, sign in with that PIN.
  Retrying registration returns HTTP 409 with sign-in guidance, not a server-error response.
- Existing Android releases send a local key `alias` during enrollment. The API accepts that
  optional field for compatibility but never uses it as server identity or attestation evidence.
- Attestation roots are pinned by public key from Google's official root list, not by the
  entire certificate fingerprint, so reissued root certificates with the same key are supported.
  An untrusted-root rejection logs only the root certificate fingerprint for diagnosis.
- Enrollment requires Android 11+, a secure screen lock, hardware key attestation,
  a locked verified boot state, Google's trusted certificate roots/revocation service,
  and the actual release signing certificate. Unsupported phones keep account-PIN login.
- Configure `ANDROID_APP_CERT_SHA256` with the release certificate's SHA-256 fingerprint.
  `ANDROID_APP_PACKAGE` defaults to `com.credentis.mobile`. Missing certificate configuration
  fails enrollment closed; never use a debug certificate for the production application.
- The login key allows strong biometrics **or the phone screen lock** per use.
  Payment keys remain separate and biometric-only; phone-PIN fallback cannot release money.
- “Sign in with this phone” obtains an unauthenticated one-time server challenge, signs
  its exact bytes with the enrolled key, and checks the account's PlatformIdentityVC
  through the existing holder/verifier flow. It does not depend on an unexpired bearer token.
- Portal and partner/OIDC sign-ins display a Credentis app link/QR. The app shows the
  server-resolved requester and released claims before local confirmation. Only an exact,
  unexpired locally issued request can be approved; the browser's secret poll token is still required.
- An enrolled phone can approve a new account PIN without the old account PIN, after
  fresh device and platform-credential verification. Changing a PIN or removing a device
  invalidates **all** existing personal and derived organisation sessions. Remaining enrolled
  phones can sign in again. Device removal also cancels that key's pending approvals.
- These are **device-gated server-hosted wallets**, not exclusive phone custody of the VC
  holder key. A copied VC alone is not account recovery. Lost-device recovery, iOS enrollment,
  passkeys and moving holder keys into native hardware remain separate work.

Release gates: run the focused authentication/attestation suites, both UI builds, the bridge
build and Android unit tests. Before enabling or distributing trusted-device authentication,
test a real release-signed phone: enroll, sign out/expire the bearer token, confirm with
strong biometrics and screen lock separately, approve portal and partner QR requests,
reject/replay a request, change a forgotten account PIN, remove a device and retest sessions.
An emulator/browser cannot prove production hardware attestation or OS authentication behavior.

Design references: [Android splash screens](https://developer.android.com/develop/ui/views/launch/splash-screen),
[accessibility](https://developer.android.com/guide/topics/ui/accessibility/apps),
and [edge-to-edge insets](https://developer.android.com/develop/ui/views/layout/edge-to-edge).

## Resetting all organisations and users

Use this to start onboarding again with the same phone numbers and emails. It removes:

- every organisation and personal wallet (Credo tenants and their Askar profiles)
- every row in `persistence.db`, including audit logs, policy decisions and outbox messages
- `tenants.db`
- partner OAuth clients in Hydra

It also rotates the JWT secret, which signs everyone out.

It keeps:

- the root agent with its DIDs and keys
- global VC schemas and credential definitions (`tenant_id = 'global'`)
- the system payment providers (`tenant_id = 'system'`)
- the seeded platform workflow template (`tenant_id IS NULL`)
- migration history
- WhatsApp and other platform settings held in Fly secrets

The keep-list is `PLATFORM_KEEP_ROWS` in `src/services/platform/PlatformDataResetService.ts`.

Steps:

```sh
fly ssh console -a credentis -C "sh -c 'echo wipe-org-and-user-data > /data/RESET_ORG_USER_DATA'"
fly machine restart -a credentis
fly ssh console -a credentis -C "sh -c 'ls /data/backups; cat /data/backups/pre-reset-*/report.json'"
```

On the next start, before anything opens the databases, the server copies `persistence.db`, `tenants.db` and the Askar wallet to `/data/backups/pre-reset-<time>/`. After the agent starts and before the API accepts requests, it does the following in order:

1. Dry-runs the database wipe.
2. Deletes every Credo tenant.
3. Deletes the partner clients from Hydra.
4. Wipes the database rows.
5. Rotates the JWT secret.
6. Writes `report.json` and removes the flag.

If the flag's content is not exactly `wipe-org-and-user-data`, or any step fails, the server starts normally and renames the flag to `RESET_ORG_USER_DATA.failed` with the reason. A failed Credo tenant deletion stops the reset before any data is removed.

To restore, stop the app and copy the files from the backup folder back to their original paths:

- `data-persistence.db` → `/data/persistence.db`
- `data-tenants.db` → `/data/tenants.db`
- `shared-controller-agent-sqlite.db` → the Askar path above

Delete the `-wal` and `-shm` files next to each restored database before starting again.

2026-12-09 — Deploy `4786d13` is live on the API and the portal; phone screens 1.0.76 (native 56) were published with `WEB_ONLY=1`. Commit `10e9de4` (Money in job links, no greyed Close, PO beside QR) is live on both services (API dep-dcchk2942hec73ehr5h0, portal dep-dcchk2942hec73ehr5c0); phone screens 1.0.77 (native 56) were published after it.

2026-12-10 — Job files now go to Firebase Storage on production. `FIREBASE_ADMIN_PROJECT_ID`, `FIREBASE_ADMIN_CLIENT_EMAIL`, `FIREBASE_ADMIN_PRIVATE_KEY` and `FIREBASE_STORAGE_BUCKET` (the LDK camera service's values) plus `FILE_STORE=firebase` and `FILE_STORE_PREFIX=sgk/` were set on the API service, and deploy `dep-dcdhfme8bjmc738tp7o0` (commit `6905769`) restarted it. The log reads "Job files move to the firebase file store" and `RunFileOffloader` reports batches moved; health went from heap 91% (degraded) to 67% (healthy). Render does not restart a service when an environment variable is changed through the API; trigger a deploy. Checking the bucket from a WSL machine needs `NODE_OPTIONS="--dns-result-order=ipv4first --no-network-family-autoselection"` (IPv6 fails there; Render is not affected). The PO and email file move (migration 184) reaches production with the next push.

2026-12-10 (later) — Android 1.0.58 (59) is published, signed with the same key as 1.0.56 (57), so it installs over it. It declares the camera permission, so Android shows its camera dialog after the app's own explanation (1.0.56 never could). Phone screens 1.0.91 are published for Android 1.0.55 (56) and later (`MIN_NATIVE_VERSION_CODE=56`), so every phone on the updater shell takes the screens by itself; the 1.0.58 install stays optional and shows **Update the app**. Both services were live on d609174 before the screens were published. The new APK's `capacitor.config.json` carries `autoUpdate` on and the update address `https://ldk-ifacilities-api.onrender.com/api/mobile/release`. Screens in 1.0.91: the contractor attendance report as its own document, a type tag on every document row, closed jobs kept under Done and Completed, and the job starting by itself after the on-site check.

2026-12-11 — The phone offers a newer Android install on every open, not only when the screens need it (`credo-ui/mobile/lib/appUpdate.ts` `newerInstall`; the server flag `native.required` is no longer the gate). Android still asks for one confirm; a silent install needs the Play Store or device management, which this build does not use. Screens keep updating by themselves through the updater.
2026-12-11 (later) — Phone screens 1.0.99 are published with `MIN_NATIVE_VERSION_CODE=56`, so phones on Android 1.0.55 (56), 1.0.58 (59) and 1.0.59 (60) take them by themselves on open. An earlier 1.0.97 publish used the default minimum (60) and was replaced the same day; do not leave that default when publishing screens. Commit `c13ad9e7` (practice job and tour name the on-site check once) is live on the API and the portal.

2026-12-12 — Commit `cf833fb0` (soft clock-in, Free/near Who goes out, worker Going-there distance) is live on both services (API `dep-dcei79ojo6nc73c2r2ig`, portal `dep-dcei79ojo6nc73c2r2dg`). Phone screens 1.0.107 are published with `WEB_ONLY=1` and `MIN_NATIVE_VERSION_CODE=56`, so phones on Android 1.0.55 (56) and later take them on open with no install click. Native 1.0.59 (60) stays optional (`native.required` false).

2026-12-17 — Phone screens **1.0.111** (`WEB_ONLY=1`, `MIN_NATIVE_VERSION_CODE=56`) fix the signed-in
`Application error… loading localhost` crash from 1.0.110 (`No QueryClient set` from a dual
`@tanstack/react-query` webpack copy). No new APK; phones on Android 56+ take 1.0.111 on the next open.

2026-12-18 — Phone screens **1.0.117** (`WEB_ONLY=1`, `MIN_NATIVE_VERSION_CODE=56`): Credentis Guard login /
Device Guard copy, lost-phone recover access, security re-enrol routing. No new APK. Capgo does not erase
Keystore Device Guard keys. Org Guard policy API still needs an API deploy before Settings → Records Guard
card works against production.

2026-12-18 — Phone screens **1.0.116** (`WEB_ONLY=1`, `MIN_NATIVE_VERSION_CODE=56`): Credentis Guard login/recovery copy, Device Guard wording, security re-enrol routing. Device Guard enrol still uses existing wallet device-key APIs (no new APK). Org Guard policy API is local-only until the API is deployed.
