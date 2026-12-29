# agy-codex

[中文](./README.md) | **English**

**Turn Antigravity into your lead coordinator—orchestrating one or more Codex Desktop threads in parallel.**

Juggling Antigravity alongside multiple Codex Desktop windows usually means endless copy-pasting, context switching, and babysitting progress. With `agy-codex`, you bind your Codex Desktop threads into a per-conversation **worker pool** inside Antigravity and tag each one with a role (such as *Backend API*, *Unit Tests*, or *Frontend*).

From there, just give Antigravity the big picture: **Antigravity breaks down the work, dispatches tasks in parallel, automatically collects final replies, and reviews/accepts the results—while Codex Desktop handles the actual coding and command execution.**

---

## Highlights

- **Parallel multi-thread orchestration**: Bind multiple Codex Desktop threads to a single Antigravity conversation and dispatch up to 12 tasks in one batch.
- **Role-aware delegation**: Label each thread's responsibility; the panel also pulls thread titles and working directories automatically to keep tasks routed cleanly and prevent edit collisions in shared repos.
- **Automatic reply capture**: When a Codex turn finishes, its final response flows back to Antigravity automatically—no manual copy-paste. Long replies (>3,000 chars) are saved to disk and linked on demand to keep context lean.
- **Conversation isolation + live side panel**: Every Antigravity conversation has its own isolated pool; unbound or removed threads are blocked from receiving tasks. Monitor thread status, queues, and message history right from the side panel.

### What It Feels Like in Practice

Suppose you bind two Codex threads and label them **Backend API** and **Integration Tests**. You simply tell Antigravity:

> Have the backend thread add pagination validation, and keep the test thread limited to the test directory. Once both finish, verify that the implementation and tests handle empty pages consistently.

Antigravity splits the work, dispatches both tasks concurrently, waits for the replies to come back automatically, and reviews the combined result for you.

---

## Quick Start

### 1. Prerequisites

Make sure your machine has:

- **Antigravity** with support for local plugins, PreInvocation Hooks, and MCP Apps panels.
- **Node.js `22.13+`** (`24 LTS` recommended, with `npm` included).
- **Codex Desktop** signed in, with a `codex` CLI binary that supports the `queue` subcommand.

Run a quick check in your terminal (the first two should print versions; the third should mention `--thread` and `--message`):

```sh
node --version
npm --version
codex queue --help
```

> **Tip**: On Windows, if `codex` isn't on your `PATH`, the plugin will still try to locate the executable bundled with Codex Desktop. If detection fails, see [Environment Variables](#environment-variables) to set `CODEX_BIN`.

### 2. Install the Plugin Files

Download `agy-codex-source.zip` (or use **Code → Download ZIP** on GitHub) and extract it. Find the folder that directly contains `plugin.json`, rename it to `agy-codex`, and place it in your Antigravity plugins directory:

| OS | Plugin Directory |
| --- | --- |
| **Windows** | `%USERPROFILE%\.gemini\config\plugins\agy-codex\` |
| **macOS / Linux** | `~/.gemini/config/plugins/agy-codex/` |

- On Windows, you can paste `%USERPROFILE%\.gemini\config\plugins` directly into the File Explorer address bar (create the folder if it doesn't exist).
- Double-check that the path ends with `plugins/agy-codex/plugin.json` (no extra nested wrapper folder).

> **Upgrading from an older commander plugin?** Disable the legacy plugin in Antigravity first so two hooks don't both intercept `/codex-bridge`. This version uses its own data directory and does not auto-migrate old pools—simply rebind the threads you need.

### 3. Install Dependencies & Build the Panel

Open a terminal inside the `agy-codex` folder (where `package.json` lives) and run:

```sh
npm ci
npm run build:ui
```

Once you see `Built minimal MCP App UI` and `ui/dist/app.html` is generated, the panel is ready.

> **Windows PowerShell note**: If execution policy blocks `npm.ps1`, run `npm.cmd ci` and `npm.cmd run build:ui` instead.

### 4. Enable & Test the Connection

1. **Restart Antigravity** and make sure **agy-codex** is enabled in your plugin list (with Antigravity CLI, you can verify via `agy plugin list` and enable via `agy plugin enable agy-codex`).
2. Open a conversation and launch the side panel via **+ → agy-codex** (or send `"Open agy-codex"` in chat).
3. In Codex Desktop, open a test thread, copy its full **Thread ID** (UUID), paste it into **Codex Thread ID**, and click **Bind to Pool** (`+ 绑定到工作池`).
4. Once the thread appears in the panel, run a quick smoke test in Antigravity (uses a small amount of model quota):

> Send a test message to the newly bound Codex thread asking it to reply only with "Connection successful" without modifying any files or running commands. Let me know once you receive the reply.

You should see the message queue up in Codex Desktop and the reply arrive back in Antigravity.

---

## Everyday Usage

### Binding & Adding Threads

- **Bind your first thread**: Open the side panel from a specific conversation, paste a full Codex Thread UUID (optionally add a role and an initial task), and click **Bind to Pool** (`+ 绑定到工作池`). Commander Mode activates automatically.
- **Silently add more threads**: Pick an existing pool from the **Target Pool** (`绑定目标`) dropdown, leave the initial task blank, and click bind—the thread joins immediately without consuming a chat turn.
- **Slash command shortcut**: Type `/codex-bridge <Thread-UUID>` directly in chat to bind and start. Bind multiple threads at once with comma-separated UUIDs (no spaces):
  
  ```text
  /codex-bridge <UUID1>,<UUID2>
  ```

### Tips for Parallel Dispatch

- Each batch supports up to **12 threads** (one task per thread per batch).
- When multiple Codex threads edit the **same repository**, spell out each thread's directory or file boundary in your prompt so they don't step on each other's changes.

### Pausing, Resuming & Removing Threads

- **Pause Commander Mode**: Click **Exit Commander Mode** (`退出指挥模式`) in the panel—or simply say *"Exit commander mode"*. Antigravity returns to normal chat while **keeping your worker pool intact**.
- **Resume anytime**: Send `/codex-bridge` or click **Enter Commander Mode** (`当前对话进入指挥模式`) in the panel.
- **Remove a single thread**: Click **× Remove** (`× 移出`) next to any thread in the pool to block future dispatches to it.
- **Note**: Exiting Commander Mode or removing a thread stops *new* dispatches, but does **not** forcibly cancel tasks already queued in Codex Desktop.

### Clearing History & Pools

- **Clear All Message History** (`清空全部收发记录`): Clears the panel's message log while keeping your pool bindings intact.
- **Clear This Pool** (`清空此工作池`): Deletes the conversation's bindings and local mailbox files (wait until active tasks in that pool finish first).
- Neither action ever deletes your original conversations in Codex Desktop. Also, when you delete a conversation in Antigravity, the plugin automatically cleans up its orphaned pool.

---

## Troubleshooting

| Symptom | What to Check |
| --- | --- |
| **Plugin doesn't appear in Antigravity** | Verify the folder layout ends with `plugins/agy-codex/plugin.json`, check that the plugin is enabled, and restart Antigravity. |
| **Panel says UI is not built** | Run `npm ci` and `npm run build:ui` inside the plugin directory and confirm `ui/dist/app.html` exists. |
| **Status bar shows CLI not ready** | Run `codex queue --help` in your terminal. If you have multiple Codex installations, point `CODEX_BIN` to the one supporting `queue` and restart Antigravity. |
| **Task was queued, but no reply arrives** | 1. Make sure Codex Desktop is running.<br>2. Check Codex Desktop to see if the thread is waiting for a **manual approval prompt**.<br>3. Check that the panel status bar shows auto-reply ready (`自动回传就绪`). |
| **Cannot bind to the current conversation** | Open the panel from a specific conversation's side bar (`+ → agy-codex`) rather than the global view, confirm you pasted a full UUID, and check that `PLUGIN_DATA` matches between Hook and MCP server. |

---

## Advanced Configuration & Security

### Environment Variables

No configuration is needed for standard setups. Set these only if you use non-default paths or auto-detection fails:

| Variable | When to Set |
| --- | --- |
| `CODEX_BIN` | Full path to a `codex` executable that supports `queue`, if auto-detection fails |
| `CODEX_HOME` | When Codex stores its data outside the default `~/.codex` |
| `AGY_CONVERSATIONS_DIR` | When Antigravity stores conversation databases outside `~/.gemini/antigravity/conversations` |
| `PLUGIN_DATA` | Custom local storage directory (keep it outside your code repo, and use the same path across Hook, MCP server, and CLI) |

### Local Data & Security Boundaries

- **Execution scope**: Tasks run inside the bound Codex thread's working directory under Codex's own permissions. Only bind trusted threads, and avoid putting secrets or credentials in task prompts.
- **Local storage**: Data is stored in `PLUGIN_DATA` (defaults to `~/.gemini/antigravity/plugin_data/agy-codex/`), including pool metadata (`sessions.json`) and per-conversation mailboxes (`mailboxes/<conversationId>/`).
- **Loopback-only transport**: The local HTTP reply listener binds strictly to `127.0.0.1` on an ephemeral port. Intended for trusted local workstation use.

<details>
<summary><strong>Developer & Internals Reference (MCP Tools, CLI Fallback & Verification)</strong></summary>

#### Exposed MCP Tools

| Tool | Purpose |
| --- | --- |
| `open_agy_codex` | Opens the management panel (optionally pre-filling `threadId`) |
| `codex_send` | Dispatches a task to a bound thread in the current pool and returns `waitCommand` |
| `codex_dispatch_many` | Dispatches up to 12 tasks in parallel and returns wait commands for any/all replies |
| `codex_status` | Inspects the current pool's status, queue depth, and thread progress |

- Dispatch and status tools strictly require the Hook-provided `conversationId` and never cross-dispatch into another conversation's pool.
- Wait processes receive replies via local HTTP, filesystem events, and read-only SQLite inspection. Replies longer than 3,000 characters are truncated inline with the full text saved at `fullReplyPath`.

#### Manual CLI Reply Fallback

Automatic turn-end capture depends on Codex Desktop's SQLite schema and `queue` command. If a Codex update breaks auto-capture, you can push a reply manually via the bundled CLI (`reply` subcommand with `--thread`, `--conversation-id`, and `--in-reply-to`). Run the following to inspect all flags:

```sh
node scripts/codex-bridge.mjs
```

#### Local Development & Verification

```sh
npm run check   # Rebuilds the UI and runs unit tests with mocked pools/queues (no live Codex needed)
npm audit       # Audits npm dependencies
```

If you have an Antigravity CLI build that supports plugin validation, you can also run:

```sh
agy plugin validate . --strict
```

It should detect **1 Hook**, **1 MCP server**, and **1 Skill**.

</details>

## License

This project is licensed under the [MIT License](./LICENSE).
