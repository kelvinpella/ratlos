# Ratlos

Ratlos watches Kariakoo supplier groups on WhatsApp and republishes what they post to one WhatsApp channel. Resellers follow the channel instead of joining every supplier group.

It is a bridge: supplier content stays in the supplier's own words. Ratlos adds attribution — shop, extracted prices, phone — and forwards the media.

## How it works

1. **Ingest** — the linked WhatsApp account listens for messages. Non-group messages, groups outside `SUPPLIER_GROUPS`, own messages, stickers and polls are skipped with a log line. Media is downloaded immediately, deduplicated by WhatsApp message id, and stored under `DATA_DIR/media`.
2. **Buffer** — each accepted message is appended to a per-group list in Redis, together with its sender, text, media reference and timestamp.
3. **Aggregate** — every `AGGREGATOR_INTERVAL_MS` the aggregator looks for groups whose newest message is at least `INACTIVITY_MS` old. An idle group is claimed atomically (a Redis Lua script with a lock) and its messages become one **Batch**.
4. **Publish** — each Batch is a BullMQ job. The worker sends media first — images and videos as albums of up to 10, then audio and documents individually — and then the Shop Block:

```
🏪 Shop's name: Kariakoo Shoes
📝 Shop's message: New arrivals available
Sizes 38–44
💰 Shop's Price:
• TSh 45,000
• USD 12
📞 Shop's Phone: +255754123456
```

Missing message, prices or phone render as `-`. A media-only Batch still gets a Shop Block so every album is attributed.

## Requirements

- Node 22+ (Node 26 recommended)
- Redis 6.2+ (BullMQ requirement)
- Google Chrome or Chromium for whatsapp-web.js
- A WhatsApp account that is a member of the supplier groups **and an admin of the target channel**

## Setup

```bash
npm install
cp .env.example .env
# fill in CHANNEL_ID and SUPPLIER_GROUPS
npm start
```

Scan the QR code printed in the terminal with the account that should post. The session is saved under `SESSION_DIR`, so the QR is only needed once.

- `CHANNEL_ID` is the channel JID (`120363…@newsletter`), not its display name.
- `SUPPLIER_GROUPS` accepts group JIDs (`120363…@g.us`) and/or exact group names, comma separated. Without an entry, nothing is bridged. It is not named `GROUPS` because bash reserves that variable, which breaks `GROUPS=… npm start`.

## Development

```bash
npm run dev
```

One command runs everything in the foreground: it starts a local `redis-server` if nothing answers on `REDIS_URL`, then runs the app (`ROLE=all`, so WhatsApp ingest + aggregator + publisher) with Node's watch mode. Editing a file in `src/` restarts the app; Ctrl+C kills both the app and the Redis it started. If Redis was already running, `npm run dev` leaves it alone.

If you manage Redis yourself, `npm run dev:app` runs just the watcher. `npm run dev` respects an explicit `ROLE`, so `ROLE=aggregator npm run dev` starts only the aggregator.

### Finding IDs

While logged in, the channel JID and group JIDs are visible through the library:

```js
client.getChannels(); // [{ id: { _serialized: '120363…@newsletter' }, name }]
client.getChats();     // group chats include id._serialized like '120363…@g.us'
```

You can add a temporary `console.log(await client.getChannels())` in `src/whatsapp/client.ts` on the `ready` event, or read them from WhatsApp Web's developer tools.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `CHANNEL_ID` | required | Target channel JID (`…@newsletter`) |
| `SUPPLIER_GROUPS` | required | Allowed supplier groups (JIDs and/or exact names) |
| `ROLE` | `all` | `all`, `bridge` (WhatsApp + publisher) or `aggregator` (tick only) |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis for the buffer and BullMQ |
| `DATA_DIR` | `./data` | Media and runtime data |
| `SESSION_DIR` | `$DATA_DIR/session` | WhatsApp session (must persist) |
| `AGGREGATOR_INTERVAL_MS` | `60000` | How often the aggregator runs |
| `INACTIVITY_MS` | `60000` | Rolling inactivity window per group |
| `ALBUM_CHUNK_SIZE` | `10` | Media per album (max 10) |
| `MEDIA_TO_TEXT_DELAY_MS` | `1500` | Pause between media and the Shop Block |
| `POST_PACE_MS` | `3000` | Pause after each published Post |
| `MEDIA_TTL_MS` | `86400000` | Age at which unpublished media is swept |
| `DEFAULT_CURRENCY` | `TSh` | Currency for bare prices next to "bei"/"price"/"/=" |
| `LOG_LEVEL` | `info` | pino level |
| `PUPPETEER_EXECUTABLE_PATH` | — | Chrome/Chromium path when not using the bundled browser |

Because the tick runs once a minute and a batch is only flushed after a full idle window, a Post appears roughly 1–2 minutes after the supplier stops posting.

### Price extraction

Prices are found by currency anchor, never by guessing at bare numbers:

- `TSh`, `Tsh`, `TZS`, `shs`, `shilingi` — shillings
- `$`, `USD`, `dollars` — dollars
- `Kwacha`, `MWK`, `ZMW`, `K` — kwacha
- a bare amount directly after `bei`, `price` or `cost`, or before `/=`, is `DEFAULT_CURRENCY`

Ranges stay intact (`TSh 25,000 - 30,000`), duplicates are removed, and currencies are never converted. Sizes, percentages and years are not treated as prices.

## Docker

```bash
cp .env.example .env
docker compose up --build -d
docker compose logs -f app   # QR code on first run
```

The compose stack runs Redis and the app, with named volumes for the session/media data and Redis. Chromium is installed in the image and used via `PUPPETEER_EXECUTABLE_PATH`.

## Running the roles separately

`ROLE=bridge` runs the WhatsApp client, ingest and the publisher worker. `ROLE=aggregator` runs only the aggregation tick and enqueues jobs; it needs no WhatsApp session, but a bridge must be running to consume the queue. Both need the same Redis and `DATA_DIR`.

## Reliability

- Duplicate events are ignored by WhatsApp message id.
- A group is claimed with a Redis lock, so two aggregator instances cannot publish the same Batch. Batch job ids are content-derived, so duplicate ticks and retries cannot double-publish.
- Jobs retry three times with exponential backoff. The `mediaDone` flag makes a retry skip media that already went out.
- Failed jobs stay in BullMQ's failed set, their media files are retained, and the failure is logged.
- If enqueueing fails after the buffer was claimed, the messages are restored to Redis. A process crash in the few milliseconds between claiming and enqueueing can still drop that Batch; it does not corrupt any other group's buffer.

## Tests

```bash
npm run typecheck
npm test
```

The tests cover price extraction, Shop Block formatting, the inactivity/enqueue tick, message filtering, and the publisher's media/text staging.

## Caveats

- whatsapp-web.js drives WhatsApp Web through Chrome; this is unofficial automation and can get an account banned. Use a dedicated number.
- WhatsApp may limit album size and posting rate. Ratlos publishes one Post at a time with a pause, which keeps bursts down but does not remove the risk.
- Hidden sender numbers (`@lid`) cannot be resolved; the phone field becomes `-`.
- Channel posting requires channel admin rights for the linked account.
