use std::env;
use std::fs;
use std::path::Path;

use zed::settings::LspSettings;
use zed_extension_api::{self as zed, serde_json, LanguageServerId, Result};

/// The language server and its runner are bundled into single CommonJS files at
/// build time (`server/dist/*.cjs`) and embedded into the extension WASM so the
/// extension works from Zed's per-extension work directory.
const SERVER_BUNDLE: &[u8] = include_bytes!("../server/dist/easylog-server.cjs");
const RUNNER_BUNDLE: &[u8] = include_bytes!("../server/dist/easylog-runner.cjs");
const WORKER_BUNDLE: &[u8] = include_bytes!("../server/dist/easylog-worker.cjs");
const SERVER_FILE_NAME: &str = "easylog-server.cjs";
const RUNNER_FILE_NAME: &str = "easylog-runner.cjs";
const WORKER_FILE_NAME: &str = "easylog-worker.cjs";

struct EasyLogExtension {
    cached_node_path: Option<String>,
    cached_server_path: Option<String>,
}

impl EasyLogExtension {
    fn node_path(&mut self, worktree: &zed::Worktree) -> Result<String> {
        if let Some(path) = &self.cached_node_path {
            return Ok(path.clone());
        }

        // Prefer the Node runtime managed by Zed. Fall back to Node from the
        // worktree's shell environment if Zed's runtime cannot be located.
        let path = zed::node_binary_path().or_else(|zed_error| {
            worktree.which("node").ok_or_else(|| {
                format!(
                    "Unable to locate Node.js ({zed_error}). Install Node.js 20 or newer or make it available in PATH."
                )
            })
        })?;

        self.cached_node_path = Some(path.clone());
        Ok(path)
    }

    /// Write the embedded server bundles into the extension's work directory
    /// (the WASI current directory) and return the path to the server entry.
    fn prepare_server(&mut self) -> Result<String> {
        if let Some(path) = &self.cached_server_path {
            if Path::new(path).is_file() {
                return Ok(path.clone());
            }
        }

        let work_dir = env::current_dir()
            .map_err(|err| format!("failed to resolve extension work directory: {err}"))?;

        let runner_path = work_dir.join(RUNNER_FILE_NAME);
        let worker_path = work_dir.join(WORKER_FILE_NAME);
        let server_path = work_dir.join(SERVER_FILE_NAME);

        write_if_changed(&runner_path, RUNNER_BUNDLE)?;
        write_if_changed(&worker_path, WORKER_BUNDLE)?;
        write_if_changed(&server_path, SERVER_BUNDLE)?;

        let server_path = server_path.to_string_lossy().into_owned();
        self.cached_server_path = Some(server_path.clone());
        Ok(server_path)
    }

    fn settings(
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Option<LspSettings> {
        LspSettings::for_worktree(language_server_id.as_ref(), worktree).ok()
    }

    fn settings_json(
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Option<serde_json::Value> {
        Self::settings(language_server_id, worktree).and_then(|settings| settings.settings)
    }
}

fn write_if_changed(path: &Path, contents: &[u8]) -> Result<()> {
    if let Ok(existing) = fs::read(path) {
        if existing == contents {
            return Ok(());
        }
    }

    fs::write(path, contents)
        .map_err(|err| format!("failed to write '{}': {err}", path.display()))
}

impl zed::Extension for EasyLogExtension {
    fn new() -> Self {
        Self {
            cached_node_path: None,
            cached_server_path: None,
        }
    }

    fn language_server_command(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<zed::Command> {
        let mut node = self.node_path(worktree)?;
        let mut args = vec![self.prepare_server()?];
        let mut env: Vec<(String, String)> = Vec::new();

        // Honor `lsp.easylog.binary.{path,arguments,env}` so users can
        // point at a different Node.js runtime or tweak the launch environment.
        if let Some(binary) = Self::settings(language_server_id, worktree)
            .and_then(|settings| settings.binary)
        {
            if let Some(path) = binary.path {
                if !path.trim().is_empty() {
                    node = path;
                }
            }
            if let Some(arguments) = binary.arguments {
                if !arguments.is_empty() {
                    args = arguments;
                }
            }
            if let Some(variables) = binary.env {
                env = variables.into_iter().collect();
            }
        }

        Ok(zed::Command {
            command: node,
            args,
            env,
        })
    }

    fn language_server_initialization_options(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        // Tell the shared server that Zed can show value output as LSP inlay
        // hints, whose displayed label can itself be hovered for the rich
        // dialog. VS Code keeps using diagnostics and its own hover provider.
        let mut settings = Self::settings_json(language_server_id, worktree)
            .unwrap_or_else(|| serde_json::Value::Object(serde_json::Map::new()));
        match &mut settings {
            serde_json::Value::Object(map) => {
                map.insert("inlineHints".to_string(), serde_json::Value::Bool(true));
            }
            other => {
                let mut map = serde_json::Map::new();
                map.insert("inlineHints".to_string(), serde_json::Value::Bool(true));
                if !other.is_null() {
                    map.insert("settings".to_string(), other.take());
                }
                settings = serde_json::Value::Object(map);
            }
        }
        Ok(Some(settings))
    }

    fn language_server_workspace_configuration(
        &mut self,
        language_server_id: &LanguageServerId,
        worktree: &zed::Worktree,
    ) -> Result<Option<serde_json::Value>> {
        Ok(Self::settings_json(language_server_id, worktree))
    }
}

zed::register_extension!(EasyLogExtension);
