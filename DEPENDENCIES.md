# Dependency Register

Direct dependencies declared by the workspace:

| Dependency | Purpose | License | Operational impact | Replacement strategy |
|---|---|---|---|---|
| async-trait | Async object-safe module and persistence contracts | MIT OR Apache-2.0 | Compile-time abstraction | Native async trait where object-safety constraints permit |
| axum | Versioned HTTP routing and request handling | MIT | HTTP server runtime | Replace the HTTP adapter while preserving route contracts |
| serde | Typed event and API serialization | MIT OR Apache-2.0 | Serialization at API/event boundaries | Another standards-based serialization layer |
| serde_json | JSON payload and API encoding | MIT OR Apache-2.0 | JSON serialization | Alternate JSON implementation behind contracts |
| sqlx | PostgreSQL pool, parameter binding, transactions, and migrations | MIT OR Apache-2.0 | Database connectivity and startup migrations | Another PostgreSQL driver behind Database contracts |
| thiserror | Typed error implementations | MIT OR Apache-2.0 | Compile-time | Implement standard error traits directly |
| tokio | Async runtime, networking, signals, synchronization, and task execution | MIT | Core process runtime | Replace runtime only through an explicit architecture decision |
| tokio-util | Cooperative cancellation tokens | MIT | Background task and shutdown lifecycle | Runtime-native cancellation abstraction |
| tower | HTTP service utilities used by router tests and middleware ecosystem | MIT | HTTP middleware/test integration | Axum-compatible service middleware |
| tracing | Structured instrumentation API | MIT | Runtime instrumentation | Replace instrumentation facade |
| tracing-subscriber | Subscriber, filtering, JSON formatting | MIT OR Apache-2.0 | Process logging backend | Replace subscriber implementation |
| uuid | Request, event, and platform identifier generation | MIT OR Apache-2.0 | Identifier generation | Another standards-compliant UUID implementation |

No external communication platform is a runtime dependency. The dependency list is a direct-dependency register, not a substitute for a transitive license or vulnerability report. Run cargo tree, cargo audit, and license review before production release. Re-evaluate dependency versions and licenses whenever the workspace changes.

Cargo.lock must be generated and committed only after a clean verified build. The Phase 01 checksum discrepancy remains an open integrity gate; do not hand-edit or bypass registry checksum validation.
