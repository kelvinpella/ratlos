# Ratlos

Ratlos is a bridge between the supplier groups where Kariakoo shops publish stock and a single WhatsApp channel that resellers follow.

## Language

**Shop**:
The business behind a Supplier Group. One Supplier Group always represents exactly one Shop, even when several employees post from their own phones.
_Avoid_: Supplier, vendor, store

**Supplier Group**:
A WhatsApp group that Ratlos monitors. Its group name is the Shop's name.
_Avoid_: Supplier channel, source chat

**Aggregation Window**:
The rolling period of inactivity after the newest message in a Supplier Group. When it elapses, Ratlos checks accumulated messages for completed Product Chunks; it does not itself define product boundaries.
_Avoid_: Debounce, cooldown

**Batch**:
Messages considered together at an aggregation checkpoint, which may contain multiple Product Chunks and an unpriced tail.
_Avoid_: Bundle, package, collection

**Price Marker**:
A Supplier Group message whose text contains a recognized price and marks the end of a Product Chunk.
_Avoid_: Price boundary, price trigger

**Product Chunk**:
A sequence of messages from one Supplier Group ending with a Price Marker. Its media, descriptions and price belong together as one channel Post.
_Avoid_: Product batch, listing bundle

**Post**:
One channel publication for one Product Chunk: the Shop's media first, then the Shop Block.
_Avoid_: Listing, item

**Shop Block**:
The final text message of a Post, carrying the Shop's name, message, Price Listing and phone.
_Avoid_: Footer, caption block

**Price Listing**:
The prices extracted from a Product Chunk's text, including any currency equivalents added for the Shop's stated prices.
_Avoid_: Quote, pricing table

**Parallel Market Rate**:
An exchange rate for Malawi Kwacha that reflects trading outside the official market.
_Avoid_: Official MWK rate

**Channel**:
The public WhatsApp channel where Posts are published and that resellers follow.
_Avoid_: Feed, newsletter, group
