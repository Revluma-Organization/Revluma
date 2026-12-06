# Refunds and chargebacks

Two things undo a successful charge. Before PR #661 neither had a code path: a
refunded workspace stayed fully writable, and a chargeback arrived as an email
nobody was watching.

| Event | What we do | Access |
|---|---|---|
| `refund.pending` / `processing` | Invoice shows `refund_pending` | unchanged |
| `refund.needs-attention` | Invoice shows `refund_needs_attention`, **critical** alert | unchanged |
| `refund.failed` | Invoice returns to `success` | unchanged |
| `refund.processed`, partial | Invoice stays `success`, `refunded_total` accumulates | **unchanged** |
| `refund.processed`, total | Invoice `refunded`, subscription `refunded` | **read-only** |
| `charge.dispute.create` / `remind` | Deadline stored, **critical** alert | **unchanged** |
| `charge.dispute.resolve`, lost | Invoice `refunded`, subscription `refunded` | **read-only** |
| `charge.dispute.resolve`, won | Nothing revoked | unchanged |

## Why a partial refund does not revoke

A $5 goodwill refund on a $19 charge is customer service, not a cancellation.
Access is revoked only when the cumulative refunded amount reaches what was
charged. `metadata.reversal.refunded_total` is what accumulates across events,
because each refund event reports only its own amount.

## Why a dispute does not revoke

A chargeback is a claim, not a loss. Cutting a merchant off while their bank is
still deciding punishes them for something that may be rejected. Access changes
only when the dispute is *lost*.

## The 16-hour clock

Paystack auto-accepts an unanswered Nigerian chargeback after **16 hours** and
takes the money back. `charge.dispute.remind` fires every 4 hours until resolved.

Check what is open, with hours remaining:

```bash
curl -s -H "x-internal-key: $ML_INTERNAL_KEY" \
  https://api.getrevluma.com/internal/billing/disputes
```

`summary.overdue` counts disputes past their deadline. A non-zero value means
money has probably already been taken.

## What is still manual

- **Issuing** a refund. The Paystack dashboard or `POST /refund`. We record the
  outcome; we do not initiate it. Adding a merchant-facing "request a refund"
  flow is a separate decision.
- **Responding** to a dispute. Evidence upload and resolution happen in the
  Paystack dashboard. We surface the deadline; we do not submit evidence.
- **Refunds for charges we have no row for** raise `refund_for_unknown_charge`
  in the logs. That means money left an account with no invoice behind it —
  worth a human look.
