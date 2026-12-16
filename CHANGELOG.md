# Changelog

## 0.1.0

First version.

- Meetings with AI invitees from Claude Code, Codex and Antigravity, each on the model and reasoning effort you pick, playing a character you write or choose from 12 presets.
- You take part as an invitee: speak at any time, address someone with `@name`, give someone the floor, pause, stop or conclude.
- Rounds with the floor after each round, or on autopilot; optional closing statements; a structured conclusion written by the chair you pick.
- Retry for failed turns, reopening after the conclusion, Markdown minutes.
- Optional read-only access to the workspace. Codex runs in its read-only sandbox, Claude Code only gets read and search tools, and Antigravity runs in plan mode.
- Uses your existing sign-ins. Claude turns ignore `ANTHROPIC_API_KEY` unless you turn off `dilemma.claude.useLogin`.
