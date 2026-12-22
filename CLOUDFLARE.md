# Cloudflare Deployment

## Production release source

Ammar uses Cloudflare Access and the original Worker password. Guest instances support password changes in Settings.
Use the release archive for the target instance under `bym-release-backups/<release>/<target>/`.

1. Check the active Worker version with `npx wrangler deployments list --config <config>`.
2. Match that version to `deployed_version` in the target's `manifest.json`.
3. Copy its `source/` directory into a separate build directory. Check the files against `source_sha256`.
4. Apply the requested change to that copy. Compare the result with that instance's previous release.
5. Build, test, and deploy each instance separately. Save the verified source and deployed version in a new release archive.

| Target | Configuration | Worker and database | URL |
| --- | --- | --- | --- |
| Ammar | `wrangler.jsonc` | `below-your-means` | https://below-your-means.mohannaammar.workers.dev |

Keep guest configurations private. Use a separate Worker, self reference, rate limit and D1 database for each guest.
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

Only restore `data/belowyourmeans.db` when it belongs to the selected instance:

```bash
npm run d1:import:local
```

Run the Worker preview:

```bash
npm run preview
```

Open `http://localhost:8787`.

## Remote Setup

Authenticate Wrangler on the machine that will deploy:

```bash
npx wrangler login
```

Create or verify the D1 database:

```bash
npx wrangler d1 list
```

The default configuration targets Ammar. Check the target configuration and D1 ID before each command.

Apply schema migrations:

```bash
# Select exactly one target.
npm run d1:migrate:remote
```

Only run remote migrations when intentionally changing schema. A normal deploy does not mutate D1 data.

For Ammar only, use these commands if you need to set the initial secrets.

```bash
npx wrangler secret put APP_PASSWORD --config wrangler.jsonc
npx wrangler secret put SESSION_SECRET --config wrangler.jsonc
```

## Instance passwords

Guest instances use `PASSWORD_SELF_SERVICE=1`. Each Worker has a separate login rate limit, session secret, password pepper and push keys.
Migration 0020 adds the credential table. Only instances with password changes enabled require it.
D1 stores a random salt, a password verifier and a session revision. Financial exports exclude these fields.
A password change invalidates earlier sessions and notification registrations. Enable notifications again if needed.

For a **new, empty** instance, apply its migrations first. Use a new private directory outside the repository.
Generate push keys with `scripts/generate-push-keys.mjs`. Then run the initialization script once.

```bash
node scripts/initialize-password.mjs /private/path/keys.json /private/path/init.sql /private/path/initial.txt
```

Run `wrangler d1 execute` with the selected database, configuration, target and SQL file.
For the first deployment only, pass `--secrets-file /private/path/keys.json.secrets.json` to the deployment command.
For a local test, use test secrets in the isolated preview directory. Do not copy production keys to local previews.
Keep the initial password private. Remove temporary files after verification. Never run initialization during an update.

## Deploy one instance

The pinned Next.js 15 build requires the OpenNext version override.
Run these commands inside the release directory. Set `CONFIG` to the selected configuration from the table.

```bash
npx opennextjs-cloudflare build --config "$CONFIG" --dangerouslyUseUnsupportedNextVersion
npx opennextjs-cloudflare deploy --config "$CONFIG" --dry-run
# Verify the Worker, self reference and D1 database before continuing.
npx opennextjs-cloudflare deploy --config "$CONFIG"
```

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

   This example targets Ammar only. Never copy data between instances.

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

For a new instance, follow the initial password setup above.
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

## Rollback

If a deploy fails, roll back to a previous Worker version from the Cloudflare dashboard or Wrangler. D1 Time Travel can help recover remote D1 state if a separate migration or import caused data issues.
