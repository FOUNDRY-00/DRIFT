# Dependency Register

Direct dependencies declared by the workspace:

| Dependency | Purpose | License | Operational impact | Replacement strategy |
|---|---|---|---|---|
| thiserror | Typed error implementations | MIT OR Apache-2.0 | Compile-time | Implement standard error traits directly |
| tracing | Structured instrumentation API | MIT | Runtime instrumentation | Replace instrumentation facade |
| tracing-subscriber | Subscriber, filtering, JSON formatting | MIT | Process logging backend | Replace subscriber implementation |
| uuid | UUID generation and parsing | MIT OR Apache-2.0 | Identifier generation | Another standards-compliant UUID implementation |

Review transitive dependencies with cargo tree and cargo audit before production release. Re-evaluate license compatibility whenever dependencies change.

No external communication platform is a runtime dependency. Cargo.lock must be generated and committed after a verified clean build.
