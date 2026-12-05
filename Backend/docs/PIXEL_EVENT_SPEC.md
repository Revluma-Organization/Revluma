# Pixel Event Specification

The canonical contract is maintained at
[`docs/PIXEL_EVENT_SPEC.md`](../../docs/PIXEL_EVENT_SPEC.md).

Backend ingestion must use that document's 16 event names and envelope without
maintaining a second copy. The enforced routes are:

- `POST /api/v1/events/ingest`
- `POST /api/v1/events/ingest/batch`

Each accepted event is stored with its canonical timestamp and committed in the
same database transaction as its idempotent feature job.

The Shopify Web Pixel (`POST /api/v1/pixel/collect`, `source = 'web_pixel'`)
is specified in section 6 of the same document. That section is the complete
list of what the pixel stores, including redaction, the checkout-token hash,
payment labels and the store-code rule for discount codes.
