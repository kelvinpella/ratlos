# Album correlation: findings and implementation handoff

## Goal

Keep all media from a WhatsApp album together with its caption/price marker when WhatsApp Web emits the album record and its media items as separate messages. A price-bearing caption on the first image must not close a Product Chunk before the remaining images are included.

## Finding from the live capture

`whatsapp-web.js` documents `Message.rawData` as the raw message object, but does not document an album-child lookup method or a public album ID. The captured raw data contains a useful relationship:

- The album event has `rawData.id.id`.
- Each image child has `rawData.parentMsgKey.id`.
- In the capture, the fingerprint of the album event's `id.id` matched the `parentMsgKey.id` fingerprint on all 12 following images (probe sequences 42–53).
- Eight earlier images (sequences 32–39) shared a different `parentMsgKey.id`; their parent event was not present in the capture.
- The album event had no media or caption and was correctly skipped as an empty message. Its child image events had downloadable media.
- All 20 image events were received within about 1.2 seconds. This test therefore does not show a need for a five-minute wait.

The fingerprints were process-scoped HMACs, not raw IDs. No supplier text or media content is needed to implement the relationship. `parentMsgKey` is an undocumented WhatsApp Web raw-data field, so keep extraction defensive and validate it against the installed `whatsapp-web.js` version.

## Why the test post had no media

One earlier capture logged a completed publish job with `sentMedia: 0`; that alone did not establish whether the job had no media or had already marked media complete. A later live job did contain seven media items and failed before acknowledging any of them, as detailed below.

The current splitter in `src/aggregator/batch.ts` sorts messages by WhatsApp timestamp and closes a chunk immediately at each price-bearing message. It does not know that later-timestamped image messages share an album parent with the price-bearing image. Those siblings can therefore land in the pending tail or a later chunk instead of the same Post. Increasing inactivity alone does not change this timestamp-based split.

## Follow-up: publisher failure from the later live run

The queued batch had seven media items. Its BullMQ job failed almost immediately with `Attempted to use detached Frame`; its stored data showed `attemptsMade: 1`, `sentMediaIds: []`, `mediaDone: false`, and `textDone: false`. The publisher was not waiting for aggregation, and the album media was present in the job.

`src/main.ts` was constructing a bare BullMQ `Queue`, bypassing the existing `createPublishQueue` factory's three attempts and exponential backoff. The implementation now uses that factory, and the publisher logs when it starts processing a job plus media count and whether media was already marked done. Several long-running `src/main.ts` processes were also present on the same machine. Concurrent instances sharing a WhatsApp LocalAuth session can contend for the browser session and are a credible cause of frame detachment, though the process list alone does not prove which instance detached this job. Stop old app instances and run only one bridge/`all` process for a given session.

## Recommended implementation

1. **Extract a normalized album key during ingest.**
   - For image/video messages, read `rawData.parentMsgKey`; for the album/root event, read `rawData.id`.
   - Normalize a composite key from the available message-key fields (at least `remote` and `id`; include `participant` and `fromMe` when present). Do not use `id` alone.
   - Treat absent, malformed, or unexpected raw data as “no album key”; do not fail ingest.
   - Persist the normalized parent key on `StoredMessage` as an optional field so existing Redis entries and queued jobs without it remain valid.
   - The empty album/root event need not be stored as a normal `StoredMessage`; its ID is already carried as the children's parent key.

2. **Make album children atomic before price splitting.**
   - In `splitAtPriceMarkers`, group messages with the same normalized album key into one ordered unit before applying price boundaries.
   - If any child in that unit contains a recognized price, append every available sibling to the current Product Chunk and close the chunk only after the whole album unit. This includes siblings whose WhatsApp timestamps are later than the caption-bearing image.
   - Preserve the relative order of album media and the current behavior for messages without an album key.
   - Do not attach unrelated standalone images to an album using only sender/time proximity. The parent-key match is the evidence-backed correlation.
   - If a price marker is a separate text message rather than an album child, keep current semantics unless a reliable relation to that album is available.

3. **Account for late siblings.**
   - The observed album's children arrived in about 1.2 seconds, well inside the current 60-second inactivity window.
   - I do **not** recommend changing the global inactivity default to five minutes as the fix for this failure: it adds roughly four minutes of latency to every idle group and does not fix the current timestamp-boundary bug.
   - If later captures show album children arriving more than 60 seconds after the caption, consider a bounded album-specific settlement grace (up to five minutes) before publishing a chunk containing an album price marker. Keep it separate from ordinary per-group inactivity so unrelated posts are not delayed unnecessarily. Do not publish and then try to edit/repair a Post.

4. **Add diagnostic visibility while validating.**
   - For each queued batch, temporarily log message count, media count, and count of messages with an album key; do not log message text or raw identifiers.
   - On the publisher side, distinguish “no media in job” from “media already marked done” and “media file missing” when explaining `sentMedia: 0`.
   - Remove the temporary album probe after the live validation, or make it explicitly opt-in.

## Tests to add

- An image with a price caption and a later-timestamped sibling sharing its album key produces one chunk containing both images and the caption.
- An album whose price-bearing child is not the final timestamped image still closes only after all available siblings.
- A different album key is not pulled into the chunk; messages without an album key retain current price-splitting behavior.
- An unpriced album remains pending until a later price marker, without duplicating siblings between cycles.
- Missing/malformed raw `parentMsgKey` data does not fail ingestion; legacy Redis messages without the optional field still parse and aggregate.
- Redis-backed aggregation preserves album keys through pending-tail retention and enqueues the siblings once.
- Publisher test confirms each media sibling in the resulting job is attempted before the Shop Block.

## Current workspace state

The fix is implemented on branch `debug/album-correlation-metadata`:

- Ingest persists an optional composite `albumId` on image/video children.
- Price splitting treats siblings with the same `albumId` as one unit and closes a chunk only after that unit.
- The publisher completion log now includes `mediaCount` and `mediaAlreadyDone` to explain a zero `sentMedia` count.
- `main.ts` now constructs the publish queue through `createPublishQueue`, enabling its configured retries and backoff.
- The global inactivity default remains 60 seconds; no five-minute global delay was added.
- Regression coverage is in `tests/ingest.test.ts`, `tests/aggregator.test.ts`, `tests/redis-aggregation.test.ts`, and `tests/publish-queue.test.ts`. `tests/publisher.test.ts` exercises publication ordering with album-tagged images.

The debug-only raw-data probe in `src/ingest/message-handler.ts` remains in the worktree for live validation. It runs at debug log level; remove it or make it explicitly opt-in after confirming the fix against a real album. Existing aggregation and Redis tests are in `tests/aggregator.test.ts` and `tests/redis-aggregation.test.ts`.
