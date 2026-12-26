# Krikbuzz Live

Krikbuzz Live is a mobile-first cricket match centre. Choose **Live** to follow the simulated India–Australia match, predict the next over, chat with fans, and ask about the score. The demo plays two innings of up to three overs and starts a new game under the same `demo` match ID. A fresh delivery arrives every 2.6 seconds.

Open the [hackathon judging preview](https://suggestion-evanescence-identified-sit.trycloudflare.com/demo) to view scores and ask a question as a guest. This HTTPS preview runs through a temporary tunnel to the demo host.

## Run locally

Use Node.js 24 and npm. The checked-in Node version is in [`.node-version`](.node-version).

```sh
npm ci
npm start
```

Open the [international match centre](http://localhost:3000). It opens on live international matches, with fixtures and completed games available under Schedule and Results. To configure admin, fan, or AI settings, copy [`.env.example`](.env.example) to `.env` and fill in the relevant values before startup. Use `cp .env.example .env` in Bash or `Copy-Item .env.example .env` in PowerShell. The server creates the SQLite database under `data/` on first run.

### Test logins

| Role | Email | Password |
| --- | --- | --- |
| Fan | Sign up in the app or set `FAN_EMAIL`, for example `fan@example.test` | Choose a password of at least 10 characters at signup or set a seed `FAN_PASSWORD` of at least 12 characters |
| Admin | Set `ADMIN_EMAIL`, for example `admin@example.test` | Set a unique `ADMIN_PASSWORD` of at least 12 characters |

Public signup creates a fan account. Startup provisions configured test accounts on first use. Changing a seed password in the environment does not overwrite the existing account. Keep deployment credentials and provider keys in the hosting service's environment settings.

Judges can sign up as fans on the public preview. The project owner can provide a dedicated review admin privately to demonstrate **Simulate**. A fan can make predictions and chat but receives HTTP 403 from the simulation endpoint.

## API contract

The public feed can be read without an account. API clients send `Authorization: Bearer <token>` with predictions, chat posts, and admin simulation. The browser restores its session across tabs on the same site through `GET /api/auth/session`. Over numbers are one-based. Innings numbers and ball sequence numbers keep increasing as the demo loops.

| Method | Route | Request or cursor | Response |
| --- | --- | --- | --- |
| GET | `/api/health` | | `{"status":"ok"}` |
| POST | `/api/auth/signup` | `{email,password,name}` | `{token,user}` |
| POST | `/api/auth/login` | `{email,password}` | `{token,user}` |
| GET | `/api/matches` | | `{matches}` with the latest score, prediction window and innings summary |
| GET | `/api/matches/:id/balls?since=<seq>` | Exclusive cursor | `{balls}`, in sequence order |
| GET | `/api/matches/:id/overs` | | `{game,deliveries}` for the current demo game |
| WebSocket | `/ws?matchId=<id>&since=<seq>` | Exclusive cursor | Replay and live `{"type":"ball","seq":…}` messages plus supplementary events |
| POST | `/api/matches/:id/predictions` | `{innings,over,bucket}` | `{prediction}` |
| GET | `/api/matches/:id/leaderboard` | | `{leaderboard}` |
| POST | `/api/matches/:id/chat` | `{text}` | `{message}` or HTTP 422 for abuse |
| POST | `/api/matches/:id/ask` | `{question}` | `{answer}` |
| POST | `/api/international/ask`, `/api/international/:id/ask` | `{question}` | `{answer}` and optional source links for a match, ranking, record or cricket topic |
| POST | `/api/matches/:id/simulate` | Admin bearer token | `{ball}` after recording and broadcasting the delivery |

The prediction buckets are `0-5`, `6-10`, and `11+`. A correct prediction earns 10 points, an adjacent bucket earns 3, and the remaining bucket earns 0. The first delivery of the predicted over closes the window, including a wide or no-ball. If an innings concludes before a predicted over begins, the pick is marked void.

## Features

| Feature | Status |
| --- | --- |
| Live score, legal overs, run rate, ball commentary, and reconnect replay | Implemented |
| Dedicated account page, signup, login, persisted sessions, and admin-only simulator | Implemented |
| Email OTP | Local mailbox preview or SMTP delivery. With verification enabled, protected actions require a verified email. |
| Google and Facebook sign-in | Enable with your own provider credentials. Facebook registrations also require email OTP. |
| International matches | Dynamic international fixtures, published results, innings totals and archived batting and bowling scorecards. |
| National teams and world rankings | Published India and Australia squad lists, confirmed XIs, benches, coaches, 20 automatically refreshed ICC ranking tables and international records. |
| Ask the Match | Answers match, fixture, record and ranking questions from stored data. Explains rules and retrieves cited public cricket articles for player, tournament, venue and history questions. |
| Next-over predictions, over settlement, and live leaderboard | Implemented |
| Live chat and a rolling limit of five submissions per fan per 10 seconds | Implemented. A match-wide limit caps fan-out bursts at 24 approved messages per 10 seconds. |
| AI-assisted chat moderation, grounded Ask, delivery commentary, and three-highlight innings summaries | Enable with `AI_API_KEY` and `AI_MODEL`. Local rules and templates cover supported cases without a provider. |
| Two-instance Redis fan-out | Optional gateway mode. The default deployment runs one node. |
| Offline scorecard | PWA caches the demo scorecard and up to 20 previously opened international scorecards. |
| Wicket push notifications | Opt-in per device. The Render Blueprint provisions a persistent VAPID identity. Requires a compatible browser. |
| Voice Ask | Records a short clip for configured transcription or uses browser speech recognition. The transcript stays editable before submission. |

## Email and social sign-in

Open `/login` to sign in or create an account. The score and Cricket hub remain available to guests. To test verification locally, set `AUTH_EMAIL_MODE=local` in `.env` and run the app on loopback. The six-digit code is written to `data/email-preview.jsonl`, a Git-ignored file. Use a test email address. Local mode sends no outbound email and is rejected in production.

For real email delivery, set `AUTH_EMAIL_MODE=smtp`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` and `SMTP_FROM`. Set `AUTH_CODE_SECRET` to a persistent random secret of at least 32 characters. Generate one privately using `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Store credentials in the hosting environment. Codes expire after 10 minutes. Resends use a 60-second cooldown and an hourly limit. Five failed guesses lock a code.

On free Render, use `AUTH_EMAIL_MODE=resend` with `RESEND_API_KEY`, `RESEND_FROM` from a verified sending domain, and `AUTH_CODE_SECRET`. This sends verification emails over HTTPS. [Render outbound port limits](https://render.com/docs/outbound-connections#blocked-ports) · [Verify a Resend domain](https://resend.com/docs/dashboard/domains/introduction).

Set `AUTH_ORIGIN` to the exact browser origin. For local Google testing, use `http://127.0.0.1:3000` and open the app at that address. On a public host, use its HTTPS origin. Register the exact callback URLs in the provider dashboards.

The login page uses the official multicolor G from [Google's published sign-in branding assets](https://developers.google.com/identity/branding-guidelines).

| Provider | Environment variables | Callback path |
| --- | --- | --- |
| Google | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `/api/auth/social/google/callback` |
| Facebook | `FACEBOOK_CLIENT_ID`, `FACEBOOK_CLIENT_SECRET`, optional `FACEBOOK_GRAPH_VERSION` | `/api/auth/social/facebook/callback` |

1. In Google Auth Platform, select your Krikbuzz Cloud project, configure the consent screen, and create an OAuth client of type **Web application**. Add `http://127.0.0.1:3000/api/auth/social/google/callback` under **Authorized redirect URIs** for a local test. For the public preview, register its exact HTTPS callback and use its URL as the sign-in origin. [Google Auth Platform clients](https://console.cloud.google.com/auth/clients) · [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect).
2. In Meta for Developers, create or select the Krikbuzz app, configure **Facebook Login**, and add the HTTPS callback under **Valid OAuth Redirect URIs**. Use an account with an app role while testing in development mode. Permission access for public users is managed in Meta. [Meta app dashboard](https://developers.facebook.com/apps/) · [Facebook Login settings](https://developers.facebook.com/documentation/facebook-login/guides/advanced/manual-flow).
3. Save the client IDs and secrets in your server's private environment. Use the Git-ignored `.env` for local tests. Restart the corresponding app and open `/login` to see which providers are ready.

Facebook sign-in requires an enabled email verification transport. Google addresses outside a Google-managed email domain also require a separate verification code. If an email already has a Krikbuzz account, use that account’s original sign-in method. If a temporary preview hostname changes, register the new callback and update `AUTH_ORIGIN` before testing the new address.

Without a configured email transport, the original signup/login demo API still works.

## International match centre

Open `/` or `/cricket` for international Tests, ODIs and T20Is. Enter a team name, abbreviation or series to search across Live, Results, and Schedule. The format and competition filters also apply to search results. Scores from the open sources update as those sources publish them.

- The server checks the [Wikipedia international calendar](https://en.wikipedia.org/wiki/International_cricket_in_2026%E2%80%9327) and linked tour articles every five minutes via MediaWiki. Fixtures, results and innings totals are adapted from those articles under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
- International scorecards include information from the [Cricsheet match database](https://cricsheet.org/downloads/), available under the [Open Data Commons Attribution License 1.0](https://opendatacommons.org/licenses/by/1-0/). The server checks for new archive data every three hours and computes batting and bowling cards from the published deliveries. Detailed archives can arrive after the result.
- For provider-reported live scores, configure `CRICKET_LIVE_API_KEY` with an authorized [Sportradar Cricket v2 key](https://developer.sportradar.com/cricket/reference/cricket-overview). Set `CRICKET_LIVE_ACCESS=t` for trial or `p` for production. The server checks once a minute while international matches are live and less often when idle.
- The server retains the last successful results through restarts and upstream interruptions. The sync timestamp describes retrieval, while the match date describes play.

For hackathon evaluation, open `/demo` directly to use the simulated match centre and fan activities. The simulator continues to supply the `demo` API and WebSocket match.

Search for a team, abbreviation, matchup, or series in the international match centre. If the selected tab has no match, the search shows matching games in the other tabs while applying the selected format and competition.

Use **Squad** after **Scorecard** for the playing XI, bench, and published coach references. **Overs** shows the bowlers, batters at the crease, deliveries, runs, wickets, and extras by innings. The demo updates these details from the WebSocket feed. International lineups and overs appear where the published match record has coverage. Bench and injury status require an announced squad and a confirmed XI for that fixture. [Cricsheet match data](https://cricsheet.org/format/json/).

Select a match and choose **Ask about this match** to ask for the result, innings scores, player of the match, top scorer or leading bowler. Player statistics require a published scorecard. Type a question and press **↑** or **Enter** to open the answer. Press **Esc** or choose **Close** to return.

## National squads and world rankings

**World records** on `/rankings` has its own competition, format, and metric selectors. The bundled edition includes 567 published record entries across men’s and women’s Tests, ODIs, and T20Is. Ask supports questions such as “Most ODI hundreds?”, “Top 3 Test wicket-takers”, and “How many ODI hundreds has Kohli scored?” Tables have different depths, so questions about players or splits outside the published rows may be unanswered.

For selected records, API clients can send `checkSource: true` with the question to compare the figure against an identified ICC publication. The check only reports agreement when the publisher's text contains the matching number in context.

The normalized record tables are adapted from the Wikipedia contributors’ [cricket record lists](https://en.wikipedia.org/wiki/Lists_of_cricket_records) under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The server refreshes each of the six editions daily and keeps the last good table through source failures. Set `CRICKET_RECORDS_REFRESH=false` to use bundled data only.

Select **India** or **Australia** on the live scoreboard for the team profile. The format selector shows the referenced national squad. A dated match scorecard supplies the confirmed XI, and the remaining announced squad members appear outside the XI. Where the source identifies injuries, the team profile marks them. A squad announcement without a match XI displays the roster and leaves the bench unassigned. The simulator's lineup is available on the same profile.

Open `/rankings` for teams, batting, bowling and all-rounders. The app shows the top five from 20 published ICC tables, covering men's Test, ODI and T20I rankings and women's ODI and T20I rankings. Each table displays the ranking date or the fallback snapshot date. Ask uses the same tables for questions such as “Who is the No. 1 women’s ODI all-rounder?” Questions without a division use the men's tables. [ICC ranking tables](https://www.icc-cricket.com/rankings).

The server checks the ICC's public ranking feed in the background every six hours, and retries after an hour when a refresh is incomplete. Ranking reads use the last validated SQLite data or the bundled snapshot. Use `CRICKET_RANKINGS_REFRESH=false` to disable refresh or set `CRICKET_RANKINGS_PATH` to pin a complete, validated edition using [the bundled schema](src/reference/rankings.json).

## Ask the Match

Try “How does DLS work?”, “Who won the 2011 Cricket World Cup?”, “Where is Eden Gardens?”, “Top 3 women’s ODI bowlers”, or “When does India play next?”. On a match with a detailed scorecard, try “Who bowled the first over?” or ask how many runs a named player scored. The scorecard can only answer from deliveries it has received.

The server explains common rules and uses structured data for exact match and ranking figures. For a general topic, it sends the detected topic to the public Wikipedia API and displays an excerpt if it finds a matching cricket article. The collapsed **Article credits** disclosure contains the article and license for quoted text. Set `CRICKET_KNOWLEDGE_LOOKUP=false` to disable external topic lookup while keeping stored answers and rule explanations available.

## Wicket alerts and voice input

The Render Blueprint generates and stores one VAPID identity on the same persistent disk as the subscriptions. Other hosts can set `PUSH_AUTOCONFIGURE=true` and supply `PUSH_SUBJECT` or a public HTTPS `PUBLIC_ORIGIN`. If you manage your own identity, generate a key pair privately with the installed dependency.

```sh
npx web-push generate-vapid-keys --json
```

Set `PUSH_PUBLIC_KEY`, `PUSH_PRIVATE_KEY` and `PUSH_SUBJECT` in the server environment. Use a real contact URI such as `mailto:alerts@example.com` for the subject. Keep the private key out of Git and retain the same key pair across restarts. Use HTTPS on a hosted instance. Localhost also supports service-worker testing.

Sign in and choose **Enable wicket alerts** below the scoreboard. Allow notifications when prompted. A committed wicket can appear as a browser notification while the tab is closed. **Turn off wicket alerts** removes the device subscription. Delivery depends on your browser and push service. On iOS, use a supported Home Screen web app. [Browser push setup](https://developer.mozilla.org/en-US/docs/Web/API/PushManager/subscribe), [Web Push on iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/).

Choose **Voice** in Ask the Match, allow the microphone, and speak your question. Tap **Voice** again to finish, then review and send the transcript. The recording option needs microphone access on HTTPS or localhost. With a transcriber configured, **Use audio file** also accepts a recording of up to ten seconds from a browser that blocks microphone access.

For consistent support across browsers, set `VOICE_TRANSCRIBE_URL` to an OpenAI-compatible transcription endpoint, with optional `VOICE_API_KEY` and `VOICE_MODEL`. A local [Whisper server](https://github.com/ggml-org/whisper.cpp/blob/master/examples/server/README.md) can listen on `127.0.0.1:18082` and serve `/inference`. Keep the transcriber private. The app forwards up to ten seconds of English audio for transcription and does not store the clip. When a transcriber is unavailable at startup, compatible browsers can use [native speech recognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition).

## AI usage log

The server accepts an OpenAI-compatible chat-completions provider. Set `AI_BASE_URL` to the provider's API root and `AI_MODEL` to a chat model available on your account. The default API root is Groq. Requests have a 2.2-second timeout and share a maximum of eight in-flight model calls. Provider credentials stay on the server.

Set `AI_STRUCTURED_COMMENTARY=true` if the selected model and endpoint support strict JSON schema responses. A local llama.cpp endpoint can serve the same interface on loopback. The server checks the output against the current delivery facts in either mode.

| Use | Data sent to the provider | How the model output is used |
| --- | --- | --- |
| Delivery commentary | Delivery outcome, runs, legality, and a restricted phrase list using a batter placeholder | Composes a line that must match the given facts and phrase list. The first delivery can publish with a local line while generation runs. Valid templates are stored and filled in from each later delivery. |
| Ask the match | Demo questions when local intent matching needs help | Classifies a supported demo intent. Ranking answers and international match answers use stored records directly. |
| Fan chat | The submitted message, after local screening | Returns `allow` or `block`. A verdict other than these two cannot approve a message. |
| Innings summary | Three computed highlights when a match situation first needs a lead | Chooses which highlight leads for that situation. All numbers come from the current innings scorecard. |

Development used OpenAI Codex for implementation, documentation, and test authoring. Runtime provider configuration is independent of the coding assistant. Use the model provider's dashboard for production usage and billing.

## Verify

```sh
npm test
```

The tests cover cricket scoring, API contracts, reconnect ordering, a local 50-client WebSocket fan-out check, persistent wicket subscriptions, and reviewable voice input. The push test builds an encrypted request with the real Web Push library and substitutes the external transport. One local run observed a 10.1 ms maximum across 50 clients and three deliveries. Run the same public smoke check against a deployed URL from the evaluation region.

```sh
KRIKBUZZ_LIVE_URL=https://your-service.onrender.com node --test test/live.test.js
```

In PowerShell, set `$env:KRIKBUZZ_LIVE_URL = "https://your-service.onrender.com"` first, then run `node --test test/live.test.js`. The check opens the public pages without a session, connects 50 anonymous sockets, and measures the same three deliveries across all clients. It also checks the three-second simulator cadence and ordered reconnect replay. Set `KRIKBUZZ_REQUIRE_AI=1` to also require observed LLM commentary.

## Run in Docker

```sh
docker build -t krikbuzz-live .
docker run --rm -p 3000:3000 -v krikbuzz-data:/app/data krikbuzz-live
```

With a populated `.env` file, add `--env-file .env` before the image name. Keep `DATABASE_PATH` under `/app/data` so the named volume retains the database.

## Run two Redis gateways

Use the included Compose topology to start one match writer and two WebSocket gateways on a private Redis network.

```sh
docker compose up --build
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) through the included Nginx ingress. It sends HTTP requests to the writer and balances WebSockets across both gateways. The `match-data` volume retains the database. Test the gateways directly at `ws://localhost:3001/ws?matchId=demo&since=0` and `ws://localhost:3002/ws?matchId=demo&since=0`. Each gateway also serves `/health`.

For separate processes, set `REDIS_URL` on the writer and both gateways. Set `MATCH_ORIGIN` to the writer's HTTP origin on each gateway, then run `npm run gateway` with a different `PORT` per process. Both gateways and the writer use the same `REDIS_CHANNEL`. The default channel is `krikbuzz:demo`. CI runs the Redis integration test with Redis 7. To run it locally, set `KRIKBUZZ_TEST_REDIS_URL` to a reachable Redis instance before running `npm test`. In one local run, two gateways served 25 clients each with a maximum of 5.9 ms, and replay covered dropped Pub/Sub messages and a gateway restart.

For a production ingress, keep the public web app, REST routes, and `/ws` on one HTTPS hostname. Route WebSocket upgrades to the gateway pool and normal HTTP requests to the writer. Set `PUBLIC_ORIGIN` on each gateway to that HTTPS origin.

## Deploy on Render

1. Open [Render](https://dashboard.render.com/), create a Blueprint from the GitHub repository, and use the checked-in [`render.yaml`](render.yaml).
2. Review the paid compute and disk in the plan before applying it. The service runs in Singapore and stores SQLite under the attached `/var/data` disk. Render terminates TLS and forwards HTTPS and WebSocket upgrades to the same Node service. [Blueprint reference](https://render.com/docs/blueprint-spec), [persistent disks](https://render.com/docs/disks), [WebSockets](https://render.com/docs/websocket).
3. Enter `AI_API_KEY` and `AI_MODEL` in the service's Environment page for LLM commentary and moderation. Set seed accounts there if desired. The endpoint defaults to Groq. Render supplies the generated HTTPS origin, which can be overridden with `PUBLIC_ORIGIN` if you add a custom domain. [Groq console](https://console.groq.com/keys) · [Render environment variables](https://render.com/docs/environment-variables).
4. Open the assigned HTTPS URL in an incognito window. Check `/api/health`, verify that the delivery sequence advances, and test a reconnect before sharing the link.

## Hackathon walkthrough

1. Open `/demo` in two browser windows. Find the same delivery in both. Disconnect one window for several deliveries, then reconnect and check the feed for the missing balls.
2. Create a fan account, predict the next over, and watch the leaderboard update. Send a respectful chat message from one window and confirm it appears in the other.
3. Ask **Who is the top scorer?** and then ask for a fact outside the stored match data. Compare the answer with the scorecard. The same answer flow supports ICC rankings and published international matches from the homepage.
4. Enable wicket alerts and leave the tab open until a wicket occurs. Open a scorecard while online, then reload offline to verify the saved scorecard. In a supported browser, use **Voice** to dictate a question, review the text, and send it.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the data model, delivery ordering, and scale-out design.
