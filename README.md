# Limitless

**Claude forgets everything between chats. Limitless fixes that.**

Tell Claude something that matters, like your job, your goals or a project you're building, and it saves it as a small Markdown note on your own computer. Next time you chat, it searches those notes before it answers, so it already knows you.

Then say **"Open Limitless"** and watch your memory turn into a galaxy: topics become stars, notes orbit them, and a black hole sits at the centre.

## Why you'll like it
- **It remembers for you.** One fact per note, grouped by topic. When something changes, Claude updates the old note instead of piling up contradictions.
- **It's yours.** Plain text files in a folder you choose. No account, no cloud.
- **It's private by design.** The viewer only listens on your own computer (`127.0.0.1`) behind a random secret link that changes each time. Claude is told never to save passwords, keys, account numbers or sensitive details like health or finances unless you ask.
- **It's beautiful.** A live 3D galaxy of everything Claude knows about you.
- **It plays well with Obsidian.** Point it at your vault and your existing notes appear as stars.

## Install
Requires [Claude Desktop](https://claude.ai/download).

1. Download `limitless.mcpb` from the [latest release](https://github.com/LimitDev-AI/Limitless/releases/latest).
2. Double-click it, or in Claude Desktop open **Settings > Extensions > Advanced settings > Install Extension**.
3. Pick a memory folder (default: `Limitless` in your home folder; an Obsidian vault folder works).
4. In a chat, say **"Open Limitless"** (or "Open Vault" / "Open Memory").

## What Claude can do
| Tool | Purpose |
|---|---|
| `open_galaxy` | Open the 3D galaxy in your browser |
| `search_memory` | Search topics and notes |
| `list_topics` / `read_topic` | Browse and read topics |
| `create_topic` / `update_topic` | Add a topic (a star) or change its summary |
| `add_note` / `update_note` / `delete_note` | Save, change or remove a single note |
| `delete_topic` | Moves the topic to a `_deleted` folder, never erases it |
| `set_session_summary` | Sets the last-session line on the home screen |

## Privacy
Everything stays on your computer. Notes are plain text, so you can read, edit or delete them yourself. Limitless itself sends nothing anywhere.

The viewer also has an optional chat panel. If you enter an API key there, it is kept in your browser's local storage and sent only to the provider you choose.

## Using an Obsidian vault
Point the memory folder at your vault. Subfolders are scanned (up to 5,000 notes, 8 levels deep), each Markdown file is a star, and your own text is shown read-only. Files are only changed when a note is added to them: your text, other front matter properties and line endings are kept, and writes go through a temporary file so a crash cannot leave a half-written note. Search matches words, not meaning, so Claude is told to try synonyms.

## Build from source
Requires Node 18 or newer.

```powershell
npm install
npx @anthropic-ai/mcpb pack . limitless.mcpb
```

## Layout
- `manifest.json`: extension manifest (MCPB 0.3)
- `server/`: MCP server and Markdown vault logic
- `app/`: the galaxy viewer, served locally

## License
[MIT](https://github.com/LimitDev-AI/Limitless/blob/main/LICENSE) © 2026 Limit Dev AI
