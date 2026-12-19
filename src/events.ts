import crypto from "node:crypto";

export interface PlatformEvent {
  id: string;
  sequence: number;
  topic: string;
  timestamp: string;
  correlation_id: string | null;
  payload: Record<string, unknown>;
}

const MAX_BUFFER_SIZE = 1024;

/**
 * Bounded process-local event bus matching Phase 02 delivery guarantees.
 * Does not persist events or guarantee delivery across restarts.
 */
export class EventBus {
  private sequence = 0;
  private readonly buffer: PlatformEvent[] = [];
  private readonly listeners = new Set<(event: PlatformEvent) => void>();

  public publish(
    topic: string,
    correlationId: string | null,
    payload: Record<string, unknown>,
  ): PlatformEvent {
    this.sequence += 1;
    const event: PlatformEvent = {
      id: crypto.randomUUID(),
      sequence: this.sequence,
      topic,
      timestamp: new Date().toISOString(),
      correlation_id: correlationId,
      payload,
    };
    this.buffer.push(event);
    if (this.buffer.length > MAX_BUFFER_SIZE) {
      this.buffer.shift();
    }
    for (const listener of this.listeners) {
      listener(event);
    }
    return event;
  }

  public subscribe(listener: (event: PlatformEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
