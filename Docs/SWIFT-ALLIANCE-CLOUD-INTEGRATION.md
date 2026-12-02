# SWIFT Alliance Cloud integration

The bank API now supports three explicit outbound modes. The default remains `manual`, so no SWIFT connection is attempted until the bank configures Alliance Cloud and selects the real mode.

## Select the transport

Set these on the API service, not in the browser:

```dotenv
SWIFT_TRANSPORT_MODE=manual
SWIFT_ENVIRONMENT=pilot
```

- `manual`: an officer confirms the message was sent through the bank's existing SWIFT channel. The portal writes the SENT transition to Fabric and does not transmit it.
- `mock`: a clearly labeled local simulation. Set `SWIFT_MOCK_SEND_ENABLED=true`. Production additionally requires `SWIFT_ALLOW_MOCK_IN_PRODUCTION=true` and `SWIFT_SIMULATION_ENABLED=true`.
- `alliance-cloud`: submits supported MT103s to the bank's Alliance Cloud API channel. Use `pilot` first. Live requires `SWIFT_ALLOW_LIVE_TRANSMISSION=true` as well as the bank's explicit live configuration.

## Alliance Cloud setup

The bank must have an active Alliance Cloud subscription, a Swift API application, its consumer key and secret, a Swift-issued channel certificate and private key, the certificate subject DN, and the RBAC scope provisioned for the Swift Messaging API. Obtain the scope and BIC details from the bank's Swift service administrator; do not paste credentials into source control or chat.

Configure the API runtime using a secret manager or protected files:

```dotenv
SWIFT_TRANSPORT_MODE=alliance-cloud
SWIFT_ENVIRONMENT=pilot
SWIFT_SCOPE=<scope provisioned for this application>
SWIFT_CONSUMER_KEY=<Swift application key>
SWIFT_CONSUMER_SECRET=<Swift application secret>
SWIFT_CERTIFICATE_DN=<subject DN of the Swift channel certificate>
SWIFT_CHANNEL_CERTIFICATE_PATH=/run/secrets/swift-channel.crt
SWIFT_CHANNEL_PRIVATE_KEY_PATH=/run/secrets/swift-channel.key
SWIFT_SENDER_BIC12=<the bank's assigned 12-character sender BIC>
SWIFT_RECEIVER_BIC12_MAP={"<receiver BIC8 or BIC11>":"<receiver BIC12>"}
SWIFT_ALLOW_LIVE_TRANSMISSION=false
```

Pilot and live OAuth/API URLs default to Swift's published MV-SIPN endpoints. Optional URL overrides are accepted only for official Swift pilot/live hosts. Keep certificate files readable only by the API identity. The adapter signs the JWT bearer grant and the request body with the configured certificate; the signing key never leaves the API process.

The first run applies `api/src/migrations/092_swift_network_transmissions.sql`. This record stores the message ID, unique UUMID, content hash, distribution ID, submission state, and transmission report. It does not store the outbound FIN payload or access token.

## Real MT103 flow

1. The operator approves the MT103.
2. The operator chooses **Send Using Configured Mode** and confirms the exact details shown by the portal. In Alliance Cloud mode, this is an actual network submission.
3. The API verifies the approved Fabric message, validates its linked payment, serializes the MT103 FIN block, maps both BICs, creates and durably stores a UETR, requests delivery monitoring, obtains a Swift OAuth token, signs the request, and submits `POST /fin/messages`.
4. Only after Alliance Cloud returns HTTP 201 does the API record SENT on Fabric. A timeout or ambiguous response is recorded as unresolved and is not automatically resent. If Alliance accepts the message but Fabric is unavailable, retrying completes the Fabric transition without retransmitting the FIN message.
5. **Details → Network Transmission Evidence → Refresh Alliance Cloud Report** retrieves the FIN transmission report. A successful submission/report is not a buyer-bank acknowledgement, beneficiary credit, or settlement.
6. **Check Real SWIFT Inbox** reads up to 10 available FIN message distributions per page without acknowledging them. For this automatic receipt path, the API accepts an MT910 only when its `:21:` related reference matches the MT103, the sender BIC matches the receiving bank, the destination BIC matches this bank's Alliance Cloud channel, and the credited amount/currency match the canonical payment. It then records RECEIVED on Fabric, notifies the exporter, and ACKs that Alliance Cloud distribution. MT199 and other response types stay available for manual bank review.
7. Processing, MT103 settlement, and canonical payment/LC settlement remain separate actions.

The real adapter currently sends MT103 payment instructions. Other SWIFT types are rejected from the Alliance Cloud send path and remain APPROVED; no silent fallback to the manual or mock path occurs.

## Mock workflow

For a development simulation:

```dotenv
SWIFT_TRANSPORT_MODE=mock
SWIFT_MOCK_SEND_ENABLED=true
SWIFT_SIMULATION_ENABLED=true
```

The send step writes a `SIMULATED_SENDING_BANK` actor to Fabric and makes no SWIFT call. After that, **Simulate Buyer-Bank ACK** records the separate simulated response. The table labels the row **Mock send** or **Simulated buyer-bank ACK**. This path cannot create Alliance Cloud transmission evidence and does not claim funds moved.

## Official integration references

- [Swift Messaging API reference](https://docs.developer.swift.com/docs/api-guides/swift-messaging-api/swift-messaging-api-reference) - request schemas, FIN send and inbox endpoints, and response codes.
- [Swift Messaging API overview](https://docs.developer.swift.com/api-catalogue/swift-messaging-api/documentation/getting-started/overview) - Alliance Cloud subscription requirement.
- [Swift API authentication](https://docs.developer.swift.com/docs/getting-started/api-consumers/authentication) - OAuth and channel certificate setup.
- [Integrity and non-repudiation](https://docs.developer.swift.com/docs/getting-started/swift-api-platform/non-repudiation) - `X-SWIFT-Signature` signing rules.
- [Swift sandbox Postman collection](https://www.postman.com/swift-developer-support/swift-api-sandbox-collections/documentation/4c36ey8/swift-messaging-api) - request examples, including distribution ACK.

## Verification

Build the API and UI after applying the migration. First connect to the Swift sandbox/pilot channel provided by the bank and verify the signed requests and response mapping there. Swift's API sandbox returns static examples; it is useful for format/authentication checks and is not a simulated counterparty workflow. Do not enable live mode until the bank's Swift administrator has approved the live application, certificate, BIC routing, and payment instruction formatting.
