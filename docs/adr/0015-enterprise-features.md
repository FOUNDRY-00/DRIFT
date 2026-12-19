# ADR 0015 — Enterprise Features and Governance

## Status

Accepted for the Node.js/TypeScript platform runtime (`src/enterprise.ts`, `src/communities.ts`, `src/messaging.ts`, `src/moderation.ts`, `server.ts`).

## Context

Enterprise deployments of DRIFT require organization-level governance above individual communities: delegated administrative roles, linked enterprise workspaces, retention and legal hold controls, compliance metadata, verifiable audit exports, SSO identity-provider configuration, SCIM-compatible directory provisioning, and deployment-mode posture reporting.

## Decision

1. **Organization hierarchy and enterprise RBAC**:
   - Organizations (`OrganizationRecord`) group one or more linked communities (`OrganizationWorkspaceLinkRecord`) under a single governance boundary with explicit deployment modes (`self_hosted`, `dedicated`, `sovereign`).
   - Non-members receive non-disclosing `404` responses across all `/api/v1/organizations/:slug/*` routes.
   - Enterprise permissions use a dedicated 11-bit catalog (`ORG_MANAGE_ORGANIZATION` through `ORG_ADMINISTRATOR`). System roles (`Security Admin`, `Compliance Officer`) are seeded on creation and protected from deletion. Non-owners cannot grant `ORG_ADMINISTRATOR` or permissions they do not hold.
2. **Cross-subsystem policy and legal-hold enforcement**:
   - Organization security policies (`EnterpriseSecurityPolicyRecord`) are enforced inside `CommunityService`: restricting linked workspaces to private visibility, restricting joins/invitations to active organization members, and checking email domain allowlists on org membership and SCIM provisioning.
   - Active legal holds (`EnterpriseLegalHoldRecord`) block message deletion (`MessageService.delete`), bulk message deletion (`ModerationService.bulkDeleteMessages`), workspace deletion (`CommunityService.delete`), workspace unlinking, and retention sweeps across covered workspaces/channels; ban message purges skip held messages.
3. **Retention sweeps and verifiable audit exports**:
   - Retention policies define message, audit, and media retention windows (`1..3650` days). Sweeps support `dry_run` preview and never delete records under an active legal hold.
   - Audit exports emit `json` or `ndjson` bundles scoped strictly to the organization and linked workspaces, redacting sensitive metadata keys and returning a SHA-256 integrity digest (`X-Drift-Export-Sha256`).
4. **SSO provider validation and SCIM provisioning**:
   - OIDC/SAML provider endpoints require `https://`, forbid embedded credentials, and reject loopback, private, link-local, `.local`, and `.internal` hosts. Client secrets are stored solely as SHA-256 fingerprints and never returned.
   - SCIM v2 provisioning endpoints (`/api/v1/scim/v2/Users`) authenticate via org-scoped `drift_scim_*` bearer tokens generated with 256 bits of entropy, stored only as SHA-256 hashes, verified in constant time (`crypto.timingSafeEqual`), and shown once at creation. Deprovisioning suspends organization membership, strips linked workspace memberships, and triggers realtime eviction.

## Consequences

- Enterprise governance policies and legal holds apply uniformly regardless of caller entrypoint.
- SSO configuration provides verified metadata and secret-hygiene contracts; live external IdP OAuth/SAML assertion exchange remains a deployment-configured integration.
- Records reside in `InMemoryStore` in this preview runtime; durable PostgreSQL tables and scheduled retention workers can implement the same service boundary in distributed deployments.
