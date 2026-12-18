# Changelog

## Unreleased

- Added Phase 04 user profiles, normalized usernames, profile visibility, and validated avatar references.
- Added contact requests, friend relationships, blocking, privacy controls, and durable user audit events.
- Added user preferences and database-backed expiring online/activity presence leases.
- Added authenticated versioned user and relationship API routes and PostgreSQL integration coverage.

- Added the Phase 02 platform runtime crate and executable.
- Added typed module registration, dependency ordering, service contracts, and reverse-order shutdown.
- Added versioned API health endpoints and request correlation middleware.
- Added versioned in-process event envelopes and bounded event fan-out.
- Added PostgreSQL persistence contracts, transaction boundaries, and embedded schema migrations.
- Added supervised background task cancellation and draining.
- Added phase 02 architecture decision and acceptance documentation.
- Established formatting, Clippy, and workspace test CI for the Rust workspace.

## Phase 01

- Established the Rust workspace and drift-foundation crate.
- Added typed environment configuration and validation.
- Added shared error and opaque identifier types.
- Added structured JSON tracing initialization.
- Added formatting, Clippy, and test CI workflow.
- Added initial architecture, security, dependency, contribution, roadmap, and licensing documentation.


## Unreleased — Phase 05

- Added first-party public/private communities and workspaces with unique slugs and privacy-aware reads.
- Added membership, public join, leave, member listing/removal, and ownership transfer.
- Added seven-day account-bound invitations with expiry, decline, block checks, and uniqueness constraints.
- Added bounded public discovery, workspace settings, archive/restore, and owner-controlled soft deletion.
- Added durable transactional community audit events and authenticated versioned API routes.
- Added PostgreSQL migration, community module, architecture decision, API reference, security documentation, and acceptance criteria.


## Unreleased — Phase 06

- Added channel categories and text, announcement, and voice channel metadata with archive/restore lifecycle.
- Added community-scoped custom roles, inherited @everyone permissions, member role assignments, and role hierarchy checks.
- Added channel-level allow/deny overrides with non-escalating permission scope and server-side visibility enforcement.
- Added authenticated channel, category, role, assignment, and override APIs with transactional audit events.
- Added PostgreSQL schema migration, architecture decision, API reference, security policy, roadmap, and phase acceptance record.


## Unreleased — Phase 07

- Added durable channel messages with same-workspace membership and channel referential integrity.
- Added authenticated send, cursor-paginated timeline, reply, edit, and soft-delete operations.
- Added idempotent message creation using client-generated nonces and conflict detection for mismatched retries.
- Added server-side channel visibility/send permission checks and announcement publisher restrictions.
- Added author/moderator message controls and transactional audit events that exclude message content.
- Added messaging module lifecycle integration, PostgreSQL migration, API documentation, and integration coverage.
