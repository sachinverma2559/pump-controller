# Device-side protocol requirements (ESP32-C3 / Zephyr)

## 1. MQTT topics

Use the exact Adafruit IO username configured in the app.

| Direction | Topic |
|---|---|
| ESP32 subscribes | `<username>/feeds/pump-command` |
| ESP32 publishes | `<username>/feeds/pump-input` |

The current deployment uses MQTT over TCP (1883); TLS is deferred. Use QoS 1 where supported, a unique client ID, clean session, and subscribe again after every successful connection. Do not request the old command via `/get`; never restore or replay an old START after reboot or reconnect.

The PWA uses HTTPS GET on the status feed and HTTPS POST on the command feed. Adafruit IO bridges feed data to MQTT subscribers.

For OTA, the PWA also reads `<username>/feeds/pump-ota-status` and publishes to
`<username>/feeds/pump-ota-command`. It fetches the same-origin
`firmware/manifest.json`, checks that the target version is newer than the
installed version, then asks the operator to confirm. The Adafruit REST POST
wraps the MQTT payload as `{"value":"<compact JSON string>"}`. The string is:

```json
{"v":1,"action":"update","version":"1.1.0","request_id":"<uuid-v4>","boot_id":"<current boot_id>","session_id":"<current session_id>","expires_at":<current unix seconds plus 120>}
```

The page sends one POST and does not retry it automatically. The device must
still validate time, IDs, pump safety, manifest identity/hash and image
signature. A successful Adafruit response only confirms that the cloud stored
the command; the OTA status feed reports the device result.

## 2. Command parser

The complete payload is an ASCII string. No JSON is expected on the MQTT command feed.

| Payload | Behaviour |
|---|---|
| `1-20` | Turn relay 1 ON for 20 seconds |
| `1-0` | Stop relay 1 immediately, cancel its timer |
| `2-1` / `2-0` | Relay 2 ON/OFF (app sends neither in this release) |
| `3-1` / `3-0` | Relay 3 ON/OFF (app disabled) |
| `4-1` / `4-0` | Relay 4 ON/OFF (app disabled) |

Parse the entire byte payload, validate delimiter, length, integer range and reject trailing data. Do not treat a parsing error as zero. Use 1–3600 seconds for timed START, and 0 only for STOP. The app accepts whole minutes and converts them to seconds; the firmware independently enforces the 60-minute cap. Relays 2–4 remain disabled at firmware level until intentionally commissioned.

STOP must be legal even if the pump is already OFF or the controller is experiencing a fault. START must be rejected during a fault, while already running, or if required safeguards are unavailable. A duplicate START during an existing run must not extend or restart its timer.

## 3. Status / heartbeat / acknowledgement on pump-input

The present raw integer 0/1 is **not** treated as relay status. Replace it with the following versioned JSON object, as a single MQTT payload. The JSON can be generated in Zephyr with its JSON library or a bounded formatter.

Example immediately after boot (all outputs OFF):

```json
{
  "v": 1,
  "boot_id": "boot-7f14a3c2",
  "ack_seq": 0,
  "relays": [0, 0, 0, 0],
  "remaining_seconds": 0,
  "fault": 0,
  "last_command": "",
  "ack_result": "NONE"
}
```

Example immediately after accepting and executing command `1-20`:

```json
{
  "v": 1,
  "boot_id": "boot-7f14a3c2",
  "ack_seq": 1,
  "relays": [1, 0, 0, 0],
  "remaining_seconds": 20,
  "fault": 0,
  "last_command": "1-20",
  "ack_result": "OK"
}
```

Example after local timer expiry (do not increment ack_seq because no new command was processed):

```json
{
  "v": 1,
  "boot_id": "boot-7f14a3c2",
  "ack_seq": 1,
  "relays": [0, 0, 0, 0],
  "remaining_seconds": 0,
  "fault": 0,
  "last_command": "1-20",
  "ack_result": "OK"
}
```

Example after accepting STOP `1-0`:

```json
{
  "v": 1,
  "boot_id": "boot-7f14a3c2",
  "ack_seq": 2,
  "relays": [0, 0, 0, 0],
  "remaining_seconds": 0,
  "fault": 0,
  "last_command": "1-0",
  "ack_result": "OK"
}
```

| Field | Type / meaning |
|---|---|
| v | Integer `1`, protocol version |
| boot_id | Non-empty unique string generated on each boot. Must change after reset. |
| ack_seq | Non-negative monotonic integer within this boot; initialize 0 and increment once for each newly handled command, successful or rejected. A retransmission identified as duplicate must not re-execute or extend timer. |
| relays | Four integers, index 0 = relay 1, values strictly 0 or 1. Report the real output state, NOT requested state. If no physical feedback sensor is fitted, this is GPIO/relay command state only. |
| remaining_seconds | Non-negative integer, seconds left on the local relay 1 timer. Zero when relay 1 OFF. |
| fault | Non-negative integer; 0 = no active fault; nonzero = device fault. Define fault codes and keep them documented. |
| last_command | Exact last handled command string, or empty before any command was handled this boot. |
| ack_result | `NONE` only before first command, `OK` only after GPIO action and timer setup completed, or `REJECTED` if command validation/safety failed. |

Current fault codes: `1` means the low-water input is open or unreadable; `2` means a GPIO write failed. The relay state is the commanded GPIO output state, because no physical feedback sensor is fitted. The BOOT button does not act as a local STOP.

On each successful execution or rejection, publish a fresh complete status snapshot immediately. Publish immediately on output change, timer expiry, fault/clear, boot, and MQTT reconnect. Publish the same complete snapshot every 15 seconds as heartbeat, including the latest ACK fields until a new command is processed. The latest status must reflect the actual output state when published.

Use the server-generated Adafruit data record timestamp as heartbeat receipt time; the app does not require the ESP32's wall-clock time for this version. The app marks status recent up to 30 seconds old, stale at 30–60 seconds, and unreachable beyond 60 seconds. Publish only recent current snapshots; never backfill old reports in a way that makes them look like new heartbeats.

The website disables both START and STOP, along with the duration input, whenever the pump status is unknown, stale, or offline. A reported fault blocks START but still permits STOP while status is recent. An independent physical cutoff is needed when communication fails.

## 4. Zephyr design

- Relay-control state machine in a dedicated work queue or thread, serialized with timer events. The current firmware has no local switch input.
- Network thread parses a received command, passes validated command to the control state machine. Do not hold a socket or network lock during relay timing.
- Relay 1 starts only on a fresh explicit manual command. Set state ON and a monotonic expiry (e.g. k_work_delayable or k_timer with safe work-queue handling). On expiry, set OFF locally without requiring internet, MQTT or the app.
- STOP has priority; cancel or invalidate the pending timer and force relay OFF. Guard against timer races and stale callbacks.
- Default all relays to inactive level at power-on/reset, including active-low hardware. Use safe hardware defaults and an independent physical STOP/power cutoff. Verify relay/contactor ratings and appropriate protection for the actual pump.
- Automatic Wi-Fi and MQTT reconnect with backoff, resubscription and DNS recovery. Reconnect must never turn on the pump. If Wi-Fi fails during a timed run the local timer remains active and stops pump by its deadline; apply a more conservative safe-off policy if the pump requires it. Watchdog and TLS remain future deployment work.
- Independent local maximum time, dry-run, overload and other hardware safety protection according to installation. Keep command/status feeds private and restrict credentials.

## 5. Confirmation limitations of the legacy command

HTTP 2xx and MQTT protocol PUBACK alone prove neither GPIO operation nor actual water flow. App checks for *one* new matching ack sequence in the same boot, a later feed record, exact echoed command, and result. This is a best-effort matching report, not a globally unique command confirmation. Concurrent clients issuing identical commands and delayed/replayed duplicates cannot be reliably distinguished by a plain string.

Before production, extend the command format to include a unique command ID and expiry, and echo the ID in status. Use a persisted duplicate-ID check where appropriate. Until then, use a single controlling client, clean sessions, no command replay, no automatic POST retry, and independently bounded run time. A flow/current sensor is required for physical pump-operation verification rather than relay-command feedback.

## 6. Bench test sequence

Keep the actual pump electrically disconnected or use a dedicated dummy test device/feed.

1. Boot and publish v1 all-OFF status; verify recent status, 0 seconds, and fault 0.
2. Manually enable live commands and send 1-20. Verify one literal command, GPIO ON, timer started, ack_seq increments once, ACK OK.
3. Wait for local timer expiry; verify GPIO OFF and status publish, with ACK sequence unchanged.
4. Start again then press STOP; verify 1-0, immediate OFF, and new ACK.
5. Test invalid duration and fault; verify rejection and no action.
6. Disconnect Wi-Fi during a run; verify local timer stops relay. Verify both website controls disable on stale status and reconnection never restarts relay.
7. Reset during a run; verify pin safe OFF, new boot_id and no replay.
8. Test duplicate delivery/reconnect and command timeouts; verify no extension or automatic retransmission.
9. Confirm STOP works independently of the app, then run a sustained reliability test before connecting the real pump.
