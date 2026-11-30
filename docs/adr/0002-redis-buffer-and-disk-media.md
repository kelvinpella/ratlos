# Redis hot buffer, BullMQ publishing, media on disk

Incoming messages go to a per-group Redis list, the aggregator claims idle groups, and publishing runs as BullMQ jobs consumed by the same process that owns the WhatsApp client. Media is downloaded at receipt and referenced by a path into `DATA_DIR`, not embedded in Redis or job payloads: WhatsApp media URLs expire, base64 in Redis would bloat the queue, and a file path survives retries. This means the media volume and the WhatsApp session volume are state the deployment must persist; losing them costs queued posts, not the group history.
