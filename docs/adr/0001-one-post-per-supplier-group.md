---
status: superseded by ADR-0003
---

# One Post per Supplier Group, not per sender

A Supplier Group is always one Shop, so a Batch combines messages from every employee posting in that group within the Aggregation Window. Splitting by sender was rejected: employees post different pieces of the same stock (photos, sizes, prices), and splitting would produce attributed posts with missing media. The consequence is that the Shop Block's phone is the last sender's number rather than necessarily the owner's, which is acceptable because resellers call to ask anyway.
