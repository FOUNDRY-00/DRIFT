import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MANAGE_COMMUNITY,
  MANAGE_MESSAGES,
  SEND_MESSAGES,
  VIEW_CHANNEL,
  evaluateChannelPermissionInStore,
} from "./channels.js";
import type { MediaConfig } from "./config.js";
import { DriftApiError } from "./errors.js";
import {
  InMemoryStore,
  MediaObjectRecord,
  MediaScope,
} from "./store.js";

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

const IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const ALLOWED_MIME_TYPES = new Set([
  ...IMAGE_MIME_TYPES,
  "application/pdf",
  "text/plain",
  "audio/mpeg",
  "audio/ogg",
  "video/mp4",
  "video/webm",
]);

export interface MediaView {
  id: string;
  scope: MediaScope;
  uploader_id: string;
  community_id: string | null;
  channel_id: string | null;
  message_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  download_url: string;
  url_expires_at: string;
  created_at: string;
}

export interface MediaListView {
  items: MediaView[];
  used_bytes: number;
  quota_bytes: number;
}

export interface SignedUrlView {
  media_id: string;
  download_url: string;
  expires_at: string;
  ttl_secs: number;
}

export interface MediaContentResult {
  record: MediaObjectRecord;
  data: Buffer;
  disposition: "inline" | "attachment";
  safe_filename: string;
  cache_control: string;
}

/**
 * Replaceable object storage contract. Phase 10 ships LocalDiskObjectStorage;
 * distributed deployments can substitute an S3-compatible/MinIO adapter behind
 * this interface without changing authorization, signing, or API logic.
 */
export interface ObjectStorageAdapter {
  put(objectKey: string, data: Buffer): Promise<void>;
  get(objectKey: string): Promise<Buffer | null>;
  delete(objectKey: string): Promise<void>;
}

const OBJECT_KEY_REGEX = /^[0-9a-f]{2}\/[0-9a-f-]{36}$/;

export class LocalDiskObjectStorage implements ObjectStorageAdapter {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
    fs.mkdirSync(this.baseDir, { recursive: true, mode: 0o700 });
  }

  private resolveSafePath(objectKey: string): string {
    if (!OBJECT_KEY_REGEX.test(objectKey)) {
      throw DriftApiError.invalidRequest("invalid storage object key");
    }
    const resolved = path.resolve(this.baseDir, objectKey);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw DriftApiError.invalidRequest("storage path outside boundary");
    }
    return resolved;
  }

  public async put(objectKey: string, data: Buffer): Promise<void> {
    const targetPath = this.resolveSafePath(objectKey);
    const dir = path.dirname(targetPath);
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmpPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
    await fs.promises.writeFile(tmpPath, data, { mode: 0o600 });
    await fs.promises.rename(tmpPath, targetPath);
  }

  public async get(objectKey: string): Promise<Buffer | null> {
    const targetPath = this.resolveSafePath(objectKey);
    try {
      return await fs.promises.readFile(targetPath);
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "ENOENT"
      ) {
        return null;
      }
      throw err;
    }
  }

  public async delete(objectKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(objectKey);
    try {
      await fs.promises.unlink(targetPath);
    } catch (err) {
      if (
        typeof err === "object" &&
        err !== null &&
        "code" in err &&
        (err as { code?: string }).code === "ENOENT"
      ) {
        return;
      }
      throw err;
    }
  }
}

export function validateMediaScope(value: string): MediaScope {
  if (
    value === "avatar" ||
    value === "channel_attachment" ||
    value === "community_asset"
  ) {
    return value;
  }
  throw DriftApiError.invalidRequest(
    "media scope must be avatar, channel_attachment, or community_asset",
  );
}

function normalizeContentType(header: string | undefined): string {
  if (!header) return "";
  return header.split(";")[0].trim().toLowerCase();
}

function sanitizeFilename(raw: string | null | undefined): string {
  if (!raw) return "attachment";
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "attachment";
  let cleaned = "";
  for (let i = 0; i < base.length; i++) {
    const ch = base[i];
    const code = base.charCodeAt(i);
    if (
      code < 0x20 ||
      code === 0x7f ||
      ch === '"' ||
      ch === "'" ||
      ch === ";" ||
      ch === "\r" ||
      ch === "\n"
    ) {
      continue;
    }
    cleaned += ch;
  }
  cleaned = cleaned.trim().replace(/^\.+/, "");
  if (cleaned.length === 0) return "attachment";
  return cleaned.slice(0, 120);
}

function asciiHeaderFilename(filename: string): string {
  const safe = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  return safe.length > 0 ? safe : "attachment";
}

function isValidUtf8Text(data: Buffer): boolean {
  for (let i = 0; i < data.length; i++) {
    if (data[i] === 0) return false;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(data);
    return true;
  } catch {
    return false;
  }
}

function matchesMagicBytes(mime: string, data: Buffer): boolean {
  if (data.length === 0) return false;
  switch (mime) {
    case "image/png":
      return (
        data.length >= 8 &&
        data[0] === 0x89 &&
        data[1] === 0x50 &&
        data[2] === 0x4e &&
        data[3] === 0x47 &&
        data[4] === 0x0d &&
        data[5] === 0x0a &&
        data[6] === 0x1a &&
        data[7] === 0x0a
      );
    case "image/jpeg":
      return (
        data.length >= 3 &&
        data[0] === 0xff &&
        data[1] === 0xd8 &&
        data[2] === 0xff
      );
    case "image/gif": {
      if (data.length < 6) return false;
      const sig = data.subarray(0, 6).toString("ascii");
      return sig === "GIF87a" || sig === "GIF89a";
    }
    case "image/webp":
      return (
        data.length >= 12 &&
        data.subarray(0, 4).toString("ascii") === "RIFF" &&
        data.subarray(8, 12).toString("ascii") === "WEBP"
      );
    case "application/pdf":
      return (
        data.length >= 5 &&
        data.subarray(0, 5).toString("ascii") === "%PDF-"
      );
    case "text/plain":
      return isValidUtf8Text(data);
    case "audio/mpeg":
      return (
        data.length >= 3 &&
        (data.subarray(0, 3).toString("ascii") === "ID3" ||
          (data[0] === 0xff && (data[1] & 0xe0) === 0xe0))
      );
    case "audio/ogg":
      return (
        data.length >= 4 &&
        data.subarray(0, 4).toString("ascii") === "OggS"
      );
    case "video/mp4":
      return (
        data.length >= 12 &&
        data.subarray(4, 8).toString("ascii") === "ftyp"
      );
    case "video/webm":
      return (
        data.length >= 4 &&
        data[0] === 0x1a &&
        data[1] === 0x45 &&
        data[2] === 0xdf &&
        data[3] === 0xa3
      );
    default:
      return false;
  }
}

function extractImageDimensions(
  mime: string,
  data: Buffer,
): { width: number | null; height: number | null } {
  if (mime === "image/png" && data.length >= 24) {
    const chunkType = data.subarray(12, 16).toString("ascii");
    if (chunkType === "IHDR") {
      const width = data.readUInt32BE(16);
      const height = data.readUInt32BE(20);
      if (width > 0 && height > 0 && width <= 32768 && height <= 32768) {
        return { width, height };
      }
    }
  }
  if (mime === "image/gif" && data.length >= 10) {
    const width = data.readUInt16LE(6);
    const height = data.readUInt16LE(8);
    if (width > 0 && height > 0 && width <= 32768 && height <= 32768) {
      return { width, height };
    }
  }
  return { width: null, height: null };
}

function validateSlug(slugInput: string): string {
  const slug = slugInput.trim().toLowerCase();
  if (
    slug.length < 3 ||
    slug.length > 48 ||
    !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)
  ) {
    throw DriftApiError.invalidRequest("workspace slug is invalid");
  }
  return slug;
}

export class MediaService {
  private readonly store: InMemoryStore;
  private readonly config: MediaConfig;
  private readonly storage: ObjectStorageAdapter;

  constructor(
    store: InMemoryStore,
    config: MediaConfig,
    storage?: ObjectStorageAdapter,
  ) {
    this.store = store;
    this.config = config;
    this.storage = storage ?? new LocalDiskObjectStorage(config.storageDir);
  }

  private notFound(): DriftApiError {
    return DriftApiError.notFound("media resource was not found");
  }

  private forbidden(message = "media operation is not permitted"): DriftApiError {
    return DriftApiError.forbidden(message);
  }

  private sign(mediaId: string, expiresUnix: number): string {
    const payload = `${mediaId}:${expiresUnix}`;
    return crypto
      .createHmac("sha256", this.config.signingSecret)
      .update(payload)
      .digest("base64url");
  }

  private verifySignature(
    mediaId: string,
    expiresStr: string,
    sig: string,
  ): number | null {
    if (!/^\d+$/.test(expiresStr) || sig.length === 0 || sig.length > 128) {
      return null;
    }
    const expiresUnix = Number.parseInt(expiresStr, 10);
    if (!Number.isFinite(expiresUnix)) return null;
    const nowUnix = Math.floor(Date.now() / 1000);
    if (expiresUnix < nowUnix) return null;
    const expected = this.sign(mediaId, expiresUnix);
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(sig, "utf8");
    if (a.length !== b.length) return null;
    if (!crypto.timingSafeEqual(a, b)) return null;
    return expiresUnix;
  }

  public createSignedUrl(mediaId: string): SignedUrlView {
    const expiresUnix =
      Math.floor(Date.now() / 1000) + this.config.signedUrlTtlSecs;
    const sig = this.sign(mediaId, expiresUnix);
    return {
      media_id: mediaId,
      download_url: `/api/v1/media/${mediaId}/content?expires=${expiresUnix}&sig=${sig}`,
      expires_at: new Date(expiresUnix * 1000).toISOString(),
      ttl_secs: this.config.signedUrlTtlSecs,
    };
  }

  private toView(record: MediaObjectRecord): MediaView {
    const signed = this.createSignedUrl(record.id);
    return {
      id: record.id,
      scope: record.scope,
      uploader_id: record.uploader_id,
      community_id: record.community_id,
      channel_id: record.channel_id,
      message_id: record.message_id,
      filename: record.original_filename,
      content_type: record.content_type,
      size_bytes: record.size_bytes,
      sha256: record.sha256,
      width: record.width,
      height: record.height,
      download_url: signed.download_url,
      url_expires_at: signed.expires_at,
      created_at: record.created_at,
    };
  }

  public usedBytesForAccount(accountId: string): number {
    let total = 0;
    for (const rec of this.store.mediaObjects.values()) {
      if (rec.uploader_id === accountId && rec.deleted_at === null) {
        total += rec.size_bytes;
      }
    }
    return total;
  }

  private canReadMedia(record: MediaObjectRecord, viewerId: string): boolean {
    if (record.deleted_at !== null) return false;
    if (record.uploader_id === viewerId) return true;

    if (record.scope === "channel_attachment") {
      if (!record.community_id || !record.channel_id) return false;
      return evaluateChannelPermissionInStore(
        this.store,
        record.community_id,
        record.channel_id,
        viewerId,
        VIEW_CHANNEL,
      );
    }

    if (record.scope === "community_asset") {
      if (!record.community_id) return false;
      const community = this.store.communities.get(record.community_id);
      if (!community || community.status === "deleted") return false;
      if (community.visibility === "public" && community.status === "active") {
        return true;
      }
      return this.store.communityMembers.has(
        this.store.memberKey(record.community_id, viewerId),
      );
    }

    // avatar visibility follows profile visibility & bilateral blocks
    if (this.store.isBlockedEitherWay(viewerId, record.uploader_id)) {
      return false;
    }
    const owner = this.store.accounts.get(record.uploader_id);
    if (!owner || owner.status !== "active") return false;
    const privacy = this.store.privacy.get(record.uploader_id);
    if (!privacy || privacy.profile_visibility === "private") return false;
    if (privacy.profile_visibility === "friends") {
      return this.store.isFriend(viewerId, record.uploader_id);
    }
    return true;
  }

  public async upload(
    uploaderId: string,
    input: {
      scope: MediaScope;
      communitySlug: string | null;
      channelId: string | null;
      filename: string | null;
      contentTypeHeader: string | undefined;
      data: Buffer;
    },
  ): Promise<MediaView> {
    if (!Buffer.isBuffer(input.data) || input.data.length === 0) {
      throw DriftApiError.invalidRequest("upload body must not be empty");
    }
    if (input.data.length > this.config.maxFileBytes) {
      throw new DriftApiError(
        413,
        "payload_too_large",
        `uploaded file exceeds maximum size of ${this.config.maxFileBytes} bytes`,
      );
    }

    const mime = normalizeContentType(input.contentTypeHeader);
    if (!ALLOWED_MIME_TYPES.has(mime)) {
      throw DriftApiError.invalidRequest(
        "content type is not supported by DRIFT media storage",
      );
    }
    if (
      (input.scope === "avatar" || input.scope === "community_asset") &&
      !IMAGE_MIME_TYPES.has(mime)
    ) {
      throw DriftApiError.invalidRequest(
        "avatar and community_asset uploads must be png, jpeg, gif, or webp images",
      );
    }
    if (input.scope === "avatar" && input.data.length > MAX_AVATAR_BYTES) {
      throw new DriftApiError(
        413,
        "payload_too_large",
        `avatar uploads must not exceed ${MAX_AVATAR_BYTES} bytes`,
      );
    }
    if (!matchesMagicBytes(mime, input.data)) {
      throw DriftApiError.invalidRequest(
        "uploaded file contents do not match declared Content-Type",
      );
    }

    let communityId: string | null = null;
    let channelId: string | null = null;

    if (input.scope === "channel_attachment") {
      if (!input.communitySlug || !input.channelId) {
        throw DriftApiError.invalidRequest(
          "channel_attachment uploads require community_slug and channel_id",
        );
      }
      const slug = validateSlug(input.communitySlug);
      const resolvedCommunityId = this.store.communityIdBySlug.get(slug);
      if (!resolvedCommunityId) throw this.notFound();
      const community = this.store.communities.get(resolvedCommunityId);
      const channel = this.store.channels.get(input.channelId);
      if (
        !community ||
        community.status !== "active" ||
        !channel ||
        channel.community_id !== community.id ||
        channel.archived
      ) {
        throw this.notFound();
      }
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          community.id,
          channel.id,
          uploaderId,
          VIEW_CHANNEL,
        )
      ) {
        throw this.notFound();
      }
      if (channel.kind === "voice") {
        throw DriftApiError.invalidRequest(
          "attachments cannot be uploaded to voice channels",
        );
      }
      if (
        !evaluateChannelPermissionInStore(
          this.store,
          community.id,
          channel.id,
          uploaderId,
          SEND_MESSAGES,
        ) ||
        (channel.kind === "announcement" &&
          !evaluateChannelPermissionInStore(
            this.store,
            community.id,
            channel.id,
            uploaderId,
            MANAGE_MESSAGES,
          ))
      ) {
        throw this.forbidden("missing permission to upload attachments here");
      }
      if (this.store.getActiveTimeout(community.id, uploaderId)) {
        throw this.forbidden("member is currently timed out in this workspace");
      }
      communityId = community.id;
      channelId = channel.id;
    } else if (input.scope === "community_asset") {
      if (!input.communitySlug) {
        throw DriftApiError.invalidRequest(
          "community_asset uploads require community_slug",
        );
      }
      const slug = validateSlug(input.communitySlug);
      const resolvedCommunityId = this.store.communityIdBySlug.get(slug);
      if (!resolvedCommunityId) throw this.notFound();
      const community = this.store.communities.get(resolvedCommunityId);
      if (!community || community.status !== "active") throw this.notFound();
      const cm = this.store.communityMembers.get(
        this.store.memberKey(community.id, uploaderId),
      );
      if (!cm) throw this.notFound();
      if (community.owner_id !== uploaderId) {
        let allowed = cm.role === "admin";
        if (!allowed) {
          for (const role of this.store.roles.values()) {
            if (role.community_id !== community.id) continue;
            const assigned =
              role.is_default ||
              this.store.memberRoles.has(
                this.store.memberRoleKey(community.id, uploaderId, role.id),
              );
            if (assigned && (role.permissions & MANAGE_COMMUNITY) !== 0) {
              allowed = true;
              break;
            }
          }
        }
        if (!allowed) {
          throw this.forbidden("missing MANAGE_COMMUNITY permission");
        }
      }
      communityId = community.id;
    }

    const usedBytes = this.usedBytesForAccount(uploaderId);
    if (usedBytes + input.data.length > this.config.userQuotaBytes) {
      throw DriftApiError.conflict(
        "storage_quota_exceeded",
        "account media storage quota exceeded",
      );
    }

    const id = crypto.randomUUID();
    const objectKey = `${id.slice(0, 2)}/${id}`;
    const sha256 = crypto.createHash("sha256").update(input.data).digest("hex");
    const filename = sanitizeFilename(input.filename);
    const { width, height } = extractImageDimensions(mime, input.data);

    await this.storage.put(objectKey, input.data);

    const record: MediaObjectRecord = {
      id,
      object_key: objectKey,
      scope: input.scope,
      uploader_id: uploaderId,
      community_id: communityId,
      channel_id: channelId,
      message_id: null,
      original_filename: filename,
      content_type: mime,
      size_bytes: input.data.length,
      sha256,
      width,
      height,
      created_at: new Date().toISOString(),
      deleted_at: null,
    };
    this.store.mediaObjects.set(record.id, record);

    this.store.recordAudit({
      scope: "media",
      action: "media.uploaded",
      actor_id: uploaderId,
      target_id: record.id,
      community_id: communityId,
      channel_id: channelId,
      metadata: {
        scope: record.scope,
        content_type: record.content_type,
        size_bytes: record.size_bytes,
      },
    });

    return this.toView(record);
  }

  public getMetadata(viewerId: string, mediaId: string): MediaView {
    const record = this.store.mediaObjects.get(mediaId);
    if (!record || !this.canReadMedia(record, viewerId)) {
      throw this.notFound();
    }
    return this.toView(record);
  }

  public signAccess(viewerId: string, mediaId: string): SignedUrlView {
    const record = this.store.mediaObjects.get(mediaId);
    if (!record || !this.canReadMedia(record, viewerId)) {
      throw this.notFound();
    }
    return this.createSignedUrl(record.id);
  }

  public listMine(accountId: string): MediaListView {
    const items: MediaView[] = [];
    let usedBytes = 0;
    for (const rec of this.store.mediaObjects.values()) {
      if (rec.uploader_id !== accountId || rec.deleted_at !== null) continue;
      items.push(this.toView(rec));
      usedBytes += rec.size_bytes;
    }
    items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    return {
      items,
      used_bytes: usedBytes,
      quota_bytes: this.config.userQuotaBytes,
    };
  }

  public async getContent(
    mediaId: string,
    auth: {
      viewerId: string | null;
      expires: string | undefined;
      sig: string | undefined;
    },
  ): Promise<MediaContentResult> {
    const record = this.store.mediaObjects.get(mediaId);
    if (!record || record.deleted_at !== null) {
      throw this.notFound();
    }

    let remainingTtl = 0;
    if (auth.expires !== undefined && auth.sig !== undefined) {
      const expiresUnix = this.verifySignature(mediaId, auth.expires, auth.sig);
      if (expiresUnix === null) {
        throw DriftApiError.unauthorized(
          "invalid_signature",
          "signed media URL is invalid or expired",
        );
      }
      remainingTtl = Math.max(0, expiresUnix - Math.floor(Date.now() / 1000));
    } else if (auth.viewerId !== null) {
      if (!this.canReadMedia(record, auth.viewerId)) {
        throw this.notFound();
      }
    } else {
      throw DriftApiError.unauthorized();
    }

    const data = await this.storage.get(record.object_key);
    if (!data) {
      throw this.notFound();
    }

    const isImage = IMAGE_MIME_TYPES.has(record.content_type);
    const cacheControl =
      record.scope === "channel_attachment" || remainingTtl === 0
        ? "private, no-store"
        : `private, max-age=${Math.min(remainingTtl, 300)}`;

    return {
      record,
      data,
      disposition: isImage ? "inline" : "attachment",
      safe_filename: asciiHeaderFilename(record.original_filename),
      cache_control: cacheControl,
    };
  }

  public async delete(
    actorId: string,
    mediaId: string,
  ): Promise<MediaObjectRecord> {
    const record = this.store.mediaObjects.get(mediaId);
    if (!record || record.deleted_at !== null) {
      throw this.notFound();
    }

    let allowed = record.uploader_id === actorId;
    if (!allowed && record.scope === "channel_attachment" && record.community_id && record.channel_id) {
      allowed =
        evaluateChannelPermissionInStore(
          this.store,
          record.community_id,
          record.channel_id,
          actorId,
          VIEW_CHANNEL,
        ) &&
        evaluateChannelPermissionInStore(
          this.store,
          record.community_id,
          record.channel_id,
          actorId,
          MANAGE_MESSAGES,
        );
    } else if (!allowed && record.scope === "community_asset" && record.community_id) {
      const community = this.store.communities.get(record.community_id);
      allowed = Boolean(community && community.owner_id === actorId);
    }

    if (!allowed) {
      throw this.canReadMedia(record, actorId)
        ? this.forbidden()
        : this.notFound();
    }

    record.deleted_at = new Date().toISOString();
    await this.storage.delete(record.object_key);

    this.store.recordAudit({
      scope: "media",
      action: "media.deleted",
      actor_id: actorId,
      target_id: record.id,
      community_id: record.community_id,
      channel_id: record.channel_id,
      metadata: {
        scope: record.scope,
        size_bytes: record.size_bytes,
      },
    });

    return record;
  }

  public validateMessageAttachments(
    uploaderId: string,
    communityId: string,
    channelId: string,
    attachmentIds: string[],
  ): string[] {
    if (attachmentIds.length > MAX_ATTACHMENTS_PER_MESSAGE) {
      throw DriftApiError.invalidRequest(
        `a message may include at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments`,
      );
    }
    const unique = [...new Set(attachmentIds.map((id) => id.toLowerCase()))];
    for (const id of unique) {
      const rec = this.store.mediaObjects.get(id);
      if (
        !rec ||
        rec.deleted_at !== null ||
        rec.scope !== "channel_attachment" ||
        rec.community_id !== communityId ||
        rec.channel_id !== channelId ||
        rec.uploader_id !== uploaderId
      ) {
        throw DriftApiError.invalidRequest(
          "attachment must be an active channel_attachment uploaded by you in this channel",
        );
      }
      if (rec.message_id !== null) {
        throw DriftApiError.conflict(
          "attachment_already_linked",
          "attachment is already linked to another message",
        );
      }
    }
    return unique;
  }

  public linkAttachmentsToMessage(
    attachmentIds: string[],
    messageId: string,
  ): void {
    for (const id of attachmentIds) {
      const rec = this.store.mediaObjects.get(id);
      if (rec) rec.message_id = messageId;
    }
  }

  public viewsForMessage(attachmentIds: string[]): MediaView[] {
    const views: MediaView[] = [];
    for (const id of attachmentIds) {
      const rec = this.store.mediaObjects.get(id);
      if (rec && rec.deleted_at === null) {
        views.push(this.toView(rec));
      }
    }
    return views;
  }
}
