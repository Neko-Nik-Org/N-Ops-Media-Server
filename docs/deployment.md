# Deployment

## Layout on the server

| Path / unit                 | What                                                                           |
| --------------------------- | ------------------------------------------------------------------------------ |
| `/opt/nops-media-server`    | `dist/`, `node_modules/`, `test-client/`, `.env`, `keys/join-token.public.pem` |
| `nops-media-server.service` | systemd unit, runs as the unprivileged user `nops-media`                       |
| Caddy                       | terminates TLS; `/ws*` -> `127.0.0.1:<WS_PORT>`, `/test/*` -> `test-client/`   |

Code is owned by `root`; `.env` and the public key are `root:nops-media 640`.

## Ports

| Port                                       | Proto           | Open to                          | Used by                                                           |
| ------------------------------------------ | --------------- | -------------------------------- | ----------------------------------------------------------------- |
| 443                                        | TCP             | internet                         | Caddy: HTTPS page + WSS signaling                                 |
| `RTC_PORT` .. `RTC_PORT + NUM_WORKERS - 1` | UDP **and** TCP | internet                         | mediasoup media, one port per worker shared by all its transports |
| `WS_PORT`                                  | TCP             | localhost only                   | signaling, behind Caddy                                           |
| `INTERNAL_PORT`                            | TCP             | localhost / private network only | internal API for the Main API                                     |
| 3478                                       | UDP + TCP       | internet                         | coturn STUN/TURN                                                  |
| 5349                                       | TCP             | internet                         | coturn TURN over TLS                                              |
| coturn relay range                         | UDP + TCP       | internet                         | coturn relayed media                                              |

Media never goes through Caddy. Each worker owns one `WebRtcServer`, so the number of peers is limited by CPU, not by ports.

If a worker crashes, only the rooms on that worker close (their clients get close code 4006 and should rejoin) and a replacement worker starts on the same port.

## Limits

| Variable                  | Default | Meaning                                                                                                                |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `MAX_ROOMS`               | 100     | open rooms per server; `POST /internal/rooms` returns 503 above it                                                     |
| `MAX_PEERS_PER_ROOM`      | 20      | ceiling for every room; the Main API can ask for less with `maxPeers`                                                  |
| `MAX_MEETING_DURATION_MS` | 0       | 0 = no limit; otherwise rooms close after this long (`time_limit`). The Main API can ask for less with `maxDurationMs` |
| `HEARTBEAT_INTERVAL_MS`   | 10000   | the server pings every client; a client that misses one full interval is dropped                                       |

## Server `.env`

```
WS_HOST=127.0.0.1
WS_PORT=3000
RTC_LISTEN_IP=<public IP, or private IP + RTC_ANNOUNCED_ADDRESS=<public IP>>
RTC_PORT=40000
INTERNAL_HOST=127.0.0.1
INTERNAL_PORT=4480
INTERNAL_API_SECRET=<openssl rand -hex 32, generated on the server>
JOIN_TOKEN_PUBLIC_KEY_PATH=/opt/nops-media-server/keys/join-token.public.pem
```

The SFU never needs the TURN secret.

## Deploying an update

```
DEPLOY_HOST=root@<host> scripts/deploy.sh
```

It type-checks, builds the server and the test page, uploads them, runs `npm ci --omit=dev`, restarts the service and checks `/health`.

## Open items for production

- **TURN on 443.** Networks that allow only TCP 443 need `turns:` on port 443. Caddy already uses 443 on the test server, so coturn needs a second IP or its own host.
- **Rotate the TURN shared secret** before real users.
- **Internal API across hosts.** If the Main API runs on another machine, bind `INTERNAL_HOST` to a private-network address and firewall it, or add mTLS.
