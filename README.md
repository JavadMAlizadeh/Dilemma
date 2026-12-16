# Dilemma

Dilemma is a VS Code extension for holding meetings with AI models. You put a question on the table, invite models from Claude Code, Codex and Antigravity (and GitHub Copilot or any command-line tool you add), and give each one a character. They argue it out critically, round by round, and you take part as one of the invitees. The meeting ends with a written conclusion: the decision, why, where people disagreed, risks, next steps and everyone's final position. An Alignment view charts how far the members' thinking overlaps in each round and at the end.

Each invitee runs on the CLI of a coding agent you already use and are signed in to. Dilemma needs no API keys of its own.

## Requirements

- VS Code 1.95 or later.
- At least one of these, installed and signed in:

| Provider | What Dilemma runs | Where it looks for it |
| --- | --- | --- |
| **Claude Code** (Anthropic) | `claude` | The binary bundled with the Claude Code extension, then `PATH`, `~/.local/bin`, `~/.claude/local` |
| **Codex** (OpenAI) | `codex` | The binary bundled with the Codex extension (`openai.chatgpt`), then `PATH` |
| **Antigravity** (Google) | `agy` | `~/.gemini/bin/agy` (installed by the Antigravity extension), then `PATH` |

If a CLI lives somewhere else, set its path in the settings (see below). Run **Dilemma: Check Providers** to see what Dilemma found.

### Signing in and out

Dilemma checks whether each CLI is signed in whenever the view opens or VS Code regains focus, and treats a signed-out provider as unavailable. Click a provider in the provider bar to sign in (a terminal runs `claude auth login`, `codex login` or `agy login`; Dilemma notices when it's done) or to sign out (`claude auth logout`, `codex logout`, `agy logout`). The CLIs share their sign-in with their VS Code extensions, so signing out in one signs out the other.

### Adding providers

**Add provider** in the provider bar at the top of the setup (or **Dilemma: Add Provider…**) adds a brand:

- **Language models in VS Code.** Every model another extension offers through VS Code's language model API, grouped by vendor. GitHub Copilot is the usual one: add it and its models (GPT, Claude, Gemini and others, depending on your plan) become seats. The first turn asks you to allow Dilemma to use them. These invitees can open the meeting's folders through read-only tools Dilemma gives them.
- **A command-line tool.** Any CLI that takes a prompt and prints an answer, for example `ollama run {model}` or `copilot -p {prompt} --model {model}`. `{model}` becomes the invitee's model and `{prompt}` the prompt; without `{prompt}` the prompt goes to stdin. You list the model ids to offer.

Added providers are kept in the `dilemma.customProviders` setting. The × on any provider removes it from Dilemma, the built-in ones included (they are listed in `dilemma.hiddenProviders`); **Add provider** brings a built-in one back.

## Install

From a packaged build:

```sh
npm install
npm run package          # writes dist-vsix/dilemma-0.3.0.vsix
code --install-extension dist-vsix/dilemma-0.3.0.vsix
```

Then reload the VS Code window. If the `code` command isn't on your `PATH`, use **Extensions: Install from VSIX…** from the Command Palette instead.

To run from source, open this folder in VS Code and press F5 (**Run Dilemma**).

## Holding a meeting

1. Open the **Dilemma** view. It starts in the Activity Bar; drag it into the secondary sidebar to keep it beside Claude Code, Codex and Antigravity. The view opens on a new meeting's setup with two cards: yours, as host, and **Invite another**. **+** at the top of the view starts another one. You can also select text in an editor and choose **Discuss Selection in a Meeting** from the context menu; the selection is attached.
2. Describe **the dilemma**: the question, the options and constraints, and what a good outcome looks like. Add background and attach files or editor selections if they help. **Add folder…** lets every invitee open and search the files in a folder themselves, read-only, instead of you attaching them one by one.
3. Seat your **invitees**. The **Invite another** card at the end of the grid adds one with the provider and model you pick, so the same brand can sit at the table several times (Claude on Fable and Claude on Opus, say). New invitees are named after their seat, such as "Claude - Opus 5.5"; the name follows when you change the model, until you type your own. For each one, pick the provider, the model and the reasoning effort, then give them a role and a character. Pick one of the presets (The Skeptic, Devil's Advocate, Pragmatic Engineer, Visionary Strategist, Risk Officer, CFO, User Advocate, Research Scientist, Ethicist, Delivery Lead, First-Principles Thinker, Senior Reviewer) or write your own. The flask button asks an invitee to introduce themselves, which is a quick way to check that the model works. You can seat up to 8 invitees, and several can use the same provider.
4. Your own card is your seat. Add your stake or perspective if you want the invitees to know it.
5. Choose how the meeting runs:
   - **Discussion rounds**: how many times everyone speaks.
   - **Answer length**: brief, standard or detailed.
   - **Speaking order**: the same every round, or shuffled.
   - **Conclusion written by**: the invitee who chairs the conclusion.
   - **Give me the floor after each round**: the meeting waits for you between rounds. Turn this off to let it run to the conclusion on its own.
   - **Closing statements**: each invitee states a final recommendation and their confidence before the conclusion.
   - **Map the alignment after each round**: after every round and after the conclusion, the conclusion writer's model maps where everyone stands, for the Alignment charts. Each map is one short extra call.
   - **Invitees may read this workspace**: lets invitees open and search files in your first workspace folder to ground their arguments. They can't change anything (see [How it works](#how-it-works)).
6. Choose **Start meeting**.

### In the room

- Speak at any time. A remark you send while someone is talking is heard as soon as they finish.
- Write `@name` to put a question to one invitee; they answer next, in place of their regular turn that round. With seat names, `@Opus 5.5` or the full name works, and `@Claude` asks every Claude invitee.
- Click a person at the top to give them the floor next.
- **Pause** stops after the current speaker. **Stop** cuts the speaker off and keeps what they said so far. **Conclude** moves on to the closing statements and the conclusion.
- When you have the floor, start the next round, conclude, or ask for one more round once the planned rounds are done.
- If a model fails to answer, its message offers **Retry**. You can also carry on without that invitee, or go back to the setup if nobody has spoken yet.
- Writing after the conclusion reopens the meeting for an extra round.
- **Export minutes** saves the meeting as Markdown: the dilemma, the participants and their models, the conclusion, the alignment and the full transcript.

### Alignment

Switch the room from **Discussion** to **Alignment** to see how the members' thinking overlaps:

- **Consensus**: the mean agreement between every pair of members, 0–100, for each round and the final positions.
- **Positions by stage**: each member's position at the end of every round and after the conclusion. Members in the same color hold the same position, and a cell marked *changed* means that member moved.
- **Who agrees with whom**: pairwise agreement for the stage you pick, with the positions and a one-line summary.
- **Agreement with the decision** (final stage): how closely each member's final position matches the conclusion.

Hover over or focus a cell or a point for the member's own words. Maps are made in the background, so the meeting never waits for them. If a map fails, or alignment tracking was off, **Map** fills in the missing stages.

The meeting runs inside the Dilemma view. **History** (the clock at the top of the view) lists your past meetings: pick one to open it, or use its buttons to rename, export or delete it. A meeting keeps running while the view shows another one.

## How it works

Each turn starts the speaking invitee's CLI in headless mode. Its system prompt carries the character and the rules of the meeting, and its prompt carries the dilemma, the background, the attachments, the transcript so far and what is expected of the invitee now. The CLI sends that to the provider using your existing sign-in, so usage counts against your Claude, ChatGPT or Google plan, as it would in the agent's own chat. Turns are stateless: every invitee rereads the transcript each time, so they all work from the same record.

Invitees are meant to talk, not act:

- **Claude Code** gets no tools. With folders to read it gets only `Read`, `Grep` and `Glob`, plus `--add-dir` for each extra folder. MCP servers and slash commands are off, and no session is saved.
- **Codex** runs in its read-only sandbox, never asks for approval, and saves no session. By default it also ignores your `~/.codex/config.toml` (plugins, MCP servers, notify hooks) and your execpolicy `.rules` files, while still using your default model.
- **Antigravity** runs in plan mode, where file edits and commands are denied but reading works. It has no system-prompt option, so the meeting instructions are sent with the prompt. Each turn creates an Antigravity conversation, which Dilemma deletes afterwards by default.

Alignment maps run the same way on the conclusion writer's seat. The model gets the transcript up to the end of that stage and returns the positions, pairwise agreement scores and, for the final stage, each member's agreement with the decision, as JSON. The scores are the model's judgement, not a measurement: read them as a summary of the discussion.

- **GitHub Copilot and other VS Code models** get three read-only tools from Dilemma (list, read and search files), limited to the meeting's folders.
- **Command-line tools** run in the first folder and are told where the others are; whether they read them depends on the tool.

Without folders, invitees run in an empty folder inside Dilemma's storage. With them, they run in the first added folder (or your workspace folder, when **Invitees may read this workspace** is on).

Meetings are saved as JSON files in VS Code's global storage for the extension. On macOS that's `~/Library/Application Support/Code/User/globalStorage/dilemma.dilemma/meetings`. Nothing is sent anywhere except to the providers you seat.

### Claude Code and `ANTHROPIC_API_KEY`

If `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set in your environment (for example exported from `~/.zshrc`, which VS Code loads on macOS), the Claude CLI uses that key instead of your Claude Code login. Dilemma removes both variables for Claude turns, so meetings use your login. To use the key instead, turn off `dilemma.claude.useLogin`.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `dilemma.yourName` | *(account name)* | Your name in meetings. |
| `dilemma.defaultRounds` | `3` | Discussion rounds for new meetings (1–12). |
| `dilemma.turnTimeoutSeconds` | `600` | How long one invitee may take before the turn is cancelled. |
| `dilemma.maxTranscriptChars` | `60000` | Longest transcript sent each turn. Older remarks are left out first. |
| `dilemma.claude.path` | | Path to `claude`, if Dilemma doesn't find it. |
| `dilemma.codex.path` | | Path to `codex`, if Dilemma doesn't find it. |
| `dilemma.antigravity.path` | | Path to `agy`, if Dilemma doesn't find it. |
| `dilemma.claude.useLogin` | `true` | Use your Claude Code login and ignore `ANTHROPIC_API_KEY` / `ANTHROPIC_AUTH_TOKEN`. |
| `dilemma.claude.extraModels` | `[]` | More Claude model ids or aliases for the model picker. |
| `dilemma.codex.extraModels` | `[]` | More Codex model ids for the model picker. |
| `dilemma.antigravity.extraModels` | `[]` | More Antigravity model ids for the model picker. |
| `dilemma.codex.isolateUserConfig` | `true` | Run Codex without your `config.toml` and `.rules` files. |
| `dilemma.antigravity.cleanUpConversations` | `true` | Delete the Antigravity conversation each turn creates. |
| `dilemma.customProviders` | `[]` | Providers you added: VS Code language model vendors and command-line tools. |
| `dilemma.hiddenProviders` | `[]` | Built-in providers you removed. |

The path settings are machine-specific and never sync between computers.

Model lists come from each provider: Claude Code's aliases and current model ids, the models Codex lists in `~/.codex/models_cache.json`, and the output of `agy models`.

## Troubleshooting

- **A provider shows as not found.** Run **Dilemma: Check Providers**. Set the CLI's path in the settings if it's installed somewhere unusual.
- **A turn fails.** Use the invitee's test button on the setup screen, then open **Dilemma: Show Log** to see the command's output. Signing in again through the provider's own extension or CLI fixes most authentication errors.
- **Claude says "Invalid API key".** An API key in your environment is overriding your login. Keep `dilemma.claude.useLogin` on, or fix the key.
- **Codex answers appear all at once.** Codex doesn't stream text in headless mode, so its answers arrive whole. Claude and Antigravity stream as they write.
- **Long meetings.** When the transcript exceeds `dilemma.maxTranscriptChars`, invitees see the newest remarks and a note that earlier ones were left out.

## Development

```sh
npm install
npm run build        # bundle the extension and the webview into dist/
npm run watch        # rebuild on change
npm run typecheck    # TypeScript checks for the extension and the webview
npm test             # meeting-engine tests with fake providers
npm run smoke        # one real meeting through all installed CLIs with cheap models
npm run preview      # write out/harness-*.html: the UI with sample data, for a browser
npm run package      # build dist-vsix/dilemma-0.3.0.vsix
```

`npm run smoke` makes real model calls on your accounts: a one-round meeting with closing statements and two alignment maps, about nine short calls on Claude Haiku, a small Codex model and the smallest Antigravity model. Add `-- --chair codex` or `-- --chair antigravity` to have that invitee write the conclusion and the maps. `npm run smoke -- --detect` only lists the providers and models it finds.

| Path | Contents |
| --- | --- |
| `src/extension.ts` | Activation, commands, settings |
| `src/providers/` | Finding the providers and running one turn on each (`claude.ts`, `codex.ts`, `antigravity.ts`, `vscodeLm.ts` for VS Code language models, `command.ts` for command-line tools, `fileTools.ts` for their read-only file tools) |
| `src/meeting/session.ts` | The meeting engine: rounds, the queue, @mentions, pause, stop, retry, closing statements, the conclusion |
| `src/meeting/prompts.ts` | System prompts and turn prompts |
| `src/meeting/alignment.ts` | The alignment analyst's prompt and parsing its answer |
| `src/meeting/store.ts`, `minutes.ts` | Saving meetings, exporting minutes |
| `src/ui/` | The Dilemma view and its message handling |
| `src/shared/` | Types, character presets and helpers shared with the webview |
| `webview/` | The setup screen, the meeting room and the Alignment charts (`alignment.ts`) |
| `scripts/` | Engine tests, the smoke test and the UI preview |
