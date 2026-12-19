export class DriftApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "DriftApiError";
    this.status = status;
    this.code = code;
  }

  static invalidRequest(message: string): DriftApiError {
    return new DriftApiError(400, "invalid_request", message);
  }

  static unauthorized(
    code = "invalid_session",
    message = "session is invalid or expired",
  ): DriftApiError {
    return new DriftApiError(401, code, message);
  }

  static forbidden(message = "operation is not permitted"): DriftApiError {
    return new DriftApiError(403, "forbidden", message);
  }

  static notFound(message = "resource was not found"): DriftApiError {
    return new DriftApiError(404, "not_found", message);
  }

  static conflict(code: string, message: string): DriftApiError {
    return new DriftApiError(409, code, message);
  }

  static tooManyRequests(code: string, message: string): DriftApiError {
    return new DriftApiError(429, code, message);
  }

  static serviceUnavailable(
    code = "service_unavailable",
    message = "service is temporarily overloaded or draining",
  ): DriftApiError {
    return new DriftApiError(503, code, message);
  }

  static internal(): DriftApiError {
    return new DriftApiError(
      500,
      "internal_error",
      "the request could not be completed",
    );
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function requireString(
  body: Record<string, unknown>,
  field: string,
): string {
  const value = body[field];
  if (typeof value !== "string") {
    throw DriftApiError.invalidRequest(`field '${field}' must be a string`);
  }
  return value;
}

export function requireBoolean(
  body: Record<string, unknown>,
  field: string,
): boolean {
  const value = body[field];
  if (typeof value !== "boolean") {
    throw DriftApiError.invalidRequest(`field '${field}' must be a boolean`);
  }
  return value;
}

export function requireInteger(
  body: Record<string, unknown>,
  field: string,
): number {
  const value = body[field];
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw DriftApiError.invalidRequest(`field '${field}' must be an integer`);
  }
  return value;
}

export function optionalString(
  body: Record<string, unknown>,
  field: string,
): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw DriftApiError.invalidRequest(
      `field '${field}' must be a string or null`,
    );
  }
  return value;
}

export function isValidUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    value,
  );
}

export function requireUuid(
  value: string,
  message = "identifier must be a valid UUID",
): string {
  if (!isValidUuid(value)) {
    throw DriftApiError.invalidRequest(message);
  }
  return value.toLowerCase();
}

export function hasControlChars(
  value: string,
  allowNewlineAndTab = false,
): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (allowNewlineAndTab && (code === 0x0a || code === 0x09)) {
      continue;
    }
    if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      return true;
    }
  }
  return false;
}

export function charCount(value: string): number {
  return Array.from(value).length;
}
