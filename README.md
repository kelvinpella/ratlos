# Ratlos

Ratlos watches Kariakoo supplier groups on WhatsApp and republishes what they post to one WhatsApp channel. Resellers follow the channel instead of joining every supplier group.

It is a bridge: supplier content stays in the supplier's own words. Ratlos adds the shop, extracted prices and available currency equivalents, and phone, then forwards the media.

## How it works

1. **Ingest** — the linked WhatsApp account listens for messages. Non-group messages, groups outside `SUPPLIER_GROUPS`, own messages, stickers and polls are skipped with a log line. Accepted messages are deduplicated by WhatsApp message id. If WhatsApp supplies a privacy-preserving `@lid` author ID, Ratlos uses WhatsApp's LID-to-phone lookup rather than treating the LID digits as a phone number. Media is downloaded to `DATA_DIR/media` for temporary staging.
2. **Buffer** — each accepted message is appended to that group's Redis list, with its sender, text, media reference and WhatsApp timestamp.
3. **Aggregate** — every `AGGREGATOR_INTERVAL_MS` the aggregator checks each group's own last-activity time. After a group has been idle for `INACTIVITY_MS`, its messages are ordered by WhatsApp timestamp and split at every message whose text contains a price recognized by Ratlos. Each split forms a **Product Chunk** ending with that price-bearing message. Every completed chunk becomes a separate Post; a new message in another group does not reset this group's inactivity window.
4. **Publish** — each Product Chunk is a BullMQ job. The worker sends its media items sequentially, then one Shop Block made from the chunk's concatenated text:

```
*🏪 Shop's name:*
  Kariakoo Shoes

*📝 Shop's message:*
  New arrivals available
  Sizes 38–44

*💰 Shop's Price:*
  🇹🇿 TSh 45,000 🇺🇸 USD 18 🇿🇲 ZMW 360 🇲🇼 MWK 72,000
  _(mwk uses black market rate; rates refreshed daily when available)_

*📞 Shop's Phone:*
  +255754123456
```

Field values are indented by two spaces; missing message, prices or phone render as `-`. The Shop Block shows the last available sender phone in that Product Chunk. A price-bearing text message without preceding content becomes a text-only Post; consecutive price-bearing messages each produce their own Post.

Messages after the final price marker stay pending across inactivity windows and join a later Product Chunk; Ratlos does not publish an unpriced tail by itself. Pending media files are still subject to the `MEDIA_TTL_MS` sweep, however: with its 24-hour default, a later Post may include the text but omit media whose staged file has already been swept.

After a Post succeeds, Ratlos deletes its staged media files and clears the message payload from the completed BullMQ job. Media for a failed or retrying job stays staged until it succeeds or is removed by the `MEDIA_TTL_MS` sweep.

## Requirements

- Node 22+ (Node 26 recommended)
- Redis 6.2+ (BullMQ requirement)
- Google Chrome or Chromium for whatsapp-web.js
- A WhatsApp account that is a member of the supplier groups **and an admin of the target channel**

## Setup

```bash
npm install
cp .env.example .env
# fill in CHANNEL_ID and SUPPLIER_GROUPS; set STREETRATEZ_SUPABASE_ANON_KEY for MWK
npm start
```

Scan the QR code printed in the terminal with the account that should post. The session is saved under `SESSION_DIR`, so the QR is only needed once.

- `CHANNEL_ID` is the channel JID (`120363…@newsletter`), not its display name.
- `SUPPLIER_GROUPS` accepts group JIDs (`120363…@g.us`) and/or exact group names, comma separated. Without an entry, nothing is bridged. It is not named `GROUPS` because bash reserves that variable, which breaks `GROUPS=… npm start`.

## Development

```bash
npm run dev
```

One command runs everything in the foreground: it starts a local `redis-server` if nothing answers on `REDIS_URL`, then runs the app (`ROLE=all`, so WhatsApp ingest + aggregator + publisher) with Node's watch mode. Editing a file in `src/` restarts the app; Ctrl+C kills both the app and the Redis it started. If Redis was already running, `npm run dev` leaves it alone. A previous dev instance left behind by a crash is stopped before the new one starts, and a stale browser session lock is reclaimed. `npm start` refuses to run a second bridge against the same `SESSION_DIR`.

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
| `ALBUM_CHUNK_SIZE` | `10` | Image/video items grouped for processing at a time; each is sent individually |
| `MEDIA_TO_TEXT_DELAY_MS` | `1500` | Pause between media and the Shop Block |
| `POST_PACE_MS` | `3000` | Pause after each published Post |
| `MEDIA_TTL_MS` | `86400000` | Age at which unpublished media is swept |
| `DEFAULT_CURRENCY` | `TSh` | Currency for bare prices next to "bei"/"price"/"/=" (`Kwacha` and `ZMW` both mean ZMW) |
| `STREETRATEZ_SUPABASE_ANON_KEY` | — | StreetRatez public Supabase key used for parallel-market MWK rates |
| `LOG_LEVEL` | `info` | pino level |
| `PUPPETEER_EXECUTABLE_PATH` | — | Chrome/Chromium path when not using the bundled browser |

Because the tick runs once a minute and a completed chunk is only flushed after a full idle window, its Post appears roughly 1–2 minutes after the supplier stops posting. An unpriced tail waits until a later price marker arrives.

### Price extraction

Prices are found by currency anchor, price cue, or a local price-list context:

- `TSh`, `Tsh`, `Tshs`, `TZS`, `shs`, `shilingi` — shillings
- `$`, `USD`, `dollars` — dollars
- `Kwacha`, `ZMW`, `K` — Zambian kwacha; explicit `MWK` is Malawi kwacha. A digit-glued `K` means thousand (`100K`); a standalone `K` means kwacha (`K 500`, `750 K`).
- cues `bei`, `bei yake`, `bei yetu`, `bei zetu`, `price`, `cost`, `kuanzia`, `jumla` and `rejareja` use `DEFAULT_CURRENCY`; so do `/=` and a trailing `/`
- shorthand `k` and `mil` after a number, plus Swahili `laki`, `milioni` and `elfu`/`elf` with digits or numerals (`laki tano` = 500,000)
- a bare number is accepted only inside a local price list: a cue or currency on the same line, a number-list continuation line, or a list containing a grouping or scale signal

Separators are resolved rather than stripped: `30.000` is 30,000 for shillings, `1.000,50` is 1,000.50, and `600,000.00` is 600,000. Phones, size lists, quantities, glued specs, percentages, dates and model years are masked. Ranges stay intact (`TSh 25,000 - 30,000`, `hadi`, `mpaka`) unless a comma-separated tier precedes the left amount. Duplicates are removed, and converted amounts are rounded to whole currency units. TZS and ZMW equivalents use the daily USD-base reference rates from the free [ExchangeRate-API open endpoint](https://open.er-api.com/v6/latest/USD); these are reference rates, not a central-bank quote. MWK uses StreetRatez's USD/MWK parallel-market rate. Rate snapshots are cached in Redis for 24 hours, with the last known rates retained and used when a refresh fails. If a rate is unavailable, the seller's original price is still published and only the conversions requiring that rate are omitted. Set `STREETRATEZ_SUPABASE_ANON_KEY` to enable MWK conversions.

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
- The deduplication marker contains only the message ID and expires after 24 hours.
- A group is claimed with a Redis lock, so two aggregator instances cannot claim the same messages. Each Product Chunk gets a content-derived job ID; completion flags prevent retries from replaying a stage already marked complete.
- Each successfully acknowledged media item is checkpointed, so retries skip earlier items in a partially sent Post. If WhatsApp accepts an item but the client loses its response during a frame detach, delivery of that particular item is uncertain and it may be repeated.
- The active per-group list and activity metadata are removed when claimed. Unpriced tails are held separately until another message arrives. If enqueueing a chunk fails, that and subsequent messages are restored so they can be retried.
- Jobs retry three times with exponential backoff. After successful publishing, message contents are cleared from the completed job; its ID is retained for up to seven days (capped at 1,000 completed jobs) to prevent duplicate enqueueing.
- Failed jobs stay in BullMQ's failed set, including their job payload, for inspection. Their staged media files are retained until publishing succeeds or the age-based media sweep removes them.
- A process crash after claiming messages but before they are safely queued or retained can still drop them; it does not corrupt any other group's buffer.
- The media sweep does not check Redis references. It may delete a file for an unpriced tail after `MEDIA_TTL_MS` (24 hours by default); if its price marker arrives later, the text can still post but that media cannot.

## Tests

```bash
npm run typecheck
npm test
```

The tests cover price extraction, Shop Block formatting, real-Redis price-delimited chunking and tail retention, group isolation, message filtering, and publisher media/text staging. Redis integration tests start a disposable local `redis-server`; they skip if it is unavailable.

## Caveats

- whatsapp-web.js drives WhatsApp Web through Chrome; this is unofficial automation and can get an account banned. Use a dedicated number.
- WhatsApp may limit media posting rate. Ratlos publishes one Post at a time with a pause, which keeps bursts down but does not remove the risk.
- Ratlos resolves `@lid` authors through WhatsApp's LID-to-phone mapping when possible; if WhatsApp does not expose a number, the phone field becomes `-`.
- Channel posting requires channel admin rights for the linked account.
