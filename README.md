# gemini-mcp

Stdio MCP server that wraps the local Gemini CLI (`/opt/homebrew/bin/gemini` by default). Exposes simple tools for running prompts and basic filesystem access inside a configurable workspace.

## Requirements
- Node.js (same minimal stack as `codex-mcp`)
- Gemini CLI installed and accessible at `/opt/homebrew/bin/gemini` or set `GEMINI_PATH`

## Install / Run
```bash
cd "$(dirname "$0")"/gemini-mcp
npm install  # no deps, keeps package-lock empty
node index.js --workdir /path/to/workdir   # default: ~/gemini-work
```
Use `./index.js` directly if executable bits are set.

## Tools
- `gemini_run` — run a prompt with optional `model`, `output_format` (`text|json|stream-json`), and `timeout` seconds.
- `gemini_resume` — continue a session (`session` defaults to `latest`) with follow-up `prompt`; same optional fields as above.
- `fs_read` / `fs_write` / `fs_list` — operate within the configured workdir only.

Outputs include trimmed stdout/stderr; processes are auto-killed after the provided timeout (default 300s) with a note in the response.

## Notes
- Headless mode uses `--yolo` to avoid interactive approval stalls.
- Paths are sandboxed to the chosen workdir; traversal outside is rejected.
- Configure `GEMINI_PATH` if the CLI lives elsewhere.
