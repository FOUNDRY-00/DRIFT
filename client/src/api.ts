import type {
  AccountView,
  AuthSessionView,
  ChannelKind,
  ChannelListResponse,
  ChannelView,
  CommunityDiscoveryView,
  CommunityInvitationView,
  CommunityMemberView,
  CommunityView,
  CommunityVisibility,
  CreatedPlatformApiTokenView,
  CreatedPlatformWebhookView,
  EnterpriseAuditExportFormat,
  EnterpriseAuditExportMetaView,
  EnterpriseDeploymentMode,
  EnterpriseLegalHoldView,
  EnterpriseSecurityPostureView,
  EnterpriseWorkspaceView,
  MediaView,
  MessagePageView,
  MessageView,
  MfaEnrollmentView,
  MfaStatusView,
  NotificationPageView,
  NotificationSettingsView,
  NotificationView,
  OrganizationView,
  PlatformApiTokenView,
  PlatformAppKind,
  PlatformAppView,
  PlatformPluginView,
  PlatformScope,
  PlatformWebhookDeliveryView,
  PlatformWebhookView,
  PresenceState,
  PresenceView,
  PrivacySettingsView,
  RelationshipListsView,
  SearchPage,
  SessionDeviceView,
  SignedUrlView,
  UnifiedSearchResult,
  UnreadSummaryView,
  UserPreferencesView,
  UserProfileView,
  VoiceJoinResult,
  VoiceParticipantView,
  VoiceSessionView,
} from "./types";

/**
 * In-memory bearer token store.
 * Tokens are intentionally never persisted in localStorage or sessionStorage.
 */
let activeToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAccessToken(token: string | null): void {
  activeToken = token;
}

export function getAccessToken(): string | null {
  return activeToken;
}

export function onUnauthorized(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function isSafeDisplayUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("/api/v1/media/")) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    auth?: boolean;
    rawBody?: BodyInit;
    contentType?: string;
    headers?: Record<string, string>;
  } = {},
): Promise<T> {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = { ...(options.headers ?? {}) };

  if (options.auth !== false && activeToken) {
    headers.Authorization = `Bearer ${activeToken}`;
  }

  let body: BodyInit | undefined = options.rawBody;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  } else if (options.contentType) {
    headers["Content-Type"] = options.contentType;
  }

  const res = await fetch(path, {
    method,
    headers,
    body,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const contentType = res.headers.get("content-type") ?? "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? await res.json().catch(() => null) : await res.text();

  if (!res.ok) {
    const errObj =
      payload && typeof payload === "object" && "error" in payload
        ? (payload as { error?: { code?: string; message?: string } }).error
        : undefined;
    const code = errObj?.code ?? "request_failed";
    const message =
      errObj?.message ??
      (typeof payload === "string" && payload.length > 0
        ? payload
        : `Request failed (${res.status})`);
    if (res.status === 401 && options.auth !== false && activeToken) {
      unauthorizedHandler?.();
    }
    throw new ApiError(res.status, code, message);
  }

  return payload as T;
}

export const driftApi = {
  // Identity & sessions
  register(input: {
    email: string;
    display_name: string;
    password: string;
    device_label?: string;
  }): Promise<AuthSessionView> {
    return request<AuthSessionView>("/api/v1/auth/register", {
      method: "POST",
      auth: false,
      body: input,
    });
  },

  login(input: {
    email: string;
    password: string;
    device_label?: string;
    totp_code?: string;
    recovery_code?: string;
  }): Promise<AuthSessionView> {
    return request<AuthSessionView>("/api/v1/auth/login", {
      method: "POST",
      auth: false,
      body: input,
    });
  },

  recoverAccount(input: {
    email: string;
    recovery_secret: string;
    new_password: string;
  }): Promise<{ recovered: true; sessions_revoked: number }> {
    return request<{ recovered: true; sessions_revoked: number }>(
      "/api/v1/auth/recovery/confirm",
      {
        method: "POST",
        auth: false,
        body: input,
      },
    );
  },

  logout(): Promise<void> {
    return request<void>("/api/v1/auth/logout", { method: "POST" });
  },

  me(): Promise<AccountView> {
    return request<AccountView>("/api/v1/accounts/me");
  },

  listSessions(): Promise<SessionDeviceView[]> {
    return request<SessionDeviceView[]>("/api/v1/accounts/me/sessions");
  },

  revokeSession(sessionId: string): Promise<void> {
    return request<void>(`/api/v1/accounts/me/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
  },

  revokeOtherSessions(): Promise<{ revoked_count: number }> {
    return request<{ revoked_count: number }>(
      "/api/v1/accounts/me/sessions/revoke-others",
      { method: "POST" },
    );
  },

  changePassword(current_password: string, new_password: string): Promise<void> {
    return request<void>("/api/v1/accounts/me/password", {
      method: "POST",
      body: { current_password, new_password },
    });
  },

  getMfaStatus(): Promise<MfaStatusView> {
    return request<MfaStatusView>("/api/v1/accounts/me/mfa/status");
  },

  enrollMfa(): Promise<MfaEnrollmentView> {
    return request<MfaEnrollmentView>("/api/v1/accounts/me/mfa/enroll", {
      method: "POST",
      body: {},
    });
  },

  enableMfa(totp_code: string): Promise<{ enabled: true; recovery_codes: string[] }> {
    return request<{ enabled: true; recovery_codes: string[] }>(
      "/api/v1/accounts/me/mfa/enable",
      {
        method: "POST",
        body: { totp_code },
      },
    );
  },

  disableMfa(
    current_password: string,
    code: string,
  ): Promise<{ enabled: false }> {
    return request<{ enabled: false }>("/api/v1/accounts/me/mfa/disable", {
      method: "POST",
      body: { current_password, code },
    });
  },

  generateRecoveryKey(current_password: string): Promise<{
    recovery_key: string;
    key_prefix: string;
    created_at: string;
  }> {
    return request<{
      recovery_key: string;
      key_prefix: string;
      created_at: string;
    }>("/api/v1/accounts/me/recovery-key", {
      method: "POST",
      body: { current_password },
    });
  },

  requestEmailVerification(): Promise<{
    verification_id: string;
    expires_at: string;
    verification_code?: string;
  }> {
    return request<{
      verification_id: string;
      expires_at: string;
      verification_code?: string;
    }>("/api/v1/accounts/me/email/verification-request", {
      method: "POST",
      body: {},
    });
  },

  verifyEmail(code: string): Promise<AccountView> {
    return request<AccountView>("/api/v1/accounts/me/email/verify", {
      method: "POST",
      body: { code },
    });
  },

  // Profile, privacy, preferences, presence
  getProfile(): Promise<UserProfileView> {
    return request<UserProfileView>("/api/v1/users/me/profile");
  },

  updateProfile(input: {
    username: string;
    display_name: string;
    bio: string;
    avatar_url: string | null;
  }): Promise<UserProfileView> {
    return request<UserProfileView>("/api/v1/users/me/profile", {
      method: "PUT",
      body: input,
    });
  },

  getPrivacy(): Promise<PrivacySettingsView> {
    return request<PrivacySettingsView>("/api/v1/users/me/privacy");
  },

  updatePrivacy(input: PrivacySettingsView): Promise<PrivacySettingsView> {
    return request<PrivacySettingsView>("/api/v1/users/me/privacy", {
      method: "PUT",
      body: input,
    });
  },

  getPreferences(): Promise<UserPreferencesView> {
    return request<UserPreferencesView>("/api/v1/users/me/preferences");
  },

  updatePreferences(input: UserPreferencesView): Promise<UserPreferencesView> {
    return request<UserPreferencesView>("/api/v1/users/me/preferences", {
      method: "PUT",
      body: input,
    });
  },

  setPresence(state: PresenceState, activity: string | null): Promise<PresenceView> {
    return request<PresenceView>("/api/v1/users/me/presence", {
      method: "PUT",
      body: { state, activity },
    });
  },

  getRelationships(): Promise<RelationshipListsView> {
    return request<RelationshipListsView>("/api/v1/relationships");
  },

  // Communities & channels
  myCommunities(): Promise<CommunityView[]> {
    return request<CommunityView[]>("/api/v1/communities/mine");
  },

  createCommunity(input: {
    name: string;
    slug: string;
    description: string;
    visibility: CommunityVisibility;
  }): Promise<CommunityView> {
    return request<CommunityView>("/api/v1/communities", {
      method: "POST",
      body: input,
    });
  },

  joinCommunity(slug: string): Promise<void> {
    return request<void>(`/api/v1/communities/${encodeURIComponent(slug)}/join`, {
      method: "POST",
    });
  },

  leaveCommunity(slug: string): Promise<void> {
    return request<void>(`/api/v1/communities/${encodeURIComponent(slug)}/membership`, {
      method: "DELETE",
    });
  },

  listMembers(slug: string): Promise<CommunityMemberView[]> {
    return request<CommunityMemberView[]>(
      `/api/v1/communities/${encodeURIComponent(slug)}/members`,
    );
  },

  listInvitations(): Promise<CommunityInvitationView[]> {
    return request<CommunityInvitationView[]>("/api/v1/communities/invitations");
  },

  acceptInvitation(invitationId: string): Promise<void> {
    return request<void>(
      `/api/v1/communities/invitations/${encodeURIComponent(invitationId)}/accept`,
      { method: "POST" },
    );
  },

  listChannels(slug: string): Promise<ChannelListResponse> {
    return request<ChannelListResponse>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels`,
    );
  },

  createChannel(
    slug: string,
    input: {
      name: string;
      topic: string;
      kind: ChannelKind;
      category_id: string | null;
      position: number;
    },
  ): Promise<ChannelView> {
    return request<ChannelView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels`,
      { method: "POST", body: input },
    );
  },

  // Messages
  listMessages(
    slug: string,
    channelId: string,
    before?: string | null,
    limit = 40,
  ): Promise<MessagePageView> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (before) qs.set("before", before);
    return request<MessagePageView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages?${qs.toString()}`,
    );
  },

  sendMessage(
    slug: string,
    channelId: string,
    input: {
      client_nonce: string;
      content: string;
      reply_to_id?: string | null;
      attachment_ids?: string[];
    },
  ): Promise<MessageView> {
    return request<MessageView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages`,
      { method: "POST", body: input },
    );
  },

  editMessage(
    slug: string,
    channelId: string,
    messageId: string,
    content: string,
  ): Promise<MessageView> {
    return request<MessageView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: "PUT", body: { content } },
    );
  },

  deleteMessage(slug: string, channelId: string, messageId: string): Promise<void> {
    return request<void>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/messages/${encodeURIComponent(messageId)}`,
      { method: "DELETE" },
    );
  },

  // Media
  uploadAttachment(
    slug: string,
    channelId: string,
    file: File,
  ): Promise<MediaView> {
    const qs = new URLSearchParams({
      scope: "channel_attachment",
      community_slug: slug,
      channel_id: channelId,
      filename: file.name,
    });
    return request<MediaView>(`/api/v1/media/upload?${qs.toString()}`, {
      method: "POST",
      rawBody: file,
      contentType: file.type || "application/octet-stream",
    });
  },

  signMedia(mediaId: string): Promise<SignedUrlView> {
    return request<SignedUrlView>(
      `/api/v1/media/${encodeURIComponent(mediaId)}/sign`,
      { method: "POST" },
    );
  },

  // Voice
  listVoiceSessions(slug: string): Promise<{ sessions: VoiceSessionView[] }> {
    return request<{ sessions: VoiceSessionView[] }>(
      `/api/v1/communities/${encodeURIComponent(slug)}/voice/sessions`,
    );
  },

  getVoiceSession(
    slug: string,
    channelId: string,
  ): Promise<{ session: VoiceSessionView | null }> {
    return request<{ session: VoiceSessionView | null }>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/voice`,
    );
  },

  joinVoice(slug: string, channelId: string): Promise<VoiceJoinResult> {
    return request<VoiceJoinResult>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/voice/join`,
      { method: "POST", body: {} },
    );
  },

  leaveVoice(slug: string, channelId: string): Promise<void> {
    return request<void>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/voice/leave`,
      { method: "DELETE" },
    );
  },

  updateVoiceState(
    slug: string,
    channelId: string,
    state: {
      self_muted?: boolean;
      self_deafened?: boolean;
      video_enabled?: boolean;
      screen_sharing?: boolean;
    },
  ): Promise<VoiceParticipantView> {
    return request<VoiceParticipantView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/voice/state`,
      { method: "PUT", body: state },
    );
  },

  // Notifications
  getUnreadSummary(): Promise<UnreadSummaryView> {
    return request<UnreadSummaryView>("/api/v1/notifications/unread");
  },

  listNotifications(unreadOnly = false): Promise<NotificationPageView> {
    const qs = new URLSearchParams({ unread_only: String(unreadOnly), limit: "40" });
    return request<NotificationPageView>(`/api/v1/notifications?${qs.toString()}`);
  },

  markNotificationRead(notificationId: string): Promise<NotificationView> {
    return request<NotificationView>(
      `/api/v1/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: "POST" },
    );
  },

  markAllNotificationsRead(): Promise<{ updated_count: number }> {
    return request<{ updated_count: number }>("/api/v1/notifications/read-all", {
      method: "POST",
      body: {},
    });
  },

  deleteNotification(notificationId: string): Promise<void> {
    return request<void>(
      `/api/v1/notifications/${encodeURIComponent(notificationId)}`,
      { method: "DELETE" },
    );
  },

  getNotificationSettings(): Promise<NotificationSettingsView> {
    return request<NotificationSettingsView>("/api/v1/notifications/settings");
  },

  updateNotificationSettings(input: {
    mentions_enabled: boolean;
    replies_enabled: boolean;
    relationships_enabled: boolean;
    invitations_enabled: boolean;
    role_updates_enabled: boolean;
  }): Promise<NotificationSettingsView> {
    return request<NotificationSettingsView>("/api/v1/notifications/settings", {
      method: "PUT",
      body: input,
    });
  },

  markChannelRead(
    slug: string,
    channelId: string,
    lastReadMessageId: string | null,
  ): Promise<void> {
    return request<void>(
      `/api/v1/communities/${encodeURIComponent(slug)}/channels/${encodeURIComponent(channelId)}/read`,
      {
        method: "PUT",
        body: { last_read_message_id: lastReadMessageId },
      },
    );
  },

  // Search & discovery
  unifiedSearch(q: string, communitySlug?: string | null): Promise<UnifiedSearchResult> {
    const qs = new URLSearchParams({ q, limit: "15" });
    if (communitySlug) qs.set("community_slug", communitySlug);
    return request<UnifiedSearchResult>(`/api/v1/search?${qs.toString()}`);
  },

  discoverCommunities(
    q = "",
    sort: "relevance" | "members" | "newest" = "members",
  ): Promise<SearchPage<CommunityDiscoveryView>> {
    const qs = new URLSearchParams({ sort, limit: "25" });
    if (q.trim()) qs.set("q", q.trim());
    return request<SearchPage<CommunityDiscoveryView>>(
      `/api/v1/discover/communities?${qs.toString()}`,
    );
  },

  // Enterprise
  listOrganizations(): Promise<OrganizationView[]> {
    return request<OrganizationView[]>("/api/v1/organizations/mine");
  },

  createOrganization(input: {
    name: string;
    slug: string;
    description: string;
    deployment_mode: EnterpriseDeploymentMode;
  }): Promise<OrganizationView> {
    return request<OrganizationView>("/api/v1/organizations", {
      method: "POST",
      body: input,
    });
  },

  getSecurityPosture(slug: string): Promise<EnterpriseSecurityPostureView> {
    return request<EnterpriseSecurityPostureView>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/security-posture`,
    );
  },

  listOrgWorkspaces(slug: string): Promise<EnterpriseWorkspaceView[]> {
    return request<EnterpriseWorkspaceView[]>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/workspaces`,
    );
  },

  linkOrgWorkspace(slug: string, communitySlug: string): Promise<EnterpriseWorkspaceView> {
    return request<EnterpriseWorkspaceView>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/workspaces/${encodeURIComponent(communitySlug)}`,
      { method: "PUT" },
    );
  },

  listLegalHolds(slug: string): Promise<EnterpriseLegalHoldView[]> {
    return request<EnterpriseLegalHoldView[]>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/legal-holds`,
    );
  },

  createLegalHold(
    slug: string,
    input: {
      name: string;
      reason: string;
      community_slug: string | null;
      channel_id: string | null;
    },
  ): Promise<EnterpriseLegalHoldView> {
    return request<EnterpriseLegalHoldView>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/legal-holds`,
      { method: "POST", body: input },
    );
  },

  releaseLegalHold(slug: string, holdId: string): Promise<EnterpriseLegalHoldView> {
    return request<EnterpriseLegalHoldView>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/legal-holds/${encodeURIComponent(holdId)}/release`,
      { method: "POST" },
    );
  },

  listAuditExports(slug: string): Promise<EnterpriseAuditExportMetaView[]> {
    return request<EnterpriseAuditExportMetaView[]>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/audit-exports`,
    );
  },

  createAuditExport(
    slug: string,
    format: EnterpriseAuditExportFormat,
  ): Promise<EnterpriseAuditExportMetaView> {
    return request<EnterpriseAuditExportMetaView>(
      `/api/v1/organizations/${encodeURIComponent(slug)}/audit-exports`,
      { method: "POST", body: { format } },
    );
  },

  async downloadAuditExport(
    slug: string,
    exportId: string,
    format: EnterpriseAuditExportFormat,
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (activeToken) headers.Authorization = `Bearer ${activeToken}`;
    const res = await fetch(
      `/api/v1/organizations/${encodeURIComponent(slug)}/audit-exports/${encodeURIComponent(exportId)}/download`,
      { headers },
    );
    if (!res.ok) {
      throw new ApiError(res.status, "download_failed", "Could not download audit export");
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slug}-audit-${exportId.slice(0, 8)}.${format}`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  },

  // Platform APIs, developer apps, tokens, webhooks & plugins
  listApps(): Promise<PlatformAppView[]> {
    return request<PlatformAppView[]>("/api/v1/platform/apps");
  },

  createApp(input: {
    name: string;
    slug: string;
    description: string;
    kind: PlatformAppKind;
    requested_scopes: PlatformScope[];
  }): Promise<PlatformAppView> {
    return request<PlatformAppView>("/api/v1/platform/apps", {
      method: "POST",
      body: input,
    });
  },

  deleteApp(appId: string): Promise<void> {
    return request<void>(`/api/v1/platform/apps/${encodeURIComponent(appId)}`, {
      method: "DELETE",
    });
  },

  listAppTokens(appId: string): Promise<PlatformApiTokenView[]> {
    return request<PlatformApiTokenView[]>(
      `/api/v1/platform/apps/${encodeURIComponent(appId)}/tokens`,
    );
  },

  issueAppToken(
    appId: string,
    input: {
      label: string;
      scopes: PlatformScope[];
      community_slug: string | null;
      expires_in_days: number | null;
    },
  ): Promise<CreatedPlatformApiTokenView> {
    return request<CreatedPlatformApiTokenView>(
      `/api/v1/platform/apps/${encodeURIComponent(appId)}/tokens`,
      { method: "POST", body: input },
    );
  },

  revokeAppToken(appId: string, tokenId: string): Promise<void> {
    return request<void>(
      `/api/v1/platform/apps/${encodeURIComponent(appId)}/tokens/${encodeURIComponent(tokenId)}`,
      { method: "DELETE" },
    );
  },

  listWebhooks(slug: string): Promise<PlatformWebhookView[]> {
    return request<PlatformWebhookView[]>(
      `/api/v1/communities/${encodeURIComponent(slug)}/webhooks`,
    );
  },

  createWebhook(
    slug: string,
    input: {
      name: string;
      target_url: string;
      events: string[];
      app_id: string | null;
    },
  ): Promise<CreatedPlatformWebhookView> {
    return request<CreatedPlatformWebhookView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/webhooks`,
      { method: "POST", body: input },
    );
  },

  deleteWebhook(slug: string, webhookId: string): Promise<void> {
    return request<void>(
      `/api/v1/communities/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}`,
      { method: "DELETE" },
    );
  },

  pingWebhook(slug: string, webhookId: string): Promise<PlatformWebhookDeliveryView> {
    return request<PlatformWebhookDeliveryView>(
      `/api/v1/communities/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}/ping`,
      { method: "POST" },
    );
  },

  listWebhookDeliveries(
    slug: string,
    webhookId: string,
  ): Promise<PlatformWebhookDeliveryView[]> {
    return request<PlatformWebhookDeliveryView[]>(
      `/api/v1/communities/${encodeURIComponent(slug)}/webhooks/${encodeURIComponent(webhookId)}/deliveries`,
    );
  },

  listPlugins(slug: string): Promise<PlatformPluginView[]> {
    return request<PlatformPluginView[]>(
      `/api/v1/communities/${encodeURIComponent(slug)}/plugins`,
    );
  },
};
