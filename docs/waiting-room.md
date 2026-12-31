# Waiting room (planned)

Status: designed, not built. Today everyone with a valid join token enters the room directly.

Hosts choose who may join a meeting directly and who must ask first. People who must ask wait
until a host admits or denies them, as in Google Meet.

## Access levels

The Main API stores one setting per meeting:

| Level               | Joins directly                               | Must ask                                   |
| ------------------- | -------------------------------------------- | ------------------------------------------ |
| `open`              | Everyone with the link                       | Nobody                                     |
| `trusted` (default) | Signed-in members of the host's organisation | Guests and people from other organisations |
| `restricted`        | Nobody                                       | Everyone except hosts                      |

Hosts always join directly. The host can change the level during the meeting; it applies to
people who join after the change.

## Who decides what

The Main API turns the level into a yes/no for each person, and the SFU only enforces it. The SFU
never learns the level itself, so changing it needs no SFU call.

1. On join, the Main API looks at the meeting's level and who is joining, and adds a claim to the
   join token: `admission: "direct"` or `admission: "ask"`. Hosts always get `direct`.
2. The token is signed, so a browser cannot turn `ask` into `direct`.
3. A token without `admission` is treated as `direct`, so tokens issued before this change keep
   working.

## Join token claim

```json
{ "room": "cyn-cjck-c79", "sub": "rahul#3f2c", "role": "participant", "name": "Rahul Mehta", "admission": "ask" }
```

## Signaling changes

The `join` request is unchanged. What happens next depends on the claim.

`admission: "direct"`, or the person is a host: as today. The reply has the room's capabilities and
peers, and everyone else gets `peerJoined`.

`admission: "ask"`:

1. The token is checked exactly as today (signature, expiry, single use, room exists).
2. The person goes on the room's waiting list, not into the room. They do not count toward
   `maxPeers`, cannot see who is in the room, and cannot create transports or send media.
3. The reply is `{ "waiting": true }`.
4. Every host in the room gets `askToJoin`. A host who joins later gets the waiting list in their
   join reply.

New requests, host only (same check as `kickPeer`):

| Request     | Data         | Result                                                                                                                                                       |
| ----------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `admitPeer` | `{ peerId }` | The person enters the room: they get the normal join reply as a notification, everyone else gets `peerJoined`. Fails with `room_full` when the room is full. |
| `denyPeer`  | `{ peerId }` | The person's socket closes with 4008.                                                                                                                        |

New notifications:

| Notification  | To                 | Data                                                                                                     |
| ------------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `askToJoin`   | hosts              | `{ peerId, name, role }`                                                                                 |
| `askResolved` | hosts              | `{ peerId, outcome: "admitted" \| "denied" \| "left" \| "timeout" }`, so every host's list stays in step |
| `admitted`    | the person waiting | the same data as a normal join reply                                                                     |

New close codes:

| Code | Meaning                                              |
| ---- | ---------------------------------------------------- |
| 4008 | A host denied the request                            |
| 4009 | Nobody let the person in before `WAITING_TIMEOUT_MS` |

Existing codes still apply while waiting: 4005 when the meeting ends, 4007 when the same person
joins again from somewhere else.

## Edge cases

- No host in the room: people keep waiting until a host joins or the wait times out.
- The person closes the tab while waiting: they are removed and hosts get `askResolved` with
  `left`.
- Two hosts answer the same request: the first answer wins; the second gets `not_found`.
- Room full when admitted: `admitPeer` fails with `room_full` and the person keeps waiting.
- The meeting changes to `open` while people wait: they are not admitted automatically; the host
  UI offers "Admit all".

## SFU work

| File                        | Change                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| `src/auth/join-token.ts`    | Accept `admission`, default `direct`                                                            |
| `src/media/room.ts`         | Waiting list next to the peer list                                                              |
| `src/signaling/schemas.ts`  | `admitPeer`, `denyPeer`, the new notifications and the waiting reply                            |
| `src/signaling/server.ts`   | Split `join` into token check and entering the room; waiting list handling; timeout and cleanup |
| `src/config`                | `WAITING_TIMEOUT_MS`, default 10 minutes                                                        |
| `test/waiting-room.test.ts` | The cases above                                                                                 |

Nothing else changes: media, transports, the internal API, chat, host controls and reconnects
work as today.

## Main API work

- Store `access` (`open`, `trusted`, `restricted`) per meeting; default `trusted`.
- Accept it when creating a meeting, and add an endpoint for the host to change it.
- On join, set `admission` in the token from the level and the person (see the table above).
- Optional event: `peer.waiting` alongside `peer.joined`, if the Main API wants to record requests.

## UI work

- Person asking: "Asking to join…" with their preview and Cancel, then the call or "You weren't let
  in" (4008) or "Nobody let you in" (4009).
- Host: a popup "Name wants to join" with Admit and Deny and a short sound; with several requests,
  a Waiting section at the top of the People panel with "Admit all".
- Access choice when creating a meeting, and in Meeting details for the host.
