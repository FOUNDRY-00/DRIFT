import crypto from "node:crypto";
import express, { NextFunction, Request, Response } from "express";
import { ChannelService, validateChannelKind } from "./src/channels.js";
import {
  CommunityService,
  validateCommunityVisibility,
} from "./src/communities.js";
import { API_VERSION, loadConfig } from "./src/config.js";
import {
  DriftApiError,
  isRecord,
  optionalString,
  requireBoolean,
  requireInteger,
  requireString,
  requireUuid,
} from "./src/errors.js";
import { EventBus } from "./src/events.js";
import { AccountView, IdentityService } from "./src/identity.js";
import { MediaService, validateMediaScope } from "./src/media.js";
import { MessageService } from "./src/messaging.js";
import {
  ModerationService,
  validateBlockAction,
  validateReportCategory,
  validateReportReviewStatus,
  validateReportTargetType,
  validateSafetyReportFilterStatus,
} from "./src/moderation.js";
import { NotificationService } from "./src/notifications.js";
import { PermissionEvaluationService } from "./src/permissions.js";
import {
  ProfileService,
  validateContactRequestPolicy,
  validateProfileVisibility,
} from "./src/profiles.js";
import { RealtimeGateway } from "./src/realtime.js";
import { SearchService, SearchType } from "./src/search.js";
import { InMemoryStore } from "./src/store.js";
import {
  VoiceModerationInput,
  VoiceService,
  VoiceStateInput,
} from "./src/voice.js";

const config = loadConfig();
const store = new InMemoryStore();
const events = new EventBus();
let gatewayRef: RealtimeGateway | null = null;
const identity = new IdentityService(store, {
  onSessionRevoked: (tokenHash) => {
    gatewayRef?.revokeSessionByHash(tokenHash);
  },
  onAccountSessionsRevoked: (accountId) => {
    gatewayRef?.revokeAccountSessions(accountId);
  },
});
const profiles = new ProfileService(store);
const communities = new CommunityService(store);
const channels = new ChannelService(store);
const media = new MediaService(store, config.media);
const messages = new MessageService(store, media);
const notifications = new NotificationService(store);
const permissions = new PermissionEvaluationService(store);
const moderation = new ModerationService(store);
const search = new SearchService(store, media);
const voice = new VoiceService(store, config.voice);
const realtime = new RealtimeGateway({
  store,
  identity,
  profiles,
  voice,
  notifications,
});
gatewayRef = realtime;

const app = express();
app.disable("x-powered-by");

// Request lifecycle middleware mirroring DRIFT Axum headers and event logging.
app.use((req: Request, res: Response, next: NextFunction) => {
  const requestId = crypto.randomUUID();
  const startedAt = Date.now();
  res.setHeader("X-Request-Id", requestId);
  res.setHeader("X-Drift-Api-Version", API_VERSION);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");

  res.on("finish", () => {
    const durationMs = Date.now() - startedAt;
    events.publish("platform.http.request.completed", requestId, {
      method: req.method,
      status: res.statusCode,
      duration_ms: durationMs,
    });
    console.log(
      JSON.stringify({
        level: "info",
        service: config.serviceName,
        request_id: requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration_ms: durationMs,
        message: "HTTP request completed",
      }),
    );
  });

  next();
});

// Cap JSON request bodies at 16 KiB matching DRIFT DefaultBodyLimit::max(16 * 1024).
// Raw binary media uploads apply their own per-route express.raw limit after auth.
const jsonParser = express.json({ limit: "16kb" });
app.use((req: Request, res: Response, next: NextFunction) => {
  const normalizedPath = req.path.replace(/\/+$/, "");
  if (normalizedPath === "/api/v1/media/upload") {
    next();
    return;
  }
  jsonParser(req, res, next);
});

function bearerToken(req: Request): string {
  const header = req.header("authorization");
  if (!header) throw DriftApiError.unauthorized();
  const spaceIdx = header.indexOf(" ");
  if (spaceIdx === -1) throw DriftApiError.unauthorized();
  const scheme = header.slice(0, spaceIdx);
  const token = header.slice(spaceIdx + 1);
  if (
    scheme.toLowerCase() !== "bearer" ||
    token.length === 0 ||
    token.includes(" ")
  ) {
    throw DriftApiError.unauthorized();
  }
  return token;
}

function authenticate(req: Request): AccountView {
  return identity.authenticate(bearerToken(req));
}

function jsonBody(req: Request): Record<string, unknown> {
  if (!isRecord(req.body)) {
    throw DriftApiError.invalidRequest("request body must be a JSON object");
  }
  return req.body;
}

function param(req: Request, key: string): string {
  const value = req.params[key];
  if (typeof value !== "string") {
    throw DriftApiError.invalidRequest(`missing route parameter '${key}'`);
  }
  return value;
}

function optionalQueryString(req: Request, key: string): string | undefined {
  const value = req.query[key];
  if (typeof value === "string") return value;
  return undefined;
}

function parseOptionalIntQuery(req: Request, key: string): number | null {
  const raw = optionalQueryString(req, key);
  if (raw === undefined || raw === "") return null;
  if (!/^-?\d+$/.test(raw)) {
    throw DriftApiError.invalidRequest(
      `query parameter '${key}' must be an integer`,
    );
  }
  return Number.parseInt(raw, 10);
}

function responseRequestId(res: Response): string | null {
  const value = res.getHeader("X-Request-Id");
  return typeof value === "string" ? value : null;
}

function lookupCommunityId(slug: string): string | null {
  return store.communityIdBySlug.get(slug.trim().toLowerCase()) ?? null;
}

function lookupAccountId(username: string): string | null {
  return store.accountIdByUsername.get(username.trim().toLowerCase()) ?? null;
}

// Root API index for preview clarity (pure API service).
app.get("/", (_req, res) => {
  res.json({
    service: config.serviceName,
    environment: config.environment,
    api_version: API_VERSION,
    status: "ok",
    storage: "in-memory",
    endpoints: {
      health: ["/api/v1/health/live", "/api/v1/health/ready"],
      auth: [
        "POST /api/v1/auth/register",
        "POST /api/v1/auth/login",
        "POST /api/v1/auth/logout",
        "GET /api/v1/accounts/me",
        "POST /api/v1/accounts/me/password",
      ],
      users: [
        "GET/PUT /api/v1/users/me/profile",
        "GET /api/v1/users/:username",
        "GET/PUT /api/v1/users/me/privacy",
        "GET/PUT /api/v1/users/me/preferences",
        "PUT /api/v1/users/me/presence",
        "GET /api/v1/users/:username/presence",
      ],
      relationships: [
        "GET /api/v1/relationships",
        "POST /api/v1/relationships/requests",
        "POST /api/v1/relationships/requests/:username/accept",
        "POST /api/v1/relationships/requests/:username/decline",
        "DELETE /api/v1/relationships/requests/:username",
        "DELETE /api/v1/relationships/friends/:username",
        "GET /api/v1/relationships/blocks",
        "PUT/DELETE /api/v1/relationships/blocks/:username",
      ],
      communities: [
        "POST /api/v1/communities",
        "GET /api/v1/communities/mine",
        "GET /api/v1/communities/discover",
        "GET /api/v1/communities/invitations",
        "POST /api/v1/communities/invitations/:invitation_id/accept",
        "POST /api/v1/communities/invitations/:invitation_id/decline",
        "GET/PUT/DELETE /api/v1/communities/:slug",
        "GET /api/v1/communities/:slug/members",
        "DELETE /api/v1/communities/:slug/members/:username",
        "POST /api/v1/communities/:slug/join",
        "DELETE /api/v1/communities/:slug/membership",
        "POST /api/v1/communities/:slug/invitations",
        "PUT /api/v1/communities/:slug/ownership",
        "POST /api/v1/communities/:slug/archive",
        "POST /api/v1/communities/:slug/restore",
      ],
      channels_and_roles: [
        "GET/POST /api/v1/communities/:slug/channels",
        "GET/PUT/DELETE /api/v1/communities/:slug/channels/:channel_id",
        "POST /api/v1/communities/:slug/channels/:channel_id/restore",
        "POST /api/v1/communities/:slug/categories",
        "PUT/DELETE /api/v1/communities/:slug/categories/:category_id",
        "GET/POST /api/v1/communities/:slug/roles",
        "PUT/DELETE /api/v1/communities/:slug/roles/:role_id",
        "GET /api/v1/communities/:slug/members/:username/roles",
        "PUT/DELETE /api/v1/communities/:slug/members/:username/roles/:role_id",
        "PUT/DELETE /api/v1/communities/:slug/channels/:channel_id/permissions/:role_id",
      ],
      messages: [
        "GET/POST /api/v1/communities/:slug/channels/:channel_id/messages",
        "PUT/DELETE /api/v1/communities/:slug/channels/:channel_id/messages/:message_id",
      ],
      realtime: [
        "WS /api/v1/realtime",
        "GET /api/v1/realtime/status",
      ],
      voice: [
        "GET /api/v1/voice/ice-servers",
        "GET /api/v1/communities/:slug/voice/sessions",
        "GET /api/v1/communities/:slug/channels/:channel_id/voice",
        "POST /api/v1/communities/:slug/channels/:channel_id/voice/join",
        "DELETE /api/v1/communities/:slug/channels/:channel_id/voice/leave",
        "PUT /api/v1/communities/:slug/channels/:channel_id/voice/state",
        "PUT /api/v1/communities/:slug/channels/:channel_id/voice/participants/:username",
      ],
      media: [
        "POST /api/v1/media/upload",
        "GET /api/v1/media/me",
        "GET /api/v1/media/:media_id",
        "POST /api/v1/media/:media_id/sign",
        "GET /api/v1/media/:media_id/content",
        "DELETE /api/v1/media/:media_id",
      ],
      notifications: [
        "GET /api/v1/notifications",
        "GET /api/v1/notifications/unread",
        "POST /api/v1/notifications/:notification_id/read",
        "POST /api/v1/notifications/read-all",
        "DELETE /api/v1/notifications/:notification_id",
        "GET/PUT /api/v1/notifications/settings",
        "PUT/DELETE /api/v1/notifications/mutes/communities/:slug",
        "PUT/DELETE /api/v1/notifications/mutes/channels/:channel_id",
        "PUT /api/v1/communities/:slug/channels/:channel_id/read",
      ],
      search_and_discovery: [
        "GET /api/v1/search",
        "GET /api/v1/search/messages",
        "GET /api/v1/search/channels",
        "GET /api/v1/search/communities",
        "GET /api/v1/search/users",
        "GET /api/v1/discover/communities",
      ],
      roles_and_permissions: [
        "GET /api/v1/permissions",
        "GET /api/v1/communities/:slug/permissions/me",
        "POST /api/v1/communities/:slug/permissions/evaluate",
        "GET /api/v1/communities/:slug/permissions/audit-log",
        "GET /api/v1/communities/:slug/members/:username/permissions",
        "PUT /api/v1/communities/:slug/roles/default",
        "PUT /api/v1/communities/:slug/roles/reorder",
        "GET /api/v1/communities/:slug/roles/:role_id/members",
        "GET /api/v1/communities/:slug/categories/:category_id/permissions",
        "PUT/DELETE /api/v1/communities/:slug/categories/:category_id/permissions/:role_id",
        "GET /api/v1/communities/:slug/channels/:channel_id/permissions",
        "GET /api/v1/communities/:slug/channels/:channel_id/permissions/effective",
        "PUT/DELETE /api/v1/communities/:slug/channels/:channel_id/permissions/members/:username",
      ],
      moderation_and_safety: [
        "GET /api/v1/communities/:slug/moderation/bans",
        "PUT/DELETE /api/v1/communities/:slug/moderation/bans/:username",
        "GET /api/v1/communities/:slug/moderation/timeouts",
        "PUT/DELETE /api/v1/communities/:slug/moderation/members/:username/timeout",
        "GET/POST /api/v1/communities/:slug/moderation/warnings",
        "DELETE /api/v1/communities/:slug/moderation/warnings/:warning_id",
        "PUT /api/v1/communities/:slug/channels/:channel_id/slowmode",
        "POST /api/v1/communities/:slug/channels/:channel_id/messages/bulk-delete",
        "GET/PUT /api/v1/communities/:slug/moderation/safety-rules",
        "POST /api/v1/reports",
        "GET /api/v1/reports/mine",
        "GET /api/v1/communities/:slug/moderation/reports",
        "PUT /api/v1/communities/:slug/moderation/reports/:report_id",
        "GET /api/v1/communities/:slug/moderation/logs",
      ],
    },
  });
});

// Phase 02: Health endpoints
app.get("/api/v1/health/live", (_req, res) => {
  res.json({
    status: "ok",
    service: config.serviceName,
    api_version: API_VERSION,
  });
});

app.get("/api/v1/health/ready", (_req, res) => {
  const ready = store.isReady();
  res.status(ready ? 200 : 503).json({
    status: ready ? "ok" : "unavailable",
    service: config.serviceName,
    api_version: API_VERSION,
  });
});

// Phase 08: Realtime status (authenticated metadata for the caller)
app.get("/api/v1/realtime/status", (req, res) => {
  const account = authenticate(req);
  res.json(realtime.getStatusForAccount(account.id));
});

// Phase 03: Identity and authentication
app.post("/api/v1/auth/register", async (req, res, next) => {
  try {
    const body = jsonBody(req);
    const session = await identity.register(
      requireString(body, "email"),
      requireString(body, "display_name"),
      requireString(body, "password"),
    );
    res.status(201).json(session);
  } catch (err) {
    next(err);
  }
});

app.post("/api/v1/auth/login", async (req, res, next) => {
  try {
    const body = jsonBody(req);
    const session = await identity.login(
      requireString(body, "email"),
      requireString(body, "password"),
    );
    res.json(session);
  } catch (err) {
    next(err);
  }
});

app.post("/api/v1/auth/logout", (req, res) => {
  identity.logout(bearerToken(req));
  res.status(204).end();
});

app.get("/api/v1/accounts/me", (req, res) => {
  res.json(authenticate(req));
});

app.post("/api/v1/accounts/me/password", async (req, res, next) => {
  try {
    const account = authenticate(req);
    const body = jsonBody(req);
    await identity.changePassword(
      account.id,
      requireString(body, "current_password"),
      requireString(body, "new_password"),
    );
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Phase 04: User profiles, privacy, preferences, relationships, and presence
app.get("/api/v1/users/me/profile", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.myProfile(account.id));
});

app.put("/api/v1/users/me/profile", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = profiles.updateProfile(
    account.id,
    requireString(body, "username"),
    requireString(body, "display_name"),
    requireString(body, "bio"),
    optionalString(body, "avatar_url"),
  );
  realtime.publishUserEvent("user.profile.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.get("/api/v1/users/me/privacy", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.getPrivacy(account.id));
});

app.put("/api/v1/users/me/privacy", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = profiles.updatePrivacy(account.id, {
    profile_visibility: validateProfileVisibility(
      requireString(body, "profile_visibility"),
    ),
    contact_request_policy: validateContactRequestPolicy(
      requireString(body, "contact_request_policy"),
    ),
    show_online_status: requireBoolean(body, "show_online_status"),
    show_activity_status: requireBoolean(body, "show_activity_status"),
  });
  realtime.publishUserEvent("user.privacy.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.get("/api/v1/users/me/preferences", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.getPreferences(account.id));
});

app.put("/api/v1/users/me/preferences", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  res.json(
    profiles.updatePreferences(account.id, {
      locale: requireString(body, "locale"),
      theme: requireString(body, "theme"),
      reduce_motion: requireBoolean(body, "reduce_motion"),
      compact_mode: requireBoolean(body, "compact_mode"),
    }),
  );
});

app.put("/api/v1/users/me/presence", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = profiles.setPresence(
    account.id,
    requireString(body, "state"),
    optionalString(body, "activity"),
  );
  realtime.publishPresenceUpdate(account.id, updated);
  res.json(updated);
});

app.get("/api/v1/users/:username/presence", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.getPresence(account.id, param(req, "username")));
});

app.get("/api/v1/users/:username", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.publicProfile(account.id, param(req, "username")));
});

app.get("/api/v1/relationships", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.relationships(account.id));
});

app.post("/api/v1/relationships/requests", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const username = requireString(body, "username");
  profiles.sendRequest(account.id, username);
  const targetId = lookupAccountId(username);
  const targets = targetId ? [account.id, targetId] : [account.id];
  realtime.publishUserEvent("relationship.request.sent", targets, {
    requester_id: account.id,
    recipient_id: targetId,
  });
  if (targetId) {
    const notif = notifications.notifyContactRequest(account.id, targetId);
    if (notif) {
      realtime.publishNotificationCreated(notif, responseRequestId(res));
    }
  }
  res.status(204).end();
});

app.post("/api/v1/relationships/requests/:username/accept", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.respondRequest(account.id, username, true);
  const targetId = lookupAccountId(username);
  const targets = targetId ? [account.id, targetId] : [account.id];
  realtime.publishUserEvent("relationship.request.accepted", targets, {
    actor_id: account.id,
    peer_id: targetId,
  });
  if (targetId) {
    const notif = notifications.notifyContactAccepted(account.id, targetId);
    if (notif) {
      realtime.publishNotificationCreated(notif, responseRequestId(res));
    }
  }
  res.status(204).end();
});

app.post("/api/v1/relationships/requests/:username/decline", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.respondRequest(account.id, username, false);
  const targetId = lookupAccountId(username);
  const targets = targetId ? [account.id, targetId] : [account.id];
  realtime.publishUserEvent("relationship.request.declined", targets, {
    actor_id: account.id,
    peer_id: targetId,
  });
  res.status(204).end();
});

app.delete("/api/v1/relationships/requests/:username", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.cancelRequest(account.id, username);
  const targetId = lookupAccountId(username);
  const targets = targetId ? [account.id, targetId] : [account.id];
  realtime.publishUserEvent("relationship.request.cancelled", targets, {
    actor_id: account.id,
    peer_id: targetId,
  });
  res.status(204).end();
});

app.delete("/api/v1/relationships/friends/:username", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.removeFriend(account.id, username);
  const targetId = lookupAccountId(username);
  const targets = targetId ? [account.id, targetId] : [account.id];
  realtime.publishUserEvent("relationship.friend.removed", targets, {
    actor_id: account.id,
    peer_id: targetId,
  });
  res.status(204).end();
});

app.get("/api/v1/relationships/blocks", (req, res) => {
  const account = authenticate(req);
  res.json(profiles.blockedUsers(account.id));
});

app.put("/api/v1/relationships/blocks/:username", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.blockUser(account.id, username);
  realtime.publishUserEvent("relationship.blocked", [account.id], {
    username: username.trim().toLowerCase(),
  });
  res.status(204).end();
});

app.delete("/api/v1/relationships/blocks/:username", (req, res) => {
  const account = authenticate(req);
  const username = param(req, "username");
  profiles.unblockUser(account.id, username);
  realtime.publishUserEvent("relationship.unblocked", [account.id], {
    username: username.trim().toLowerCase(),
  });
  res.status(204).end();
});

// Phase 05: Communities and workspaces
app.post("/api/v1/communities", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const created = communities.create(
    account.id,
    requireString(body, "name"),
    requireString(body, "slug"),
    requireString(body, "description"),
    validateCommunityVisibility(requireString(body, "visibility")),
  );
  res.status(201).json(created);
});

app.get("/api/v1/communities/mine", (req, res) => {
  const account = authenticate(req);
  res.json(communities.myCommunities(account.id));
});

app.get("/api/v1/communities/discover", (req, res) => {
  authenticate(req);
  const q = optionalQueryString(req, "q");
  const limit = parseOptionalIntQuery(req, "limit") ?? 20;
  const offset = parseOptionalIntQuery(req, "offset") ?? 0;
  res.json(communities.discover(q, limit, offset));
});

app.get("/api/v1/communities/invitations", (req, res) => {
  const account = authenticate(req);
  res.json(communities.invitations(account.id));
});

app.post("/api/v1/communities/invitations/:invitation_id/accept", (req, res) => {
  const account = authenticate(req);
  const invitationId = requireUuid(param(req, "invitation_id"));
  const existingInv = store.communityInvitations.get(invitationId);
  communities.respondInvitation(account.id, invitationId, true);
  if (existingInv) {
    realtime.publishCommunityEvent(
      "community.member.joined",
      existingInv.community_id,
      { account_id: account.id },
    );
  }
  res.status(204).end();
});

app.post(
  "/api/v1/communities/invitations/:invitation_id/decline",
  (req, res) => {
    const account = authenticate(req);
    const invitationId = requireUuid(param(req, "invitation_id"));
    communities.respondInvitation(account.id, invitationId, false);
    res.status(204).end();
  },
);

app.get("/api/v1/communities/:slug", (req, res) => {
  const account = authenticate(req);
  res.json(communities.get(account.id, param(req, "slug")));
});

app.put("/api/v1/communities/:slug", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = communities.updateSettings(
    account.id,
    param(req, "slug"),
    requireString(body, "name"),
    requireString(body, "description"),
    validateCommunityVisibility(requireString(body, "visibility")),
  );
  realtime.publishCommunityEvent("community.updated", updated.id, {
    ...updated,
  });
  res.json(updated);
});

app.delete("/api/v1/communities/:slug", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const communityId = lookupCommunityId(slug);
  communities.delete(account.id, slug);
  if (communityId) {
    realtime.publishCommunityEvent("community.deleted", communityId, {
      slug: slug.trim().toLowerCase(),
    });
    realtime.evictAllCommunitySubscribers(communityId);
  }
  res.status(204).end();
});

app.get("/api/v1/communities/:slug/members", (req, res) => {
  const account = authenticate(req);
  res.json(communities.members(account.id, param(req, "slug")));
});

app.delete("/api/v1/communities/:slug/members/:username", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const username = param(req, "username");
  const communityId = lookupCommunityId(slug);
  const targetId = lookupAccountId(username);
  communities.removeMember(account.id, slug, username);
  if (communityId && targetId) {
    realtime.evictCommunityMember(communityId, targetId);
    realtime.publishCommunityEvent("community.member.removed", communityId, {
      account_id: targetId,
      username: username.trim().toLowerCase(),
    });
  }
  res.status(204).end();
});

app.post("/api/v1/communities/:slug/join", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  communities.join(account.id, slug);
  const communityId = lookupCommunityId(slug);
  if (communityId) {
    realtime.publishCommunityEvent("community.member.joined", communityId, {
      account_id: account.id,
    });
  }
  res.status(204).end();
});

app.delete("/api/v1/communities/:slug/membership", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const communityId = lookupCommunityId(slug);
  communities.leave(account.id, slug);
  if (communityId) {
    realtime.evictCommunityMember(communityId, account.id);
    realtime.publishCommunityEvent("community.member.left", communityId, {
      account_id: account.id,
    });
  }
  res.status(204).end();
});

app.post("/api/v1/communities/:slug/invitations", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const username = requireString(body, "username");
  const invitation = communities.invite(
    account.id,
    param(req, "slug"),
    username,
  );
  const inviteeId = lookupAccountId(username);
  if (inviteeId) {
    realtime.publishCommunityEvent(
      "community.invitation.created",
      invitation.community_id,
      { ...invitation },
      [inviteeId],
    );
    const notif = notifications.notifyCommunityInvitation(
      account.id,
      inviteeId,
      invitation.community_id,
      invitation.id,
    );
    if (notif) {
      realtime.publishNotificationCreated(notif, responseRequestId(res));
    }
  }
  res.status(201).json(invitation);
});

app.put("/api/v1/communities/:slug/ownership", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const targetUsername = requireString(body, "username");
  const updated = communities.transferOwnership(
    account.id,
    param(req, "slug"),
    targetUsername,
  );
  realtime.publishCommunityEvent(
    "community.ownership.transferred",
    updated.id,
    { ...updated },
  );
  realtime.revalidateCommunityChannelSubscribers(updated.id);
  const newOwnerId = lookupAccountId(targetUsername);
  if (newOwnerId) {
    const notif = notifications.notifyOwnershipTransferred(
      account.id,
      newOwnerId,
      updated.id,
    );
    if (notif) {
      realtime.publishNotificationCreated(notif, responseRequestId(res));
    }
  }
  res.json(updated);
});

app.post("/api/v1/communities/:slug/archive", (req, res) => {
  const account = authenticate(req);
  const updated = communities.archive(account.id, param(req, "slug"));
  realtime.publishCommunityEvent("community.archived", updated.id, {
    ...updated,
  });
  realtime.evictAllCommunitySubscribers(updated.id);
  res.json(updated);
});

app.post("/api/v1/communities/:slug/restore", (req, res) => {
  const account = authenticate(req);
  const updated = communities.restore(account.id, param(req, "slug"));
  realtime.publishCommunityEvent("community.restored", updated.id, {
    ...updated,
  });
  res.json(updated);
});

// Phase 06: Channels, categories, roles, and permission overrides
app.get("/api/v1/communities/:slug/channels", (req, res) => {
  const account = authenticate(req);
  res.json(channels.listChannels(account.id, param(req, "slug")));
});

app.post("/api/v1/communities/:slug/channels", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const categoryIdRaw = optionalString(body, "category_id");
  const channel = channels.createChannel(account.id, param(req, "slug"), {
    name: requireString(body, "name"),
    topic: requireString(body, "topic"),
    kind: validateChannelKind(requireString(body, "kind")),
    category_id: categoryIdRaw !== null ? requireUuid(categoryIdRaw) : null,
    position: requireInteger(body, "position"),
  });
  realtime.publishChannelEvent(
    "channel.created",
    channel.community_id,
    channel.id,
    { ...channel },
  );
  res.status(201).json(channel);
});

app.get("/api/v1/communities/:slug/channels/:channel_id", (req, res) => {
  const account = authenticate(req);
  const channelId = requireUuid(param(req, "channel_id"));
  res.json(channels.getChannel(account.id, param(req, "slug"), channelId));
});

app.put("/api/v1/communities/:slug/channels/:channel_id", (req, res) => {
  const account = authenticate(req);
  const channelId = requireUuid(param(req, "channel_id"));
  const body = jsonBody(req);
  const categoryIdRaw = optionalString(body, "category_id");
  const channel = channels.updateChannel(
    account.id,
    param(req, "slug"),
    channelId,
    {
      name: requireString(body, "name"),
      topic: requireString(body, "topic"),
      category_id: categoryIdRaw !== null ? requireUuid(categoryIdRaw) : null,
      position: requireInteger(body, "position"),
    },
  );
  realtime.publishChannelEvent(
    "channel.updated",
    channel.community_id,
    channel.id,
    { ...channel },
  );
  res.json(channel);
});

app.delete("/api/v1/communities/:slug/channels/:channel_id", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const channelId = requireUuid(param(req, "channel_id"));
  const communityId = lookupCommunityId(slug);
  channels.archiveChannel(account.id, slug, channelId);
  if (communityId) {
    realtime.publishChannelEvent("channel.archived", communityId, channelId, {
      archived: true,
    });
    realtime.revalidateChannelSubscribers(communityId, channelId);
  }
  res.status(204).end();
});

app.post(
  "/api/v1/communities/:slug/channels/:channel_id/restore",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const channelId = requireUuid(param(req, "channel_id"));
    const communityId = lookupCommunityId(slug);
    channels.restoreChannel(account.id, slug, channelId);
    if (communityId) {
      realtime.publishChannelEvent("channel.restored", communityId, channelId, {
        archived: false,
      });
    }
    res.status(204).end();
  },
);

app.post("/api/v1/communities/:slug/categories", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const category = channels.createCategory(
    account.id,
    param(req, "slug"),
    requireString(body, "name"),
    requireInteger(body, "position"),
  );
  realtime.publishChannelEvent(
    "category.created",
    category.community_id,
    null,
    { ...category },
  );
  res.status(201).json(category);
});

app.put("/api/v1/communities/:slug/categories/:category_id", (req, res) => {
  const account = authenticate(req);
  const categoryId = requireUuid(param(req, "category_id"));
  const body = jsonBody(req);
  const category = channels.updateCategory(
    account.id,
    param(req, "slug"),
    categoryId,
    requireString(body, "name"),
    requireInteger(body, "position"),
  );
  realtime.publishChannelEvent(
    "category.updated",
    category.community_id,
    null,
    { ...category },
  );
  res.json(category);
});

app.delete("/api/v1/communities/:slug/categories/:category_id", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const categoryId = requireUuid(param(req, "category_id"));
  const communityId = lookupCommunityId(slug);
  channels.deleteCategory(account.id, slug, categoryId);
  if (communityId) {
    realtime.publishChannelEvent("category.deleted", communityId, null, {
      category_id: categoryId,
    });
  }
  res.status(204).end();
});

app.get("/api/v1/communities/:slug/roles", (req, res) => {
  const account = authenticate(req);
  res.json(channels.listRoles(account.id, param(req, "slug")));
});

app.post("/api/v1/communities/:slug/roles", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const role = channels.createRole(
    account.id,
    param(req, "slug"),
    requireString(body, "name"),
    optionalString(body, "color"),
    requireInteger(body, "position"),
    requireInteger(body, "permissions"),
  );
  realtime.publishChannelEvent("role.created", role.community_id, null, {
    ...role,
  });
  res.status(201).json(role);
});

app.put("/api/v1/communities/:slug/roles/default", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = permissions.updateDefaultRolePermissions(
    account.id,
    param(req, "slug"),
    requireInteger(body, "permissions"),
  );
  realtime.publishChannelEvent("role.default.updated", updated.community_id, null, {
    ...updated.role,
  });
  realtime.revalidateCommunityChannelSubscribers(updated.community_id);
  res.json(updated.role);
});

app.put("/api/v1/communities/:slug/roles/reorder", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  if (!Array.isArray(body.roles)) {
    throw DriftApiError.invalidRequest("field 'roles' must be an array");
  }
  const entries = body.roles.map((item) => {
    if (!isRecord(item)) {
      throw DriftApiError.invalidRequest(
        "each entry in 'roles' must be an object",
      );
    }
    return {
      role_id: requireUuid(requireString(item, "role_id")),
      position: requireInteger(item, "position"),
    };
  });
  const result = permissions.reorderRoles(
    account.id,
    param(req, "slug"),
    entries,
  );
  realtime.publishChannelEvent("role.reordered", result.community_id, null, {
    roles: result.roles,
  });
  realtime.revalidateCommunityChannelSubscribers(result.community_id);
  res.json(result.roles);
});

app.put("/api/v1/communities/:slug/roles/:role_id", (req, res) => {
  const account = authenticate(req);
  const roleId = requireUuid(param(req, "role_id"));
  const body = jsonBody(req);
  const role = channels.updateRole(account.id, param(req, "slug"), roleId, {
    name: requireString(body, "name"),
    color: optionalString(body, "color"),
    position: requireInteger(body, "position"),
    permissions: requireInteger(body, "permissions"),
  });
  realtime.publishChannelEvent("role.updated", role.community_id, null, {
    ...role,
  });
  realtime.revalidateCommunityChannelSubscribers(role.community_id);
  res.json(role);
});

app.delete("/api/v1/communities/:slug/roles/:role_id", (req, res) => {
  const account = authenticate(req);
  const slug = param(req, "slug");
  const roleId = requireUuid(param(req, "role_id"));
  const communityId = lookupCommunityId(slug);
  channels.deleteRole(account.id, slug, roleId);
  if (communityId) {
    realtime.publishChannelEvent("role.deleted", communityId, null, {
      role_id: roleId,
    });
    realtime.revalidateCommunityChannelSubscribers(communityId);
  }
  res.status(204).end();
});

app.get("/api/v1/communities/:slug/roles/:role_id/members", (req, res) => {
  const account = authenticate(req);
  const roleId = requireUuid(param(req, "role_id"));
  res.json(permissions.listRoleMembers(account.id, param(req, "slug"), roleId));
});

app.get("/api/v1/communities/:slug/members/:username/roles", (req, res) => {
  const account = authenticate(req);
  res.json(
    channels.memberRoles(account.id, param(req, "slug"), param(req, "username")),
  );
});

app.put(
  "/api/v1/communities/:slug/members/:username/roles/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const username = param(req, "username");
    const roleId = requireUuid(param(req, "role_id"));
    const communityId = lookupCommunityId(slug);
    channels.assignRole(account.id, slug, username, roleId);
    if (communityId) {
      realtime.publishChannelEvent("role.assigned", communityId, null, {
        username: username.trim().toLowerCase(),
        role_id: roleId,
      });
      realtime.revalidateCommunityChannelSubscribers(communityId);
      const targetId = lookupAccountId(username);
      const role = store.roles.get(roleId);
      if (targetId && role) {
        const notif = notifications.notifyRoleAssigned(
          account.id,
          targetId,
          communityId,
          roleId,
          role.name,
        );
        if (notif) {
          realtime.publishNotificationCreated(notif, responseRequestId(res));
        }
      }
    }
    res.status(204).end();
  },
);

app.delete(
  "/api/v1/communities/:slug/members/:username/roles/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const username = param(req, "username");
    const roleId = requireUuid(param(req, "role_id"));
    const communityId = lookupCommunityId(slug);
    channels.unassignRole(account.id, slug, username, roleId);
    if (communityId) {
      realtime.publishChannelEvent("role.unassigned", communityId, null, {
        username: username.trim().toLowerCase(),
        role_id: roleId,
      });
      realtime.revalidateCommunityChannelSubscribers(communityId);
    }
    res.status(204).end();
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/permissions/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const channelId = requireUuid(param(req, "channel_id"));
    const roleId = requireUuid(param(req, "role_id"));
    const body = jsonBody(req);
    const allow = requireInteger(body, "allow");
    const deny = requireInteger(body, "deny");
    const communityId = lookupCommunityId(slug);
    channels.setChannelOverride(
      account.id,
      slug,
      channelId,
      roleId,
      allow,
      deny,
    );
    if (communityId) {
      realtime.publishChannelEvent(
        "channel.permissions.updated",
        communityId,
        channelId,
        { role_id: roleId, allow, deny },
      );
      realtime.revalidateChannelSubscribers(communityId, channelId);
    }
    res.status(204).end();
  },
);

app.delete(
  "/api/v1/communities/:slug/channels/:channel_id/permissions/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const channelId = requireUuid(param(req, "channel_id"));
    const roleId = requireUuid(param(req, "role_id"));
    const communityId = lookupCommunityId(slug);
    channels.deleteChannelOverride(account.id, slug, channelId, roleId);
    if (communityId) {
      realtime.publishChannelEvent(
        "channel.permissions.reset",
        communityId,
        channelId,
        { role_id: roleId },
      );
      realtime.revalidateChannelSubscribers(communityId, channelId);
    }
    res.status(204).end();
  },
);

// Phase 13: Roles and permission evaluation
app.get("/api/v1/permissions", (req, res) => {
  authenticate(req);
  res.json(permissions.getCatalog());
});

app.get("/api/v1/communities/:slug/permissions/me", (req, res) => {
  const account = authenticate(req);
  const channelRaw = optionalQueryString(req, "channel_id");
  const channelId =
    channelRaw !== undefined && channelRaw !== ""
      ? requireUuid(channelRaw)
      : null;
  if (channelId) {
    res.json(
      permissions.evaluateChannelPermissions(
        account.id,
        param(req, "slug"),
        channelId,
      ),
    );
    return;
  }
  res.json(
    permissions.evaluateWorkspacePermissions(account.id, param(req, "slug")),
  );
});

app.post("/api/v1/communities/:slug/permissions/evaluate", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const channelRaw = optionalString(body, "channel_id");
  const channelId = channelRaw !== null ? requireUuid(channelRaw) : null;
  const username = optionalString(body, "username");
  res.json(
    permissions.checkPermissions(account.id, param(req, "slug"), {
      permissions: body.permissions,
      channelId,
      username,
    }),
  );
});

app.get("/api/v1/communities/:slug/permissions/audit-log", (req, res) => {
  const account = authenticate(req);
  const beforeRaw = optionalQueryString(req, "before");
  const before =
    beforeRaw !== undefined && beforeRaw !== "" ? requireUuid(beforeRaw) : null;
  const limit = parseOptionalIntQuery(req, "limit");
  res.json(
    permissions.getPermissionAuditLog(account.id, param(req, "slug"), {
      before,
      limit,
    }),
  );
});

app.get(
  "/api/v1/communities/:slug/members/:username/permissions",
  (req, res) => {
    const account = authenticate(req);
    const channelRaw = optionalQueryString(req, "channel_id");
    const channelId =
      channelRaw !== undefined && channelRaw !== ""
        ? requireUuid(channelRaw)
        : null;
    if (channelId) {
      res.json(
        permissions.evaluateChannelPermissions(
          account.id,
          param(req, "slug"),
          channelId,
          param(req, "username"),
        ),
      );
      return;
    }
    res.json(
      permissions.evaluateWorkspacePermissions(
        account.id,
        param(req, "slug"),
        param(req, "username"),
      ),
    );
  },
);

app.get(
  "/api/v1/communities/:slug/categories/:category_id/permissions",
  (req, res) => {
    const account = authenticate(req);
    const categoryId = requireUuid(param(req, "category_id"));
    res.json(
      permissions.listCategoryOverrides(
        account.id,
        param(req, "slug"),
        categoryId,
      ),
    );
  },
);

app.put(
  "/api/v1/communities/:slug/categories/:category_id/permissions/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const categoryId = requireUuid(param(req, "category_id"));
    const roleId = requireUuid(param(req, "role_id"));
    const body = jsonBody(req);
    const allow = requireInteger(body, "allow");
    const deny = requireInteger(body, "deny");
    const result = permissions.setCategoryOverride(
      account.id,
      slug,
      categoryId,
      roleId,
      allow,
      deny,
    );
    realtime.publishChannelEvent(
      "category.permissions.updated",
      result.community_id,
      null,
      { category_id: categoryId, ...result.override },
    );
    realtime.revalidateCommunityChannelSubscribers(result.community_id);
    res.json(result.override);
  },
);

app.delete(
  "/api/v1/communities/:slug/categories/:category_id/permissions/:role_id",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const categoryId = requireUuid(param(req, "category_id"));
    const roleId = requireUuid(param(req, "role_id"));
    const result = permissions.deleteCategoryOverride(
      account.id,
      slug,
      categoryId,
      roleId,
    );
    realtime.publishChannelEvent(
      "category.permissions.reset",
      result.community_id,
      null,
      { category_id: categoryId, role_id: roleId },
    );
    realtime.revalidateCommunityChannelSubscribers(result.community_id);
    res.status(204).end();
  },
);

app.get(
  "/api/v1/communities/:slug/channels/:channel_id/permissions",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    res.json(
      permissions.listChannelOverrides(
        account.id,
        param(req, "slug"),
        channelId,
      ),
    );
  },
);

app.get(
  "/api/v1/communities/:slug/channels/:channel_id/permissions/effective",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const targetUsername = optionalQueryString(req, "username") ?? null;
    res.json(
      permissions.evaluateChannelPermissions(
        account.id,
        param(req, "slug"),
        channelId,
        targetUsername,
      ),
    );
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/permissions/members/:username",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const channelId = requireUuid(param(req, "channel_id"));
    const username = param(req, "username");
    const body = jsonBody(req);
    const allow = requireInteger(body, "allow");
    const deny = requireInteger(body, "deny");
    const result = permissions.setChannelMemberOverride(
      account.id,
      slug,
      channelId,
      username,
      allow,
      deny,
    );
    realtime.publishChannelEvent(
      "channel.member_permissions.updated",
      result.community_id,
      channelId,
      { ...result.override },
    );
    realtime.revalidateChannelSubscribers(result.community_id, channelId);
    res.json(result.override);
  },
);

app.delete(
  "/api/v1/communities/:slug/channels/:channel_id/permissions/members/:username",
  (req, res) => {
    const account = authenticate(req);
    const slug = param(req, "slug");
    const channelId = requireUuid(param(req, "channel_id"));
    const username = param(req, "username");
    const result = permissions.deleteChannelMemberOverride(
      account.id,
      slug,
      channelId,
      username,
    );
    realtime.publishChannelEvent(
      "channel.member_permissions.reset",
      result.community_id,
      channelId,
      { account_id: result.account_id, username: username.trim().toLowerCase() },
    );
    realtime.revalidateChannelSubscribers(result.community_id, channelId);
    res.status(204).end();
  },
);

// Phase 07: Messaging and conversations
app.get(
  "/api/v1/communities/:slug/channels/:channel_id/messages",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const beforeRaw = optionalQueryString(req, "before");
    const before = beforeRaw !== undefined ? requireUuid(beforeRaw) : null;
    const limit = parseOptionalIntQuery(req, "limit");
    res.json(
      messages.list(account.id, param(req, "slug"), channelId, before, limit),
    );
  },
);

app.post(
  "/api/v1/communities/:slug/channels/:channel_id/messages",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = jsonBody(req);
    const clientNonce = requireUuid(requireString(body, "client_nonce"));
    const replyRaw = optionalString(body, "reply_to_id");
    const replyToId = replyRaw !== null ? requireUuid(replyRaw) : null;
    let attachmentIds: string[] = [];
    if (body.attachment_ids !== undefined && body.attachment_ids !== null) {
      if (!Array.isArray(body.attachment_ids)) {
        throw DriftApiError.invalidRequest(
          "field 'attachment_ids' must be an array of UUID strings",
        );
      }
      attachmentIds = body.attachment_ids.map((item) => {
        if (typeof item !== "string") {
          throw DriftApiError.invalidRequest(
            "field 'attachment_ids' must contain only UUID strings",
          );
        }
        return requireUuid(item);
      });
    }
    const nonceKey = store.nonceKey(channelId, account.id, clientNonce);
    const wasExisting = store.messagesByNonce.has(nonceKey);
    const message = messages.send(
      account.id,
      param(req, "slug"),
      channelId,
      clientNonce,
      requireString(body, "content"),
      replyToId,
      attachmentIds,
    );
    if (!wasExisting) {
      realtime.publishMessageEvent(
        "message.created",
        message.community_id,
        message.channel_id,
        { ...message },
        responseRequestId(res),
      );
      const generated = notifications.notifyMessageEvents(message);
      for (const notif of generated) {
        realtime.publishNotificationCreated(notif, responseRequestId(res));
      }
    }
    res.status(201).json(message);
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/messages/:message_id",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const messageId = requireUuid(param(req, "message_id"));
    const body = jsonBody(req);
    const message = messages.edit(
      account.id,
      param(req, "slug"),
      channelId,
      messageId,
      requireString(body, "content"),
    );
    realtime.publishMessageEvent(
      "message.updated",
      message.community_id,
      message.channel_id,
      { ...message },
      responseRequestId(res),
    );
    res.json(message);
  },
);

app.delete(
  "/api/v1/communities/:slug/channels/:channel_id/messages/:message_id",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const messageId = requireUuid(param(req, "message_id"));
    const communityId = store.channels.get(channelId)?.community_id ?? null;
    messages.delete(account.id, param(req, "slug"), channelId, messageId);
    if (communityId) {
      realtime.publishMessageEvent(
        "message.deleted",
        communityId,
        channelId,
        {
          id: messageId,
          channel_id: channelId,
          community_id: communityId,
          deleted: true,
          content: "",
        },
        responseRequestId(res),
      );
    }
    res.status(204).end();
  },
);

// Phase 09: Voice and video signaling orchestration
function optionalBoolean(
  body: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const val = body[key];
  if (val === undefined) return undefined;
  if (typeof val !== "boolean") {
    throw DriftApiError.invalidRequest(`field '${key}' must be a boolean`);
  }
  return val;
}

function parseVoiceStateBody(body: Record<string, unknown>): VoiceStateInput {
  return {
    self_muted: optionalBoolean(body, "self_muted"),
    self_deafened: optionalBoolean(body, "self_deafened"),
    video_enabled: optionalBoolean(body, "video_enabled"),
    screen_sharing: optionalBoolean(body, "screen_sharing"),
  };
}

app.get("/api/v1/voice/ice-servers", (req, res) => {
  const account = authenticate(req);
  res.json(voice.getIceConfig(account.id));
});

app.get("/api/v1/communities/:slug/voice/sessions", (req, res) => {
  const account = authenticate(req);
  res.json({
    sessions: voice.listActiveSessions(account.id, param(req, "slug")),
  });
});

app.get(
  "/api/v1/communities/:slug/channels/:channel_id/voice",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const session = voice.getSession(account.id, param(req, "slug"), channelId);
    res.json({ session });
  },
);

app.post(
  "/api/v1/communities/:slug/channels/:channel_id/voice/join",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const initial = isRecord(req.body) ? parseVoiceStateBody(req.body) : {};
    const joined = voice.join(
      account.id,
      param(req, "slug"),
      channelId,
      null,
      initial,
    );
    if (joined.left_previous) {
      realtime.publishVoiceLeave(joined.left_previous);
    }
    realtime.publishVoiceJoin(joined.participant, joined.session.id);
    res.status(200).json({
      session: joined.session,
      participant: joined.participant,
      ice_config: joined.ice_config,
      self_permissions: joined.self_permissions,
    });
  },
);

app.delete(
  "/api/v1/communities/:slug/channels/:channel_id/voice/leave",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const left = voice.leave(account.id, param(req, "slug"), channelId);
    realtime.publishVoiceLeave(left);
    res.status(204).end();
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/voice/state",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = jsonBody(req);
    const updated = voice.updateState(
      account.id,
      channelId,
      parseVoiceStateBody(body),
      param(req, "slug"),
    );
    realtime.publishVoiceParticipantUpdated(updated);
    res.json(updated);
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/voice/participants/:username",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = jsonBody(req);
    const mod: VoiceModerationInput = {
      server_muted: optionalBoolean(body, "server_muted"),
      server_deafened: optionalBoolean(body, "server_deafened"),
      kick: optionalBoolean(body, "kick"),
    };
    const result = voice.moderateParticipant(
      account.id,
      param(req, "slug"),
      channelId,
      param(req, "username"),
      mod,
    );
    if (result.kicked) {
      realtime.notifyVoiceRevoked(
        result.kicked.account_id,
        result.kicked.community_id,
        result.kicked.channel_id,
        "kicked",
      );
      realtime.publishVoiceLeave(result.kicked);
      res.status(204).end();
      return;
    }
    if (result.updated) {
      realtime.publishVoiceParticipantUpdated(result.updated);
      res.json(result.updated);
      return;
    }
    res.status(204).end();
  },
);

// Phase 10: File and media management
app.post(
  "/api/v1/media/upload",
  (req, res, next) => {
    try {
      res.locals.driftAccount = authenticate(req);
      next();
    } catch (err) {
      next(err);
    }
  },
  express.raw({ type: () => true, limit: config.media.maxFileBytes }),
  async (req, res, next) => {
    try {
      const account = res.locals.driftAccount as AccountView;
      const scopeRaw = optionalQueryString(req, "scope");
      if (!scopeRaw) {
        throw DriftApiError.invalidRequest(
          "query parameter 'scope' is required",
        );
      }
      const scope = validateMediaScope(scopeRaw);
      const communitySlug = optionalQueryString(req, "community_slug") ?? null;
      const channelIdRaw = optionalQueryString(req, "channel_id");
      const channelId =
        channelIdRaw !== undefined && channelIdRaw !== ""
          ? requireUuid(channelIdRaw)
          : null;
      const filename =
        optionalQueryString(req, "filename") ??
        req.header("x-drift-filename") ??
        null;
      const uploaded = await media.upload(account.id, {
        scope,
        communitySlug,
        channelId,
        filename,
        contentTypeHeader: req.header("content-type"),
        data: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      });

      if (
        uploaded.scope === "channel_attachment" &&
        uploaded.community_id &&
        uploaded.channel_id
      ) {
        realtime.publishChannelMediaEvent(
          "media.uploaded",
          uploaded.community_id,
          uploaded.channel_id,
          { ...uploaded },
          responseRequestId(res),
        );
      } else if (
        uploaded.scope === "community_asset" &&
        uploaded.community_id
      ) {
        realtime.publishCommunityEvent("media.uploaded", uploaded.community_id, {
          ...uploaded,
        });
      } else {
        realtime.publishUserEvent("media.uploaded", [account.id], {
          ...uploaded,
        });
      }

      res.status(201).json(uploaded);
    } catch (err) {
      next(err);
    }
  },
);

app.get("/api/v1/media/me", (req, res) => {
  const account = authenticate(req);
  res.json(media.listMine(account.id));
});

app.get("/api/v1/media/:media_id", (req, res) => {
  const account = authenticate(req);
  const mediaId = requireUuid(param(req, "media_id"));
  res.json(media.getMetadata(account.id, mediaId));
});

app.post("/api/v1/media/:media_id/sign", (req, res) => {
  const account = authenticate(req);
  const mediaId = requireUuid(param(req, "media_id"));
  res.json(media.signAccess(account.id, mediaId));
});

app.get("/api/v1/media/:media_id/content", async (req, res, next) => {
  try {
    const mediaId = requireUuid(param(req, "media_id"));
    const expires = optionalQueryString(req, "expires");
    const sig = optionalQueryString(req, "sig");
    let viewerId: string | null = null;
    if (req.header("authorization")) {
      viewerId = authenticate(req).id;
    }
    const result = await media.getContent(mediaId, { viewerId, expires, sig });
    res.setHeader("Content-Type", result.record.content_type);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader(
      "Content-Disposition",
      `${result.disposition}; filename="${result.safe_filename}"`,
    );
    res.setHeader("Cache-Control", result.cache_control);
    res.setHeader("Content-Length", String(result.data.length));
    res.status(200).send(result.data);
  } catch (err) {
    next(err);
  }
});

app.delete("/api/v1/media/:media_id", async (req, res, next) => {
  try {
    const account = authenticate(req);
    const mediaId = requireUuid(param(req, "media_id"));
    const deleted = await media.delete(account.id, mediaId);
    if (
      deleted.scope === "channel_attachment" &&
      deleted.community_id &&
      deleted.channel_id
    ) {
      realtime.publishChannelMediaEvent(
        "media.deleted",
        deleted.community_id,
        deleted.channel_id,
        { media_id: deleted.id },
        responseRequestId(res),
      );
    } else if (deleted.scope === "community_asset" && deleted.community_id) {
      realtime.publishCommunityEvent("media.deleted", deleted.community_id, {
        media_id: deleted.id,
      });
    } else {
      realtime.publishUserEvent("media.deleted", [deleted.uploader_id], {
        media_id: deleted.id,
      });
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// Phase 11: Notifications and channel unread state
app.get("/api/v1/notifications/unread", (req, res) => {
  const account = authenticate(req);
  res.json(notifications.getUnreadSummary(account.id));
});

app.get("/api/v1/notifications/settings", (req, res) => {
  const account = authenticate(req);
  res.json(notifications.getSettings(account.id));
});

app.put("/api/v1/notifications/settings", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const updated = notifications.updateSettings(account.id, {
    mentions_enabled: requireBoolean(body, "mentions_enabled"),
    replies_enabled: requireBoolean(body, "replies_enabled"),
    relationships_enabled: requireBoolean(body, "relationships_enabled"),
    invitations_enabled: requireBoolean(body, "invitations_enabled"),
    role_updates_enabled: requireBoolean(body, "role_updates_enabled"),
  });
  realtime.publishUserEvent("notification.settings.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.post("/api/v1/notifications/read-all", (req, res) => {
  const account = authenticate(req);
  const body = isRecord(req.body) ? req.body : {};
  const communitySlug = optionalString(body, "community_slug");
  const channelIdRaw = optionalString(body, "channel_id");
  const channelId = channelIdRaw !== null ? requireUuid(channelIdRaw) : null;
  const result = notifications.markAllRead(account.id, {
    communitySlug,
    channelId,
  });
  realtime.publishUserEvent("notification.read_all", [account.id], result);
  res.json(result);
});

app.put("/api/v1/notifications/mutes/communities/:slug", (req, res) => {
  const account = authenticate(req);
  const updated = notifications.setCommunityMuted(
    account.id,
    param(req, "slug"),
    true,
  );
  realtime.publishUserEvent("notification.settings.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.delete("/api/v1/notifications/mutes/communities/:slug", (req, res) => {
  const account = authenticate(req);
  const updated = notifications.setCommunityMuted(
    account.id,
    param(req, "slug"),
    false,
  );
  realtime.publishUserEvent("notification.settings.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.put("/api/v1/notifications/mutes/channels/:channel_id", (req, res) => {
  const account = authenticate(req);
  const channelId = requireUuid(param(req, "channel_id"));
  const updated = notifications.setChannelMuted(account.id, channelId, true);
  realtime.publishUserEvent("notification.settings.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.delete("/api/v1/notifications/mutes/channels/:channel_id", (req, res) => {
  const account = authenticate(req);
  const channelId = requireUuid(param(req, "channel_id"));
  const updated = notifications.setChannelMuted(account.id, channelId, false);
  realtime.publishUserEvent("notification.settings.updated", [account.id], {
    ...updated,
  });
  res.json(updated);
});

app.get("/api/v1/notifications", (req, res) => {
  const account = authenticate(req);
  const unreadRaw = optionalQueryString(req, "unread_only");
  let unreadOnly = false;
  if (unreadRaw !== undefined && unreadRaw !== "") {
    if (unreadRaw === "true") unreadOnly = true;
    else if (unreadRaw === "false") unreadOnly = false;
    else {
      throw DriftApiError.invalidRequest(
        "query parameter 'unread_only' must be true or false",
      );
    }
  }
  const beforeRaw = optionalQueryString(req, "before");
  const before =
    beforeRaw !== undefined && beforeRaw !== "" ? requireUuid(beforeRaw) : null;
  const limit = parseOptionalIntQuery(req, "limit");
  res.json(notifications.list(account.id, { unreadOnly, before, limit }));
});

app.post("/api/v1/notifications/:notification_id/read", (req, res) => {
  const account = authenticate(req);
  const notificationId = requireUuid(param(req, "notification_id"));
  const updated = notifications.markRead(account.id, notificationId);
  realtime.publishUserEvent("notification.read", [account.id], {
    notification_id: updated.id,
    read_at: updated.read_at,
  });
  res.json(updated);
});

app.delete("/api/v1/notifications/:notification_id", (req, res) => {
  const account = authenticate(req);
  const notificationId = requireUuid(param(req, "notification_id"));
  notifications.delete(account.id, notificationId);
  realtime.publishUserEvent("notification.deleted", [account.id], {
    notification_id: notificationId,
  });
  res.status(204).end();
});

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/read",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = isRecord(req.body) ? req.body : {};
    const msgRaw = optionalString(body, "last_read_message_id");
    const lastReadMessageId = msgRaw !== null ? requireUuid(msgRaw) : null;
    const state = notifications.markChannelRead(
      account.id,
      param(req, "slug"),
      channelId,
      lastReadMessageId,
    );
    realtime.publishUserEvent("channel.read.updated", [account.id], {
      ...state,
    });
    res.json(state);
  },
);

// Phase 12: Search and discovery
function requireQueryString(req: Request, key: string): string {
  const value = optionalQueryString(req, key);
  if (value === undefined) {
    throw DriftApiError.invalidRequest(`query parameter '${key}' is required`);
  }
  return value;
}

function parseSearchTypes(raw: string | undefined): SearchType[] | null {
  if (!raw || raw.trim() === "") return null;
  const parts = raw
    .split(",")
    .map((p) => p.trim().toLowerCase())
    .filter((p) => p.length > 0);
  if (parts.length === 0) return null;
  const allowed = new Set<SearchType>([
    "messages",
    "channels",
    "communities",
    "users",
  ]);
  const result: SearchType[] = [];
  for (const part of parts) {
    if (!allowed.has(part as SearchType)) {
      throw DriftApiError.invalidRequest(
        "query parameter 'types' may only include messages, channels, communities, and users",
      );
    }
    if (!result.includes(part as SearchType)) {
      result.push(part as SearchType);
    }
  }
  return result;
}

function parseCommunitySort(
  raw: string | undefined,
): "relevance" | "members" | "newest" | undefined {
  if (!raw || raw === "") return undefined;
  if (raw === "relevance" || raw === "members" || raw === "newest") {
    return raw;
  }
  throw DriftApiError.invalidRequest(
    "query parameter 'sort' must be relevance, members, or newest",
  );
}

app.get("/api/v1/search", (req, res) => {
  const account = authenticate(req);
  const q = requireQueryString(req, "q");
  const types = parseSearchTypes(optionalQueryString(req, "types"));
  const communitySlug = optionalQueryString(req, "community_slug") ?? null;
  const limit = parseOptionalIntQuery(req, "limit");
  res.json(
    search.unifiedSearch(account.id, q, {
      types,
      communitySlug,
      limit,
    }),
  );
});

app.get("/api/v1/search/messages", (req, res) => {
  const account = authenticate(req);
  const q = requireQueryString(req, "q");
  const communitySlug = optionalQueryString(req, "community_slug") ?? null;
  const channelRaw = optionalQueryString(req, "channel_id");
  const channelId =
    channelRaw !== undefined && channelRaw !== ""
      ? requireUuid(channelRaw)
      : null;
  const authorUsername = optionalQueryString(req, "author_username") ?? null;
  const hasAttRaw = optionalQueryString(req, "has_attachments");
  let hasAttachments: boolean | null = null;
  if (hasAttRaw !== undefined && hasAttRaw !== "") {
    if (hasAttRaw === "true") hasAttachments = true;
    else if (hasAttRaw === "false") hasAttachments = false;
    else {
      throw DriftApiError.invalidRequest(
        "query parameter 'has_attachments' must be true or false",
      );
    }
  }
  const limit = parseOptionalIntQuery(req, "limit");
  const offset = parseOptionalIntQuery(req, "offset");
  res.json(
    search.searchMessages(account.id, q, {
      communitySlug,
      channelId,
      authorUsername,
      hasAttachments,
      limit,
      offset,
    }),
  );
});

app.get("/api/v1/search/channels", (req, res) => {
  const account = authenticate(req);
  const q = requireQueryString(req, "q");
  const communitySlug = optionalQueryString(req, "community_slug") ?? null;
  const kindRaw = optionalQueryString(req, "kind");
  const kind =
    kindRaw !== undefined && kindRaw !== ""
      ? validateChannelKind(kindRaw)
      : null;
  const limit = parseOptionalIntQuery(req, "limit");
  const offset = parseOptionalIntQuery(req, "offset");
  res.json(
    search.searchChannels(account.id, q, {
      communitySlug,
      kind,
      limit,
      offset,
    }),
  );
});

app.get("/api/v1/search/communities", (req, res) => {
  authenticate(req);
  const q = requireQueryString(req, "q");
  const sort = parseCommunitySort(optionalQueryString(req, "sort"));
  const limit = parseOptionalIntQuery(req, "limit");
  const offset = parseOptionalIntQuery(req, "offset");
  res.json(search.searchCommunities(q, { sort, limit, offset }));
});

app.get("/api/v1/discover/communities", (req, res) => {
  authenticate(req);
  const q = optionalQueryString(req, "q") ?? null;
  const sort = parseCommunitySort(optionalQueryString(req, "sort"));
  const limit = parseOptionalIntQuery(req, "limit");
  const offset = parseOptionalIntQuery(req, "offset");
  res.json(search.searchCommunities(q, { sort, limit, offset }));
});

app.get("/api/v1/search/users", (req, res) => {
  const account = authenticate(req);
  const q = requireQueryString(req, "q");
  const limit = parseOptionalIntQuery(req, "limit");
  const offset = parseOptionalIntQuery(req, "offset");
  res.json(search.searchUsers(account.id, q, { limit, offset }));
});

// Phase 14: Moderation and safety
app.get("/api/v1/communities/:slug/moderation/bans", (req, res) => {
  const account = authenticate(req);
  res.json(moderation.listBans(account.id, param(req, "slug")));
});

app.put(
  "/api/v1/communities/:slug/moderation/bans/:username",
  (req, res) => {
    const account = authenticate(req);
    const body = isRecord(req.body) ? req.body : {};
    const reason = optionalString(body, "reason");
    const deleteMessageSeconds =
      body.delete_message_seconds !== undefined &&
      body.delete_message_seconds !== null
        ? requireInteger(body, "delete_message_seconds")
        : null;
    const result = moderation.banMember(
      account.id,
      param(req, "slug"),
      param(req, "username"),
      { reason, deleteMessageSeconds },
    );
    realtime.evictCommunityMember(result.community_id, result.target_id);
    for (const del of result.deleted_messages) {
      realtime.publishMessageEvent(
        "message.deleted",
        result.community_id,
        del.channel_id,
        {
          id: del.message_id,
          channel_id: del.channel_id,
          community_id: result.community_id,
          deleted: true,
          content: "",
        },
        responseRequestId(res),
      );
    }
    realtime.publishCommunityEvent(
      "moderation.member.banned",
      result.community_id,
      { ...result.ban },
    );
    res.json(result.ban);
  },
);

app.delete(
  "/api/v1/communities/:slug/moderation/bans/:username",
  (req, res) => {
    const account = authenticate(req);
    const username = param(req, "username");
    const result = moderation.unbanMember(
      account.id,
      param(req, "slug"),
      username,
    );
    realtime.publishCommunityEvent(
      "moderation.member.unbanned",
      result.community_id,
      {
        account_id: result.target_id,
        username: username.trim().toLowerCase(),
      },
    );
    res.status(204).end();
  },
);

app.get("/api/v1/communities/:slug/moderation/timeouts", (req, res) => {
  const account = authenticate(req);
  res.json(moderation.listTimeouts(account.id, param(req, "slug")));
});

app.put(
  "/api/v1/communities/:slug/moderation/members/:username/timeout",
  (req, res) => {
    const account = authenticate(req);
    const body = jsonBody(req);
    const durationSeconds = requireInteger(body, "duration_seconds");
    const reason = optionalString(body, "reason");
    const result = moderation.timeoutMember(
      account.id,
      param(req, "slug"),
      param(req, "username"),
      durationSeconds,
      reason,
    );
    realtime.evictVoiceMember(result.community_id, result.target_id, "timed_out");
    realtime.publishCommunityEvent(
      "moderation.member.timed_out",
      result.community_id,
      { ...result.timeout },
    );
    res.json(result.timeout);
  },
);

app.delete(
  "/api/v1/communities/:slug/moderation/members/:username/timeout",
  (req, res) => {
    const account = authenticate(req);
    const username = param(req, "username");
    const result = moderation.clearTimeout(
      account.id,
      param(req, "slug"),
      username,
    );
    realtime.publishCommunityEvent(
      "moderation.member.timeout_cleared",
      result.community_id,
      {
        account_id: result.target_id,
        username: username.trim().toLowerCase(),
      },
    );
    res.status(204).end();
  },
);

app.get("/api/v1/communities/:slug/moderation/warnings", (req, res) => {
  const account = authenticate(req);
  const username = optionalQueryString(req, "username") ?? null;
  res.json(moderation.listWarnings(account.id, param(req, "slug"), username));
});

app.post("/api/v1/communities/:slug/moderation/warnings", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const result = moderation.issueWarning(
    account.id,
    param(req, "slug"),
    requireString(body, "username"),
    requireString(body, "reason"),
  );
  realtime.publishUserEvent(
    "moderation.member.warned",
    [result.warning.account_id],
    { ...result.warning },
  );
  res.status(201).json(result.warning);
});

app.delete(
  "/api/v1/communities/:slug/moderation/warnings/:warning_id",
  (req, res) => {
    const account = authenticate(req);
    const warningId = requireUuid(param(req, "warning_id"));
    moderation.deleteWarning(account.id, param(req, "slug"), warningId);
    res.status(204).end();
  },
);

app.put(
  "/api/v1/communities/:slug/channels/:channel_id/slowmode",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = jsonBody(req);
    const result = moderation.setChannelSlowmode(
      account.id,
      param(req, "slug"),
      channelId,
      requireInteger(body, "slowmode_seconds"),
    );
    realtime.publishChannelEvent(
      "channel.updated",
      result.community_id,
      result.channel_id,
      { slowmode_seconds: result.slowmode_seconds },
    );
    res.json(result);
  },
);

app.post(
  "/api/v1/communities/:slug/channels/:channel_id/messages/bulk-delete",
  (req, res) => {
    const account = authenticate(req);
    const channelId = requireUuid(param(req, "channel_id"));
    const body = jsonBody(req);
    if (!Array.isArray(body.message_ids)) {
      throw DriftApiError.invalidRequest(
        "field 'message_ids' must be an array of UUID strings",
      );
    }
    const messageIds = body.message_ids.map((id) => {
      if (typeof id !== "string") {
        throw DriftApiError.invalidRequest(
          "field 'message_ids' must contain only UUID strings",
        );
      }
      return requireUuid(id);
    });
    const reason = optionalString(body, "reason");
    const result = moderation.bulkDeleteMessages(
      account.id,
      param(req, "slug"),
      channelId,
      messageIds,
      reason,
    );
    for (const msgId of result.deleted_ids) {
      realtime.publishMessageEvent(
        "message.deleted",
        result.community_id,
        result.channel_id,
        {
          id: msgId,
          channel_id: result.channel_id,
          community_id: result.community_id,
          deleted: true,
          content: "",
        },
        responseRequestId(res),
      );
    }
    res.json(result);
  },
);

app.get("/api/v1/communities/:slug/moderation/safety-rules", (req, res) => {
  const account = authenticate(req);
  res.json(moderation.getSafetyPolicy(account.id, param(req, "slug")));
});

app.put("/api/v1/communities/:slug/moderation/safety-rules", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const blockAction = validateBlockAction(requireString(body, "block_action"));
  const maxMentionsPerMessage =
    body.max_mentions_per_message === undefined ||
    body.max_mentions_per_message === null
      ? null
      : requireInteger(body, "max_mentions_per_message");
  const updated = moderation.updateSafetyPolicy(account.id, param(req, "slug"), {
    blockedTerms: body.blocked_terms,
    blockAction,
    maxMentionsPerMessage,
  });
  realtime.publishCommunityEvent(
    "moderation.safety_policy.updated",
    updated.community_id,
    { ...updated },
  );
  res.json(updated);
});

app.post("/api/v1/reports", (req, res) => {
  const account = authenticate(req);
  const body = jsonBody(req);
  const report = moderation.submitReport(account.id, {
    targetType: validateReportTargetType(requireString(body, "target_type")),
    targetId: requireUuid(requireString(body, "target_id")),
    communitySlug: optionalString(body, "community_slug"),
    category: validateReportCategory(requireString(body, "category")),
    details: requireString(body, "details"),
  });
  res.status(201).json(report);
});

app.get("/api/v1/reports/mine", (req, res) => {
  const account = authenticate(req);
  res.json(moderation.listMyReports(account.id));
});

app.get("/api/v1/communities/:slug/moderation/reports", (req, res) => {
  const account = authenticate(req);
  const statusRaw = optionalQueryString(req, "status");
  const status =
    statusRaw !== undefined && statusRaw !== ""
      ? validateSafetyReportFilterStatus(statusRaw)
      : null;
  const beforeRaw = optionalQueryString(req, "before");
  const before =
    beforeRaw !== undefined && beforeRaw !== "" ? requireUuid(beforeRaw) : null;
  const limit = parseOptionalIntQuery(req, "limit");
  res.json(
    moderation.listCommunityReports(account.id, param(req, "slug"), {
      status,
      before,
      limit,
    }),
  );
});

app.put(
  "/api/v1/communities/:slug/moderation/reports/:report_id",
  (req, res) => {
    const account = authenticate(req);
    const reportId = requireUuid(param(req, "report_id"));
    const body = jsonBody(req);
    const status = validateReportReviewStatus(requireString(body, "status"));
    const resolutionNote = optionalString(body, "resolution_note");
    const updated = moderation.updateReportStatus(
      account.id,
      param(req, "slug"),
      reportId,
      status,
      resolutionNote,
    );
    res.json(updated);
  },
);

app.get("/api/v1/communities/:slug/moderation/logs", (req, res) => {
  const account = authenticate(req);
  const action = optionalQueryString(req, "action") ?? null;
  const beforeRaw = optionalQueryString(req, "before");
  const before =
    beforeRaw !== undefined && beforeRaw !== "" ? requireUuid(beforeRaw) : null;
  const limit = parseOptionalIntQuery(req, "limit");
  res.json(
    moderation.getModerationLog(account.id, param(req, "slug"), {
      action,
      before,
      limit,
    }),
  );
});

// 404 handler for unknown routes
app.use((_req, res) => {
  res.status(404).json({
    error: {
      code: "not_found",
      message: "route was not found",
    },
  });
});

// Centralized error handler matching DRIFT error envelope
app.use(
  (
    err: unknown,
    _req: Request,
    res: Response,
    _next: NextFunction,
  ): void => {
    if (err instanceof DriftApiError) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
        },
      });
      return;
    }

    if (
      typeof err === "object" &&
      err !== null &&
      "type" in err &&
      (err as { type?: string }).type === "entity.too.large"
    ) {
      res.status(413).json({
        error: {
          code: "payload_too_large",
          message: "request body exceeds maximum allowed size",
        },
      });
      return;
    }

    if (
      err instanceof SyntaxError &&
      typeof err === "object" &&
      err !== null &&
      "status" in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({
        error: {
          code: "invalid_request",
          message: "request body must be valid JSON",
        },
      });
      return;
    }

    console.error("Unhandled DRIFT API error:", err);
    const internal = DriftApiError.internal();
    res.status(internal.status).json({
      error: {
        code: internal.code,
        message: internal.message,
      },
    });
  },
);

const server = app.listen(config.port, config.host, () => {
  console.log(
    JSON.stringify({
      level: "info",
      service: config.serviceName,
      environment: config.environment,
      api_version: API_VERSION,
      bind_address: `${config.host}:${config.port}`,
      realtime_path: "/api/v1/realtime",
      storage: "in-memory",
      message: "DRIFT platform HTTP and WebSocket listener started",
    }),
  );
});

realtime.attach(server);

function shutdown(signal: string): void {
  console.log(
    JSON.stringify({
      level: "info",
      service: config.serviceName,
      signal,
      message: "DRIFT platform shutdown initiated",
    }),
  );
  const timer = setTimeout(() => {
    process.exit(1);
  }, config.shutdownGraceSecs * 1000);
  timer.unref();
  realtime?.shutdown();
  server.close(() => {
    clearTimeout(timer);
    process.exit(0);
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
