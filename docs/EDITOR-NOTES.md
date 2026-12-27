# Editor notes, start/stop, configuration, and tips

[← Back to README](../README.md)

## Start and stop: per file or globally

EasyLog exposes exactly four explicit actions with the same names in both editors:

| Action | What it does |
| --- | --- |
| **Start on Current File** | Run the current file and clear any stop override on it. |
| **Stop on Current File** | Stop running the current file and clear its output. |
| **Start Globally** | Run every file now and clear all per-file overrides. |
| **Stop Globally** | Stop every file and clear all per-file overrides. |

All four are **idempotent**: running the same action twice is harmless. The state model is a global switch plus an optional per-file override:

- A per-file override wins over the global switch, so **Start on Current File** also works while EasyLog is stopped globally.
- **Start Globally** and **Stop Globally** reset every per-file override, so a previous stop never acts like a lock against a global start, and a previous start override never survives a global stop.
- Stopping clears inline output, cancels pending timers/results, and stops runner processes. Edits while stopped produce no output.

State lives outside the editors, so it persists across restarts **and is shared between Zed and VS Code**:

- `~/.easylog/paused/<hash>` — one marker per file whose first line is `start` or `stop`. Old markers from the previous toggle version are treated as `stop`.
- `~/.easylog/disabled` — present while the global switch is stopped.

### Zed tasks

Zed 1.33's extension API cannot register new entries in the command palette, so EasyLog's four actions are provided as **Zed tasks**. Press `cmd-shift-p`, run **`task: spawn`**, and pick one of the exact four labels:

- `EasyLog: Start on Current File`
- `EasyLog: Stop on Current File`
- `EasyLog: Start Globally`
- `EasyLog: Stop Globally`

The tasks are defined in `~/.config/zed/tasks.json` and call `bin/easylog-toggle`, a small Node.js CLI in this repository. They work on macOS, Windows, and Linux: Zed runs `node` and passes `$ZED_FILE` as a separate argument, so no shell, `shasum`, or special quoting is needed. On a new machine, add them yourself (on this machine they are already configured). If the repository is not at `/absolute/path/to/easylog`, update the path. On Windows, forward slashes work too, e.g. `C:/Users/you/easylog/bin/easylog-toggle`. If `node` is not on your `PATH`, use the absolute path to your Node.js executable as `command` (Zed's own Node runtime works).

```json
[
  {
    "label": "EasyLog: Start on Current File",
    "command": "node",
    "args": ["/absolute/path/to/easylog/bin/easylog-toggle", "start-file", "$ZED_FILE"],
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Stop on Current File",
    "command": "node",
    "args": ["/absolute/path/to/easylog/bin/easylog-toggle", "stop-file", "$ZED_FILE"],
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Start Globally",
    "command": "node",
    "args": ["/absolute/path/to/easylog/bin/easylog-toggle", "start-global"],
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "show_summary": false,
    "show_command": false
  },
  {
    "label": "EasyLog: Stop Globally",
    "command": "node",
    "args": ["/absolute/path/to/easylog/bin/easylog-toggle", "stop-global"],
    "reveal": "never",
    "hide": "always",
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "show_summary": false,
    "show_command": false
  }
]
```

To bypass the task picker, bind the four tasks directly in `~/.config/zed/keymap.json` (pick shortcuts you do not already use). The snippet uses macOS modifiers; on Windows and Linux use `ctrl-alt-shift-1` through `ctrl-alt-shift-4` instead:

```json
[
  {
    "context": "Workspace",
    "bindings": {
      "cmd-alt-shift-1": ["task::Spawn", { "task_name": "EasyLog: Start on Current File" }],
      "cmd-alt-shift-2": ["task::Spawn", { "task_name": "EasyLog: Stop on Current File" }],
      "cmd-alt-shift-3": ["task::Spawn", { "task_name": "EasyLog: Start Globally" }],
      "cmd-alt-shift-4": ["task::Spawn", { "task_name": "EasyLog: Stop Globally" }]
    }
  }
]
```

### VS Code

All four commands appear directly in the Command Palette (`cmd-shift-p` / `ctrl-shift-p`):

- **`EasyLog: Start on Current File`** — `easylog.startCurrentFile`
- **`EasyLog: Stop on Current File`** — `easylog.stopCurrentFile`
- **`EasyLog: Start Globally`** — `easylog.startGlobal`
- **`EasyLog: Stop Globally`** — `easylog.stopGlobal`

Optional keyboard shortcuts in `keybindings.json`:

```json
[
  { "key": "cmd+alt+shift+1", "command": "easylog.startCurrentFile" },
  { "key": "cmd+alt+shift+2", "command": "easylog.stopCurrentFile" },
  { "key": "cmd+alt+shift+3", "command": "easylog.startGlobal" },
  { "key": "cmd+alt+shift+4", "command": "easylog.stopGlobal" }
]
```

### Terminal

The same state can be controlled from any shell. The CLI is what the Zed tasks call:

```sh
node /path/to/easylog/bin/easylog-toggle start-file /absolute/path/to/file.ts
node /path/to/easylog/bin/easylog-toggle stop-file /absolute/path/to/file.ts
node /path/to/easylog/bin/easylog-toggle start-global
node /path/to/easylog/bin/easylog-toggle stop-global
```

On macOS and Linux the script is also executable directly (`/path/to/easylog/bin/easylog-toggle start-file …`). On Windows use `node C:\path\to\easylog\bin\easylog-toggle start-file C:\path\to\file.ts`.

All front ends share `~/.easylog/paused/` and `~/.easylog/disabled`, so starting or stopping a file from Zed is immediately seen by VS Code and vice versa. `EASYLOG_PAUSE_DIR` and `EASYLOG_DISABLED_FILE` override the marker locations.

## Editor notes: Zed

- **Inline values are LSP inlay hints.** The EasyLog Zed adapter starts the shared server in inlay-hint mode. Value-only lines are published as inlay hints whose label is the compact preview and whose tooltip is the full Markdown dialog. Hover the displayed hint after the line to open it.
- **Errors are inline diagnostics** with red ranges and Problems panel entries; the diagnostic popup includes **Copy Diagnostic**.
- Keep both `"diagnostics": { "inline": { "enabled": true } }` and `"inlay_hints": { "enabled": true }` in Zed settings. With inlay hints disabled, only errors are shown inline.
- **Zed starts the server with Node.js.** The Rust extension locates Zed's managed Node runtime via `zed::node_binary_path()`, falling back to `node` from the worktree shell environment, and writes the embedded server, runner, and fallback-worker bundles into the extension's work directory.
- **Start/stop actions are tasks** (`bin/easylog-toggle`), as described above.
- **To keep EasyLog installed but disabled for some languages**, exclude it from the language server list:

  ```json
  {
    "languages": {
      "JavaScript": { "language_servers": ["!easylog", "..."] },
      "TypeScript": { "language_servers": ["!easylog", "..."] },
      "TSX": { "language_servers": ["!easylog", "..."] },
      "Python": { "language_servers": ["!easylog", "..."] },
      "Lua": { "language_servers": ["!easylog", "..."] },
      "C": { "language_servers": ["!easylog", "..."] },
      "C++": { "language_servers": ["!easylog", "..."] }
    }
  }
  ```

## Editor notes: VS Code

- **Inline previews are drawn after the line** as decorations, and errors get red underlines plus Problems panel entries.
- **Hover the source line** to open the Markdown dialog. Hovering the preview text itself does nothing because VS Code does not dispatch hover events to virtual text drawn after a line.
- **Value previews are intentionally not published as diagnostics.** VS Code's built-in marker hover would otherwise render the value's raw message next to the EasyLog dialog and show every logged value twice. Value lines still have the inline preview, rich hover dialog, and copy action, but they do not appear in the Problems panel.
- **Errors use VS Code's native diagnostic hover** (with **EasyLog: Copy full output** in the Quick Fix menu) and are not also shown through the custom hover provider, so errors are never duplicated either. The Problems panel lists errors only.
- **Server logs** appear in the **EasyLog** output channel (`View → Output → EasyLog`).
- **Workspace trust:** EasyLog executes the open file, so it is disabled in Restricted Mode; trust the workspace to use it.
- **No separate Node.js is needed:** the adapter spawns the shared server with VS Code's own Electron/Node runtime.

## Configuration

All settings are optional and have the same names, defaults, and ranges in both editors.

| Setting | Default | Range | Description |
| --- | --- | --- | --- |
| `debounceMs` | `300` | 0–5000 | Delay after a change before re-running (milliseconds). |
| `timeoutMs` | `5000` | 200–60000 | How long to wait for top-level code and background async work (milliseconds). |
| `syncTimeoutMs` | `3000` | 250–60000 | Watchdog for blocking synchronous code such as an infinite loop (milliseconds). |
| `showValues` | `false` | boolean | When `true`, also show automatic value probes for declarations, assignments, and expression statements. Leave `false` for console-only output plus errors. |
| `maxFileSizeBytes` | `524288` | 1 KiB–10 MiB | Files larger than this are skipped. |
| `maxRunners` | `2` | 1–16 | Maximum number of live runner processes per workspace. Runners for the least recently edited documents are stopped when the limit is reached; their last inline output stays until the next edit restarts a runner. |

**Zed** — settings live under `lsp.easylog.settings`:

```json
{
  "lsp": {
    "easylog": {
      "settings": {
        "debounceMs": 300,
        "timeoutMs": 5000,
        "syncTimeoutMs": 3000,
        "showValues": false,
        "maxFileSizeBytes": 524288,
        "maxRunners": 2
      }
    }
  }
}
```

**VS Code** — settings are regular `easylog.*` settings:

```json
{
  "easylog.debounceMs": 300,
  "easylog.timeoutMs": 5000,
  "easylog.syncTimeoutMs": 3000,
  "easylog.showValues": false,
  "easylog.maxFileSizeBytes": 524288,
  "easylog.maxRunners": 2
}
```

- Changes apply at runtime without restarting the editor. Settings nested under an `"easylog"` or `"easyLog"` key in configuration notifications are also accepted by the server.
- Runner processes exit after 30 seconds without a run (`EASYLOG_RUNNER_IDLE_MS` overrides this for testing), so opening many tabs does not keep one runner process per tab alive indefinitely. A fresh runner starts automatically on the next edit, and previously published values remain visible until then.

**Runtimes and fallbacks:**

Each language uses the system runtime when one is found and exactly one pinned WebAssembly fallback otherwise. Overrides are checked first and fail loudly (an error diagnostic naming the variable) instead of falling back silently.

| Language | System runtime discovery order | Fallback | Override |
| --- | --- | --- | --- |
| Python | `python3`, `python` on `PATH` (Windows: `python.exe`, `python3.exe`, then the `py -3` launcher), then `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, `/usr/bin` on macOS/Linux | Pyodide (`pyodide@314.0.8`) | `EASYLOG_PYTHON` |
| Lua | `lua`, `lua5.4`, `lua54`, `lua5.3`, `lua53` (Windows: `.exe` names; needs Lua 5.2+; verified with `lua -v`) | wasmoon (`wasmoon@1.16.0`) | `EASYLOG_LUA` |
| C | `clang`, `gcc`, `cc` (Windows: `.exe` names; verified with `--version`) | Clang WASM (`@live-codes/clang-wasm@0.3.0`) | `EASYLOG_CC` |
| C++ | `clang++`, `g++`, `c++` (Windows: `.exe` names; verified with `--version`) | Clang WASM (`@live-codes/clang-wasm@0.3.0`) | `EASYLOG_CXX` |

- **Windows:** system runtimes are discovered on `PATH` as `.exe` files (`python.exe`, `lua.exe`, `clang.exe`, `gcc.exe`, `clang++.exe`, `g++.exe`, …). An override may omit `.exe` (`EASYLOG_CC=C:\LLVM\bin\clang`). MSVC `cl.exe` is not used; install Clang or GCC (for example LLVM or MSYS2/MinGW) or let the Clang WASM fallback run.
- **macOS/Linux:** the extra `/opt/homebrew/bin`, `/usr/local/bin`, `/opt/local/bin`, and `/usr/bin` directories are searched after `PATH`.

- Fallback packages are downloaded from npm on first use, checked against pinned SHA-512 hashes, and unpacked into `~/.easylog/runtimes/<id>/<version>/`. Both editors share the cache, and later runs work offline. `EASYLOG_RUNTIME_DIR` moves the cache root.
- Fallback runtimes execute in a forked Node worker (`server/dist/easylog-worker.cjs`). While a worker is loading or compiling, the server answers heartbeats on its behalf; once user code starts, the normal `syncTimeoutMs` watchdog applies, and the worker is killed with `SIGKILL` if it stops responding.
- Native C/C++ compilation has a fixed 30-second limit that is separate from `timeoutMs`; the compiled program is then limited by `timeoutMs`. Native C, C++, and Lua runs are one-shot processes per run: each edit compiles and/or executes fresh, and exceeding `timeoutMs` kills the process and reports a timeout error.
- Native Lua and C/C++ runners answer heartbeats themselves, so an edit never waits on a hung previous process; `RunnerClient` cancels and replaces the transport when a new run starts.

**Environment variables and advanced overrides:**

| Variable | Used by | Purpose |
| --- | --- | --- |
| `EASYLOG_PYTHON` | Server / Python transport | Path to the Python 3 interpreter to use instead of auto-discovery. Must be a working Python 3. |
| `EASYLOG_LUA` | Server / Lua transport | Path to a Lua 5.2+ interpreter. Must pass `lua -v`. |
| `EASYLOG_CC` | Server / C transport | Path to the C compiler (`clang`, `gcc`, or compatible). |
| `EASYLOG_CXX` | Server / C++ transport | Path to the C++ compiler (`clang++`, `g++`, or compatible). |
| `EASYLOG_RUNTIME_DIR` | Runtime cache | Override the fallback runtime cache root (default `~/.easylog/runtimes`). |
| `EASYLOG_WORKER_ENTRY` | Fallback worker transport | Override the bundled `easylog-worker.cjs` path (mainly for testing). |
| `EASYLOG_DEBUG_LOG` | Server | Path to a file for a detailed trace of LSP messages, runs, and published diagnostics. |
| `EASYLOG_RUNNER_IDLE_MS` | Runner lifecycle | Idle timeout before an unused runner process exits (default 30000 ms). |
| `EASYLOG_PAUSE_DIR` | Pause store / CLI | Override the per-file override directory (default `~/.easylog/paused`). |
| `EASYLOG_DISABLED_FILE` | Pause store / CLI | Override the global stop marker (default `~/.easylog/disabled`). |
| `EASYLOG_PAUSE_POLL_MS` | Pause store | How often the server polls the pause/stop markers. |

**Zed binary override.** The Zed extension honors Zed's standard `lsp.easylog.binary` overrides:

```json
{
  "lsp": {
    "easylog": {
      "binary": {
        "path": "/absolute/path/to/node",
        "arguments": ["/absolute/path/to/easylog-server.cjs"],
        "env": { "EASYLOG_DEBUG_LOG": "/tmp/easylog.log" }
      }
    }
  }
}
```

- `path` overrides the Node.js executable (defaults to Zed's Node runtime, then `node` from the shell environment).
- `arguments` overrides the server entry arguments; normally leave this unset.
- `env` adds environment variables, for example `EASYLOG_DEBUG_LOG=/path/to/file`, `EASYLOG_PYTHON=/path/to/python3`, or `EASYLOG_RUNTIME_DIR=/path/to/runtimes`.

## Tips and recipes

- **Explore a loop or algorithm:** log inside the loop and remove the log when you understand it.
  ```ts
  for (const n of [3, 1, 4]) console.log("step", n, "seen", seen);
  ```
- **Peek at JSON from `fetch` without building UI:**
  ```ts
  const data = await (await fetch("https://example.com/api")).json();
  console.log("response:", data); // dialog highlights the full JSON
  ```
- **See full objects instead of `[Object]` previews:** the inline preview is intentionally compact; hover the line for the full, multi-line object in the dialog.
- **Trace recursion:**
  ```ts
  function fib(n: number): number {
    console.log("fib", n);
    return n < 2 ? n : fib(n - 1) + fib(n - 2);
  }
  fib(5);
  ```
- **Compare values while learning Python:**
  ```py
  print("types:", type(1).__name__, type("a").__name__, type([]).__name__)
  ```
- **Reduce output noise:** keep `showValues` off and log only what you need, or stop the current file with **Stop on Current File** while editing unrelated lines.
- **Slow project with many async tasks:** raise `timeoutMs` so timers and fetches have time to finish.
- **Infinite loop during experiments:** the `syncTimeoutMs` watchdog kills the stuck runner and it restarts on the next edit; lower `syncTimeoutMs` if you want faster recovery.
- **Import-heavy scratchpad:** open the file inside the project so relative imports, tsconfig aliases, and `node_modules` resolve from the right place.
