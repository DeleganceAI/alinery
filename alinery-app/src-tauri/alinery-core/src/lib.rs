// alinery-core: shared pure logic for tasks, sessions, config, harnesses, paths.
// Used by alinery-app, alineryd, and mcp.

pub mod attachments;
pub mod backup;
pub mod board;
pub mod credential_sync;
pub mod daemon_launch;
pub mod execution;
pub mod fs_atomic;
pub mod git;
pub mod git_actions;
pub mod hosted_inference;
pub mod http;
pub mod legacy_daemon;
pub mod lockfile;
pub mod log;
pub mod message;
pub mod older_alinery;
pub mod paths;
pub mod playbook;
pub mod protocol;
pub mod repo_ownership;
pub mod rpc_chunk;
pub mod session_actions;
pub mod session_name;
pub mod settings;
pub mod shared;
pub mod task;
pub mod task_creation;
pub mod task_drafts;
pub mod telemetry;
pub mod types;

/// The local daemon socket: a unix-domain socket on unix, and Windows' AF_UNIX socket
/// (`uds_windows`) on Windows, which has the same `connect`, `Read` and `Write` shape.
#[cfg(unix)]
pub use std::os::unix::net::UnixStream;
#[cfg(windows)]
pub use uds_windows::UnixStream;

// Re-exports for convenience
pub use backup::*;
pub use daemon_launch::*;
pub use execution::*;
pub use fs_atomic::{create_dir_owner_only, write_bytes_atomic, write_owner_only_bytes};
pub use git::*;
pub use hosted_inference::{
    ensure_hosted_inference_for_spawn, ensure_hosted_inference_for_spawn_at, ensure_hosted_pot_for_spawn, ensure_hosted_pot_for_spawn_at, hosted_models_yml_unavailable,
    hosted_team_id, inference_expires_at, inference_path, inference_spawn_cache_fresh, is_hosted_model, minted_catalog_if_unexpired, models_yml_path, pairing_config_dir,
    parse_hosted_catalog_body, parse_hosted_error, parse_inference_session_body, render_models_yml, revoke_hosted_inference, sync_hosted_inference, sync_hosted_pot,
    wipe_hosted_files, write_hosted_models_yml, write_inference_file, HostedApiError, HostedCatalog, HostedModel, HOSTED_MODEL_UNAVAILABLE,
};
pub use legacy_daemon::*;
pub use lockfile::*;
pub use log::*;
pub use message::*;
pub use paths::*;
pub use playbook::*;
pub use protocol::*;
pub use rpc_chunk::*;
pub use session_name::*;
pub use settings::*;
pub use shared::*;
pub use task::*;
pub use task_creation::*;
pub use telemetry::*;
pub use types::*;
