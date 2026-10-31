# Cloudflare Deployment

Both instances deploy from `main`. Select the configuration for the intended instance.
Application code and migrations are shared. Workers, databases, secrets, and voice rate limits remain separate.
Run both targets from the same checkout. The configuration files select the deployment resources.

| Target | Configuration | Worker and database | URL |
| --- | --- | --- | --- |
| Ammar | `wrangler.jsonc` | `below-your-means` | https://below-your-means.mohannaammar.workers.dev |
| Karim | `wrangler.karim.jsonc` | `below-your-means-karim` | https://below-your-means-karim.mohannaammar.workers.dev |

Initialize new instances with migrations only. Do not copy data or credentials between instances.
Keep production secrets in each Worker. Use test credentials in the ignored `.dev.vars` file for local preview.

## Architecture

- Next.js App Router runs on Cloudflare Workers through `@opennextjs/cloudflare`.
- D1 stores the app data using the existing SQLite-style schema.
- Static assets, PWA manifest, and icons are served by Workers Assets.
- Authentication stays password based with an HMAC session cookie.

Configured D1 databases use the binding `DB`:

```text
Ammar: e52799c3-8dc0-4509-96f9-7511eda3c140
Karim: 1ea10bb9-0a07-45af-98b1-84248952b6f0
```

## Local Preview

Create local Worker secrets:

```bash
cp .dev.vars.example .dev.vars
# Edit APP_PASSWORD and SESSION_SECRET.
```

Initialize and load local D1:

```bash
npm install
npm run d1:migrate:local
```

For Karim's local database, use `npm run d1:migrate:local:karim` instead.

Only restore `data/belowyourmeans.db` when it belongs to the selected instance:

```bash
npm run d1:import:local
```

Run the Worker preview:

```bash
npm run preview
```

Open `http://localhost:8787`.

For Karim's local configuration, use `npm run preview:karim` instead.

## Remote Setup

Authenticate Wrangler on the machine that will deploy:

```bash
npx wrangler login
```

Create or verify the D1 database:

```bash
npx wrangler d1 list
```

The default configuration targets Ammar. `wrangler.karim.jsonc` targets Karim.

Apply schema migrations:

```bash
npm run d1:migrate:remote

# Karim only
npm run d1:migrate:remote:karim
```

Only run remote migrations when intentionally changing schema. A normal deploy does not mutate D1 data.

Set Worker secrets:

```bash
npx wrangler secret put APP_PASSWORD --config wrangler.jsonc
npx wrangler secret put SESSION_SECRET --config wrangler.jsonc
```

For Karim's secrets, replace `wrangler.jsonc` with `wrangler.karim.jsonc`.

Deploy from the shared branch:

```bash
npm run deploy

# Karim only
npm run deploy:karim

# Both instances from one build
npm run deploy:both
```

These wrapper commands build before deployment. The current Next.js 15 version triggers OpenNext's support check.
Until a separate framework upgrade, build with an explicit override:

```bash
npx opennextjs-cloudflare build --dangerouslyUseUnsupportedNextVersion
```

Then deploy the built bundle to the intended target:

```bash
# Ammar only
npx opennextjs-cloudflare deploy --config wrangler.jsonc

# Karim only
npx opennextjs-cloudflare deploy --config wrangler.karim.jsonc
```

Run both deploy commands to publish the same build to both instances.

## Data Import

Only run data import commands when intentionally replacing Cloudflare D1 data.

1. Put the SQLite export at `data/belowyourmeans.db`.
2. Generate D1-compatible import SQL:

   ```bash
   npm run d1:export-sql
   ```

3. Import into remote D1:

   ```bash
   npx wrangler d1 execute below-your-means --config wrangler.jsonc --remote --file data/d1-import.sql
   ```

   For Karim, use `below-your-means-karim` and `--config wrangler.karim.jsonc` instead.

4. Deploy the selected Worker and test its live URL before changing DNS.

The import SQL resets app tables before inserting the exported data. Do not run it during a normal deploy.

## iPhone PWA Checks

After deploying, open the Cloudflare URL in iPhone Safari and verify:

- Login works and redirects to `/dashboard`.
- Share -> Add to Home Screen creates the app icon.
- The installed app opens in standalone mode.
- Entries, Money, Life, Dashboard, and Settings render without sideways scrolling.

The app already ships `public/manifest.json`, Apple web-app metadata, and SVG icons.

## Background reminder notifications

The app sends Web Push from a scheduled Worker every five minutes. Each active due reminder sends once per device and due timestamp.
Marking a reminder Done starts its next interval. Sending an alert does not change the reminder.
Device settings, Focus, network access, and the push provider can delay delivery.

The custom `worker.js` forwards web requests to OpenNext and handles the cron schedule.
Migration `0011_web_push.sql` adds device subscriptions and delivery records. It does not change financial records.
The sender skips work when push secrets are missing. Each instance needs its own VAPID key pair and device subscriptions.

Generate keys once in a private location outside the repository:

```bash
node scripts/generate-push-keys.mjs /absolute/private/bym-push-keys.json
```

The script creates a file with owner-only permissions. It never prints keys and refuses to replace an existing file.
The file contains `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
Use a valid contact email or HTTPS URL for `VAPID_SUBJECT`.
Keep the private key server-side. Keep the same pair across deployments to preserve device subscriptions.

After approval to deploy, apply the migration and upload keys to the selected instance:

```bash
# Ammar only
npm run d1:migrate:remote
npx wrangler secret bulk /absolute/private/bym-push-keys.json --config wrangler.jsonc
npx opennextjs-cloudflare build --config wrangler.jsonc --dangerouslyUseUnsupportedNextVersion
npx opennextjs-cloudflare deploy --config wrangler.jsonc
```

For Karim, generate a separate key file and select `wrangler.karim.jsonc` with its migration command.
Never import another instance's key file or device subscriptions.
Cloudflare can take several minutes to apply a changed cron schedule.

On iPhone or iPad with iOS 16.4 or later:

1. Add the app to the Home Screen from Safari.
2. Open the Home Screen app.
3. Open Settings, then tap Enable reminders.
4. Allow notifications when iOS asks.
5. Tap Send test notification.
6. Close the app and verify the alert.
7. Tap the alert and verify that Life opens.

The app preloads its service worker and public key before enabling the button.
The tap directly starts subscription, preserving the iOS permission gesture.
Blocked permission shows instructions for device Settings. Missing server setup shows a separate status.
Disable on this device removes the server registration and browser subscription. Logout stops this device's notifications first.
Password, session-secret, or VAPID-public-key changes invalidate old registrations.

Subscriptions and encryption keys stay outside financial exports and audit history.
The service worker does not cache financial pages or provide offline entry.
Delivery leases prevent concurrent cron runs from sending the same occurrence together.
Temporary failures use bounded retries; expired endpoints are removed. Stable notification tags reduce duplicates after uncertain provider responses.
Provider acceptance does not prove device display. Physical iPhone verification remains necessary.

Validation:

```bash
node --test tests/push-server.test.mjs tests/push-dispatch.test.mjs tests/push-worker.test.mjs
npx playwright test tests/push-notifications.spec.mjs
```

Browser tests mock push APIs. Unit tests verify encryption, VAPID signatures, scheduling, duplicate control, endpoint validation, and revocation.

## Voice entry setup

Voice entry adds no table, migration, import, or background transaction write. Configure the key only on the server. To store the key without changing production traffic, run the following interactively from the intended checkout:

```bash
# Ammar: creates an undeployed Worker version.
npx wrangler versions secret put OPENAI_API_KEY --config wrangler.jsonc

# Karim: creates an undeployed Worker version.
npx wrangler versions secret put OPENAI_API_KEY --config wrangler.karim.jsonc

# Verify the configured secret names; values are never displayed.
npx wrangler secret list --config wrangler.jsonc

# Check which version is serving traffic.
npx wrangler deployments status --config wrangler.jsonc
```

For Karim's verification commands, replace `wrangler.jsonc` with `wrangler.karim.jsonc`.

The staged secret becomes active after a release is deployed.
Upload code with `npm run upload` for Ammar or `npm run upload:karim` for Karim.
The current Next.js support override also applies to these build commands.
Verify the uploaded version's secret bindings before deploying it.
Use the selected configuration with `npx wrangler versions deploy`.

Deploy the feature code with the secret. Do not deploy the secret-only version as a code release.
The regular `wrangler secret put` command deploys immediately.
Use that command only when the production change is intended.
See [Cloudflare secret setup](https://developers.cloudflare.com/workers/configuration/secrets/).

For local development, create `.dev.vars` from `.dev.vars.example` and set `OPENAI_API_KEY`, `APP_PASSWORD`, and `SESSION_SECRET`. Use a separate test password and session secret. Keep `NEXTJS_ENV=development` and `SECURE_COOKIES=false` for localhost HTTP. Never commit `.dev.vars` or put the key in a `NEXT_PUBLIC_` variable. `npm run dev` uses the OpenNext local Cloudflare context; `npm run preview` builds and runs the Worker locally. Only a fresh local database needs the app's existing local migration setup.

The server defaults are `gpt-4o-mini-transcribe` and `gpt-5.4-mini`, verified against their current [transcription model](https://developers.openai.com/api/docs/models/gpt-4o-mini-transcribe) and [text model](https://developers.openai.com/api/docs/models/gpt-5.4-mini) documentation. GPT-5.4 mini uses low reasoning with a 4,096-token output budget (including reasoning). This setting passed live synthetic examples for expenses, consulting income, missing fields, selected and relative dates, non-USD input, multiple transactions, and Arabic text. Override `OPENAI_TRANSCRIBE_MODEL` and `OPENAI_PARSE_MODEL` server-side in `.dev.vars` locally or `wrangler.jsonc` for a release. A replacement text model must support the Responses API with strict Structured Outputs; model-specific reasoning is omitted for other model families. Model access still depends on your OpenAI project. Transcription does not force English, so Arabic and mixed speech can be retained; evaluate actual recognition quality on your device.

The two authenticated voice endpoints share `VOICE_RATE_LIMITER`: 10 requests per 60 seconds for this single-account app (normally two requests per recording). Cloudflare's limiter is per location and eventually consistent, not a global billing cap. The binding must be present; missing configuration fails closed and leaves manual entry available. Keep the namespace unique when copying the app to a separate Worker. Set a provider project budget separately if desired.

The browser enforces a 60-second recording limit and a 10 MiB audio upload limit. The server enforces 10 MiB audio plus 64 KiB multipart overhead, 4,000 transcript characters, 32 KiB parse requests, and 64 KiB provider responses. Body reads time out after 15 seconds and provider calls after 45 seconds. Audio filenames and content types must agree. No raw audio or transcript is persisted or logged by the feature. Responses parsing uses `store: false`; transcription has no equivalent store parameter. Provider retention policies still apply.

If a confirmed write times out or returns an uncertain failure, the modal retains the draft and prevents another confirmation. Check the refreshed entries before adding it again; a lost response does not prove the write failed. The app never automatically retries transaction writes.

### iPhone Safari and installed PWA checklist

Run against an explicitly authorized test instance over HTTPS, using test entries:

- Allow/deny microphone permission; verify denial, missing-device, offline, and unsupported-browser messages leave manual entry usable.
- Record in Safari and from the Home Screen app; verify elapsed time, Stop, Cancel, the 60-second limit, and that the microphone indicator clears on stop, cancel, navigation, and app backgrounding.
- Try “Paid 45 dollars at the supermarket,” “Received 500 dollars for consulting,” “Paid for groceries,” “Spent 20 yesterday,” Lebanese pounds, two purchases, silence, and Arabic/mixed speech.
- Verify the review modal opens without creating an entry. Edit every field, including the USD amount and date. Missing/invalid values disable confirmation; direct corrections need no model call.
- With the keyboard open, reach every field and action, scroll vertically, and verify no sideways scrolling. Check VoiceOver title/labels/status and keyboard focus trapping/restoration.
- Stop, press Enter in a field, switch focus, Cancel, and dismiss before saving: none should save. Confirm once: exactly one entry and refreshed totals. Repeated taps must not duplicate it.
- Correct the transcript and request interpretation again; field corrections must survive until explicit replacement. Cancel while processing and verify late responses do not reopen the modal.
- Simulate a failed/lost save response: retain edits, communicate uncertainty, and check the entry list before attempting another add.

Reference: [OpenAI file transcription formats](https://developers.openai.com/api/docs/guides/speech-to-text), [strict Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), and [Cloudflare rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

## Rollback

If a deploy fails, roll back to a previous Worker version from the Cloudflare dashboard or Wrangler. D1 Time Travel can help recover remote D1 state if a separate migration or import caused data issues.
