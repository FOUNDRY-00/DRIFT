# ADR 0012 — Search and Discovery

- **Status**: Accepted (Node.js/TypeScript runtime)
- **Date**: 2026-12-19
- **Phase**: Phase 12 — Search and Discovery

## Context

DRIFT requires fast, self-contained search across messages, channels, communities, and users along with public community discovery, while strictly preserving workspace membership boundaries, channel permissions (`VIEW_CHANNEL`), deleted-record invisibility, and user profile/block privacy rules.

## Decision

1. **First-Party Tokenized Search (`src/search.ts`)**:
   - Normalize and split queries cleanly without dynamic regular expressions (`MAX_SEARCH_QUERY_CHARS = 128`, `MAX_QUERY_TOKENS = 10`).
   - Score hits across exact match, prefix match, word-token match, substring match, multi-term completion, and recency, generating bounded contextual snippets (`160` chars max).
   - No external search SaaS or third-party indexing cluster is required in this runtime; future PostgreSQL `tsvector` / GIN or dedicated index backends can implement the same search contracts behind `SearchService`.

2. **Strict Authorization & Privacy Filtering**:
   - **Messages & Channels**: Search evaluates active community membership, non-archived workspace/channel state, `deleted_at === null`, and effective `VIEW_CHANNEL` via `evaluateChannelPermissionInStore` on every candidate channel. Requesting an inaccessible `community_slug` or `channel_id` filter returns a non-disclosing `404`.
   - **Communities & Discovery**: Search and `/api/v1/discover/communities` consider only `visibility === "public"` and `status === "active"` workspaces, enriched with member count, active channel count, and 24-hour activity count.
   - **Users**: Search enforces bilateral block exclusion (`!isBlockedEitherWay`) and Phase 04 `profile_visibility` rules (`self`, `public`, or `friends` with mutual friendship), excluding `private` profiles and credentials/emails.

3. **Bounded Pagination & Unified Search**:
   - Single-scope endpoints enforce `limit` (`1..50`, default `20`) and `offset` (`0..10000`).
   - `GET /api/v1/search` provides unified multi-scope search across selectable `types` (`messages,channels,communities,users`) capped at `25` items per category.

## Consequences

- Every search path enforces live authorization and privacy state matching direct REST endpoints, preventing inference of private communities, private channels, deleted messages, or blocked/private accounts.
- Tokenized scanning operates over `InMemoryStore` in the current runtime; multi-million-row deployments will pair PostgreSQL full-text indexes (`tsvector` + `pg_trgm`) with the same permission predicates.
