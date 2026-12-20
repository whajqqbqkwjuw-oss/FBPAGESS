# fbpagess

**Facebook Page Publishing Management System** by [Aldwin Padronia](https://www.facebook.com/katagaki.nnn). Copyright © 2026 Aldwin Padronia.

fbpagess is an authenticated, responsive publishing workspace built with Node.js, Express, EJS, MongoDB Atlas/Mongoose, Server-Sent Events, and the official Meta Graph API. The Render root URL redirects to sign-in when necessary and opens the dashboard after authentication.

## What it publishes

fbpagess publishes **one new link post on the connected Page**, pointing to an existing public post owned by that same Page. It does not copy media, post to personal Profiles or Groups, use Facebook's consumer Share dialog, or publish repeatedly in a loop. Supported sources are direct numeric `https://www.facebook.com/<page-id>/posts/<post-id>` URLs and numeric `permalink.php`/`story.php` URLs with `id` and `story_fbid`. Share shortcuts, username-only paths, opaque `pfbid` identifiers, reels, and generic URLs are intentionally rejected. If Facebook shows an opaque URL, obtain the numeric Page and post IDs through your authorized Page tools/API and construct the numeric URL. Paste URLs only after connecting the owning Page.

## Install locally

1. Install Node.js 22 or newer and clone the repository. Run `npm ci`.
2. In MongoDB Atlas, create a cluster and a **Database Access** user with `readWrite` on a dedicated `fbpagess` database. In **Network Access**, allow your development IP. Copy the Atlas **Drivers** URI, URL-encode any special characters in the database password, and include `/fbpagess` as the database name. A local MongoDB instance can be used for development instead.
3. Copy `.env.example` to `.env`. Set `NODE_ENV=development` for local HTTP. Fill in `MONGODB_URI`, both security keys and both bootstrap administrator fields. Generate keys locally:

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   Use the first output for `TOKEN_ENCRYPTION_KEY` and the second for `SESSION_SECRET`.

4. Run `npm start`, open `http://localhost:10000` and sign in with the bootstrap account. Remove **both** bootstrap variables after the administrator exists. Existing users are not overwritten. For a forgotten password, recover via trusted database administration and re-bootstrap a new administrator, then revoke the old administrator’s sessions and disable access as appropriate. There is no public signup or password reset endpoint.

| Variable               | Purpose                                                                                                                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`             | `production` requires HTTPS for authenticated routes and sets Secure host-only cookies. `development` is for local testing only.                                                        |
| `PORT`                 | HTTP listen port, defaults to `10000`; Render supplies its own value.                                                                                                                   |
| `MONGODB_URI`          | Dedicated Atlas or local MongoDB connection URI.                                                                                                                                        |
| `META_APP_ID`          | Meta Developer App ID; optional if using manual Page tokens only.                                                                                                                       |
| `META_APP_SECRET`      | Meta App secret, used server-side during the OAuth exchange.                                                                                                                            |
| `META_REDIRECT_URI`    | Exact absolute `/oauth/callback` URI in Meta settings. In production use HTTPS. Set all three OAuth variables together or leave all unset.                                              |
| `META_GRAPH_VERSION`   | Explicit Graph API version; defaults to `v25.0`. Verify your app supports the version before deploying or upgrading.                                                                    |
| `TOKEN_ENCRYPTION_KEY` | Base64 encoding of exactly 32 random bytes. Keep stable across deploys. To replace the key, disconnect and reconnect Pages unless you have migrated the encrypted credentials securely. |
| `SESSION_SECRET`       | Random server-side secret of at least 32 characters; changing it invalidates existing sessions.                                                                                         |
| `ADMIN_EMAIL`          | Initial administrator email, lowercased.                                                                                                                                                |
| `ADMIN_PASSWORD`       | Initial administrator password, 14–256 characters; use a unique strong password.                                                                                                        |

## Meta Developer App setup

1. In [Meta for Developers](https://developers.facebook.com/apps/), configure Facebook Login for your app/use case. Add your exact callback (for example `https://your-service.onrender.com/oauth/callback`) to **Valid OAuth Redirect URIs**, then set the app ID, secret and redirect URI on your service.
2. Configure `pages_show_list` (discover Pages), `pages_read_engagement` (read Page posts), and `pages_manage_posts` (publish and delete Page posts). If Meta requires App Review, Advanced Access, Live mode or business verification for your intended accounts, complete those steps. Development-mode access is normally restricted to app roles and their authorized assets.
3. Sign into fbpagess and use **Connect with Meta**. fbpagess requests these permissions, exchanges the authorization code server-side, and reads eligible Pages and their Page tokens via `/me/accounts`. It verifies each returned account before saving. Only the first returned results page (up to 50 eligible Pages) is imported; additional Pages can be connected manually. Login state is single-use and expires after 10 minutes. Page tokens use Meta's actual lifecycle. The app does not extend or refresh them automatically.
4. Alternatively, generate a Page access token using Meta’s tools with the above permissions and authorized Page access, paste it into **Facebook Page Access Token**, and click **Validate Token**. A successful Page identity check is **not** proof that the token can publish, delete, or read every post. OAuth also checks the returned Page tasks; Meta authorizes each operation when called. **Recheck** revalidates identity; an expired/invalid token reported by Meta is marked invalid. Reconnect with a new credential if necessary. **Clear Token** clears pasted input first; with no pasted token, it removes the selected saved credential after confirmation.
5. Meta permissions, Page tasks and app configuration vary. An app that enforces app-secret proof on Graph reads must use a supported setup compatible with this bearer-header integration; this application does not send access tokens in query strings.

## Dashboard and publishing workflow

- Select the connected Page, enter a supported URL and select **Validate Post URL**. The server reads the source Graph post and checks `id`, `from`, `is_published`, and `privacy.value`. It requires ownership and explicit `EVERYONE` plus `is_published: true`. If Meta omits a field, returns another value, or does not allow reading it, the source is blocked. A Page access token, a visible permalink, and successful fetch alone do not prove a public audience. fbpagess never changes privacy. Use **Retry Verification** after checking visibility on Facebook. **Preview Content** displays available text; a missing message does not imply the post is inaccessible.
- **Publish** confirms and queues one link post. **Scheduled Publishing** selects a Page and a date in your device’s local time. MongoDB stores UTC operation dates. Pending schedules can be moved or cancelled. Jobs persist across restarts and are picked up after their due time; that time is an earliest start, not a guaranteed publication time. The worker revalidates identity, ownership and visibility immediately before publishing.
- **Slow** waits at least 5 minutes between starts; **Normal** waits 2 minutes; **Fast** waits 1 minute; **Custom** accepts 60–86400 seconds. App-side database cooldowns, a per-account Meta request limiter, Meta’s own restrictions, and a 15-minute worker backoff on Meta rate-limit responses apply. The next eligible time does not override a future schedule. Rate-limit and failed jobs are not silently retried.
- **Pause** stops new claims, **Resume** permits eligible claims, and **Stop** pauses and cancels pending operations. None can recall a Graph API call already claimed or in progress. A unique index prevents duplicate active operations per workspace and source, including successful or ambiguous publications. A lost response or worker restart during a claim is recorded as uncertain instead of automatically repeating a write. Verify uncertain results on Facebook. Do not remove duplicate guards without reconciling the remote operation.
- Counters come from stored statuses. **Successful** means Meta confirmed a remote post ID. **Failed** includes ambiguous/interrupted outcomes. **Completed** is successful plus failed; cancelled jobs are not completed publications. **Elapsed** is time since the current claim, and **Average duration** uses actual measured completed job durations. Dashboard metrics and logs update over authenticated SSE, backed by MongoDB, roughly every three seconds.
- **Live Logs** supports status filtering, message search and pagination; the latest page shows new entries at the bottom. **Download Logs** exports up to 10,000 matching entries as JSON. Logs contain safe event messages, operation numbers, and timestamps, not tokens or raw Graph error payloads. History includes search, status filtering, order, dates, results, and verification.

## Auto Delete and Facebook deletion

**Auto Delete** applies to **local activity logs**, checked once per minute, after 1, 5, 12 or 24 hours; Disabled preserves them. **Manual cleanup** and **Clear Logs** delete only stored local activity logs. Expired sessions and OAuth state are cleaned independently. User accounts, active jobs and publishing history are not deleted. The cleanup result is stored separately from the activity logs.

The **Facebook post deletion** card lists successful workspace publications. Choose the post, check the exact Page/remote ID, and type the ID to confirm. The server revalidates the credential, verifies the remote post owner, and asks Meta to delete it. Meta independently enforces the token’s delete permission. Confirmed deletion is recorded in history. Interrupted or unknown deletion must be verified directly on Facebook; it is not retried automatically. Clearing local logs **never** removes Facebook posts.

## Deploy to Render

1. Push the branch containing this project to GitHub. Create a Render **Web Service** from that branch or use `render.yaml` as a Blueprint. Build: `npm ci --omit=dev`. Start: `npm start`. Health check: `/healthz`.
2. Configure `NODE_ENV=production`, Atlas URI, encryption key, session secret and bootstrap account in Render’s **Environment** panel. Do not commit these values. Allow Render’s outbound IP ranges in Atlas for the selected region, or use approved private networking if available. Use Atlas TLS (the standard Atlas connection string does this).
3. Deploy one **always-on** instance. Render terminates HTTPS, and the app trusts that single proxy hop. A sleeping service does not process schedules while asleep; jobs remain in Atlas and resume when it starts. Render’s filesystem is not used for persistent data. Health returns 503 if MongoDB is unavailable; Mongoose reconnects after transient disconnects and the worker resumes polling. Shutdown stops new polling, closes SSE clients and waits up to 30 seconds for active work.
4. Open the HTTPS Render service URL. Sign in and confirm that MongoDB shows connected. Remove bootstrap variables after confirming the account. For OAuth, configure the three OAuth variables and register the final Render callback URL in Meta, then redeploy. Validate a real Page token and test posting on a Page you control before offering access to others.
5. Keep the documented one-instance topology unless you review worker concurrency, distributed request limiting and SSE queries for your workload. MongoDB stores the job state and claim guards; it cannot atomically commit a write to Meta.

## Troubleshooting and security

- **503 at startup**: Confirm Atlas credentials, database name, network allowlist, and security key lengths. Startup logs are intentionally generic for database errors. Use `/healthz` for health readiness, not Meta status.
- **Meta rejection**: Verify Graph version, Meta app mode, approved permissions, token expiration, asset assignments, and Page tasks. Source URL checks and credential checks are distinct. A missing public audience field is not a success; some posts cannot be used through this workflow.
- **Job still pending**: Check pause state, selected schedule time, cooldown, Atlas connectivity and whether the Render instance is asleep. When Meta reports an ambiguous write, inspect the Page before attempting any manual recovery.
- Store secrets in Render’s environment or a secret manager, enable MFA on Render, GitHub and Meta, use least-privilege Atlas credentials, back up Atlas, keep dependencies updated, and review Meta’s Platform Terms. The app uses scrypt password hashing, opaque database-backed sessions, CSRF protection, scoped queries, bounded requests, CSP, authenticated server-sent events, and authenticated encryption for credentials. Use the Render proxy as documented; do not expose the Node listener directly in production. An administrator with direct MongoDB access can still inspect operation and Page metadata.

## Testing

Run `npm test` for HTTP/startup behavior, security helpers, source URL validation, Graph contract tests using local HTTP response doubles, and an optional integration workflow. No test posts to Facebook. To run the workflow against a real MongoDB server, supply `TEST_MONGODB_URI` with credentials that can create and drop a disposable database. The test assigns a random database name. Deploy with real Meta credentials only after exercising access, publication, and deletion separately on a test Page; test doubles cannot establish App Review status or Graph permissions.

Source is organized under `src/` by responsibility, with EJS views in `views/`, static assets in `public/`, and Node test files under `tests/`.
