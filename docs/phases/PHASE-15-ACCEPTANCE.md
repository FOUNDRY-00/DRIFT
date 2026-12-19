# Phase 15 Acceptance Report — Enterprise Features

**Status**: Accepted (Node.js/TypeScript runtime)

## Scope delivered

1. **Enterprise Governance Service** (`src/enterprise.ts`, `src/store.ts`):
   - Implemented `EnterpriseService` covering organizations (`self_hosted`, `dedicated`, `sovereign`), member lifecycle (add, promote/suspend/restore, remove), an 11-bit enterprise permission catalog, seeded system roles (`Security Admin`, `Compliance Officer`), non-escalating custom roles, and linked enterprise workspaces.
   - Implemented organization security policies (MFA/SSO flags, private-only workspaces, external-invite restriction, email domain allowlist, password/session policy bounds), compliance metadata (residency region, classification, `soc2`/`iso27001`/`gdpr`/`hipaa`/`fedramp` frameworks, DPA acceptance, security contact), retention policies with `dry_run`-capable sweeps, and org/workspace/channel legal holds.
   - Implemented redacted `json`/`ndjson` audit exports with SHA-256 checksums (`X-Drift-Export-Sha256`), security posture scoring (`0..100`), validated HTTPS-only OIDC/SAML SSO provider registration, and SCIM v2 directory provisioning (`/api/v1/scim/v2/Users`) authenticated by one-time SHA-256-hashed `drift_scim_*` tokens.

2. **Cross-Subsystem Enforcement & API Wiring** (`src/communities.ts`, `src/messaging.ts`, `src/moderation.ts`, `server.ts`):
   - Enforced `restrict_public_workspaces`, `restrict_external_invites`, and `allowed_email_domains` inside `CommunityService`, `EnterpriseService`, and SCIM provisioning.
   - Enforced active legal holds (both workspace-wide and channel-scoped via `hasAnyActiveLegalHoldInCommunity` / `getActiveLegalHoldForTarget`) across `MessageService.delete`, `ModerationService.bulkDeleteMessages`, `ModerationService.banMember` purge windows, `CommunityService.delete`, workspace unlinking, and retention sweeps.
   - Connected organization suspension/removal/SCIM deprovisioning to linked workspace membership revocation and live WebSocket eviction (`realtime.evictCommunityMember`).
   - Mounted all Phase 15 REST and SCIM v2 routes in `server.ts` and updated the root API index.

3. **Documentation**:
   - Added `docs/adr/0015-enterprise-features.md`.
   - Updated `docs/API.md`, `ROADMAP.md`, `CHANGELOG.md`, and `ARCHITECTURE.md`.

## Runtime boundaries (explicit)

- Enterprise, policy, compliance, retention, legal hold, SSO metadata, provisioning token, and audit export records operate in `InMemoryStore` in this runtime environment (matching Phases 02–14).
- SSO provider registration validates configuration contracts and stores only SHA-256 secret fingerprints; live external IdP OAuth/SAML assertion exchange requires deployment-level IdP credentials and callback wiring.

## Verification

- `compile_applet` (`npm run build` / `tsc`) passed cleanly.
- `lint_applet` (`npm run lint` / `tsc --noEmit`) passed with zero errors.
- Live HTTP integration suite passed against `http://127.0.0.1:3000`:
  - Verified unauthenticated `401` on `/api/v1/enterprise/permissions`, `/api/v1/organizations`, and `/api/v1/scim/v2/Users`, plus non-disclosing `404` isolation for non-members.
  - Verified 11-entry enterprise permission catalog, seeded system role delete protection (`409`), custom role creation/assignment, and delegated `Audit Reader` export access.
  - Verified SSO URL validation rejecting `http://`, loopback (`127.0.0.1`), link-local metadata (`169.254.169.254`), and embedded credentials (`user:pass@`), while verifying `client_secret` is never echoed or exported.
  - Verified security policy enforcement: `enforce_sso` deletion block (`409`), `restrict_public_workspaces` (`403`), `restrict_external_invites` (`403`), and `enforce_domain_allowlist` (`403`).
  - Verified legal hold enforcement across message delete (`409`), bulk message delete (`409`), and workspace unlink (`409`) including channel-scoped holds, plus normal deletion after hold release.
  - Verified compliance metadata, retention configuration, `dry_run` sweep, and `100` security posture score.
  - Verified `ndjson` audit export download integrity (`X-Drift-Export-Sha256` matched computed SHA-256) and secret redaction.
  - Verified SCIM v2 provisioning token lifecycle (one-time secret display, prefix-only listing, user listing, deprovision stripping linked workspace membership, and `401` after token revocation).
