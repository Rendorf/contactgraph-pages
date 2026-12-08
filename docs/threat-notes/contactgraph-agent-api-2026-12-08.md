# ContactGraph agent API threat note

## Inputs

An authenticated Hermes plugin submits a bounded JSON operation with a gateway-derived chat identity. Supported reads name a collection and optional record or page cursor. Supported writes name a collection, operation, expected revision and proposed fields. Approval is a separate owner-issued chat command.

## Assets and classification

All ContactGraph records, including contact notes, health logs and transcripts, are private. Approval receipts can contain proposed personal data. The caller's Google service credential and the Owner identity mapping are secrets and stay outside the repository.

## Attack surface

The managed API has a new internal POST route. The Hermes personal profile loads a plugin with two model-facing tools and one user-facing approval command. The API is disabled unless its dedicated service identity, active Owner member and allowed chat identities are configured.

## Abuse cases and controls

- A non-owner or another chat attempts to read or approve a record: the plugin checks gateway session metadata, the API checks its service identity, configured chat allowlist and active Owner member, and each receipt is bound to one chat.
- Model output or record text attempts to authorize a write: the model has no commit tool. A user-issued approval command must inspect the pending operation and receive a second explicit choice before commit.
- A record changes after preview: the transaction compares its revision and refuses the commit. A repeated commit returns an idempotent receipt.
- A forged collection, path, record ID or oversized payload attempts to escape the tool scope: the API uses a named collection inventory, exact operation allowlist, ID validation, pagination and body limits. No SQL or shell command is constructed from a request.
- A stolen caller credential could invoke the internal API. Keep the dedicated credential in private profile storage, restrict the service identity, rotate it after exposure, and never log tokens or personal data.

## Automation

The API never auto-approves writes. Background, delegated and local Hermes sessions are denied by the plugin. Device-bound actions remain in the browser.

## Detection

Cloud Run logs request IDs and status without record content, chat IDs or credentials. Monitor denied requests and unexpected operation volume. Pending receipts need a retention cleanup before production enablement.

## Security acceptance criteria

Negative tests cover non-owner access, wrong chat, stale revision, malformed payload, unsupported collection, duplicate commit and cancellation. Before enablement, verify the live Hermes session metadata and approval command behavior in both Telegram and web chat, and verify a real Owner read and write against a synthetic record.
