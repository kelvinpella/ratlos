# Price-delimited Posts

An inactivity window is a checkpoint, not a post boundary. Each message whose text contains a recognized price closes one Product Chunk containing all not-yet-consumed messages through that marker, and each completed chunk becomes its own Post; messages after the final marker wait for a later marker. The media TTL is independent of this pending-message retention and may remove media from a long-pending tail.
