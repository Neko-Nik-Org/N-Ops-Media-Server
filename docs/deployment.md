# Deployment

The SFU runs as a Docker container with `network_mode: host`, behind a reverse proxy (Caddy) for TLS. The Main API runs
wherever it runs; it reaches the SFU's internal API and receives its webhook events.

```
 Caddy (TLS for the domain)
   /ws*  -> 127.0.0.1:WS_PORT        sfu signaling (join token protected)
   /     -> /opt/nops/web             test page (optional, keep it behind a password)

 Main API --- internal API ---> sfu   (INTERNAL_HOST:INTERNAL_PORT, never public)
 sfu      --- webhook ------->  Main API (MAIN_API_WEBHOOK_URL, HMAC signed)
```

## Layout on the server

| Path                                   | What                                                            |
| -------------------------------------- | --------------------------------------------------------------- |
| `/opt/nops/compose.yaml`               | copy of `deploy/compose.yaml`                                   |
| `/opt/nops/.env`                       | `BUILD_CONTEXT=./app` (where compose finds the uploaded source) |
| `/opt/nops/sfu.env`                    | SFU settings and secrets, `600 root`                            |
| `/opt/nops/keys/join-token.public.pem` | the Main API's public key, mounted read-only                    |
| `/opt/nops/app`                        | uploaded source, the image is built from it                     |
| `/opt/nops/web`                        | built test page, served by Caddy                                |

The container runs as the unprivileged `node` user (uid 1000), restarts unless stopped, keeps at most 3 x 10 MB of logs
and has a health check on `/health`. The SFU only ever holds the public key; the private key stays with the Main API.

## Ports

| Port                                       | Proto           | Open to                          | Used by                                                           |
| ------------------------------------------ | --------------- | -------------------------------- | ----------------------------------------------------------------- |
| 443                                        | TCP             | internet                         | Caddy: WSS signaling (+ test page)                                |
| `RTC_PORT` .. `RTC_PORT + NUM_WORKERS - 1` | UDP **and** TCP | internet                         | mediasoup media, one port per worker shared by all its transports |
| `WS_PORT`                                  | TCP             | localhost only                   | signaling, behind Caddy                                           |
| `INTERNAL_PORT`                            | TCP             | localhost / private network only | internal API for the Main API                                     |
| 3478                                       | UDP + TCP       | internet                         | coturn STUN/TURN                                                  |
| 5349                                       | TCP             | internet                         | coturn TURN over TLS                                              |
| coturn relay range                         | UDP + TCP       | internet                         | coturn relayed media                                              |

Media never goes through Caddy. Each worker owns one `WebRtcServer`, so the number of peers is limited by CPU, not by
ports. With `network_mode: host` Docker publishes no ports, so the firewall (ufw) rules apply as usual.

If a worker crashes, only the rooms on that worker close (their clients get close code 4006 and should rejoin) and a
replacement worker starts on the same port.

## Limits

| Variable                  | Default | Meaning                                                                                                                |
| ------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------- |
| `MAX_ROOMS`               | 100     | open rooms per server; `POST /internal/rooms` returns 503 above it                                                     |
| `MAX_PEERS_PER_ROOM`      | 20      | ceiling for every room; the Main API can ask for less with `maxPeers`                                                  |
| `MAX_MEETING_DURATION_MS` | 0       | 0 = no limit; otherwise rooms close after this long (`time_limit`). The Main API can ask for less with `maxDurationMs` |
| `HEARTBEAT_INTERVAL_MS`   | 10000   | the server pings every client; a client that misses one full interval is dropped                                       |

## `sfu.env`

```
NUM_WORKERS=<CPU cores>
RTC_LISTEN_IP=<public IP, or private IP + RTC_ANNOUNCED_ADDRESS=<public IP>>
RTC_PORT=40000
WS_HOST=127.0.0.1
WS_PORT=3000
INTERNAL_HOST=127.0.0.1
INTERNAL_PORT=4480
INTERNAL_API_SECRET=<openssl rand -hex 32>
MAIN_API_WEBHOOK_URL=<Main API webhook URL>
MAIN_API_WEBHOOK_SECRET=<openssl rand -hex 32>
```

`JOIN_TOKEN_PUBLIC_KEY_PATH` is set by compose. The SFU never needs the TURN secret or the private key.

## First-time setup

1. Install Docker Engine and the compose plugin from Docker's apt repository.
2. Put the Main API's public key in `/opt/nops/keys/join-token.public.pem`. For a test setup without a Main API, make a
   pair with `openssl genpkey -algorithm ed25519 -out private.pem` and `openssl pkey -in private.pem -pubout`.
3. Write `sfu.env` (`chmod 600`) and `.env` with `BUILD_CONTEXT=./app`.
4. Caddy: the routes above; if the test page is served, put `basic_auth` on everything except `/ws*`.
5. Firewall: open `RTC_PORT` .. `RTC_PORT + NUM_WORKERS - 1` for UDP and TCP.
6. Deploy.

## Deploying an update

### From CI (normal path)

`.github/workflows/ci.yml` runs on every pull request and push:

| Event             | What runs                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------- |
| pull request      | format, lint, typecheck, tests, build, Docker image build + smoke test (no secrets)          |
| push to main, tag | the same, then push `neko7nik/n-ops-media-server:latest` and `:<branch or tag>`, then deploy |

The deploy step SSHes to the server and, from `/opt/nops`, runs `docker compose pull sfu` and
`docker compose up -d --no-build sfu`, then waits until the container is healthy. The server needs only the compose
file, `sfu.env` and the public key; no source code.

Repository secrets: `DOCKER_USERNAME`, `DOCKER_PASSWORD`, `SSH_PRIVATE_KEY`, `SERVER_IP`.

### By hand (uncommitted work, test server)

```
DEPLOY_HOST=root@<host> scripts/deploy.sh        # or: npm run deploy:test
```

It type-checks, builds the test page, uploads the source and `deploy/`, builds the image on the server, restarts it and
waits until the SFU is healthy. Images are tagged with the git commit. `DEPLOY_EXTRA` (space separated paths) uploads
extra files, and `COMPOSE_FILE` in the server's `.env` can add more compose files.

Useful on the server, from `/opt/nops`: `docker compose ps`, `docker compose logs -f sfu`, `docker compose restart sfu`.

## Open items for production

- **TURN on 443.** Networks that allow only TCP 443 need `turns:` on port 443. Caddy already uses 443 on the test server,
  so coturn needs a second IP or its own host.
- **Rotate the TURN shared secret** before real users, and update `TURN_SHARED_SECRET` wherever tokens are issued.
- **Internal API across hosts.** If the Main API runs on another machine, bind `INTERNAL_HOST` to a private-network
  address and firewall it, or add mTLS.
