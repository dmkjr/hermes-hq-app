# Away from home

This optional service runs on an operator-controlled machine. A phone must first pair directly to its Mac. Pairing pins the Mac certificate, and a signed-in connection receives the relay address. The Mac opens outbound WebSockets to the relay. The phone connects to its assigned hostname on port 443. Its TLS session ends at the Mac. The Mac rejects pairing codes over this transport and requires an existing device token.

## Deploy one relay

1. Point wildcard DNS for a dedicated zone such as `*.relay.example.com` at one host. Use a certificate for `control.relay.example.com` only. Put its full chain and key in a restricted PEM on that host. Keep private keys out of source and app builds.
2. Set the same lowercase zone in `HQ_PHONE_RELAY` for the **desktop build** and the **relay process**. Use the zone only, with no scheme, port or path. With the setting absent the desktop hides the option and makes no relay connections.
3. From the HQ 2 directory install the locked dependencies with `npm ci --omit=dev --ignore-scripts`. Run `node relay/server.mjs` as an unprivileged user with a service manager and restart on failure. Only the loopback proxy may reach the two internal ports. The process stores active registrations in memory. Use one instance per zone so that both sockets find the same registration.
4. Use HAProxy 3.x with custom PROXY v2 TLV support. Replace the example domain throughout [haproxy.cfg](haproxy.cfg), validate with `haproxy -c -f relay/haproxy.cfg` and serve TCP 443. Leave TLS passthrough on for phone traffic. The control listener on loopback terminates only the Mac’s outer WebSocket. Keep the internal ports off public interfaces. Do not record headers, tokens, request paths, individual hostnames or packet contents.
5. Monitor aggregate connection counts, rejected connections, file descriptors, process memory and certificate expiry. Registration is self-service. The sample limits rate and concurrent connections by address, and the process caps live Macs, pending handoffs and streams. Confirm capacity and abuse limits on staging before exposing the zone.

## Verify and revoke

Use a disposable Mac account and fictional Bots. Pair on Wi-Fi. Enable **Settings → Phones → Connect away from home**, then open HQ on that Wi-Fi once per device. Check a chat and a denied approval on cellular, disable the switch during a reply, and verify the tunnel closes while local access still works. Remove a phone and verify its token fails even after restarting both ends. Check offline behavior with the Mac asleep and when the relay restarts. The relay sees the routing name, IP addresses, timing, connection volume and the registration bearer. It has no Bot credentials, message plaintext or Mac certificate key. Push alerts use a separate service.

[The loopback integration test](../tests/hq-remote.test.ts) exercises the proxy header, real pinned TLS, a working chat connection, pairing rejection and revocation without contacting a deployed relay.
