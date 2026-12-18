# ADR 0010: Media asset ownership and storage boundary

- Status: Proposed
- Phase: 10
- Scope: media uploads and storage foundation

## Decision

Media bytes are stored by an object-storage adapter; PostgreSQL stores ownership, purpose, validated content metadata, digest, and lifecycle state. The platform generates opaque object keys and never trusts client filenames or arbitrary storage paths.

The initial policy permits JPEG, PNG, WebP, and GIF. Avatar uploads are capped at 5 MiB; image attachments are capped at 25 MiB. A pending record becomes ready only after a trusted storage adapter verifies actual size and SHA-256. Public projections omit storage keys and hashes. Deletion is a metadata tombstone; asynchronous storage cleanup must remove the physical object.

## Security boundary

The current phase introduces metadata lifecycle contracts, not a public upload endpoint or a production object-storage implementation. The confirmation method is internal and must only be called after server-side verification. Clients must never be allowed to mark their own objects ready.

## Remaining decisions

Choose and implement the deployment object store, short-lived upload authorization, MIME signature inspection, malware/content scanning policy, CDN delivery, avatar assignment transaction, retention/cleanup worker, and authenticated HTTP routes before production acceptance.
