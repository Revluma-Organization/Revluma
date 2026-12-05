# Pixel Event Specification Contract

**Objective:** This document serves as the strict, single source of truth and authoritative contract between the Backend ingestion endpoint (2.BE1.6), the future JavaScript tracking pixel, and the ML feature engineering pipeline (`pipeline.py`). 

> **Warning**
> Any mismatch between this spec and `pipeline.py` is considered a critical
> system defect. Canonical output feature names must match exactly. Only the
> explicit ingestion aliases documented below are accepted.

---

## 1. Event Envelope (Canonical Format)

### 1.1 Root Event Structure
All events MUST follow this exact envelope. No silent field transformations are allowed across the system boundary.

Event names on the wire use the uppercase values in section 2. After backend
validation, `event_processor.py` explicitly normalises them to lowercase for
Python feature consumers. Database rows may expose `created_at`; the processor
accepts that storage alias but always emits the canonical `timestamp` field.

```typescript
{
  id: string;                    // UUID v4 (unique per event)
  event_type: string;            // REQUIRED (see section 2)
  timestamp: string;             // ISO 8601 UTC — REQUIRED. Backend must forward this field
                                 // as 'timestamp' to the Python service even if the DB
                                 // stores it as 'created_at'.
  session_id: string;            // REQUIRED for behavioral grouping
  customer_id?: string | null;   // optional — use 'customer_id' (not 'user_id')
  anonymous_id?: string | null;  // optional — cookie/localstorage fallback
  store_id: string;              // REQUIRED

  // NOTE: The following 3 fields (platform, page, device) are sent at the root 
  // by the Pixel. The Backend ingestion endpoint MUST bundle them into the 
  // `payload` JSONB column when saving to the database, because the ML pipeline 
  // reads them from `payload.referrer` and `payload.device_type`.
  platform: "shopify" | "woocommerce" | "custom";

  page: {
    url: string;
    referrer?: string | null;
  };

  device: {
    type: "desktop" | "mobile" | "tablet";
    user_agent: string;
  };

  payload?: Record<string, any>; // extensible payload (strictly controlled)
}
```

### 1.2 Validation Rules (Backend)
- Reject events missing `event_type`.
- Reject events missing `session_id`.
- Reject events with invalid timestamps.
- Reject unknown event types unless explicitly whitelisted.

---

## 2. Event Types & Payload Schemas

### 2.1 `PAGE_VIEW`
```json
"payload": {
  "path": "string",
  "title": "string" // optional
}
```

### 2.2 `SCROLL`
```json
"payload": {
  "depth_pct": 50
}
```

### 2.3 `PRODUCT_VIEW`
```json
"payload": {
  "product_id": "string",
  "product_name": "string",
  "price": 0.00,
  "currency": "string",
  "category": "string" // optional
}
```

### 2.4 `ADD_TO_CART`
```json
"payload": {
  "product_id": "string",
  "quantity": 1,
  "price": 0.00
}
```

### 2.5 `REMOVE_FROM_CART`
```json
"payload": {
  "product_id": "string",
  "quantity": 1
}
```

### 2.6 `CHECKOUT_STARTED`
```json
"payload": {
  "cart_value": 0.00,
  "currency": "string"
}
```

### 2.7 `CHECKOUT_STEP`
```json
"payload": {
  "step": 2 // 0=landing, 1=cart, 2=shipping, 3=payment, 4=review, 5=complete
}
```

### 2.8 `PURCHASE_COMPLETED`
```json
"payload": {
  "order_id": "string",
  "total_value": 0.00,
  "currency": "string"
}
```

### 2.9 `CUSTOMER_CREATED`
```json
"payload": {
  "email": "string"
}
```

### 2.10 `TEXT_COPIED`
```json
"payload": {
  "copied_text": "string",
  "element_selector": "string" // e.g. "h1.product-title"
}
```

### 2.11 `COUPON_REJECTED`
```json
"payload": {
  "coupon_code": "string",
  "reason": "string" // e.g. "expired", "invalid"
}
```

### 2.12 `TAB_SWITCH`
```json
"payload": {
  "direction": "blur" // or "focus"
}
```

### 2.13 `EXIT_INTENT`
```json
"payload": {
  "cursor_y_position": 5
}
```

`EXIT_INTENT` is used with checkout progress to calculate
`abandoned_at_shipping_reveal`. It is not the source of
`cursor_hesitation` and must not be converted into a hesitation count.

### 2.14 `FAILED_PAYMENT`
```json
"payload": {
  "reason": "string"
}
```

---

### 2.15 `FIELD_FOCUS`
```json
"payload": {
  "field_name": "string" // e.g. "discount_code", "email"
}
```

### 2.16 `FIELD_BLUR`
```json
"payload": {
  "field_name": "string" // e.g. "discount_code", "email"
}
```

---

## 3. Shopper Feature Vector (ML Contract)

### 3.1 Vector Size & Constraint
- **Fixed Size:** 34 features.
- **Critical Constraint:** Emitted feature names MUST exactly match `pipeline.py`. Compatibility aliases are accepted only at documented Python API boundaries and are never emitted by the pipeline.

### 3.2 Feature Definitions (34 Features)

**Behavioral Features:**
1. `scroll_depth_pct`
2. `tab_switch_count`
3. `time_on_checkout_step_sec`
4. `cursor_hesitation`
5. `checkout_step_reached`
6. `cart_item_add_count`
7. `cart_item_remove_count`

**Transactional Features:**
8. `past_orders_total`
9. `past_orders_with_coupon_pct`
10. `days_since_last_purchase`
11. `avg_order_value`
12. `purchase_frequency_trend`
13. `visited_coupon_page`
14. `searched_discount_terms`
15. `coupon_field_visited`

**Temporal / Contextual Features:**
16. `abandoned_at_shipping_reveal`
17. `failed_payment_attempt`
18. `failed_payment_count`
19. `local_hour_of_session`
20. `day_of_week_session`
21. `time_on_page_ms`

**Extended M2 Sensitivity Signals:**
22. `google_shopping_referrer`
23. `time_first_view_to_cart_add_hrs`
24. `sale_period_purchase_only`
25. `failed_coupon_attempt`
26. `merchant_avg_order_value`
27. `account_creation_abandonment`
28. `repeat_checkout_attempts`
29. `device_type_mobile`
30. `shipping_eta_dwell_sec`
31. `trust_page_visited`

**New Smart Features:**
32. `failed_coupon_count`
33. `copied_product_title`
34. `cart_value_vs_avg_order_value_ratio`

`cursor_hesitation` is the canonical 0-10 score used by M1 and M2. It is
calculated from the longest matched `FIELD_FOCUS` to `FIELD_BLUR` duration:

```text
min(floor(max_focus_blur_duration_ms / 1000), 10)
```

Missing or invalid focus/blur pairs produce `0`. Prediction boundaries accept
`cursor_hesitation_count` and `cursor_hesitation_score` as same-unit legacy
aliases. M2 also accepts `cursor_hesitation_ms` as raw milliseconds and converts
it exactly once. The pipeline, model trainers, new APIs, and database
integrations use `cursor_hesitation`; the canonical value wins when both forms
are supplied.

### 3.3 M4 Churn Feature Contract

M4 does not consume the 34-feature shopper vector above. Its source requirement
heading says 24 features but names exactly 21. The named 21 are authoritative;
three undocumented inputs must not be invented. The canonical ordered list is
defined by `FEATURE_COLUMNS` in `python/src/models/churn/train.py` and repeated
in `docs/BACKEND_IMPLEMENTATION_GUIDE.md`.

Only these same-unit legacy aliases are accepted at the Python boundary:

```text
sms_click_rate -> sms_click_rate_30d
site_visit_frequency_delta -> site_visit_delta
browse_to_cart_trend -> browse_to_cart_conversion_trend
```

New integrations must send canonical names. A canonical value wins if both
forms are present.

---

## 4. Checkout Step Normalization

### 4.1 Purpose & Rules
Normalize platform-specific checkout flows into a unified 0-5 scale. Any unknown step MUST safely fall back to `0` (not reached/unknown) without breaking the pipeline.

### 4.2 Normalized Scale
| Step Index | Meaning |
| :--- | :--- |
| 0 | Landing / Entry |
| 1 | Cart View |
| 2 | Shipping Info |
| 3 | Payment Info |
| 4 | Review Order |
| 5 | Purchase Complete |

### 4.3 Shopify Mapping
| Shopify Event | Normalized Step |
| :--- | :--- |
| `product page` | 0 |
| `cart` | 1 |
| `shipping` | 2 |
| `payment` | 3 |
| `review` | 4 |
| `thank_you` | 5 |

### 4.4 WooCommerce Mapping
| WooCommerce Hook | Normalized Step |
| :--- | :--- |
| `product_view` | 0 |
| `cart` | 1 |
| `checkout_shipping` | 2 |
| `checkout_payment` | 3 |
| `order_review` | 4 |
| `order_received` | 5 |

---

## 5. System Boundaries

- **Pixel (Future JS SDK):** Only emits events. No transformation logic beyond the envelope.
- **Backend (2.BE1.6):** Validates and stores events. Normalizes checkout steps. Forwards clean events to the ML pipeline.
- **ML Pipeline (`pipeline.py`):** Consumes normalized events only. Computes the 34-feature vector strictly as defined.

## 6. Shopify Web Pixel (`source = 'web_pixel'`)

The Revluma Web Pixel extension (`shopify-app/extensions/revluma-pixel`) runs in
Shopify's strict sandbox only for shoppers whose consent allows analytics. It
posts batches to `POST /api/v1/pixel/collect`, and
`Backend/src/services/pixelEventNormalizer.js` turns each event into one
`events` row with `source = 'web_pixel'`. The browser is untrusted: every field
is validated and truncated again on the server, and redaction runs on both
sides. This section is the complete list of what is stored. Anything that is
not listed here must not be stored (revenue-leak program gate 5.4).

### 6.1 Row

| Column | Value |
|---|---|
| `store_id` | From the signed tracking key in the pixel settings, never from the browser. |
| `session_id` | Random per-tab id generated by the pixel (6–128 characters, `[A-Za-z0-9._:-]`). |
| `anonymous_id` | Shopify's anonymous `clientId`. Not linked to a customer. |
| `event_type` | One of the types in 6.2. |
| `created_at` | Event time from the browser. Rejected if more than 1 day in the future or more than 7 days old. |
| `source_event_id` | Shopify event id (deduplicated per store). |
| `received_at` | Server time. |

`customer_id` is never set from the pixel.

### 6.2 Event types

| Shopify event | `event_type` |
|---|---|
| `page_viewed` | `PAGE_VIEW` |
| `product_viewed` | `PRODUCT_VIEW` |
| `collection_viewed` | `COLLECTION_VIEW` |
| `search_submitted` | `SEARCH_SUBMITTED` |
| `product_added_to_cart` / `product_removed_from_cart` | `ADD_TO_CART` / `REMOVE_FROM_CART` |
| `cart_viewed` | `CART_VIEW` |
| `checkout_started` | `CHECKOUT_STARTED` |
| `checkout_contact_info_submitted` / `checkout_address_info_submitted` / `checkout_shipping_info_submitted` | `CHECKOUT_STEP` with `step` = `contact` / `address` / `shipping` |
| `payment_info_submitted` | `PAYMENT_INFO_SUBMITTED` |
| `checkout_completed` | `PURCHASE_COMPLETED` |
| `alert_displayed` | `CHECKOUT_ALERT` |
| `ui_extension_errored` | `CHECKOUT_EXTENSION_ERROR` |

### 6.3 Payload fields

Every event:

- `shopify_event`: the Shopify event name.
- `path`: URL path only. The query string and fragment are dropped, which also drops checkout keys.
- `referrer_host`: the referrer's host name only.
- `device`: `mobile`, `tablet` or `desktop`, derived from the user agent. The user agent itself is not stored.
- `consent`: booleans `analytics`, `marketing`, `preferences` and `sale_of_data`.

By event:

| Events | Fields |
|---|---|
| product viewed, added, removed | `product_id`, `variant_id`, `product_title` (160 characters), `price`, `quantity`, `value`, `currency` |
| collection viewed | `collection_id`, `collection_title` |
| search submitted | `search_query` (lower-cased, redacted as in 6.4, 100 characters), `search_results` |
| cart viewed | `line_count`, `value`, `currency` |
| checkout events, alerts and extension errors | `checkout_token_hash`, `subtotal`, `shipping`, `total`, `currency`, `line_count`, `discount_count`, `country` (ISO code), `order_id` (completed only) |
| checkout completed | `payment_gateway`, `payment_method_type`, `payment_method_name` |
| alert displayed | `alert_type`, `alert_target`, `alert_message` (redacted), and for `DISCOUNT_ERROR` only: `discount_code` or `discount_code_known: false` |
| extension errored | `extension_app`, `extension_name`, `extension_target`, `error_type`, `error_message` (redacted) |

Notes:

- **Checkout token.** `checkout_token_hash` is the first 32 hex characters of `sha256(store_id + ":" + token)`. The raw token is never stored. Shopify's `alert_displayed` and `ui_extension_errored` events carry no checkout, so the pixel attaches the token of the last checkout event on the same page. If there is none, the backend joins the alert to the latest checkout of the same `session_id`.
- **Payment.** Only the first payment transaction is used, and only its provider and method labels are kept: `shopify_payments`, `creditCard`, `Apple Pay`. A label must look like a label (letters, digits, spaces and `_.()&'+-`, at most 60 characters, no run of 4 or more digits), or it is dropped. Card numbers, the last digits, expiry and payer details are never read.
- **Discount code.** The pixel sends the value the shopper typed only for a `DISCOUNT_ERROR` alert. The server keeps it only when it matches, case-insensitively, one of the store's own codes (the synced `discount-nodes` records, cached for 10 minutes). It is then stored as the merchant wrote it. Any other value, such as a gift card number or free text, is stored only as `discount_code_known: false`. If the store's codes cannot be read, nothing is kept.

### 6.4 Redaction

Alert messages, extension error messages and search queries are redacted in the pixel and again on the server:

- anything shaped like an email address becomes `[email]`;
- a run of 7 or more characters made of digits, spaces and `+().-`, starting and ending with a digit, becomes `[number]`. This covers phone and card numbers;
- the result is cut to 160 characters (100 for search queries).

The value field of an alert, which holds what the shopper typed, is never sent. The only exception is the discount code rule in 6.3.

### 6.5 Never stored

Names, email addresses, phone numbers, street addresses, postal codes, the full user agent, IP addresses, raw checkout tokens, cart tokens, URL query strings, payment card data and any customer id.

The same fields are pinned by `pixelCheckoutDetectors.test.js` (privacy) and
`funnelIntelligence.test.js` (collector to normalizer).

## 7. Status

This contract is the shared reference for Backend ingestion and Python feature
engineering. Changes require coordinated review because feature order, name,
unit, or default changes can invalidate trained models.
