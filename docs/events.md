# Events to the Main API

The SFU sends one HTTP `POST` per event to `MAIN_API_WEBHOOK_URL`. Leaving the URL empty turns events off.

## Request

```
POST <MAIN_API_WEBHOOK_URL>
content-type: application/json
x-nops-timestamp: 1798090000
x-nops-signature: v1=<hex HMAC-SHA256>

{"type":"peer.joined","data":{"roomId":"r1","userId":"alice"},"id":"6f1c…","ts":"2026-12-24T04:41:34.094Z"}
```

| Field  | Meaning                                                         |
| ------ | --------------------------------------------------------------- |
| `id`   | unique per event (UUID); the same `id` is sent again on retries |
| `ts`   | when it happened (ISO 8601, UTC)                                |
| `type` | one of the types below                                          |
| `data` | depends on `type`                                               |

## Types

| `type`        | `data`               | When                                                                                       |
| ------------- | -------------------- | ------------------------------------------------------------------------------------------ |
| `peer.joined` | `{ roomId, userId }` | a user joined a room                                                                       |
| `peer.left`   | `{ roomId, userId }` | a user's connection ended (left, kicked, room closed, network lost)                        |
| `room.closed` | `{ roomId, reason }` | a room ended; `reason` is `api`, `host`, `idle`, `time_limit`, `worker_died` or `shutdown` |

`userId` is the `sub` claim of the join token.

## Verifying the signature

1. Read the raw body bytes (before JSON parsing).
2. Compute `HMAC-SHA256(MAIN_API_WEBHOOK_SECRET, "<x-nops-timestamp>.<raw body>")` as lowercase hex.
3. Compare `v1=<that hex>` with `x-nops-signature` in constant time.
4. Reject if the timestamp is more than 5 minutes away from now.

`dev/fake-main-api.ts events` is a working reference receiver.

## Delivery

- Events are sent one at a time, in order.
- Answer any `2xx` to acknowledge. `5xx`, `429`, timeouts (5 s) and network errors are retried up to 5 times (waiting 1, 2, 4, 8 s). Other `4xx` answers are not retried.
- Delivery is at least once: deduplicate by `id`.
- Events are kept in memory only (up to 1000). They are lost if the SFU process stops while the Main API is unreachable; on shutdown the SFU waits up to 3 s to send what is left.
