# Phase 12 Acceptance Report — Search and Discovery

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Search and Discovery Engine** (`src/search.ts`):
   - Added `SearchService` with unified search, message search (`author_username`, `has_attachments`, workspace/channel scopes), channel search (`kind`, workspace scope), community search/discovery (`sort=relevance|members|newest`, member/channel/24h-activity metrics), and user search.
   - Added deterministic tokenization without dynamic regular expressions (`MAX_SEARCH_QUERY_CHARS = 128`, `MAX_QUERY_TOKENS = 10`), weighted relevance scoring, contextual snippets, and bounded pagination (`limit`, `offset`).
   - Re-evaluated `VIEW_CHANNEL`, active membership, non-deleted messages, public workspace visibility, bilateral blocks, and `profile_visibility` across every query.

2. **REST API Wiring** (`server.ts`):
   - Mounted `GET /api/v1/search`, `GET /api/v1/search/messages`, `GET /api/v1/search/channels`, `GET /api/v1/search/communities`, `GET /api/v1/search/users`, and `GET /api/v1/discover/communities` with bearer authentication and non-disclosing `404` checks on inaccessible workspace/channel filters.

3. **Documentation**:
   - Added `docs/adr/0012-search-and-discovery.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- Search runs over `InMemoryStore` in this runtime environment (matching Phases 02–11); PostgreSQL `tsvector` / dedicated indexing engines remain drop-in persistence optimizations behind `SearchService`.

## Verification

- `compile_applet` (`npm run build` / `tsc`) passed cleanly.
- `lint_applet` (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live integration test suite passed against `http://127.0.0.1:3000`:
  - Verified unauthenticated `401` enforcement across all 6 search and discovery endpoints and query/filter validation (`400` on missing, empty, oversized queries, invalid `types`/`sort`/`has_attachments`/`limit`).
  - Verified message search relevance, snippet extraction, `author_username`, `has_attachments`, pagination (`limit`, `offset`, `has_more`, `next_offset`), and immediate exclusion of soft-deleted messages.
  - Verified permission enforcement (`VIEW_CHANNEL` role deny overrides hide restricted channels and messages from non-permitted members, with non-disclosing `404` when scoping directly to restricted channels or non-member workspaces).
  - Verified public community search and optional-query `/api/v1/discover/communities` with live member/channel/24h-message counts, `members`/`newest`/`relevance` sorting, and exclusion of private and archived workspaces.
  - Verified user search enforces `public` / `friends` / `private` visibility, mutual hiding on bilateral blocks, and zero email leakage, alongside category-filtered unified `/api/v1/search`.

