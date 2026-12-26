# Krikbuzz Live architecture

## Runtime

One Node.js process serves the responsive web client, REST API, WebSocket hub, and simulator. The simulator produces a delivery every 2.6 seconds during normal operation. SQLite in WAL mode is the source of truth. An OpenAI-compatible endpoint composes bounded commentary and classifies requests outside the delivery transaction. The default deployment keeps the entire database on one persistent disk. Optional Redis gateways scale WebSocket connections independently of this writer.

```mermaid
flowchart LR
    Browser["Mobile browser"] <-->|"HTTPS and WebSocket"| Edge["TLS reverse proxy"]
    Edge <--> API["Express and static files"]
    Edge <--> Hub["ws hub"]
    Timer["Demo simulator"] --> Engine["Cricket reducer and settlement"]
    API -->|"Admin delivery"| Engine
    Engine -->|"Commit delivery and scores"| DB[("SQLite WAL")]
    Engine -->|"Committed delivery"| Hub
    API <-->|"Sessions, match, picks, chat"| DB
    Hub -->|"Replay by sequence"| DB
    Engine -->|"Async commentary and highlights"| AI["AI adapter"]
    API <-->|"Question intent and moderation"| AI
    AI <-->|"Limited model inputs"| Provider["OpenAI-compatible provider"]
    AI -->|"Commentary and summary updates"| DB
    AI -->|"Supplementary events"| Hub
```

| Path | Responsibility |
| --- | --- |
| `src/app.js` and `src/server.js` | HTTP routes, validation, simulator orchestration and process configuration |
| `src/cricket.js` | Delivery simulation, scoreboard rules, over settlement inputs and permitted commentary |
| `src/store.js` | SQLite schema, prepared statements, and write transactions |
| `src/hub.js` | WebSocket upgrade, paged replay, live subscriptions and backpressure |
| `src/gateway.js` and `src/redis.js` | Optional Redis relay and WebSocket gateways with bounded HTTP replay from the writer |
| `src/auth.js` | Password hashing, opaque sessions and request rate limits |
| `src/ai.js` | Provider adapter, local fallback and facts-only answer rendering |
| `src/push.js` | Per-device subscription validation and bounded wicket notification delivery |
| `public/` | Match centre, browser client, offline scorecard, push notifications and speech input |
| `test/` | Scoring, API, persistence and WebSocket checks |

## Data model

| Table | Key and important fields |
| --- | --- |
| `users` | User ID, unique canonical email, display name, salted scrypt hash, and role |
| `sessions` | SHA-256 token digest, user ID and expiry. Session tokens expire after 24 hours. |
| `email_challenges` | Per-account challenge digest, expiry, failed attempts and resend window |
| `social_identities`, `social_flows`, `social_handoffs` | Provider subject mapping and short-lived, one-time browser state |
| `match_archive` | Completed game projection with both batting scorecards and final result |
| `balls` | `(match_id, seq)` primary key, innings, over, runs, full event and post-delivery score, commentary, commentary source. Secondary index covers over settlement. |
| `generated_commentary` | Validated commentary templates keyed by grammar version and delivery facts |
| `predictions` | `(match_id, innings, over, user_id)` primary key. Bucket, points and voided state stored per entry. Unsettled or voided points are null. |
| `chat` | Message ID, match ID, user ID, text and timestamp |
| `push_subscriptions` | Endpoint, owning user, browser-provided encryption keys, VAPID public key identifier and optional expiry |
| `push_identity` | Persistent VAPID identity when automatic provisioning is enabled |
| `innings_summaries` | `(match_id, innings)` primary key, three highlights and generation source |

The full score snapshot in each ball makes both a fresh boot and a reconnect independent of preceding calculations by the browser. It costs additional disk per ball. Match `demo` never reuses a sequence number or an innings number. Legal balls advance the overs clock, while wides and no-balls contribute to total runs and the prediction bucket. A chase ends when the target is reached. If an innings ends mid-over, the runs already recorded settle that over.

During a delivery transaction, the simulator assigns the next sequence, inserts the delivery, and settles predictions when an over or innings finishes. The prediction handler validates the offered innings and over and inserts the fan's pick synchronously. Both operations serialize on the same event loop, so a first delivery and a late prediction cannot both win the same race. A chase that ends early voids picks for later overs of that innings. A unique key protects retries and duplicate submissions.

New demo deliveries store the bowler and both batters within the existing event. The Overs tab loads a compact snapshot of the current game on demand, then merges new or replayed deliveries by sequence. Reading overs does not change the ball stream or require polling for each delivery. Older persisted balls may lack a bowler name.

## Account boundary and cricket discovery

The web client restores its account through `GET /api/auth/session` using an HTTP-only, same-site session cookie scoped to the API. Cookie-authenticated writes require a same-origin request. API clients can continue sending the bearer token returned by signup or login. In SMTP mode, a session issued before email verification can request or verify a code and sign out. Prediction, chat, admin simulation and push registration require a verified account. The server stores a keyed digest of each code with a short expiry, bounded guesses and a resend window. Successful verification rotates the session. Mail delivery uses a TLS-protected SMTP connection, independent of score updates. Local preview files are disabled in production.

Google uses an OpenID Connect authorization-code flow with state, PKCE, nonce and token signature checks. Facebook uses a browser-bound state and server-side authorization-code exchange followed by email verification. Short-lived HTTP-only cookies bind each callback to the initiating browser and deliver a single-use handoff. Bearer tokens stay out of redirect URLs. A matching email never silently links a provider to an existing account. For multiple API writer instances, move challenge storage, shared limits and account identity to the shared datastore.

At the end of a chase, the writer stores a scorecard projection with the final delivery in the same transaction. The Cricket hub reads the most recent 30 projections for standings, batting stats and report summaries. It serves a separate illustrative fixture calendar. These read paths leave the delivery sequence and replay contract unchanged.

## International match ingestion

The home page consumes `/api/international` and `/api/international/:id`. Independent background jobs ingest the open calendar and tour summaries, the Cricsheet scorecard archive, and a credentialed live supplier when configured. Admission checks use official match formats in the calendar, Cricsheet's `team_type`, or the live supplier’s competition classification and match format.

Each source publishes a bounded normalized snapshot to SQLite after a successful refresh. API reads serve the latest cached merge, reconciling matches by source identity where available, then by teams, format, division and date. A failed refresh leaves its previous snapshot available. The list returns compact innings totals and fetches batting and bowling tables only when a match is opened. The UI distinguishes a result awaiting publication from provider-reported live play.

The public calendar supplies fixtures and recent results. Cricsheet supplies delivery-derived scorecards, match participants, and over breakdowns where available. Match-specific bench data requires an announced squad and an XI matched by date, format, and opponent. Sportradar adds live coverage with a valid key. For multiple writers, run ingestion in a singleton worker and publish validated snapshots to shared storage.

Ask the Match loads compressed historical Test, ODI and T20I snapshots on demand, with a per-format year index. The importer streams the Cricsheet archives with input and expansion limits, calculates scorecards from deliveries, and replaces a snapshot only after a successful import. Historical lookups require an identified edition or match, and ambiguous team queries list candidate matches by date. Published ICC winners cover early ODI World Cups, and ICC totals supersede incomplete delivery-derived tournament aggregates when available.

The record catalog refreshes six international divisions and formats independently. Each accepted table keeps its source, capture date, rankings, and units. It is persisted in `international_feed` and has a bundled fallback. Ask identifies explicit record categories and formats, then renders the published rows directly. Missing player, opponent, season, and tournament splits receive a coverage message.

Ask answers fixtures from the international feed, then uses the selected scorecard for over-by-over, lineup and named-player questions. General cricket rules use reviewed explanations. It can also retrieve complete public cricket articles, check relevant table headers, and render published career, competition and title figures. For prose questions it selects candidate passages by topic, then allows a configured model to choose passage IDs. The server renders only validated passages. External lookups are bounded, deduplicated and cached. Upstream failure leaves structured match facts and local reference data available.

For selected single-player answers, a separate request checks an allowlisted ICC report with a bounded fetch and a deterministic numeric comparison. The check uses a short cache and never sends user questions to the publisher. A mismatch is reported without replacing or relabeling the underlying record table.

The Ask form accepts typed questions. For API clients, the optional transcription endpoint accepts bounded 16 kHz mono PCM WAV payloads, with per-IP limits, two concurrent requests and a provider timeout. The server returns the transcript without persisting audio.

## International reference data

Team profiles combine dated selection and match sources. The XI determines the bench only when the source confirms a lineup. Known unavailable players are identified separately. Published team data and the demo simulator's roster have separate models.

Rankings start from a complete validated JSON snapshot. A background job polls the ICC’s public feed in batches of four with bounded responses and timeouts. Each table carries its publisher date; older or invalid responses leave the last valid table in place. Valid results are persisted together to SQLite. The ranking page and Ask read the same in-memory tables immediately, including while the provider is unavailable. Staff can pin a validated replacement edition.

Ask questions about an international match use its selected match ID and read normalized match details. The service computes answers from the available innings and individual figures, and declines requests that need missing data. Ranking questions resolve to a division, format and category, then use the rank-one row or rows. These answers use no language model. In the demo, a configured model may classify unfamiliar wording into a fixed set of supported intents. Facts and numeric answers come from the match record.

## WebSocket ordering and recovery

1. The browser reads the current snapshot and opens `/ws?matchId=demo&since=<seq>`. The sequence is the last ball already applied. A consumer requesting the full history can use zero.
2. The hub reads ascending pages after the cursor up to the latest committed head. A replaying socket is outside the live fan-out set.
3. The hub samples the head again between pages. When the cursor matches the head, it sends `ready` and joins the socket to the live set in the same event-loop turn. A delivery committed during replay is covered by the next read.
4. Each later delivery is committed and fanned out on the live path. The browser keeps its cursor and supplies it when the socket reconnects. HTTP catch-up is also available.
5. Ping/pong detects inactive peers. A connection with excessive buffered data is closed and can resume from its last applied sequence. Chat, commentary corrections, summary, and leaderboard events are separate from the ball cursor.

```mermaid
sequenceDiagram
    participant F as Fan
    participant H as WebSocket hub
    participant D as SQLite
    participant S as Simulator
    F->>H: Connect with since=40
    H->>D: Read committed sequence 41 onwards
    D-->>H: Balls 41 to 44
    H-->>F: Balls 41 to 44
    S->>D: Commit ball 45
    H->>D: Continue until the replay cursor reaches head
    D-->>H: Ball 45
    H-->>F: Ball 45, then ready at 45
    S->>D: Commit ball 46
    S->>H: Publish ball 46
    H-->>F: Ball 46
```

A crash before a delivery commit leaves no visible ball. A crash after commit leaves the ball available for replay when clients reconnect. The on-host socket registry and rate-limit counters are ephemeral. A process restart therefore drops active sockets and resets in-progress rate windows, while persisted matches, picks, chat, and sessions survive.

## AI and trust boundaries

For commentary, the provider composes a line from permitted fragments for the delivery outcome. The server checks the complete line and fills in the batter from the ball record. The writer reuses approved templates for deliveries with the same outcome, runs, and legality. When generation is needed, the ball commits and publishes with local commentary immediately. A valid response updates the stored line and emits a supplementary event. Repeated deliveries can therefore carry model-generated commentary on the initial frame without an external request per delivery.

Ask the Match classifies supported intents and reads the current match state to calculate the answer. The server supplies all numbers and refuses unsupported questions. The same approach gives innings recaps three verified facts, with a cached LLM choice of which fact leads for each match situation. Commentary and summary slots are reserved separately from interactive AI traffic. A provider rate-limit response pauses new model requests for a bounded time. Chat applies per-fan limits before moderation and a match-wide cap before broadcast. Configured moderation requires an explicit allow verdict before persisting or broadcasting a message. Without credentials, moderation uses local rules, which cover fewer forms of abuse.

Signup enforces the fan role. Server-side session lookup enforces admin access for simulation. Passwords are salted and hashed with scrypt. The database stores a digest of each bearer token. Browser inputs and model outputs are untrusted. The feed WebSocket is read-only. Database writes use bound SQL parameters, and provider keys come from process environment variables.

## Device wicket alerts

A signed-in fan registers their device after granting notification permission. Registration accepts validated keys and HTTPS endpoints on supported browser push provider hosts. An authenticated fan can register up to five devices and the demo supports up to 1,000 active subscriptions. A device can opt out with proof of its subscription secret even after sign-out.

The writer commits and broadcasts the ball before scheduling a wicket alert. Redis gateways relay the ball without sending notifications. The writer sends encrypted requests in batches of up to 16, drops stale work after 45 seconds, and keeps at most the newest pending wicket while a batch drains. Provider responses of 404 or 410 remove invalid subscriptions. Subscription consent survives restarts. In-flight notifications are best effort and are never replayed from historical balls. For larger audiences, use an outbox and a dedicated worker pool with per-provider limits.

## Optional Redis gateways

Keep one origin running the simulator, HTTP API, and SQLite. The origin publishes committed deliveries and supplementary events to a Redis channel. Launch multiple gateway processes with the same Redis channel and origin URL. Route public `/ws` upgrades to the gateways and route all other paths to the origin. Gateway `/health` reports whether it can reach and reconcile with the writer.

```mermaid
flowchart LR
    Browser["Fan"] <-->|"HTTPS and WebSocket"| LB["TLS load balancer"]
    LB -->|"HTTP"| Writer["API and simulator"]
    LB <-->|"WebSocket"| GatewayA["Gateway A"]
    LB <-->|"WebSocket"| GatewayB["Gateway B"]
    Writer --- DB[("SQLite WAL")]
    Writer -->|"Committed events"| Redis[("Redis Pub/Sub")]
    Redis --> GatewayA
    Redis --> GatewayB
    GatewayA -->|"Head and bounded replay"| Writer
    GatewayB -->|"Head and bounded replay"| Writer
```

A gateway advances its in-memory head only for the next contiguous sequence. It reads the writer's head every 500 ms and fills gaps in pages of up to 128 balls through the public read API. A 512-ball hot cache and coalesced identical replay reads reduce load on the writer. If Redis disconnects, gateways can continue to recover deliveries over HTTP. Chat, commentary, summary, and leaderboard pushes can be missed during a Redis interruption. Clients can recover the persisted values from the corresponding REST reads. [Redis Pub/Sub delivery semantics](https://redis.io/docs/latest/develop/pubsub/#delivery-semantics).

The writer remains a single point of failure for mutations and the authoritative history. Keep Redis and the origin's upstream listener on a private network, use authenticated Redis and TLS for cross-network links, and expose public routes through the load balancer. The origin endpoints used by gateways contain public score data. Authenticated client mutations continue to require bearer tokens at the origin.

## Scaling to 100,000 connected fans

The first bottleneck for a popular match is the single gateway's socket working set and burst of writes per delivery. For an illustrative 1–2 KB ball event at one ball every three seconds, 100,000 sockets need about 33–67 MB/s of average outbound application payload and a synchronized burst at each delivery. TLS and reconnecting viewers add load. The demo limits match-wide chat broadcasts to 24 approved messages per 10 seconds. A stadium-sized audience would still need chat rooms or aggregated delivery to avoid multiplying each message by the full audience. A restart also concentrates replay and reconnect traffic onto one gateway. Local 50-client results establish the test outcome at that size.

Beyond the implemented gateway mode, a highly available multi-region design needs a managed relational store and durable publication.

1. Move durable data to managed Postgres. Assign each match one active producer through a transaction lock or a fenced lease. In the transaction, update match state, insert the ball, settle picks, and insert an outbox event keyed by `(match_id, seq)`.
2. A relay publishes committed events in per-match order to Redis Pub/Sub. Split WebSocket connections across at least two stateless gateways behind a load balancer. Each gateway subscribes to topics for the matches it serves and sends each serialized frame to its local sockets.
3. Treat Redis notifications as transient. The gateway subscribes before reading the replay watermark, queues events while replaying from Postgres, and reconciles duplicate or missing sequences before switching to live. A periodic watermark check repairs a missing final event even if no later event exposes the gap.
4. Move the limiter to Redis with atomic sliding-window updates. Keep user identity and prediction uniqueness in Postgres. Materialize leaderboard aggregates on settlement so each delivery does not trigger a repeated scan. Partition stored ball history by match and archive closed partitions behind the replay reader.
5. Add connection-aware autoscaling, replay admission limits, randomized reconnect delays, and bounded per-socket buffers. Serve web assets and immutable history from a CDN. Separate AI work into bounded queues and deduplicate by event ID so provider congestion cannot slow delivery.

Use two gateways as the baseline before increasing replica counts. Connect clients through both, restart one gateway, interrupt Redis, and confirm that every client resumes from the durable cursor with no sequence gaps. Measure p95 and p99 delivery lag, reconnect time, open sockets, outbound bytes, event-loop lag, storage bytes and write latency. Use those measurements to set capacity and alert thresholds.

## Deployment trade-offs

The single-process build keeps transactions and replay simple and lets a new developer run the whole stack with Node and a writable directory. It is a single failure domain. Render's attached disk preserves state across restarts and limits the service to one instance, which causes a short connection interruption during a deploy. Keep backups of SQLite using its backup mechanism or a consistent snapshot. Monitor disk use because the continuously looping demo grows the delivery history. [Render persistent disks](https://render.com/docs/disks).

The outbox and gateway design adds infrastructure, monitoring and cross-service failure modes. It separates connection capacity from match processing and permits instance replacement while the durable sequence remains authoritative.
