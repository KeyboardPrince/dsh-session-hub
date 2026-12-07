<p align="center">
  <img src="icon.svg" alt="dsh-session-hub" width="80">
</p>

<p align="center">
  <a href="README.md">中文</a> | <strong>English</strong>
</p>

# dsh-session-hub

A DeepSeek Harness (DSH) session organization hub plugin: provides **permanent session deletion** (destroying session logs, projection caches, and rewind snapshots in place with subagent cascading) and **recent-activity sidebar workspace ordering**.

Pure ESM JavaScript with **zero build step**, zero `@deepseek-ai/*` client package imports, and only a single hard host dependency (`connection`).

---

## Installation

Requires DeepSeek Harness `>=0.2.1-rc.2 <0.3.0-0` (declared in `package.json#engines.dsh`) and Node.js 18+. Choose any of the three methods below:

### Option 1: npm package (recommended)

Package name: `dsh-session-hub`. In DSH's **Plugins** sidebar page click **Add plugin** and enter `dsh-session-hub`, or use the CLI:

```sh
dsh plugin --profile <your-profile> add dsh-session-hub
```

Common profile names include `web`, `desktop`, `tui`, and `headless`.

### Option 2: GitHub repository

In DSH's **Plugins** sidebar page click **Add plugin** and enter:

```text
github:KeyboardPrince/dsh-session-hub
```

Or via CLI:

```sh
dsh plugin --profile <your-profile> add github:KeyboardPrince/dsh-session-hub
```

To pin a specific release tag or commit:

```sh
dsh plugin --profile <your-profile> add github:KeyboardPrince/dsh-session-hub#v0.1.0
```

### Option 3: Local directory (development / desktop local install)

```sh
git clone https://github.com/KeyboardPrince/dsh-session-hub.git
dsh plugin --profile <your-profile> add ./dsh-session-hub
```

If you use the desktop plugin manager, point the local install flow (`install_bundle`) to the cloned `dsh-session-hub` directory.

> After installation, **restart DSH** for Host changes and **hard-refresh** (`Cmd/Ctrl+Shift+R`) for Client changes.

### Verify installation

1. Open any session row's `...` menu in the sidebar. A destructive **Delete session** (or **Delete archive** for archived rows) item should appear at the bottom below **Archive**.
2. Sidebar workspace groups automatically sort by recent activity.

> **Warning**: Deletion executes `rm -rf` in place and **cannot be undone**. Try it on a disposable test session first.

---

## Core Features

### 1. Permanent Session Deletion

DSH ships with no session-deletion API (only archive, pin, rename, and fork). This plugin performs complete filesystem and registry cleanup behind an authenticated `/api` route:

| Artifact | Path | Action |
|---|---|---|
| Session log directory | `<DSH_HOME>/sessions/--<project-key>--/<encoded-id>/` | `rm -rf` in place |
| Projection cache | `<DSH_HOME>/storages/session_projcache/sessions/<id>.json` | `rm` |
| Rewind snapshots (`dsh-rewind-plugin`) | `<DSH_HOME>/rewind-snapshots/<id>/` | `rm -rf` when present |

> `<DSH_HOME>/attachments/` is **never touched** (content-addressed, shared across sessions without reference counting).

Key safeguards and mechanics:
- **Confirmation dialog with impact preview & timeout**: Opening the dialog asynchronously fetches a read-only `inspect` summary showing estimated disk space to reclaim (logs + cache + snapshots) and the number of cascaded subagent children. If the session is currently running, the dialog warns upfront and disables the confirm button. If the Host does not respond within **30 seconds**, the request aborts cleanly and unlocks the dialog with instructions to check the session list.
- **Evict before delete + resurrection reap**: Because the DSH catalog is `persisted ∪ live`, the Host flushes and evicts the session from `SessionStore` (`liveEntryFor` + `detachEntered`) before removing files, then waits a 300 ms grace window to re-check and remove any cache or empty directory rewritten by an async `session/disposed` flush.
- **Subagent cascade**: Deleting a parent session collects all `origin: 'subagent'` descendants (including Side Chat threads) via `listDescendants` and bounded BFS over persisted headers, destroying idle children while skipping any child that is still running.
- **Clean UI settle**: Releases archive, pin, and workspace registry memberships so the row leaves both the default and archived views at once. When deleting the active session, navigates to another existing non-archived session in the same workspace without ever calling `startSession`.

### 2. Recent-Activity Workspace Ordering

Sidebar workspace groups are stably sorted across four tiers (preserving the Host's original order within ties):

1. **Newly created empty workspaces** (120 s grace window so fresh workspaces stay easy to find)
2. **Workspaces with running sessions** (kept on top even during long agent turns)
3. **Other non-empty workspaces** (ordered by newest user activity timestamp descending)
4. **Empty workspaces**

Boundaries:
- Counts only sessions visible in the default view (ignores subagent and archived sessions).
- **Interaction freeze**: Pauses reordering while the pointer hovers over workspace/session rows (`data-row-key`) or while any menu/dialog/listbox is visible.
- **View-only**: Uses the Client model's `installOrder` without writing to `storages/workspace.json`; quietly falls back to the Host's native order if `installOrder` is ever removed.

---

## Security Design

- **Inherited authentication**: Registered via `connection.fetch.register` under `/api`, inheriting Connection's Host/Origin fence and browser-session cookie without handling tokens or exposing unauthenticated endpoints.
- **Running-session gate**: Hard-refuses deleting running sessions (`409`) via `workspace/session-activity` (with `agents` fallback); cascade deletion and orphan sweeps enforce the same gate.
- **Subagent direct-delete guard**: Hard-refuses direct deletion of `origin === 'subagent'` sessions (`409`), preventing orphaned Side Chat tabs.
- **Defense-in-depth path traversal protection**: `isSessionId` rejects `.`, `..`, and characters outside `[A-Za-z0-9._-]`; session directories use `encodeSegment`; snapshot and trash paths enforce root-prefix containment checks.
- **Serialized state writes**: Plugin metadata lives in `<DSH_HOME>/.dsh-session-hub/state.json` (never inside session logs), serialized via `withStateLock` with unique temporary files.

---

## Host Management API (Headless)

In addition to `/api/dsh-session-hub.delete`, the Host exposes an authenticated multiplexed endpoint at `/api/dsh-session-hub.api` (POST JSON):

| `action` | Description |
|---|---|
| `inspect` | Read-only pre-delete impact preview (running state, cascade count, byte totals) |
| `listOrphans` | List stored subagent sessions whose parent session no longer exists |
| `sweepOrphans` | Permanently destroy orphaned subagents (`{ action: 'sweepOrphans', dryRun: true }` to preview; skips running orphans) |
| `list` | List stored sessions (`live` / `orphan` / `sizeBytes`), annotations, settings, and retained trash entries |
| `delete` | Permanently delete one session (`{ action: 'delete', sessionId }`) |
| `deleteMany` | Serially delete up to **200** sessions per request, reporting per-row outcomes without aborting on one failure |
| `annotate` / `settings` | Read/write tags, notes, priority, and auto-clean retention days |
| `restore` / `purgeTrash` / `emptyTrash` / `cleanTrash` | Retained trash management endpoints (current deletion does not write to trash; restore checks both directory and projection-cache conflicts) |

---

## Testing & Development

```sh
npm test               # Run all offline self-test suites
npm run test:host      # Host deletion, cascade, guards, reap & hardening tests
npm run test:client    # Client menu item, confirm dialog, preview & timeout tests
npm run test:order     # Workspace ordering tiers, grace, freeze & fallback tests
npm run check:anchors  # Verify all mutation-testing anchors match exactly once
```

See [GLOSSARY.md](GLOSSARY.md) for domain terms and [AGENTS.md](AGENTS.md) for contributor conventions.

---

## License

MIT — see [LICENSE](LICENSE).
