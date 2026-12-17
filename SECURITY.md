# Security Policy

## Reporting

Do not publish exploitable vulnerabilities in public issues. Use GitHub private vulnerability reporting when enabled for this repository. A dedicated security contact must be established before public production launch.

## Foundation controls

- Unsafe Rust is forbidden at workspace lint level.
- Clippy unwrap_used, expect_used, and panic lints are denied.
- Configuration parsing is typed and validated.
- Invalid Unicode environment values fail closed and disclose only the variable name.
- Secrets are excluded from the current configuration model.
- CI has read-only repository permissions.

## Secure development requirements

Every module must document trust boundaries, sensitive data, authorization assumptions, error disclosure, dependency risk, and tests. Never log credentials, session tokens, private message content, or secret configuration values.

## Scope limitations

This foundation is not an authentication system, secrets manager, encryption implementation, or production security review. Those require explicit designs in their respective phases.
