import crypto from "node:crypto";
import { DriftApiError, charCount, hasControlChars } from "./errors.js";
import {
  AuditEventRecord,
  EnterpriseAuditExportFormat,
  EnterpriseAuditExportRecord,
  EnterpriseComplianceConfigRecord,
  EnterpriseComplianceFramework,
  EnterpriseDataClassification,
  EnterpriseDeploymentMode,
  EnterpriseLegalHoldRecord,
  EnterpriseMemberBaseRole,
  EnterpriseProvisioningTokenRecord,
  EnterpriseRetentionPolicyRecord,
  EnterpriseSecurityPolicyRecord,
  EnterpriseSsoProtocol,
  EnterpriseSsoProviderRecord,
  InMemoryStore,
  OrganizationMemberRecord,
  OrganizationRecord,
  OrganizationRoleRecord,
} from "./store.js";

export const ORG_MANAGE_ORGANIZATION = 1 << 0;
export const ORG_MANAGE_MEMBERS = 1 << 1;
export const ORG_MANAGE_ROLES = 1 << 2;
export const ORG_MANAGE_WORKSPACES = 1 << 3;
export const ORG_MANAGE_POLICIES = 1 << 4;
export const ORG_MANAGE_SSO = 1 << 5;
export const ORG_MANAGE_PROVISIONING = 1 << 6;
export const ORG_MANAGE_RETENTION = 1 << 7;
export const ORG_MANAGE_COMPLIANCE = 1 << 8;
export const ORG_EXPORT_AUDIT = 1 << 9;
export const ORG_ADMINISTRATOR = 1 << 10;

export const ORG_KNOWN_PERMISSIONS =
  ORG_MANAGE_ORGANIZATION |
  ORG_MANAGE_MEMBERS |
  ORG_MANAGE_ROLES |
  ORG_MANAGE_WORKSPACES |
  ORG_MANAGE_POLICIES |
  ORG_MANAGE_SSO |
  ORG_MANAGE_PROVISIONING |
  ORG_MANAGE_RETENTION |
  ORG_MANAGE_COMPLIANCE |
  ORG_EXPORT_AUDIT |
  ORG_ADMINISTRATOR;

export const ORG_ADMIN_DEFAULT_PERMISSIONS =
  ORG_MANAGE_ORGANIZATION |
  ORG_MANAGE_MEMBERS |
  ORG_MANAGE_ROLES |
  ORG_MANAGE_WORKSPACES |
  ORG_MANAGE_POLICIES |
  ORG_MANAGE_SSO |
  ORG_MANAGE_PROVISIONING |
  ORG_MANAGE_RETENTION |
  ORG_MANAGE_COMPLIANCE |
  ORG_EXPORT_AUDIT;

export type OrgPermissionKey =
  | "ORG_MANAGE_ORGANIZATION"
  | "ORG_MANAGE_MEMBERS"
  | "ORG_MANAGE_ROLES"
  | "ORG_MANAGE_WORKSPACES"
  | "ORG_MANAGE_POLICIES"
  | "ORG_MANAGE_SSO"
  | "ORG_MANAGE_PROVISIONING"
  | "ORG_MANAGE_RETENTION"
  | "ORG_MANAGE_COMPLIANCE"
  | "ORG_EXPORT_AUDIT"
  | "ORG_ADMINISTRATOR";

export interface OrgPermissionCatalogEntry {
  key: OrgPermissionKey;
  bit: number;
  value: number;
  description: string;
}

export const ORG_PERMISSION_CATALOG: readonly OrgPermissionCatalogEntry[] = [
  {
    key: "ORG_MANAGE_ORGANIZATION",
    bit: 0,
    value: ORG_MANAGE_ORGANIZATION,
    description: "Update organization profile, description, and deployment mode",
  },
  {
    key: "ORG_MANAGE_MEMBERS",
    bit: 1,
    value: ORG_MANAGE_MEMBERS,
    description: "Add, suspend, restore, and remove organization members",
  },
  {
    key: "ORG_MANAGE_ROLES",
    bit: 2,
    value: ORG_MANAGE_ROLES,
    description: "Create, update, delete, and assign custom enterprise roles",
  },
  {
    key: "ORG_MANAGE_WORKSPACES",
    bit: 3,
    value: ORG_MANAGE_WORKSPACES,
    description: "Link or unlink communities as enterprise-managed workspaces",
  },
  {
    key: "ORG_MANAGE_POLICIES",
    bit: 4,
    value: ORG_MANAGE_POLICIES,
    description: "Configure MFA, SSO enforcement, domain, and session policies",
  },
  {
    key: "ORG_MANAGE_SSO",
    bit: 5,
    value: ORG_MANAGE_SSO,
    description: "Configure SAML and OIDC identity provider connections",
  },
  {
    key: "ORG_MANAGE_PROVISIONING",
    bit: 6,
    value: ORG_MANAGE_PROVISIONING,
    description: "Issue and revoke SCIM-compatible directory provisioning tokens",
  },
  {
    key: "ORG_MANAGE_RETENTION",
    bit: 7,
    value: ORG_MANAGE_RETENTION,
    description: "Configure retention policies, execute sweeps, and manage legal holds",
  },
  {
    key: "ORG_MANAGE_COMPLIANCE",
    bit: 8,
    value: ORG_MANAGE_COMPLIANCE,
    description: "Manage residency, frameworks, classification, and DPA compliance metadata",
  },
  {
    key: "ORG_EXPORT_AUDIT",
    bit: 9,
    value: ORG_EXPORT_AUDIT,
    description: "Generate and download organization-wide compliance audit exports",
  },
  {
    key: "ORG_ADMINISTRATOR",
    bit: 10,
    value: ORG_ADMINISTRATOR,
    description: "Full administrative access across organization enterprise governance",
  },
] as const;

const RESERVED_ORG_SLUGS = new Set([
  "admin",
  "api",
  "drift",
  "enterprise",
  "help",
  "scim",
  "system",
]);

const ALLOWED_FRAMEWORKS = new Set<EnterpriseComplianceFramework>([
  "soc2",
  "iso27001",
  "gdpr",
  "hipaa",
  "fedramp",
]);

const ALLOWED_CLASSIFICATIONS = new Set<EnterpriseDataClassification>([
  "public",
  "internal",
  "confidential",
  "restricted",
]);

const ALLOWED_DEPLOYMENT_MODES = new Set<EnterpriseDeploymentMode>([
  "self_hosted",
  "dedicated",
  "sovereign",
]);

const MAX_ALLOWED_DOMAINS = 50;
const MAX_AUDIT_EXPORT_RECORDS = 5000;
const MAX_LEGAL_HOLDS_PER_ORG = 100;
const MAX_ORG_ROLES = 50;
const MAX_SSO_PROVIDERS = 10;
const MAX_PROVISIONING_TOKENS = 10;

export interface OrganizationView {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner_id: string;
  deployment_mode: EnterpriseDeploymentMode;
  status: "active" | "suspended";
  member_count: number;
  workspace_count: number;
  created_at: string;
  updated_at: string;
}

export interface OrganizationRoleView {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  permissions: number;
  permission_keys: OrgPermissionKey[];
  is_system: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrganizationMemberView {
  account_id: string;
  username: string;
  display_name: string;
  email: string;
  base_role: EnterpriseMemberBaseRole;
  external_id: string | null;
  status: "active" | "suspended";
  roles: OrganizationRoleView[];
  joined_at: string;
  updated_at: string;
}

export interface EnterpriseWorkspaceView {
  community_id: string;
  slug: string;
  name: string;
  visibility: "public" | "private";
  status: "active" | "archived" | "deleted";
  member_count: number;
  linked_by: string;
  linked_at: string;
  legal_hold_active: boolean;
}

export interface EnterpriseLegalHoldView {
  id: string;
  organization_id: string;
  community_id: string | null;
  channel_id: string | null;
  name: string;
  reason: string;
  status: "active" | "released";
  created_by: string;
  created_at: string;
  released_by: string | null;
  released_at: string | null;
}

export interface EnterpriseSsoProviderView {
  id: string;
  organization_id: string;
  protocol: EnterpriseSsoProtocol;
  display_name: string;
  enabled: boolean;
  issuer_url: string;
  client_id: string | null;
  authorization_url: string | null;
  token_url: string | null;
  jwks_url: string | null;
  sso_url: string | null;
  entity_id: string | null;
  certificate_fingerprint: string | null;
  has_client_secret: boolean;
  secret_rotated_at: string | null;
  default_domains: string[];
  created_at: string;
  updated_at: string;
}

export interface EnterpriseProvisioningTokenView {
  id: string;
  organization_id: string;
  label: string;
  token_prefix: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface EnterpriseAuditExportMetaView {
  id: string;
  organization_id: string;
  format: EnterpriseAuditExportFormat;
  scope: string | null;
  from_iso: string | null;
  to_iso: string | null;
  record_count: number;
  sha256: string;
  size_bytes: number;
  requested_by: string;
  created_at: string;
}

export interface EnterpriseSecurityPostureView {
  organization_id: string;
  slug: string;
  deployment_mode: EnterpriseDeploymentMode;
  require_mfa: boolean;
  enforce_sso: boolean;
  restrict_public_workspaces: boolean;
  restrict_external_invites: boolean;
  enforce_domain_allowlist: boolean;
  allowed_email_domain_count: number;
  min_password_length: number;
  session_max_ttl_hours: number;
  active_sso_providers: number;
  active_provisioning_tokens: number;
  active_legal_holds: number;
  linked_workspaces: number;
  compliance_frameworks: EnterpriseComplianceFramework[];
  dpa_accepted: boolean;
  data_residency_region: string;
  data_classification: EnterpriseDataClassification;
  message_retention_days: number | null;
  audit_retention_days: number | null;
  score: number;
  checks: Array<{ id: string; passed: boolean; description: string }>;
}

export interface RetentionSweepResultView {
  organization_id: string;
  dry_run: boolean;
  message_retention_days: number | null;
  audit_retention_days: number | null;
  cutoff_iso: string | null;
  affected_messages: number;
  affected_audit_events: number;
  skipped_legal_hold_messages: number;
  skipped_workspaces: string[];
}

export interface ScimUserView {
  schemas: string[];
  id: string;
  externalId: string | null;
  userName: string;
  displayName: string;
  active: boolean;
  emails: Array<{ value: string; primary: boolean }>;
  meta: {
    resourceType: "User";
    created: string;
    lastModified: string;
  };
}

export interface EnterpriseHooks {
  onWorkspaceMembershipRevoked?: (
    communityId: string,
    accountId: string,
  ) => void;
}

function decodeOrgPermissions(bitset: number): OrgPermissionKey[] {
  const keys: OrgPermissionKey[] = [];
  for (const entry of ORG_PERMISSION_CATALOG) {
    if ((bitset & entry.value) === entry.value) {
      keys.push(entry.key);
    }
  }
  return keys;
}

function validateOrgSlug(input: string): string {
  const value = input.trim().toLowerCase();
  if (
    value.length < 3 ||
    value.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(value)
  ) {
    throw DriftApiError.invalidRequest(
      "organization slug must be 3-48 lowercase letters, digits, or single hyphens",
    );
  }
  if (RESERVED_ORG_SLUGS.has(value)) {
    throw DriftApiError.invalidRequest("organization slug is reserved");
  }
  return value;
}

function validateOrgName(input: string): string {
  const trimmed = input.trim();
  const len = charCount(trimmed);
  if (len < 2 || len > 100 || hasControlChars(trimmed)) {
    throw DriftApiError.invalidRequest(
      "organization name must contain 2-100 visible characters",
    );
  }
  return trimmed;
}

function validateText(
  input: string,
  field: string,
  minLen: number,
  maxLen: number,
  allowNewline = false,
): string {
  const trimmed = input.trim();
  const len = charCount(trimmed);
  if (
    len < minLen ||
    len > maxLen ||
    hasControlChars(trimmed, allowNewline)
  ) {
    throw DriftApiError.invalidRequest(
      `field '${field}' must contain ${minLen}-${maxLen} visible characters`,
    );
  }
  return trimmed;
}

function validateUsername(input: string): string {
  const trimmed = input.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_]{2,31}$/.test(trimmed)) {
    throw DriftApiError.invalidRequest("username must be a valid DRIFT username");
  }
  return trimmed;
}

function validateEmailDomain(input: string): string {
  const domain = input.trim().toLowerCase().replace(/^\.+|\.+$/g, "");
  if (
    domain.length < 3 ||
    domain.length > 253 ||
    !domain.includes(".") ||
    !/^[a-z0-9.-]+$/.test(domain) ||
    domain.includes("..")
  ) {
    throw DriftApiError.invalidRequest(
      `invalid email domain '${input}'`,
    );
  }
  const labels = domain.split(".");
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      label.startsWith("-") ||
      label.endsWith("-")
    ) {
      throw DriftApiError.invalidRequest(
        `invalid email domain '${input}'`,
      );
    }
  }
  return domain;
}

function validateDomainList(input: unknown, field: string): string[] {
  if (!Array.isArray(input)) {
    throw DriftApiError.invalidRequest(`field '${field}' must be an array`);
  }
  if (input.length > MAX_ALLOWED_DOMAINS) {
    throw DriftApiError.invalidRequest(
      `field '${field}' cannot contain more than ${MAX_ALLOWED_DOMAINS} domains`,
    );
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") {
      throw DriftApiError.invalidRequest(
        `field '${field}' entries must be strings`,
      );
    }
    const normalized = validateEmailDomain(raw);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function isDisallowedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "::"
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    ) {
      return true;
    }
  }
  if (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  return false;
}

export function validateExternalHttpsUrl(
  raw: string,
  field: string,
): string {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 512 ||
    hasControlChars(trimmed)
  ) {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be a valid HTTPS URL (max 512 characters)`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be a valid HTTPS URL`,
    );
  }
  if (parsed.protocol !== "https:") {
    throw DriftApiError.invalidRequest(
      `field '${field}' must use the https:// scheme`,
    );
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw DriftApiError.invalidRequest(
      `field '${field}' must not contain embedded credentials`,
    );
  }
  if (!parsed.hostname || isDisallowedHost(parsed.hostname)) {
    throw DriftApiError.invalidRequest(
      `field '${field}' cannot target private, loopback, or internal hosts`,
    );
  }
  return parsed.toString();
}

export function validateDeploymentMode(
  input: string,
): EnterpriseDeploymentMode {
  const normalized = input.trim().toLowerCase() as EnterpriseDeploymentMode;
  if (!ALLOWED_DEPLOYMENT_MODES.has(normalized)) {
    throw DriftApiError.invalidRequest(
      "deployment_mode must be self_hosted, dedicated, or sovereign",
    );
  }
  return normalized;
}

export function validateSsoProtocol(input: string): EnterpriseSsoProtocol {
  const normalized = input.trim().toLowerCase();
  if (normalized === "oidc" || normalized === "saml") {
    return normalized;
  }
  throw DriftApiError.invalidRequest("protocol must be oidc or saml");
}

export function validateComplianceClassification(
  input: string,
): EnterpriseDataClassification {
  const normalized = input.trim().toLowerCase() as EnterpriseDataClassification;
  if (!ALLOWED_CLASSIFICATIONS.has(normalized)) {
    throw DriftApiError.invalidRequest(
      "data_classification must be public, internal, confidential, or restricted",
    );
  }
  return normalized;
}

export function validateComplianceFrameworks(
  input: unknown,
): EnterpriseComplianceFramework[] {
  if (!Array.isArray(input)) {
    throw DriftApiError.invalidRequest("field 'frameworks' must be an array");
  }
  const seen = new Set<EnterpriseComplianceFramework>();
  const result: EnterpriseComplianceFramework[] = [];
  for (const item of input) {
    if (typeof item !== "string") {
      throw DriftApiError.invalidRequest(
        "field 'frameworks' entries must be strings",
      );
    }
    const normalized = item.trim().toLowerCase() as EnterpriseComplianceFramework;
    if (!ALLOWED_FRAMEWORKS.has(normalized)) {
      throw DriftApiError.invalidRequest(
        `unsupported compliance framework '${item}'`,
      );
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

export function validateAuditExportFormat(
  input: string,
): EnterpriseAuditExportFormat {
  const normalized = input.trim().toLowerCase();
  if (normalized === "json" || normalized === "ndjson") {
    return normalized;
  }
  throw DriftApiError.invalidRequest("format must be json or ndjson");
}

function validateOrgPermissionBitset(permissions: number): number {
  if (
    !Number.isInteger(permissions) ||
    permissions < 0 ||
    (permissions & ~ORG_KNOWN_PERMISSIONS) !== 0
  ) {
    throw DriftApiError.invalidRequest(
      "enterprise role permissions contain unknown bits",
    );
  }
  return permissions;
}

function validateOptionalRetentionDays(
  value: unknown,
  field: string,
): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be an integer or null`,
    );
  }
  if (value < 1 || value > 3650) {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be between 1 and 3650 days`,
    );
  }
  return value;
}

function validateIsoTimestamp(
  value: string,
  field: string,
): string {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be a valid ISO-8601 timestamp`,
    );
  }
  return new Date(parsed).toISOString();
}

function emailDomainOf(email: string): string {
  const atIdx = email.lastIndexOf("@");
  return atIdx >= 0 ? email.slice(atIdx + 1).toLowerCase() : "";
}

function sanitizeExportMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const redactedKeys = new Set([
    "password",
    "password_hash",
    "client_secret",
    "secret_fingerprint",
    "token",
    "token_hash",
    "access_token",
    "authorization",
  ]);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (redactedKeys.has(k.toLowerCase())) {
      out[k] = "[redacted]";
    } else {
      out[k] = v;
    }
  }
  return out;
}

function hashProvisioningToken(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

export class EnterpriseService {
  private readonly store: InMemoryStore;
  private readonly hooks: EnterpriseHooks;

  constructor(store: InMemoryStore, hooks: EnterpriseHooks = {}) {
    this.store = store;
    this.hooks = hooks;
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("organization resource was not found");
  }

  private forbidden(message = "enterprise operation is not permitted"): DriftApiError {
    return DriftApiError.forbidden(message);
  }

  private conflict(code = "enterprise_conflict", message = "enterprise state conflicts with the request"): DriftApiError {
    return DriftApiError.conflict(code, message);
  }

  public getPermissionCatalog(): readonly OrgPermissionCatalogEntry[] {
    return ORG_PERMISSION_CATALOG;
  }

  private activeOrgBySlug(slugInput: string): OrganizationRecord {
    const slug = validateOrgSlug(slugInput);
    const id = this.store.organizationIdBySlug.get(slug);
    if (!id) throw this.notFound();
    const org = this.store.organizations.get(id);
    if (!org || org.status !== "active") throw this.notFound();
    return org;
  }

  private requireMember(
    org: OrganizationRecord,
    accountId: string,
  ): OrganizationMemberRecord {
    const member = this.store.organizationMembers.get(
      this.store.orgMemberKey(org.id, accountId),
    );
    if (!member) throw this.notFound();
    if (member.status !== "active") {
      throw this.forbidden("organization membership is suspended");
    }
    return member;
  }

  private computePermissions(
    org: OrganizationRecord,
    accountId: string,
  ): {
    member: OrganizationMemberRecord;
    isOwner: boolean;
    isAdmin: boolean;
    permissions: number;
    roles: OrganizationRoleRecord[];
  } {
    const member = this.requireMember(org, accountId);
    const isOwner = org.owner_id === accountId || member.base_role === "owner";
    let bitset = member.base_role === "admin" ? ORG_ADMIN_DEFAULT_PERMISSIONS : 0;
    const assignedRoles: OrganizationRoleRecord[] = [];
    for (const role of this.store.organizationRoles.values()) {
      if (role.organization_id !== org.id) continue;
      if (
        this.store.organizationMemberRoles.has(
          this.store.orgMemberRoleKey(org.id, accountId, role.id),
        )
      ) {
        assignedRoles.push(role);
        bitset |= role.permissions;
      }
    }
    assignedRoles.sort((a, b) => a.name.localeCompare(b.name));
    const isAdmin = isOwner || (bitset & ORG_ADMINISTRATOR) !== 0;
    return {
      member,
      isOwner,
      isAdmin,
      permissions: isAdmin ? ORG_KNOWN_PERMISSIONS : bitset,
      roles: assignedRoles,
    };
  }

  private requireOrgPermission(
    org: OrganizationRecord,
    accountId: string,
    permission: number,
  ): {
    member: OrganizationMemberRecord;
    isOwner: boolean;
    isAdmin: boolean;
    permissions: number;
    roles: OrganizationRoleRecord[];
  } {
    const state = this.computePermissions(org, accountId);
    if (!state.isAdmin && (state.permissions & permission) === 0) {
      throw this.forbidden();
    }
    return state;
  }

  private defaultSecurityPolicy(orgId: string, actorId: string, now: string): EnterpriseSecurityPolicyRecord {
    return {
      organization_id: orgId,
      require_mfa: false,
      enforce_sso: false,
      restrict_public_workspaces: false,
      restrict_external_invites: false,
      enforce_domain_allowlist: false,
      allowed_email_domains: [],
      min_password_length: 15,
      session_max_ttl_hours: 168,
      updated_by: actorId,
      updated_at: now,
    };
  }

  private defaultComplianceConfig(
    orgId: string,
    actorId: string,
    now: string,
  ): EnterpriseComplianceConfigRecord {
    return {
      organization_id: orgId,
      data_residency_region: "global",
      data_classification: "internal",
      frameworks: [],
      dpa_accepted: false,
      dpa_accepted_at: null,
      dpa_accepted_by: null,
      security_contact_email: null,
      updated_by: actorId,
      updated_at: now,
    };
  }

  private defaultRetentionPolicy(
    orgId: string,
    actorId: string,
    now: string,
  ): EnterpriseRetentionPolicyRecord {
    return {
      organization_id: orgId,
      message_retention_days: null,
      audit_retention_days: null,
      media_retention_days: null,
      updated_by: actorId,
      updated_at: now,
    };
  }

  private toOrgView(org: OrganizationRecord): OrganizationView {
    let memberCount = 0;
    for (const m of this.store.organizationMembers.values()) {
      if (m.organization_id === org.id && m.status === "active") memberCount += 1;
    }
    let workspaceCount = 0;
    for (const link of this.store.workspaceOrgLinks.values()) {
      if (link.organization_id === org.id) workspaceCount += 1;
    }
    return {
      id: org.id,
      slug: org.slug,
      name: org.name,
      description: org.description,
      owner_id: org.owner_id,
      deployment_mode: org.deployment_mode,
      status: org.status,
      member_count: memberCount,
      workspace_count: workspaceCount,
      created_at: org.created_at,
      updated_at: org.updated_at,
    };
  }

  private toRoleView(role: OrganizationRoleRecord): OrganizationRoleView {
    return {
      id: role.id,
      organization_id: role.organization_id,
      name: role.name,
      description: role.description,
      permissions: role.permissions,
      permission_keys: decodeOrgPermissions(role.permissions),
      is_system: role.is_system,
      created_at: role.created_at,
      updated_at: role.updated_at,
    };
  }

  private toMemberView(
    org: OrganizationRecord,
    member: OrganizationMemberRecord,
  ): OrganizationMemberView | null {
    const account = this.store.accounts.get(member.account_id);
    const profile = this.store.profiles.get(member.account_id);
    if (!account || !profile) return null;
    const roles: OrganizationRoleRecord[] = [];
    for (const role of this.store.organizationRoles.values()) {
      if (role.organization_id !== org.id) continue;
      if (
        this.store.organizationMemberRoles.has(
          this.store.orgMemberRoleKey(org.id, member.account_id, role.id),
        )
      ) {
        roles.push(role);
      }
    }
    roles.sort((a, b) => a.name.localeCompare(b.name));
    return {
      account_id: account.id,
      username: profile.username,
      display_name: account.display_name,
      email: account.email,
      base_role: member.base_role,
      external_id: member.external_id,
      status: member.status,
      roles: roles.map((r) => this.toRoleView(r)),
      joined_at: member.joined_at,
      updated_at: member.updated_at,
    };
  }

  private toSsoProviderView(
    provider: EnterpriseSsoProviderRecord,
  ): EnterpriseSsoProviderView {
    return {
      id: provider.id,
      organization_id: provider.organization_id,
      protocol: provider.protocol,
      display_name: provider.display_name,
      enabled: provider.enabled,
      issuer_url: provider.issuer_url,
      client_id: provider.client_id,
      authorization_url: provider.authorization_url,
      token_url: provider.token_url,
      jwks_url: provider.jwks_url,
      sso_url: provider.sso_url,
      entity_id: provider.entity_id,
      certificate_fingerprint: provider.certificate_fingerprint,
      has_client_secret: provider.secret_fingerprint !== null,
      secret_rotated_at: provider.secret_rotated_at,
      default_domains: [...provider.default_domains],
      created_at: provider.created_at,
      updated_at: provider.updated_at,
    };
  }

  private toTokenView(
    token: EnterpriseProvisioningTokenRecord,
  ): EnterpriseProvisioningTokenView {
    return {
      id: token.id,
      organization_id: token.organization_id,
      label: token.label,
      token_prefix: token.token_prefix,
      created_by: token.created_by,
      created_at: token.created_at,
      last_used_at: token.last_used_at,
      expires_at: token.expires_at,
      revoked_at: token.revoked_at,
    };
  }

  private toExportMetaView(
    record: EnterpriseAuditExportRecord,
  ): EnterpriseAuditExportMetaView {
    return {
      id: record.id,
      organization_id: record.organization_id,
      format: record.format,
      scope: record.scope,
      from_iso: record.from_iso,
      to_iso: record.to_iso,
      record_count: record.record_count,
      sha256: record.sha256,
      size_bytes: record.size_bytes,
      requested_by: record.requested_by,
      created_at: record.created_at,
    };
  }

  private assertEmailAllowedByPolicy(orgId: string, email: string): void {
    const policy = this.store.enterpriseSecurityPolicies.get(orgId);
    if (!policy || !policy.enforce_domain_allowlist) return;
    if (policy.allowed_email_domains.length === 0) {
      throw this.forbidden("organization email domain allowlist has no allowed domains");
    }
    const domain = emailDomainOf(email);
    if (!policy.allowed_email_domains.includes(domain)) {
      throw this.forbidden(
        `email domain '${domain}' is not allowed by organization policy`,
      );
    }
  }

  // ---- Organizations ----

  public createOrganization(
    ownerId: string,
    input: {
      name: string;
      slug: string;
      description: string;
      deployment_mode?: EnterpriseDeploymentMode;
    },
  ): OrganizationView {
    const owner = this.store.accounts.get(ownerId);
    if (!owner || owner.status !== "active") throw this.notFound();
    const name = validateOrgName(input.name);
    const slug = validateOrgSlug(input.slug);
    const description = validateText(input.description, "description", 0, 2000, true);
    const deploymentMode = input.deployment_mode ?? "self_hosted";

    if (this.store.organizationIdBySlug.has(slug)) {
      throw this.conflict("organization_exists", "an organization with this slug already exists");
    }

    const now = new Date().toISOString();
    const orgId = crypto.randomUUID();
    const org: OrganizationRecord = {
      id: orgId,
      slug,
      name,
      description,
      owner_id: ownerId,
      deployment_mode: deploymentMode,
      status: "active",
      created_at: now,
      updated_at: now,
    };
    this.store.organizations.set(orgId, org);
    this.store.organizationIdBySlug.set(slug, orgId);
    this.store.organizationMembers.set(this.store.orgMemberKey(orgId, ownerId), {
      organization_id: orgId,
      account_id: ownerId,
      base_role: "owner",
      external_id: null,
      status: "active",
      joined_at: now,
      updated_at: now,
    });

    // Seed system enterprise roles
    const seedRoles: Array<{
      name: string;
      description: string;
      permissions: number;
    }> = [
      {
        name: "Security Admin",
        description: "Manages security policies, SSO, provisioning, and enterprise roles",
        permissions:
          ORG_MANAGE_POLICIES |
          ORG_MANAGE_SSO |
          ORG_MANAGE_PROVISIONING |
          ORG_MANAGE_ROLES |
          ORG_EXPORT_AUDIT,
      },
      {
        name: "Compliance Officer",
        description: "Manages retention rules, legal holds, compliance config, and audit exports",
        permissions:
          ORG_MANAGE_RETENTION |
          ORG_MANAGE_COMPLIANCE |
          ORG_EXPORT_AUDIT,
      },
    ];
    for (const seed of seedRoles) {
      const roleId = crypto.randomUUID();
      this.store.organizationRoles.set(roleId, {
        id: roleId,
        organization_id: orgId,
        name: seed.name,
        description: seed.description,
        permissions: seed.permissions,
        is_system: true,
        created_at: now,
        updated_at: now,
      });
    }

    this.store.enterpriseSecurityPolicies.set(
      orgId,
      this.defaultSecurityPolicy(orgId, ownerId, now),
    );
    this.store.enterpriseComplianceConfigs.set(
      orgId,
      this.defaultComplianceConfig(orgId, ownerId, now),
    );
    this.store.enterpriseRetentionPolicies.set(
      orgId,
      this.defaultRetentionPolicy(orgId, ownerId, now),
    );

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.organization.created",
      actor_id: ownerId,
      target_id: orgId,
      community_id: null,
      channel_id: null,
      metadata: { slug, deployment_mode: deploymentMode },
    });

    return this.toOrgView(org);
  }

  public listMyOrganizations(accountId: string): OrganizationView[] {
    const out: OrganizationView[] = [];
    for (const member of this.store.organizationMembers.values()) {
      if (member.account_id !== accountId || member.status !== "active") continue;
      const org = this.store.organizations.get(member.organization_id);
      if (org && org.status === "active") {
        out.push(this.toOrgView(org));
      }
    }
    out.sort((a, b) => a.name.localeCompare(b.name));
    return out;
  }

  public getOrganization(actorId: string, slug: string): OrganizationView {
    const org = this.activeOrgBySlug(slug);
    this.requireMember(org, actorId);
    return this.toOrgView(org);
  }

  public updateOrganization(
    actorId: string,
    slug: string,
    input: {
      name: string;
      description: string;
      deployment_mode?: EnterpriseDeploymentMode;
    },
  ): OrganizationView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_ORGANIZATION);
    org.name = validateOrgName(input.name);
    org.description = validateText(input.description, "description", 0, 2000, true);
    if (input.deployment_mode !== undefined) {
      org.deployment_mode = input.deployment_mode;
    }
    org.updated_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.organization.updated",
      actor_id: actorId,
      target_id: org.id,
      community_id: null,
      channel_id: null,
      metadata: { deployment_mode: org.deployment_mode },
    });
    return this.toOrgView(org);
  }

  // ---- Members ----

  public listMembers(actorId: string, slug: string): OrganizationMemberView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireMember(org, actorId);
    const list: OrganizationMemberView[] = [];
    for (const m of this.store.organizationMembers.values()) {
      if (m.organization_id !== org.id) continue;
      const view = this.toMemberView(org, m);
      if (view) list.push(view);
    }
    list.sort((a, b) => a.username.localeCompare(b.username));
    return list;
  }

  public addMember(
    actorId: string,
    slug: string,
    usernameInput: string,
    baseRole: "admin" | "member" = "member",
  ): OrganizationMemberView {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_MEMBERS);
    if (baseRole === "admin" && !actor.isOwner && !actor.isAdmin) {
      throw this.forbidden("only organization owner or administrator can grant admin role");
    }

    const norm = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(norm);
    const targetAccount = targetId ? this.store.accounts.get(targetId) : undefined;
    if (!targetId || !targetAccount || targetAccount.status !== "active") {
      throw this.notFound();
    }
    this.assertEmailAllowedByPolicy(org.id, targetAccount.email);

    const key = this.store.orgMemberKey(org.id, targetId);
    if (this.store.organizationMembers.has(key)) {
      throw this.conflict("member_exists", "account is already in this organization");
    }

    const now = new Date().toISOString();
    const record: OrganizationMemberRecord = {
      organization_id: org.id,
      account_id: targetId,
      base_role: baseRole,
      external_id: null,
      status: "active",
      joined_at: now,
      updated_at: now,
    };
    this.store.organizationMembers.set(key, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.member.added",
      actor_id: actorId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { base_role: baseRole },
    });
    const view = this.toMemberView(org, record);
    if (!view) throw this.notFound();
    return view;
  }

  public updateMember(
    actorId: string,
    slug: string,
    usernameInput: string,
    input: {
      base_role?: "admin" | "member";
      status?: "active" | "suspended";
    },
  ): OrganizationMemberView {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_MEMBERS);
    const norm = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(norm);
    if (!targetId) throw this.notFound();
    const member = this.store.organizationMembers.get(
      this.store.orgMemberKey(org.id, targetId),
    );
    if (!member) throw this.notFound();
    if (member.base_role === "owner" || targetId === org.owner_id) {
      throw this.forbidden("cannot modify organization owner membership");
    }
    if (!actor.isOwner && member.base_role === "admin") {
      throw this.forbidden("only organization owner can modify admin members");
    }
    if (input.base_role === "admin" && !actor.isOwner) {
      throw this.forbidden("only organization owner can promote to admin");
    }

    if (input.base_role !== undefined) {
      member.base_role = input.base_role;
    }
    if (input.status !== undefined) {
      member.status = input.status;
    }
    member.updated_at = new Date().toISOString();

    if (input.status === "suspended") {
      this.revokeMemberFromOrgWorkspaces(org.id, targetId);
    }

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.member.updated",
      actor_id: actorId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { base_role: member.base_role, status: member.status },
    });
    const view = this.toMemberView(org, member);
    if (!view) throw this.notFound();
    return view;
  }

  public removeMember(
    actorId: string,
    slug: string,
    usernameInput: string,
  ): void {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_MEMBERS);
    const norm = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(norm);
    if (!targetId) throw this.notFound();
    const key = this.store.orgMemberKey(org.id, targetId);
    const member = this.store.organizationMembers.get(key);
    if (!member) throw this.notFound();
    if (member.base_role === "owner" || targetId === org.owner_id) {
      throw this.forbidden("cannot remove organization owner");
    }
    if (!actor.isOwner && member.base_role === "admin") {
      throw this.forbidden("only organization owner can remove admin members");
    }

    this.store.organizationMembers.delete(key);
    for (const [mrKey, mr] of this.store.organizationMemberRoles.entries()) {
      if (mr.organization_id === org.id && mr.account_id === targetId) {
        this.store.organizationMemberRoles.delete(mrKey);
      }
    }
    this.revokeMemberFromOrgWorkspaces(org.id, targetId);

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.member.removed",
      actor_id: actorId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: {},
    });
  }

  private revokeMemberFromOrgWorkspaces(orgId: string, accountId: string): void {
    for (const link of this.store.workspaceOrgLinks.values()) {
      if (link.organization_id !== orgId) continue;
      const community = this.store.communities.get(link.community_id);
      if (!community || community.owner_id === accountId) continue;
      const memKey = this.store.memberKey(link.community_id, accountId);
      if (this.store.communityMembers.delete(memKey)) {
        for (const [k, mr] of this.store.memberRoles.entries()) {
          if (mr.community_id === link.community_id && mr.account_id === accountId) {
            this.store.memberRoles.delete(k);
          }
        }
        for (const [k, mo] of this.store.channelMemberOverrides.entries()) {
          if (mo.community_id === link.community_id && mo.account_id === accountId) {
            this.store.channelMemberOverrides.delete(k);
          }
        }
        this.hooks.onWorkspaceMembershipRevoked?.(link.community_id, accountId);
      }
    }
  }

  // ---- Enterprise Custom Roles ----

  public listRoles(actorId: string, slug: string): OrganizationRoleView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireMember(org, actorId);
    const list: OrganizationRoleView[] = [];
    for (const role of this.store.organizationRoles.values()) {
      if (role.organization_id === org.id) {
        list.push(this.toRoleView(role));
      }
    }
    list.sort((a, b) => a.name.localeCompare(b.name));
    return list;
  }

  public createRole(
    actorId: string,
    slug: string,
    input: { name: string; description: string; permissions: number },
  ): OrganizationRoleView {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_ROLES);
    const name = validateText(input.name, "name", 2, 64);
    const description = validateText(input.description, "description", 0, 256);
    const permissions = validateOrgPermissionBitset(input.permissions);

    if (!actor.isOwner && (permissions & ORG_ADMINISTRATOR) !== 0) {
      throw this.forbidden("only organization owner can grant ORG_ADMINISTRATOR");
    }
    if (!actor.isOwner && (permissions & ~actor.permissions) !== 0) {
      throw this.forbidden("cannot grant enterprise permissions you do not hold");
    }

    let count = 0;
    for (const r of this.store.organizationRoles.values()) {
      if (r.organization_id !== org.id) continue;
      count += 1;
      if (r.name.toLowerCase() === name.toLowerCase()) {
        throw this.conflict("role_exists", "an enterprise role with this name already exists");
      }
    }
    if (count >= MAX_ORG_ROLES) {
      throw DriftApiError.invalidRequest(`maximum of ${MAX_ORG_ROLES} roles per organization reached`);
    }

    const now = new Date().toISOString();
    const role: OrganizationRoleRecord = {
      id: crypto.randomUUID(),
      organization_id: org.id,
      name,
      description,
      permissions,
      is_system: false,
      created_at: now,
      updated_at: now,
    };
    this.store.organizationRoles.set(role.id, role);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.role.created",
      actor_id: actorId,
      target_id: role.id,
      community_id: null,
      channel_id: null,
      metadata: { name, permissions },
    });
    return this.toRoleView(role);
  }

  public deleteRole(actorId: string, slug: string, roleId: string): void {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_ROLES);
    const role = this.store.organizationRoles.get(roleId);
    if (!role || role.organization_id !== org.id) throw this.notFound();
    if (role.is_system) {
      throw this.conflict("system_role", "system enterprise roles cannot be deleted");
    }
    if (!actor.isOwner && (role.permissions & ~actor.permissions) !== 0) {
      throw this.forbidden();
    }
    this.store.organizationRoles.delete(roleId);
    for (const [k, mr] of this.store.organizationMemberRoles.entries()) {
      if (mr.organization_id === org.id && mr.role_id === roleId) {
        this.store.organizationMemberRoles.delete(k);
      }
    }
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.role.deleted",
      actor_id: actorId,
      target_id: roleId,
      community_id: null,
      channel_id: null,
      metadata: { name: role.name },
    });
  }

  public assignRole(
    actorId: string,
    slug: string,
    usernameInput: string,
    roleId: string,
  ): void {
    const org = this.activeOrgBySlug(slug);
    const actor = this.requireOrgPermission(org, actorId, ORG_MANAGE_ROLES);
    const norm = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(norm);
    if (!targetId) throw this.notFound();
    const member = this.store.organizationMembers.get(
      this.store.orgMemberKey(org.id, targetId),
    );
    if (!member) throw this.notFound();
    const role = this.store.organizationRoles.get(roleId);
    if (!role || role.organization_id !== org.id) throw this.notFound();
    if (
      !actor.isOwner &&
      ((role.permissions & ORG_ADMINISTRATOR) !== 0 ||
        (role.permissions & ~actor.permissions) !== 0)
    ) {
      throw this.forbidden("cannot assign enterprise role exceeding your permissions");
    }

    const key = this.store.orgMemberRoleKey(org.id, targetId, roleId);
    this.store.organizationMemberRoles.set(key, {
      organization_id: org.id,
      account_id: targetId,
      role_id: roleId,
      assigned_at: new Date().toISOString(),
    });
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.role.assigned",
      actor_id: actorId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { role_id: roleId, role_name: role.name },
    });
  }

  public unassignRole(
    actorId: string,
    slug: string,
    usernameInput: string,
    roleId: string,
  ): void {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_ROLES);
    const norm = validateUsername(usernameInput);
    const targetId = this.store.accountIdByUsername.get(norm);
    if (!targetId) throw this.notFound();
    const role = this.store.organizationRoles.get(roleId);
    if (!role || role.organization_id !== org.id) throw this.notFound();
    const key = this.store.orgMemberRoleKey(org.id, targetId, roleId);
    if (!this.store.organizationMemberRoles.delete(key)) {
      throw this.notFound();
    }
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.role.unassigned",
      actor_id: actorId,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { role_id: roleId, role_name: role.name },
    });
  }

  // ---- Enterprise Workspaces ----

  public listWorkspaces(
    actorId: string,
    slug: string,
  ): EnterpriseWorkspaceView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireMember(org, actorId);
    const list: EnterpriseWorkspaceView[] = [];
    for (const link of this.store.workspaceOrgLinks.values()) {
      if (link.organization_id !== org.id) continue;
      const community = this.store.communities.get(link.community_id);
      if (!community) continue;
      let memberCount = 0;
      for (const m of this.store.communityMembers.values()) {
        if (m.community_id === community.id) memberCount += 1;
      }
      list.push({
        community_id: community.id,
        slug: community.slug,
        name: community.name,
        visibility: community.visibility,
        status: community.status,
        member_count: memberCount,
        linked_by: link.linked_by,
        linked_at: link.linked_at,
        legal_hold_active: this.store.hasAnyActiveLegalHoldInCommunity(
          community.id,
        ),
      });
    }
    list.sort((a, b) => a.slug.localeCompare(b.slug));
    return list;
  }

  public linkWorkspace(
    actorId: string,
    orgSlug: string,
    communitySlugInput: string,
  ): EnterpriseWorkspaceView {
    const org = this.activeOrgBySlug(orgSlug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_WORKSPACES);

    const communitySlug = communitySlugInput.trim().toLowerCase();
    const communityId = this.store.communityIdBySlug.get(communitySlug);
    const community = communityId ? this.store.communities.get(communityId) : undefined;
    if (!community || community.status === "deleted") {
      throw DriftApiError.notFound("community resource was not found");
    }
    if (community.owner_id !== actorId) {
      throw this.forbidden("only the workspace owner can link it to an organization");
    }
    const existing = this.store.workspaceOrgLinks.get(community.id);
    if (existing) {
      throw this.conflict("workspace_already_linked", "workspace is already linked to an organization");
    }

    const policy = this.store.enterpriseSecurityPolicies.get(org.id);
    if (policy?.restrict_public_workspaces && community.visibility === "public") {
      throw this.forbidden(
        "organization policy prohibits linking public workspaces; make workspace private first",
      );
    }

    const now = new Date().toISOString();
    this.store.workspaceOrgLinks.set(community.id, {
      community_id: community.id,
      organization_id: org.id,
      linked_by: actorId,
      linked_at: now,
    });
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.workspace.linked",
      actor_id: actorId,
      target_id: community.id,
      community_id: community.id,
      channel_id: null,
      metadata: { organization_id: org.id, slug: community.slug },
    });

    let memberCount = 0;
    for (const m of this.store.communityMembers.values()) {
      if (m.community_id === community.id) memberCount += 1;
    }
    return {
      community_id: community.id,
      slug: community.slug,
      name: community.name,
      visibility: community.visibility,
      status: community.status,
      member_count: memberCount,
      linked_by: actorId,
      linked_at: now,
      legal_hold_active: this.store.hasAnyActiveLegalHoldInCommunity(
        community.id,
      ),
    };
  }

  public unlinkWorkspace(
    actorId: string,
    orgSlug: string,
    communitySlugInput: string,
  ): void {
    const org = this.activeOrgBySlug(orgSlug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_WORKSPACES);

    const communitySlug = communitySlugInput.trim().toLowerCase();
    const communityId = this.store.communityIdBySlug.get(communitySlug);
    if (!communityId) throw this.notFound();
    const link = this.store.workspaceOrgLinks.get(communityId);
    if (!link || link.organization_id !== org.id) throw this.notFound();

    if (this.store.hasAnyActiveLegalHoldInCommunity(communityId)) {
      throw this.conflict(
        "legal_hold_active",
        "cannot unlink workspace while an active legal hold covers it",
      );
    }

    this.store.workspaceOrgLinks.delete(communityId);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.workspace.unlinked",
      actor_id: actorId,
      target_id: communityId,
      community_id: communityId,
      channel_id: null,
      metadata: { organization_id: org.id, slug: communitySlug },
    });
  }

  // ---- Security Policy ----

  public getSecurityPolicy(
    actorId: string,
    slug: string,
  ): EnterpriseSecurityPolicyRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(
      org,
      actorId,
      ORG_MANAGE_POLICIES | ORG_MANAGE_COMPLIANCE | ORG_EXPORT_AUDIT,
    );
    const existing = this.store.enterpriseSecurityPolicies.get(org.id);
    if (existing) {
      return {
        ...existing,
        allowed_email_domains: [...existing.allowed_email_domains],
      };
    }
    return this.defaultSecurityPolicy(org.id, org.owner_id, org.created_at);
  }

  public updateSecurityPolicy(
    actorId: string,
    slug: string,
    input: {
      require_mfa: boolean;
      enforce_sso: boolean;
      restrict_public_workspaces: boolean;
      restrict_external_invites: boolean;
      enforce_domain_allowlist: boolean;
      allowed_email_domains: unknown;
      min_password_length: number;
      session_max_ttl_hours: number;
    },
  ): EnterpriseSecurityPolicyRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_POLICIES);

    const allowedDomains = validateDomainList(
      input.allowed_email_domains,
      "allowed_email_domains",
    );
    if (input.enforce_domain_allowlist && allowedDomains.length === 0) {
      throw DriftApiError.invalidRequest(
        "allowed_email_domains must contain at least one domain when enforce_domain_allowlist is true",
      );
    }
    if (input.enforce_sso) {
      let hasEnabledProvider = false;
      for (const p of this.store.enterpriseSsoProviders.values()) {
        if (p.organization_id === org.id && p.enabled) {
          hasEnabledProvider = true;
          break;
        }
      }
      if (!hasEnabledProvider) {
        throw this.conflict(
          "sso_provider_required",
          "cannot enable enforce_sso without at least one enabled SSO provider",
        );
      }
    }
    if (
      input.min_password_length < 15 ||
      input.min_password_length > 128
    ) {
      throw DriftApiError.invalidRequest(
        "min_password_length must be between 15 and 128",
      );
    }
    if (
      input.session_max_ttl_hours < 1 ||
      input.session_max_ttl_hours > 720
    ) {
      throw DriftApiError.invalidRequest(
        "session_max_ttl_hours must be between 1 and 720",
      );
    }

    const record: EnterpriseSecurityPolicyRecord = {
      organization_id: org.id,
      require_mfa: input.require_mfa,
      enforce_sso: input.enforce_sso,
      restrict_public_workspaces: input.restrict_public_workspaces,
      restrict_external_invites: input.restrict_external_invites,
      enforce_domain_allowlist: input.enforce_domain_allowlist,
      allowed_email_domains: allowedDomains,
      min_password_length: input.min_password_length,
      session_max_ttl_hours: input.session_max_ttl_hours,
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    };
    this.store.enterpriseSecurityPolicies.set(org.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.policy.updated",
      actor_id: actorId,
      target_id: org.id,
      community_id: null,
      channel_id: null,
      metadata: {
        require_mfa: record.require_mfa,
        enforce_sso: record.enforce_sso,
        restrict_public_workspaces: record.restrict_public_workspaces,
        restrict_external_invites: record.restrict_external_invites,
        enforce_domain_allowlist: record.enforce_domain_allowlist,
        allowed_domain_count: record.allowed_email_domains.length,
        min_password_length: record.min_password_length,
        session_max_ttl_hours: record.session_max_ttl_hours,
      },
    });
    return {
      ...record,
      allowed_email_domains: [...record.allowed_email_domains],
    };
  }

  // ---- Compliance Configuration ----

  public getComplianceConfig(
    actorId: string,
    slug: string,
  ): EnterpriseComplianceConfigRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(
      org,
      actorId,
      ORG_MANAGE_COMPLIANCE | ORG_EXPORT_AUDIT,
    );
    const existing = this.store.enterpriseComplianceConfigs.get(org.id);
    if (existing) {
      return { ...existing, frameworks: [...existing.frameworks] };
    }
    return this.defaultComplianceConfig(org.id, org.owner_id, org.created_at);
  }

  public updateComplianceConfig(
    actorId: string,
    slug: string,
    input: {
      data_residency_region: string;
      data_classification: EnterpriseDataClassification;
      frameworks: unknown;
      dpa_accepted: boolean;
      security_contact_email: string | null;
    },
  ): EnterpriseComplianceConfigRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_COMPLIANCE);

    const region = validateText(
      input.data_residency_region,
      "data_residency_region",
      2,
      32,
    ).toLowerCase();
    if (!/^[a-z0-9-]+$/.test(region)) {
      throw DriftApiError.invalidRequest(
        "data_residency_region must contain only lowercase letters, digits, or hyphens",
      );
    }
    const frameworks = validateComplianceFrameworks(input.frameworks);
    let contactEmail: string | null = null;
    if (input.security_contact_email !== null) {
      const trimmed = input.security_contact_email.trim().toLowerCase();
      if (
        trimmed.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
      ) {
        throw DriftApiError.invalidRequest(
          "security_contact_email must be a valid email address",
        );
      }
      contactEmail = trimmed;
    }

    const previous = this.store.enterpriseComplianceConfigs.get(org.id);
    const now = new Date().toISOString();
    const record: EnterpriseComplianceConfigRecord = {
      organization_id: org.id,
      data_residency_region: region,
      data_classification: input.data_classification,
      frameworks,
      dpa_accepted: input.dpa_accepted,
      dpa_accepted_at: input.dpa_accepted
        ? previous?.dpa_accepted && previous.dpa_accepted_at
          ? previous.dpa_accepted_at
          : now
        : null,
      dpa_accepted_by: input.dpa_accepted
        ? previous?.dpa_accepted && previous.dpa_accepted_by
          ? previous.dpa_accepted_by
          : actorId
        : null,
      security_contact_email: contactEmail,
      updated_by: actorId,
      updated_at: now,
    };
    this.store.enterpriseComplianceConfigs.set(org.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.compliance.updated",
      actor_id: actorId,
      target_id: org.id,
      community_id: null,
      channel_id: null,
      metadata: {
        data_residency_region: region,
        data_classification: input.data_classification,
        frameworks,
        dpa_accepted: input.dpa_accepted,
      },
    });
    return { ...record, frameworks: [...record.frameworks] };
  }

  // ---- Retention & Legal Holds ----

  public getRetentionPolicy(
    actorId: string,
    slug: string,
  ): EnterpriseRetentionPolicyRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(
      org,
      actorId,
      ORG_MANAGE_RETENTION | ORG_MANAGE_COMPLIANCE,
    );
    return (
      this.store.enterpriseRetentionPolicies.get(org.id) ??
      this.defaultRetentionPolicy(org.id, org.owner_id, org.created_at)
    );
  }

  public updateRetentionPolicy(
    actorId: string,
    slug: string,
    input: {
      message_retention_days?: unknown;
      audit_retention_days?: unknown;
      media_retention_days?: unknown;
    },
  ): EnterpriseRetentionPolicyRecord {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_RETENTION);

    const record: EnterpriseRetentionPolicyRecord = {
      organization_id: org.id,
      message_retention_days: validateOptionalRetentionDays(
        input.message_retention_days,
        "message_retention_days",
      ),
      audit_retention_days: validateOptionalRetentionDays(
        input.audit_retention_days,
        "audit_retention_days",
      ),
      media_retention_days: validateOptionalRetentionDays(
        input.media_retention_days,
        "media_retention_days",
      ),
      updated_by: actorId,
      updated_at: new Date().toISOString(),
    };
    this.store.enterpriseRetentionPolicies.set(org.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.retention.updated",
      actor_id: actorId,
      target_id: org.id,
      community_id: null,
      channel_id: null,
      metadata: {
        message_retention_days: record.message_retention_days,
        audit_retention_days: record.audit_retention_days,
        media_retention_days: record.media_retention_days,
      },
    });
    return record;
  }

  public sweepRetention(
    actorId: string,
    slug: string,
    dryRun: boolean,
  ): RetentionSweepResultView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_RETENTION);

    const policy =
      this.store.enterpriseRetentionPolicies.get(org.id) ??
      this.defaultRetentionPolicy(org.id, org.owner_id, org.created_at);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const linkedCommunityIds = new Set<string>();
    for (const link of this.store.workspaceOrgLinks.values()) {
      if (link.organization_id === org.id) linkedCommunityIds.add(link.community_id);
    }

    let affectedMessages = 0;
    let skippedLegalHoldMessages = 0;
    const skippedWorkspaces = new Set<string>();
    let cutoffIso: string | null = null;

    if (policy.message_retention_days !== null) {
      const cutoffMs = nowMs - policy.message_retention_days * 24 * 60 * 60 * 1000;
      cutoffIso = new Date(cutoffMs).toISOString();
      for (const msg of this.store.messages.values()) {
        if (!linkedCommunityIds.has(msg.community_id)) continue;
        if (msg.deleted_at !== null) continue;
        if (Date.parse(msg.created_at) >= cutoffMs) continue;

        if (this.store.getActiveLegalHoldForTarget(msg.community_id, msg.channel_id)) {
          skippedLegalHoldMessages += 1;
          const comm = this.store.communities.get(msg.community_id);
          if (comm) skippedWorkspaces.add(comm.slug);
          continue;
        }
        affectedMessages += 1;
        if (!dryRun) {
          msg.content = "";
          msg.attachment_ids = [];
          msg.deleted_at = nowIso;
        }
      }
    }

    let affectedAuditEvents = 0;
    if (policy.audit_retention_days !== null) {
      const hasOrgWideHold = Array.from(this.store.enterpriseLegalHolds.values()).some(
        (h) => h.organization_id === org.id && h.status === "active",
      );
      if (!hasOrgWideHold) {
        const auditCutoffMs = nowMs - policy.audit_retention_days * 24 * 60 * 60 * 1000;
        const keep: AuditEventRecord[] = [];
        for (const ev of this.store.auditEvents) {
          const belongs =
            (ev.community_id !== null && linkedCommunityIds.has(ev.community_id)) ||
            (ev.scope === "enterprise" &&
              (ev.target_id === org.id || ev.metadata.organization_id === org.id));
          if (belongs && Date.parse(ev.created_at) < auditCutoffMs) {
            affectedAuditEvents += 1;
            if (dryRun) keep.push(ev);
          } else {
            keep.push(ev);
          }
        }
        if (!dryRun && affectedAuditEvents > 0) {
          this.store.auditEvents.length = 0;
          this.store.auditEvents.push(...keep);
        }
      }
    }

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.retention.swept",
      actor_id: actorId,
      target_id: org.id,
      community_id: null,
      channel_id: null,
      metadata: {
        dry_run: dryRun,
        affected_messages: affectedMessages,
        affected_audit_events: affectedAuditEvents,
        skipped_legal_hold_messages: skippedLegalHoldMessages,
      },
    });

    return {
      organization_id: org.id,
      dry_run: dryRun,
      message_retention_days: policy.message_retention_days,
      audit_retention_days: policy.audit_retention_days,
      cutoff_iso: cutoffIso,
      affected_messages: affectedMessages,
      affected_audit_events: affectedAuditEvents,
      skipped_legal_hold_messages: skippedLegalHoldMessages,
      skipped_workspaces: Array.from(skippedWorkspaces).sort(),
    };
  }

  public listLegalHolds(
    actorId: string,
    slug: string,
  ): EnterpriseLegalHoldView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(
      org,
      actorId,
      ORG_MANAGE_RETENTION | ORG_MANAGE_COMPLIANCE,
    );
    const list: EnterpriseLegalHoldView[] = [];
    for (const h of this.store.enterpriseLegalHolds.values()) {
      if (h.organization_id === org.id) list.push({ ...h });
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public createLegalHold(
    actorId: string,
    slug: string,
    input: {
      name: string;
      reason: string;
      community_slug: string | null;
      channel_id: string | null;
    },
  ): EnterpriseLegalHoldView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_RETENTION);

    const name = validateText(input.name, "name", 2, 100);
    const reason = validateText(input.reason, "reason", 3, 500);

    let count = 0;
    for (const h of this.store.enterpriseLegalHolds.values()) {
      if (h.organization_id === org.id) count += 1;
    }
    if (count >= MAX_LEGAL_HOLDS_PER_ORG) {
      throw DriftApiError.invalidRequest(
        `maximum of ${MAX_LEGAL_HOLDS_PER_ORG} legal holds per organization reached`,
      );
    }

    let communityId: string | null = null;
    if (input.community_slug !== null) {
      const cId = this.store.communityIdBySlug.get(
        input.community_slug.trim().toLowerCase(),
      );
      const link = cId ? this.store.workspaceOrgLinks.get(cId) : undefined;
      if (!cId || !link || link.organization_id !== org.id) {
        throw this.notFound();
      }
      communityId = cId;
    }
    let channelId: string | null = null;
    if (input.channel_id !== null) {
      if (!communityId) {
        throw DriftApiError.invalidRequest(
          "community_slug is required when specifying channel_id",
        );
      }
      const ch = this.store.channels.get(input.channel_id);
      if (!ch || ch.community_id !== communityId) {
        throw this.notFound();
      }
      channelId = ch.id;
    }

    const record: EnterpriseLegalHoldRecord = {
      id: crypto.randomUUID(),
      organization_id: org.id,
      community_id: communityId,
      channel_id: channelId,
      name,
      reason,
      status: "active",
      created_by: actorId,
      created_at: new Date().toISOString(),
      released_by: null,
      released_at: null,
    };
    this.store.enterpriseLegalHolds.set(record.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.legal_hold.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: communityId,
      channel_id: channelId,
      metadata: { name, organization_id: org.id },
    });
    return { ...record };
  }

  public releaseLegalHold(
    actorId: string,
    slug: string,
    holdId: string,
  ): EnterpriseLegalHoldView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_RETENTION);
    const hold = this.store.enterpriseLegalHolds.get(holdId);
    if (!hold || hold.organization_id !== org.id) throw this.notFound();
    if (hold.status === "released") {
      throw this.conflict("already_released", "legal hold is already released");
    }
    hold.status = "released";
    hold.released_by = actorId;
    hold.released_at = new Date().toISOString();

    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.legal_hold.released",
      actor_id: actorId,
      target_id: hold.id,
      community_id: hold.community_id,
      channel_id: hold.channel_id,
      metadata: { name: hold.name, organization_id: org.id },
    });
    return { ...hold };
  }

  // ---- SSO Providers ----

  public listSsoProviders(
    actorId: string,
    slug: string,
  ): EnterpriseSsoProviderView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_SSO | ORG_MANAGE_POLICIES);
    const list: EnterpriseSsoProviderView[] = [];
    for (const p of this.store.enterpriseSsoProviders.values()) {
      if (p.organization_id === org.id) {
        list.push(this.toSsoProviderView(p));
      }
    }
    list.sort((a, b) => a.display_name.localeCompare(b.display_name));
    return list;
  }

  public createSsoProvider(
    actorId: string,
    slug: string,
    input: {
      protocol: EnterpriseSsoProtocol;
      display_name: string;
      enabled: boolean;
      issuer_url: string;
      client_id: string | null;
      client_secret: string | null;
      authorization_url: string | null;
      token_url: string | null;
      jwks_url: string | null;
      sso_url: string | null;
      entity_id: string | null;
      certificate_fingerprint: string | null;
      default_domains: unknown;
    },
  ): EnterpriseSsoProviderView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_SSO);

    let count = 0;
    for (const p of this.store.enterpriseSsoProviders.values()) {
      if (p.organization_id === org.id) count += 1;
    }
    if (count >= MAX_SSO_PROVIDERS) {
      throw DriftApiError.invalidRequest(
        `maximum of ${MAX_SSO_PROVIDERS} SSO providers per organization reached`,
      );
    }

    const displayName = validateText(input.display_name, "display_name", 2, 80);
    const issuerUrl = validateExternalHttpsUrl(input.issuer_url, "issuer_url");
    const authorizationUrl = input.authorization_url
      ? validateExternalHttpsUrl(input.authorization_url, "authorization_url")
      : null;
    const tokenUrl = input.token_url
      ? validateExternalHttpsUrl(input.token_url, "token_url")
      : null;
    const jwksUrl = input.jwks_url
      ? validateExternalHttpsUrl(input.jwks_url, "jwks_url")
      : null;
    const ssoUrl = input.sso_url
      ? validateExternalHttpsUrl(input.sso_url, "sso_url")
      : null;
    const defaultDomains = validateDomainList(
      input.default_domains,
      "default_domains",
    );

    if (input.protocol === "oidc") {
      if (!input.client_id || input.client_id.trim().length < 2) {
        throw DriftApiError.invalidRequest(
          "client_id is required for OIDC providers",
        );
      }
    } else if (input.protocol === "saml") {
      if (!ssoUrl) {
        throw DriftApiError.invalidRequest("sso_url is required for SAML providers");
      }
      if (!input.entity_id || input.entity_id.trim().length < 2) {
        throw DriftApiError.invalidRequest(
          "entity_id is required for SAML providers",
        );
      }
    }

    let certFingerprint: string | null = null;
    if (input.certificate_fingerprint !== null) {
      const normalized = input.certificate_fingerprint.trim().toLowerCase().replace(/:/g, "");
      if (!/^[0-9a-f]{64}$/.test(normalized)) {
        throw DriftApiError.invalidRequest(
          "certificate_fingerprint must be a 64-character SHA-256 hex digest",
        );
      }
      certFingerprint = normalized;
    }

    const now = new Date().toISOString();
    let secretFingerprint: string | null = null;
    let secretRotatedAt: string | null = null;
    if (input.client_secret !== null && input.client_secret.length > 0) {
      if (input.client_secret.length < 16 || input.client_secret.length > 512) {
        throw DriftApiError.invalidRequest(
          "client_secret must contain 16-512 characters",
        );
      }
      secretFingerprint = crypto
        .createHash("sha256")
        .update(input.client_secret, "utf8")
        .digest("hex");
      secretRotatedAt = now;
    }

    const record: EnterpriseSsoProviderRecord = {
      id: crypto.randomUUID(),
      organization_id: org.id,
      protocol: input.protocol,
      display_name: displayName,
      enabled: input.enabled,
      issuer_url: issuerUrl,
      client_id: input.client_id ? input.client_id.trim() : null,
      authorization_url: authorizationUrl,
      token_url: tokenUrl,
      jwks_url: jwksUrl,
      sso_url: ssoUrl,
      entity_id: input.entity_id ? input.entity_id.trim() : null,
      certificate_fingerprint: certFingerprint,
      secret_fingerprint: secretFingerprint,
      secret_rotated_at: secretRotatedAt,
      default_domains: defaultDomains,
      created_by: actorId,
      updated_by: actorId,
      created_at: now,
      updated_at: now,
    };
    this.store.enterpriseSsoProviders.set(record.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.sso_provider.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: null,
      channel_id: null,
      metadata: {
        protocol: record.protocol,
        display_name: record.display_name,
        enabled: record.enabled,
        has_client_secret: secretFingerprint !== null,
      },
    });
    return this.toSsoProviderView(record);
  }

  public deleteSsoProvider(
    actorId: string,
    slug: string,
    providerId: string,
  ): void {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_SSO);
    const provider = this.store.enterpriseSsoProviders.get(providerId);
    if (!provider || provider.organization_id !== org.id) {
      throw this.notFound();
    }
    const policy = this.store.enterpriseSecurityPolicies.get(org.id);
    if (policy?.enforce_sso && provider.enabled) {
      let otherEnabled = false;
      for (const p of this.store.enterpriseSsoProviders.values()) {
        if (p.organization_id === org.id && p.id !== providerId && p.enabled) {
          otherEnabled = true;
          break;
        }
      }
      if (!otherEnabled) {
        throw this.conflict(
          "sso_provider_in_use",
          "cannot delete the only enabled SSO provider while enforce_sso is active",
        );
      }
    }
    this.store.enterpriseSsoProviders.delete(providerId);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.sso_provider.deleted",
      actor_id: actorId,
      target_id: providerId,
      community_id: null,
      channel_id: null,
      metadata: { protocol: provider.protocol, display_name: provider.display_name },
    });
  }

  // ---- Provisioning Tokens (SCIM) ----

  public listProvisioningTokens(
    actorId: string,
    slug: string,
  ): EnterpriseProvisioningTokenView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_PROVISIONING);
    const list: EnterpriseProvisioningTokenView[] = [];
    for (const t of this.store.enterpriseProvisioningTokens.values()) {
      if (t.organization_id === org.id) list.push(this.toTokenView(t));
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public createProvisioningToken(
    actorId: string,
    slug: string,
    input: { label: string; expires_in_days?: number | null },
  ): { token: string; record: EnterpriseProvisioningTokenView } {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_PROVISIONING);

    const label = validateText(input.label, "label", 2, 80);
    let activeCount = 0;
    for (const t of this.store.enterpriseProvisioningTokens.values()) {
      if (t.organization_id === org.id && t.revoked_at === null) activeCount += 1;
    }
    if (activeCount >= MAX_PROVISIONING_TOKENS) {
      throw DriftApiError.invalidRequest(
        `maximum of ${MAX_PROVISIONING_TOKENS} active provisioning tokens per organization reached`,
      );
    }

    let expiresAt: string | null = null;
    if (input.expires_in_days !== undefined && input.expires_in_days !== null) {
      if (
        !Number.isInteger(input.expires_in_days) ||
        input.expires_in_days < 1 ||
        input.expires_in_days > 365
      ) {
        throw DriftApiError.invalidRequest(
          "expires_in_days must be between 1 and 365",
        );
      }
      expiresAt = new Date(
        Date.now() + input.expires_in_days * 24 * 60 * 60 * 1000,
      ).toISOString();
    }

    const raw = `drift_scim_${crypto.randomBytes(32).toString("base64url")}`;
    const tokenHash = hashProvisioningToken(raw);
    const record: EnterpriseProvisioningTokenRecord = {
      id: crypto.randomUUID(),
      organization_id: org.id,
      label,
      token_hash: tokenHash,
      token_prefix: raw.slice(0, 18),
      created_by: actorId,
      created_at: new Date().toISOString(),
      last_used_at: null,
      expires_at: expiresAt,
      revoked_at: null,
    };
    this.store.enterpriseProvisioningTokens.set(record.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.provisioning_token.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: null,
      channel_id: null,
      metadata: { label, expires_at: expiresAt },
    });
    return { token: raw, record: this.toTokenView(record) };
  }

  public revokeProvisioningToken(
    actorId: string,
    slug: string,
    tokenId: string,
  ): void {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_MANAGE_PROVISIONING);
    const rec = this.store.enterpriseProvisioningTokens.get(tokenId);
    if (!rec || rec.organization_id !== org.id) throw this.notFound();
    if (rec.revoked_at !== null) {
      throw this.conflict("already_revoked", "provisioning token is already revoked");
    }
    rec.revoked_at = new Date().toISOString();
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.provisioning_token.revoked",
      actor_id: actorId,
      target_id: rec.id,
      community_id: null,
      channel_id: null,
      metadata: { label: rec.label },
    });
  }

  public authenticateProvisioningToken(rawToken: string): OrganizationRecord {
    if (!rawToken.startsWith("drift_scim_") || rawToken.length < 40) {
      throw DriftApiError.unauthorized(
        "invalid_provisioning_token",
        "provisioning token is invalid or expired",
      );
    }
    const candidateHash = hashProvisioningToken(rawToken);
    const nowMs = Date.now();
    for (const rec of this.store.enterpriseProvisioningTokens.values()) {
      if (rec.revoked_at !== null) continue;
      if (!timingSafeHexEqual(rec.token_hash, candidateHash)) continue;
      if (rec.expires_at !== null && Date.parse(rec.expires_at) <= nowMs) {
        throw DriftApiError.unauthorized(
          "invalid_provisioning_token",
          "provisioning token is invalid or expired",
        );
      }
      const org = this.store.organizations.get(rec.organization_id);
      if (!org || org.status !== "active") {
        throw DriftApiError.unauthorized(
          "invalid_provisioning_token",
          "provisioning token is invalid or expired",
        );
      }
      rec.last_used_at = new Date(nowMs).toISOString();
      return org;
    }
    throw DriftApiError.unauthorized(
      "invalid_provisioning_token",
      "provisioning token is invalid or expired",
    );
  }

  private toScimUser(
    member: OrganizationMemberRecord,
  ): ScimUserView | null {
    const account = this.store.accounts.get(member.account_id);
    const profile = this.store.profiles.get(member.account_id);
    if (!account || !profile) return null;
    return {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id: account.id,
      externalId: member.external_id,
      userName: profile.username,
      displayName: account.display_name,
      active: member.status === "active",
      emails: [{ value: account.email, primary: true }],
      meta: {
        resourceType: "User",
        created: member.joined_at,
        lastModified: member.updated_at,
      },
    };
  }

  public scimListUsers(org: OrganizationRecord): {
    schemas: string[];
    totalResults: number;
    Resources: ScimUserView[];
  } {
    const resources: ScimUserView[] = [];
    for (const m of this.store.organizationMembers.values()) {
      if (m.organization_id !== org.id) continue;
      const view = this.toScimUser(m);
      if (view) resources.push(view);
    }
    resources.sort((a, b) => a.userName.localeCompare(b.userName));
    return {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
      totalResults: resources.length,
      Resources: resources,
    };
  }

  public scimProvisionUser(
    org: OrganizationRecord,
    input: {
      userName: string;
      externalId: string | null;
      active?: boolean;
    },
  ): ScimUserView {
    const norm = validateUsername(input.userName);
    const targetId = this.store.accountIdByUsername.get(norm);
    const account = targetId ? this.store.accounts.get(targetId) : undefined;
    if (!targetId || !account || account.status !== "active") {
      throw this.notFound();
    }
    this.assertEmailAllowedByPolicy(org.id, account.email);

    const now = new Date().toISOString();
    const key = this.store.orgMemberKey(org.id, targetId);
    const existing = this.store.organizationMembers.get(key);
    const active = input.active ?? true;
    if (existing) {
      if (existing.base_role === "owner" && !active) {
        throw this.forbidden("cannot suspend organization owner via SCIM");
      }
      existing.external_id = input.externalId;
      existing.status = active ? "active" : "suspended";
      existing.updated_at = now;
      if (!active) this.revokeMemberFromOrgWorkspaces(org.id, targetId);
      const view = this.toScimUser(existing);
      if (!view) throw this.notFound();
      this.store.recordAudit({
        scope: "enterprise",
        action: "enterprise.scim.user_updated",
        actor_id: null,
        target_id: targetId,
        community_id: null,
        channel_id: null,
        metadata: { organization_id: org.id, active },
      });
      return view;
    }

    const record: OrganizationMemberRecord = {
      organization_id: org.id,
      account_id: targetId,
      base_role: "member",
      external_id: input.externalId,
      status: active ? "active" : "suspended",
      joined_at: now,
      updated_at: now,
    };
    this.store.organizationMembers.set(key, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.scim.user_provisioned",
      actor_id: null,
      target_id: targetId,
      community_id: null,
      channel_id: null,
      metadata: { organization_id: org.id, active },
    });
    const view = this.toScimUser(record);
    if (!view) throw this.notFound();
    return view;
  }

  public scimUpdateUserActive(
    org: OrganizationRecord,
    accountId: string,
    active: boolean,
  ): ScimUserView {
    const member = this.store.organizationMembers.get(
      this.store.orgMemberKey(org.id, accountId),
    );
    if (!member) throw this.notFound();
    if (member.base_role === "owner" && !active) {
      throw this.forbidden("cannot suspend organization owner via SCIM");
    }
    member.status = active ? "active" : "suspended";
    member.updated_at = new Date().toISOString();
    if (!active) {
      this.revokeMemberFromOrgWorkspaces(org.id, accountId);
    }
    this.store.recordAudit({
      scope: "enterprise",
      action: active
        ? "enterprise.scim.user_activated"
        : "enterprise.scim.user_deprovisioned",
      actor_id: null,
      target_id: accountId,
      community_id: null,
      channel_id: null,
      metadata: { organization_id: org.id, active },
    });
    const view = this.toScimUser(member);
    if (!view) throw this.notFound();
    return view;
  }

  // ---- Audit Exports ----

  public createAuditExport(
    actorId: string,
    slug: string,
    input: {
      format: EnterpriseAuditExportFormat;
      scope: string | null;
      from: string | null;
      to: string | null;
    },
  ): EnterpriseAuditExportMetaView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_EXPORT_AUDIT);

    const fromIso = input.from ? validateIsoTimestamp(input.from, "from") : null;
    const toIso = input.to ? validateIsoTimestamp(input.to, "to") : null;
    const fromMs = fromIso ? Date.parse(fromIso) : null;
    const toMs = toIso ? Date.parse(toIso) : null;
    if (fromMs !== null && toMs !== null && fromMs > toMs) {
      throw DriftApiError.invalidRequest("'from' timestamp must precede 'to'");
    }

    const linkedCommunityIds = new Set<string>();
    for (const link of this.store.workspaceOrgLinks.values()) {
      if (link.organization_id === org.id) linkedCommunityIds.add(link.community_id);
    }

    const scopeFilter = input.scope ? input.scope.trim().toLowerCase() : null;
    const entries: AuditEventRecord[] = [];
    for (const ev of this.store.auditEvents) {
      const belongs =
        (ev.community_id !== null && linkedCommunityIds.has(ev.community_id)) ||
        (ev.scope === "enterprise" &&
          (ev.target_id === org.id || ev.metadata.organization_id === org.id));
      if (!belongs) continue;
      if (scopeFilter && ev.scope !== scopeFilter) continue;
      const ts = Date.parse(ev.created_at);
      if (fromMs !== null && ts < fromMs) continue;
      if (toMs !== null && ts > toMs) continue;
      entries.push({
        ...ev,
        metadata: sanitizeExportMetadata(ev.metadata),
      });
      if (entries.length >= MAX_AUDIT_EXPORT_RECORDS) break;
    }

    const payload =
      input.format === "ndjson"
        ? entries.map((e) => JSON.stringify(e)).join("\n")
        : JSON.stringify(
            {
              organization_id: org.id,
              organization_slug: org.slug,
              exported_at: new Date().toISOString(),
              record_count: entries.length,
              records: entries,
            },
            null,
            2,
          );
    const sha256 = crypto.createHash("sha256").update(payload, "utf8").digest("hex");
    const sizeBytes = Buffer.byteLength(payload, "utf8");

    const record: EnterpriseAuditExportRecord = {
      id: crypto.randomUUID(),
      organization_id: org.id,
      format: input.format,
      scope: scopeFilter,
      from_iso: fromIso,
      to_iso: toIso,
      record_count: entries.length,
      sha256,
      size_bytes: sizeBytes,
      payload,
      requested_by: actorId,
      created_at: new Date().toISOString(),
    };
    this.store.enterpriseAuditExports.set(record.id, record);
    this.store.recordAudit({
      scope: "enterprise",
      action: "enterprise.audit_export.created",
      actor_id: actorId,
      target_id: record.id,
      community_id: null,
      channel_id: null,
      metadata: {
        organization_id: org.id,
        format: input.format,
        record_count: entries.length,
        sha256,
      },
    });
    return this.toExportMetaView(record);
  }

  public listAuditExports(
    actorId: string,
    slug: string,
  ): EnterpriseAuditExportMetaView[] {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_EXPORT_AUDIT);
    const list: EnterpriseAuditExportMetaView[] = [];
    for (const exp of this.store.enterpriseAuditExports.values()) {
      if (exp.organization_id === org.id) list.push(this.toExportMetaView(exp));
    }
    list.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return list;
  }

  public getAuditExportDownload(
    actorId: string,
    slug: string,
    exportId: string,
  ): {
    record: EnterpriseAuditExportRecord;
    contentType: string;
    filename: string;
  } {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(org, actorId, ORG_EXPORT_AUDIT);
    const rec = this.store.enterpriseAuditExports.get(exportId);
    if (!rec || rec.organization_id !== org.id) throw this.notFound();
    const ext = rec.format === "ndjson" ? "ndjson" : "json";
    return {
      record: rec,
      contentType:
        rec.format === "ndjson"
          ? "application/x-ndjson; charset=utf-8"
          : "application/json; charset=utf-8",
      filename: `drift-audit-${org.slug}-${rec.id}.${ext}`,
    };
  }

  // ---- Security Posture ----

  public getSecurityPosture(
    actorId: string,
    slug: string,
  ): EnterpriseSecurityPostureView {
    const org = this.activeOrgBySlug(slug);
    this.requireOrgPermission(
      org,
      actorId,
      ORG_MANAGE_POLICIES | ORG_MANAGE_COMPLIANCE | ORG_MANAGE_SSO | ORG_EXPORT_AUDIT,
    );
    const policy =
      this.store.enterpriseSecurityPolicies.get(org.id) ??
      this.defaultSecurityPolicy(org.id, org.owner_id, org.created_at);
    const compliance =
      this.store.enterpriseComplianceConfigs.get(org.id) ??
      this.defaultComplianceConfig(org.id, org.owner_id, org.created_at);
    const retention =
      this.store.enterpriseRetentionPolicies.get(org.id) ??
      this.defaultRetentionPolicy(org.id, org.owner_id, org.created_at);

    let activeSso = 0;
    for (const p of this.store.enterpriseSsoProviders.values()) {
      if (p.organization_id === org.id && p.enabled) activeSso += 1;
    }
    let activeTokens = 0;
    for (const t of this.store.enterpriseProvisioningTokens.values()) {
      if (t.organization_id === org.id && t.revoked_at === null) activeTokens += 1;
    }
    let activeHolds = 0;
    for (const h of this.store.enterpriseLegalHolds.values()) {
      if (h.organization_id === org.id && h.status === "active") activeHolds += 1;
    }
    let linkedWorkspaces = 0;
    for (const l of this.store.workspaceOrgLinks.values()) {
      if (l.organization_id === org.id) linkedWorkspaces += 1;
    }

    const checks = [
      {
        id: "mfa_required",
        passed: policy.require_mfa,
        description: "Multi-factor authentication required across organization",
      },
      {
        id: "sso_enforced",
        passed: policy.enforce_sso && activeSso > 0,
        description: "Single sign-on enabled and enforced with active provider",
      },
      {
        id: "public_workspaces_restricted",
        passed: policy.restrict_public_workspaces,
        description: "Linked enterprise workspaces restricted to private visibility",
      },
      {
        id: "external_invites_restricted",
        passed: policy.restrict_external_invites,
        description: "Workspace invitations restricted to organization members",
      },
      {
        id: "domain_allowlist_active",
        passed:
          policy.enforce_domain_allowlist &&
          policy.allowed_email_domains.length > 0,
        description: "Verified email domain allowlist enforced for membership",
      },
      {
        id: "dpa_accepted",
        passed: compliance.dpa_accepted,
        description: "Data processing addendum acknowledged",
      },
      {
        id: "retention_configured",
        passed:
          retention.message_retention_days !== null ||
          retention.audit_retention_days !== null,
        description: "Retention lifecycle limits configured",
      },
    ];
    const passedCount = checks.filter((c) => c.passed).length;
    const score = Math.round((passedCount / checks.length) * 100);

    return {
      organization_id: org.id,
      slug: org.slug,
      deployment_mode: org.deployment_mode,
      require_mfa: policy.require_mfa,
      enforce_sso: policy.enforce_sso,
      restrict_public_workspaces: policy.restrict_public_workspaces,
      restrict_external_invites: policy.restrict_external_invites,
      enforce_domain_allowlist: policy.enforce_domain_allowlist,
      allowed_email_domain_count: policy.allowed_email_domains.length,
      min_password_length: policy.min_password_length,
      session_max_ttl_hours: policy.session_max_ttl_hours,
      active_sso_providers: activeSso,
      active_provisioning_tokens: activeTokens,
      active_legal_holds: activeHolds,
      linked_workspaces: linkedWorkspaces,
      compliance_frameworks: [...compliance.frameworks],
      dpa_accepted: compliance.dpa_accepted,
      data_residency_region: compliance.data_residency_region,
      data_classification: compliance.data_classification,
      message_retention_days: retention.message_retention_days,
      audit_retention_days: retention.audit_retention_days,
      score,
      checks,
    };
  }
}
