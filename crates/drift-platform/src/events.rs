//! Versioned in-process event envelopes and fan-out.

use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use thiserror::Error;
use tokio::sync::broadcast;
use uuid::Uuid;

/// Stable event envelope shared by platform modules.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct EventEnvelope {
    /// Unique event identity.
    pub event_id: Uuid,
    /// Envelope schema version, independent of API version.
    pub schema_version: u16,
    /// Monotonically increasing sequence within this process.
    pub sequence: u64,
    /// Namespaced event type, such as platform.http.request.completed.
    pub event_type: String,
    /// Unix timestamp in milliseconds.
    pub occurred_at_unix_ms: u64,
    /// Optional request or workflow correlation identity.
    pub correlation_id: Option<Uuid>,
    /// Event-specific, versioned JSON payload.
    pub payload: Value,
}

/// Result of publishing an event to the current process subscribers.
#[derive(Clone, Debug, PartialEq)]
pub struct PublishReceipt {
    /// The immutable event that was published.
    pub envelope: EventEnvelope,
    /// Number of active subscribers that received the event.
    pub subscriber_count: usize,
}

/// Failures that prevent an event from being published.
#[derive(Debug, Error, Eq, PartialEq)]
pub enum EventError {
    /// Event type is empty or exceeds the supported length.
    #[error("event type must contain between 1 and 128 bytes")]
    InvalidEventType,
    /// The process-local sequence counter has exhausted its integer range.
    #[error("event sequence counter exhausted")]
    SequenceExhausted,
}

struct EventBusInner {
    sender: broadcast::Sender<EventEnvelope>,
    sequence: AtomicU64,
}

/// Cloneable in-process event bus.
///
/// This is deliberately process-local and non-durable. It provides bounded
/// fan-out to live subscribers; it is not a message broker or an event store.
/// Durable delivery and an outbox belong with a later persistence design.
#[derive(Clone)]
pub struct EventBus {
    inner: Arc<EventBusInner>,
}

impl Default for EventBus {
    fn default() -> Self {
        Self::with_capacity(1_024)
    }
}

impl EventBus {
    /// Create an event bus with a bounded subscriber buffer.
    #[must_use]
    pub fn with_capacity(capacity: usize) -> Self {
        let (sender, _) = broadcast::channel(capacity.max(1));
        Self {
            inner: Arc::new(EventBusInner {
                sender,
                sequence: AtomicU64::new(0),
            }),
        }
    }

    /// Subscribe to future events.
    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<EventEnvelope> {
        self.inner.sender.subscribe()
    }

    /// Publish a validated event and report how many subscribers received it.
    ///
    /// No-subscriber publication is a successful no-op for fan-out purposes;
    /// callers must not interpret this bus as durable storage.
    ///
    /// # Errors
    ///
    /// Returns an error for an invalid event type or exhausted sequence space.
    pub fn publish(
        &self,
        event_type: impl Into<String>,
        correlation_id: Option<Uuid>,
        payload: Value,
    ) -> Result<PublishReceipt, EventError> {
        let event_type = event_type.into();
        if event_type.trim().is_empty() || event_type.len() > 128 {
            return Err(EventError::InvalidEventType);
        }

        let sequence = loop {
            let current = self.inner.sequence.load(Ordering::Relaxed);
            let next = current
                .checked_add(1)
                .ok_or(EventError::SequenceExhausted)?;
            if self
                .inner
                .sequence
                .compare_exchange_weak(current, next, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok()
            {
                break next;
            }
        };
        let occurred_at_unix_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
            .min(u128::from(u64::MAX)) as u64;
        let envelope = EventEnvelope {
            event_id: Uuid::new_v4(),
            schema_version: 1,
            sequence,
            event_type,
            occurred_at_unix_ms,
            correlation_id,
            payload,
        };
        let subscriber_count = self.inner.sender.send(envelope.clone()).unwrap_or(0);
        Ok(PublishReceipt {
            envelope,
            subscriber_count,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn publishes_ordered_correlated_events() {
        let bus = EventBus::default();
        let mut receiver = bus.subscribe();
        let correlation_id = Uuid::new_v4();
        let first = bus.publish("test.created", Some(correlation_id), json!({"id": 1}));
        let second = bus.publish("test.updated", Some(correlation_id), json!({"id": 1}));
        assert_eq!(
            first.as_ref().map(|receipt| receipt.envelope.sequence),
            Ok(1)
        );
        assert_eq!(
            second.as_ref().map(|receipt| receipt.envelope.sequence),
            Ok(2)
        );
        let received = receiver.recv().await;
        assert_eq!(
            received.ok().map(|event| event.correlation_id),
            Some(Some(correlation_id))
        );
    }

    #[test]
    fn rejects_empty_event_names() {
        assert_eq!(
            EventBus::default().publish("  ", None, Value::Null).err(),
            Some(EventError::InvalidEventType)
        );
    }
}
