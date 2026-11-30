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
The rolling period of inactivity after the newest message in a Supplier Group. Messages that arrive inside the window belong to the same Batch.
_Avoid_: Debounce, cooldown

**Batch**:
Everything one Supplier Group sends within a single Aggregation Window, published as one Post.
_Avoid_: Bundle, package, collection

**Post**:
One channel publication for one Batch: the Shop's media first, then the Shop Block.
_Avoid_: Listing, item

**Shop Block**:
The final text message of a Post, carrying the Shop's name, message, Price Listing and phone.
_Avoid_: Footer, caption block

**Price Listing**:
The prices extracted from a Batch's text, kept in the currency the Shop wrote them in, with no conversion.
_Avoid_: Quote, pricing table

**Channel**:
The public WhatsApp channel where Posts are published and that resellers follow.
_Avoid_: Feed, newsletter, group
