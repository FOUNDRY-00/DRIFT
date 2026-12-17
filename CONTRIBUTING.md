# Contributing to DRIFT

## Workflow

1. Create a focused branch from main.
2. Keep changes within a named phase and module boundary.
3. Add or update tests for behavior changes.
4. Update architecture and operational documentation when contracts change.
5. Run formatting, lint, and tests before opening a pull request.

## Required checks

    cargo fmt --all -- --check
    cargo clippy --workspace --all-targets --all-features -- -D clippy::all
    cargo test --workspace --all-features

## Code standards

- Use stable Rust and workspace-managed dependency versions.
- Do not commit secrets, local environment files, build output, or credentials.
- Avoid panics in production paths; return typed errors.
- Document public APIs.
- Document dependency purpose, license, and operational impact.
- Never mark a phase complete without recorded build and test evidence.
