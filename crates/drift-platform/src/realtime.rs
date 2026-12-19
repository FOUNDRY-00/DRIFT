//! Process-local realtime presence coordination and fan-out primitives.
//!
//! Callers must authenticate sessions and authorize audiences before forwarding
//! events. Account identifiers passed to this hub must come from verified sessions.

use std::{
    collections::HashMap,
    sync::{atomic::{AtomicU64, Ordering}, Arc},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use thiserror::Error;
use tokio::sync::{broadcast, Mutex};
use uuid::Uuid;

/// Maximum concurrent realtime sessions tracked for one account.
pub const MAX_SESSIONS_PER_ACCOUNT: usize = 16;
/// Maximum length of user-authored activity text.
pub const MAX_ACTIVITY_LENGTH: usize = 128;
/// Capacity of each subscriber's bounded event queue.
pub const REALTIME_EVENT_CAPACITY: usize = 512;

/// A user's effective realtime presence state.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PresenceState {
    /// At least one authenticated client session is active.
    Online,
    /// The user is present but not actively interacting.
    Idle,
    /// The user is online but has requested quiet notifications.
    DoNotDisturb,
    /// No authenticated client session remains.
    Offline,
}

/// A point-in-time presence projection.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct PresenceSnapshot {
    /// Account whose presence is represented.
    pub account_id: Uuid,
    /// Effective state across all active sessions.
    pub state: PresenceState,
    /// Optional user-authored activity text.
    pub activity: Option<String>,
    /// Monotonically increasing process-local revision.
    pub revision: u64,
    /// Unix timestamp in milliseconds when this projection changed.
    pub updated_at_ms: u64,
    /// Number of authenticated sessions currently connected.
    pub active_sessions: usize,
}

/// A realtime event emitted by the hub.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RealtimeEvent {
    /// Presence projection changed.
    PresenceChanged {
        /// Globally unique event identifier.
        event_id: Uuid,
        /// Monotonic sequence within this process.
        sequence: u64,
        /// Updated projection.
        presence: PresenceSnapshot,
    },
}

/// Errors returned by the process-local realtime hub.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum RealtimeError {
    /// The account has reached the concurrent session limit.
    #[error("account has reached the concurrent realtime session limit")]
    SessionLimit,
    /// Activity text is too long or contains only whitespace.
    #[error("activity must contain between 1 and 128 characters")]
    InvalidActivity,
    /// The requested session is not registered.
    #[error("realtime session was not found")]
    SessionNotFound,
}

#[derive(Clone, Debug)]
struct SessionRecord;

#[derive(Clone, Debug)]
struct AccountPresence {
    sessions: HashMap<Uuid, SessionRecord>,
    state: PresenceState,
    activity: Option<String>,
    revision: u64,
    updated_at_ms: u64,
}

impl AccountPresence {
    fn snapshot(&self, account_id: Uuid) -> PresenceSnapshot {
        PresenceSnapshot {
            account_id,
            state: self.state,
            activity: self.activity.clone(),
            revision: self.revision,
            updated_at_ms: self.updated_at_ms,
            active_sessions: self.sessions.len(),
        }
    }
}

/// Thread-safe process-local registry for authenticated realtime sessions.
///
/// This first transport-independent foundation does not claim cross-process
/// delivery. A shared adapter and durable recovery are separate Phase 08 gates.
#[derive(Clone)]
pub struct RealtimeHub {
    accounts: Arc<Mutex<HashMap<Uuid, AccountPresence>>>,
    events: broadcast::Sender<RealtimeEvent>,
    sequence: Arc<AtomicU64>,
}

impl Default for RealtimeHub {
    fn default() -> Self {
        let (events, _) = broadcast::channel(REALTIME_EVENT_CAPACITY);
        Self {
            accounts: Arc::new(Mutex::new(HashMap::new())),
            events,
            sequence: Arc::new(AtomicU64::new(0)),
        }
    }
}

impl RealtimeHub {
    /// Subscribe to the bounded process-local event stream.
    #[must_use]
    pub fn subscribe(&self) -> broadcast::Receiver<RealtimeEvent> {
        self.events.subscribe()
    }

    /// Register one authenticated client session; duplicate registration is idempotent.
    ///
    /// The caller must derive account_id from a verified server-side session.
    ///
    /// # Errors
    /// Returns SessionLimit when the account has too many distinct sessions.
    pub async fn connect(
        &self,
        account_id: Uuid,
        session_id: Uuid,
    ) -> Result<PresenceSnapshot, RealtimeError> {
        let snapshot = {
            let mut accounts = self.accounts.lock().await;
            let account = accounts.entry(account_id).or_insert_with(|| AccountPresence {
                sessions: HashMap::new(),
                state: PresenceState::Online,
                activity: None,
                revision: 0,
                updated_at_ms: unix_time_ms(),
            });
            if !account.sessions.contains_key(&session_id)
                && account.sessions.len() >= MAX_SESSIONS_PER_ACCOUNT
            {
                return Err(RealtimeError::SessionLimit);
            }
            if account.sessions.contains_key(&session_id) {
                return Ok(account.snapshot(account_id));
            }
            let was_connected = !account.sessions.is_empty();
            account.sessions.insert(session_id, SessionRecord);
            if !was_connected {
                account.state = PresenceState::Online;
            }
            account.revision = account.revision.saturating_add(1);
            account.updated_at_ms = unix_time_ms();
            account.snapshot(account_id)
        };
        self.publish(snapshot.clone());
        Ok(snapshot)
    }

    /// Refresh an authenticated session heartbeat without changing user state.
    ///
    /// # Errors
    /// Returns SessionNotFound when the session has not been registered.
    pub async fn heartbeat(
        &self,
        account_id: Uuid,
        session_id: Uuid,
    ) -> Result<PresenceSnapshot, RealtimeError> {
        let mut accounts = self.accounts.lock().await;
        let account = accounts.get_mut(&account_id).ok_or(RealtimeError::SessionNotFound)?;
        if !account.sessions.contains_key(&session_id) {
            return Err(RealtimeError::SessionNotFound);
        }
        account.updated_at_ms = unix_time_ms();
        Ok(account.snapshot(account_id))
    }

    /// Update the account-wide state and optional activity text.
    ///
    /// Offline is derived from the absence of sessions and cannot be set by a client.
    ///
    /// # Errors
    /// Returns SessionNotFound for an unknown session and InvalidActivity for bad text.
    pub async fn set_presence(
        &self,
        account_id: Uuid,
        session_id: Uuid,
        state: PresenceState,
        activity: Option<&str>,
    ) -> Result<PresenceSnapshot, RealtimeError> {
        if state == PresenceState::Offline {
            return Err(RealtimeError::SessionNotFound);
        }
        let activity = match activity {
            Some(value) => {
                let normalized = value.trim();
                if normalized.is_empty() || normalized.chars().count() > MAX_ACTIVITY_LENGTH {
                    return Err(RealtimeError::InvalidActivity);
                }
                Some(normalized.to_owned())
            }
            None => None,
        };
        let snapshot = {
            let mut accounts = self.accounts.lock().await;
            let account = accounts.get_mut(&account_id).ok_or(RealtimeError::SessionNotFound)?;
            if !account.sessions.contains_key(&session_id) {
                return Err(RealtimeError::SessionNotFound);
            }
            account.state = state;
            account.activity = activity;
            account.revision = account.revision.saturating_add(1);
            account.updated_at_ms = unix_time_ms();
            account.snapshot(account_id)
        };
        self.publish(snapshot.clone());
        Ok(snapshot)
    }

    /// Remove a disconnected session; offline is emitted only after the final device leaves.
    ///
    /// # Errors
    /// Returns SessionNotFound when the session was already removed.
    pub async fn disconnect(
        &self,
        account_id: Uuid,
        session_id: Uuid,
    ) -> Result<PresenceSnapshot, RealtimeError> {
        let snapshot = {
            let mut accounts = self.accounts.lock().await;
            let account = accounts.get_mut(&account_id).ok_or(RealtimeError::SessionNotFound)?;
            if account.sessions.remove(&session_id).is_none() {
                return Err(RealtimeError::SessionNotFound);
            }
            if account.sessions.is_empty() {
                account.state = PresenceState::Offline;
                account.activity = None;
            }
            account.revision = account.revision.saturating_add(1);
            account.updated_at_ms = unix_time_ms();
            let is_offline = account.sessions.is_empty();
            let snapshot = account.snapshot(account_id);
            if is_offline {
                accounts.remove(&account_id);
            }
            snapshot
        };
        self.publish(snapshot.clone());
        Ok(snapshot)
    }

    /// Read the currently tracked process-local projection.
    pub async fn get(&self, account_id: Uuid) -> Option<PresenceSnapshot> {
        let accounts = self.accounts.lock().await;
        accounts.get(&account_id).map(|account| account.snapshot(account_id))
    }

    fn publish(&self, presence: PresenceSnapshot) {
        let sequence = self.sequence.fetch_add(1, Ordering::Relaxed).saturating_add(1);
        let _ = self.events.send(RealtimeEvent::PresenceChanged {
            event_id: Uuid::new_v4(),
            sequence,
            presence,
        });
    }
}

fn unix_time_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn remains_online_until_last_device_disconnects() {
        let hub = RealtimeHub::default();
        let account = Uuid::new_v4();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();

        assert_eq!(hub.connect(account, first).await.map(|p| p.active_sessions), Ok(1));
        assert_eq!(hub.connect(account, second).await.map(|p| p.active_sessions), Ok(2));
        assert_eq!(hub.disconnect(account, first).await.map(|p| p.state), Ok(PresenceState::Online));
        assert_eq!(hub.disconnect(account, second).await.map(|p| p.state), Ok(PresenceState::Offline));
        assert!(hub.get(account).await.is_none());
    }

    #[tokio::test]
    async fn rejects_unregistered_sessions_and_invalid_activity() {
        let hub = RealtimeHub::default();
        let account = Uuid::new_v4();
        let session = Uuid::new_v4();
        assert_eq!(hub.heartbeat(account, session).await, Err(RealtimeError::SessionNotFound));
        assert!(hub.connect(account, session).await.is_ok());
        assert_eq!(
            hub.set_presence(account, session, PresenceState::Idle, Some("  ")).await,
            Err(RealtimeError::InvalidActivity)
        );
    }

    #[tokio::test]
    async fn publishes_revisioned_presence_events() {
        let hub = RealtimeHub::default();
        let mut receiver = hub.subscribe();
        let connected = hub.connect(Uuid::new_v4(), Uuid::new_v4()).await;
        assert!(connected.is_ok());
        assert!(matches!(
            receiver.recv().await,
            Ok(RealtimeEvent::PresenceChanged { sequence: 1, .. })
        ));
    }
}
