//! The IPC substrate: the one place where "how a command is called" is decided (S0-2.2).
//!
//! Before this module existed, every Tauri command was a bare `#[tauri::command]` in
//! `crate::commands`, with its own ad-hoc argument parsing and no shared notion of an encoding or a
//! transfer mode. That was fine for five commands and would not survive the first one that returns
//! a 200 000-node document: the envelope contract (`stackits_contracts::IpcRequest` /
//! `IpcResponse`) existed in Rust and TypeScript, but nothing on the host actually used it.
//!
//! This module is that substrate, and it is deliberately small. Its four submodules answer four
//! separate questions:
//!
//! * [`error`] — what a failure looks like. One alias, `AppResult<T>`, so every command in this
//!   crate returns the S0-1.3 error shape (architecture rule 12) instead of `Result<T, String>`.
//! * [`encoding`] — how a payload is turned into bytes. `json` is complete; `msgpack` and `bincode`
//!   fail with `IPC_ENCODING_NOT_IMPLEMENTED` rather than silently falling back to JSON, because a
//!   silent fallback makes the encoding flag a lie.
//! * [`transfer`] — whether a payload travels in one message or in chunks. Only `inline` is
//!   implemented in M0; `chunked` fails with `IPC_TRANSFER_NOT_IMPLEMENTED` and the chunk type it
//!   will use is already declared.
//! * [`commands`] — the substrate's own commands (`ping`, `echo`, `log_error`), which exist to prove
//!   the substrate end to end before any business command depends on it.
//!
//! ## What is *not* here
//!
//! No document state, no parsing, no dialogs. The substrate is transport plumbing; business
//! commands keep living in [`crate::commands`] and will be migrated onto it one story at a time.
//! `get_app_info` is re-exported from [`crate::commands`] rather than redeclared — see
//! [`commands::get_app_info`] for why a second declaration would break rule 11.
//!
//! ## Frontend mirror
//!
//! The TypeScript half lives in `packages/services/src/ipc/`: `invoke.ts` is the transport,
//! `client.ts` the per-command wrapper. `apps/ui/src/tauri-bridge.ts` is the business-command layer
//! and calls `invoke.ts` instead of `@tauri-apps/api` directly, so there is exactly one place where
//! a rejection becomes an error object.

pub mod commands;
pub mod encoding;
pub mod error;
pub mod transfer;
