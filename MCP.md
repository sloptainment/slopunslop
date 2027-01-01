# MCP server

The extension runs a small MCP server so that an AI client such as Claude Code can work on the named code blocks of a notebook open in VS Code. The code is in the "the MCP server" chapter of docs/slopunslop.md`.

## Setup

1. Open a notebook. The server starts when the extension activates.
2. Run **Program Notebook: Copy Claude MCP Setup Command** from the command palette.
3. Paste the command into a terminal and run it. It has this form:

   ```sh
   claude mcp add --transport http nailit http://127.0.0.1:47615/mcp --header "Authorization: Bearer <token>"
   ```

4. Start a new Claude Code session.

The token is generated once and reused, so this is a one-time step.

## Tools

| Tool | Arguments | Effect |
|---|---|---|
| `get_cursor` | | Returns the block under the cursor, its code, and the selection with line numbers in the `.md` file |
| `list_blocks` | | Lists the name and language of each named block |
| `read_block` | `name` | Returns the block's code |
| `edit_block` | `name`, `code` | Replaces the block's code |
| `create_block` | `name`, `code`, `language`, `after` (optional) | Adds a block below `after`, or at the end |

Every tool also takes `notebook`, the notebook's full file path. It is only needed when more than one notebook is open. `get_cursor` also does without it when the active notebook, or the only visible one, is clear.

With the cursor in a block, you can type "fill this in". The line numbers from `get_cursor` are those of the file as it would be saved. The selection note that Claude Code attaches on its own still counts lines within the cell.

Edits appear in the editor but are **not saved**, so you can review them first.

## Security

- The server listens on `127.0.0.1` only.
- Every request needs the token. Anyone who has it can read and change your open notebooks.
- Requests with an `Origin` header are refused, which blocks web pages.
- New block names cannot contain `..`, because a name starting with `/` is written to disk as a file.
- The token is kept unencrypted in the extension's global state.

## Limits

- One server per port. A second VS Code window shows a warning and has no server, and clients reach the first window's notebooks.
- Desktop VS Code and code-server each generate their own token. To use both, give them different ports.
- The port is set by `slopunslop.mcpPort` (default `47615`). Reload the window after changing it, then redo the setup.
- There is no tool to rename, delete, save or tangle.
- It answers plain JSON over HTTP POST, with no streaming or sessions.

## How it works

The server uses Node's built-in `http` module, so there are no new dependencies. It handles `initialize`, `ping`, `tools/list` and `tools/call`.

## JetBrains

The JetBrains plugin has the same tools, from the same code. What's different:

- The server starts with the first notebook you open. Get the setup command from **Tools > Program Notebook > Copy Claude MCP Setup Command**. The server is called `slopunslop-jetbrains`.
- The default port is `47616`, so it can run next to VS Code. It's in **Settings > Tools > slopunslop** and changes without a restart, but redo the setup afterwards.
- Any open `.md` file counts as a notebook, in either tab.
- The IDE saves files on its own, so an edit may be saved before you've looked at it. Each edit is one undo.
- A second JetBrains IDE needs its own port. Each one has its own token.
