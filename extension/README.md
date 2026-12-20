<div align="center">

<img src="assets/dilemma-hero.svg" alt="Dilemma: put a hard question to a room of AI models; they argue it out round by round and leave you with a decision" width="100%" />

<br />

<p>
  <a href="https://marketplace.visualstudio.com/items?itemName=JavadMAlizadeh.dilemma"><img alt="Install from the VS Code Marketplace" src="https://img.shields.io/badge/VS%20Code%20Marketplace-Install-14b8a6?style=flat-square&logo=visualstudiocode&logoColor=white&labelColor=0d1838" /></a>
  <img alt="VS Code 1.95+" src="https://img.shields.io/badge/VS%20Code-1.95%2B-0d1838?style=flat-square&logo=visualstudiocode&logoColor=white" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-0d1838?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="Telemetry: none" src="https://img.shields.io/badge/telemetry-none-14b8a6?style=flat-square&labelColor=0d1838" />
  <img alt="License: PolyForm Noncommercial 1.0.0" src="https://img.shields.io/badge/license-PolyForm%20Noncommercial-14b8a6?style=flat-square&labelColor=0d1838" />
</p>

<p>
  <a href="#requirements"><img src="assets/nav/requirements.svg" height="36" alt="Requirements" /></a>
  <a href="#install"><img src="assets/nav/install.svg" height="36" alt="Install" /></a>
  <a href="#meeting"><img src="assets/nav/meeting.svg" height="36" alt="Holding a meeting" /></a>
  <a href="#alignment"><img src="assets/nav/alignment.svg" height="36" alt="Alignment" /></a>
  <a href="#how-it-works"><img src="assets/nav/architecture.svg" height="36" alt="How it works" /></a>
  <a href="#settings"><img src="assets/nav/settings.svg" height="36" alt="Settings" /></a>
  <a href="#privacy"><img src="assets/nav/privacy.svg" height="36" alt="Privacy" /></a>
</p>

</div>

---

Choose up to **8 AI invitees per meeting**. Mix cloud models with local models, or connect your own command-line tool.

<p align="center">
  <a href="https://github.com/JavadMAlizadeh/Dilemma#readme"><img src="assets/Dilemma-Demo.gif" alt="A 30-second sample meeting: five AI models discuss whether to rewrite a slow API in Rust" width="100%" /></a>
</p>

<p align="center"><sub>A sample meeting with five models. <a href="https://github.com/JavadMAlizadeh/Dilemma#readme">Watch it with sound on GitHub</a>.</sub></p>

Dilemma is a VS Code extension for holding meetings with AI models. You put a question on the table, invite models from Claude Code, Codex and Antigravity (and GitHub Copilot, open models running on your own computer, or any command-line tool you add), and give each one a character. They argue it out critically, round by round, and you take part as one of the invitees. The meeting ends with a written conclusion: the decision, why, where people disagreed, risks, next steps and everyone's final position. Alignment cards in the chat chart how far the members' thinking overlaps in each round and at the end.

Each invitee runs on the CLI of a coding agent you already use and are signed in to, or on an open model (Qwen, Llama, Gemma, Mistral, DeepSeek and thousands more) that Dilemma downloads and runs on your computer through Ollama. Dilemma doesn't ask you for API keys: it uses the Claude Code, Codex, Antigravity and other tools you already have installed, on the accounts you already use with them.

**Your meetings stay yours.** Dilemma has no server, no account and no telemetry. It saves meetings only on your computer, never stores your passwords, tokens or account details, and sends a meeting only to the providers you seat in it. See [Privacy](#privacy).

## <a name="requirements" href="#requirements"><img src="assets/icons/requirements.svg" width="28" height="28" alt="" align="absmiddle" /></a> Requirements

- VS Code 1.95 or later.
- At least one of these, installed and signed in, or [Ollama](https://ollama.com) for [open models](#open-models) (Dilemma can install it for you):

| Provider | What Dilemma runs | Where it looks for it |
| --- | --- | --- |
| **Claude Code** (Anthropic) | `claude` | The binary bundled with the Claude Code extension, then `PATH`, `~/.local/bin`, `~/.claude/local` |
| **Codex** (OpenAI) | `codex` | The binary bundled with the Codex extension (`openai.chatgpt`), then `PATH` |
| **Antigravity** (Google) | `agy` | `~/.gemini/bin/agy` (installed by the Antigravity extension), then `PATH` |
| **Grok Build** (xAI) | `grok` | `PATH`, then `~/.grok/bin`, `~/.local/bin`. Add it with **Add provider**. |
| **GitHub Copilot CLI** (GitHub) | `copilot` | `PATH`. Add it with **Add provider**. |

If a CLI lives somewhere else, set its path in the settings (see below). Run **Dilemma: Check Providers** to see what Dilemma found.

### <a name="signing-in" href="#signing-in"><img src="assets/icons/providers.svg" width="24" height="24" alt="" align="absmiddle" /></a> Signing in and out

Dilemma checks whether each provider is signed in whenever the view opens or VS Code regains focus, and treats a signed-out provider as unavailable. To sign in, open the **Providers** window (the plug icon in the composer, or `/providers`) and click the provider. It works the way Claude Code's own sign-in does:

1. Dilemma starts the provider's sign-in (`claude auth login`, `codex login`, `agy login`, `grok login`, `copilot login`, or Ollama's sign-in link) and asks you before going further.
2. **Open Sign-in Page** opens the provider's page in your browser, after VS Code's usual "open this website?" check. **Copy Link** lets you open it yourself. If the page asks for a code, Dilemma shows it to you.
3. You sign in and authorize on the provider's own website. Dilemma waits, and notices when you're done.

The provider's CLI (or Ollama) keeps the sign-in where it always does; Dilemma never sees your password or token and stores nothing about your account. If a CLI can't show a sign-in page, Dilemma offers to run its sign-in in a terminal instead.

Signing out runs the CLI's own sign-out (`claude auth logout`, `codex logout`, `agy logout`, `grok logout`, `ollama signout`). The CLIs share their sign-in with their VS Code extensions, so signing out in one signs out the other.

### <a name="adding-providers" href="#adding-providers"><img src="assets/icons/providers.svg" width="24" height="24" alt="" align="absmiddle" /></a> Adding providers

**Add provider** in the Providers window (or **Dilemma: Add Provider…**) adds a brand:

- **Language models in VS Code.** Every model another extension offers through VS Code's language model API, grouped by vendor. GitHub Copilot is the usual one: add it and its models (GPT, Claude, Gemini and others, depending on your plan) become seats. The first turn asks you to allow Dilemma to use them. These invitees can open the meeting's folders through read-only tools Dilemma gives them.
- **Agent CLIs.** Grok Build (xAI) and the GitHub Copilot CLI, once they're installed. Dilemma runs the official CLI on your own sign-in, read-only: Grok Build runs in its read-only sandbox, and Dilemma turns down everything it asks to do except reading and searching files; Copilot gets only its tools for viewing and searching files. Gemini CLI isn't offered, because Google's terms don't allow other apps to use its sign-in.
- **A command-line tool.** Any CLI that takes a prompt and prints an answer, for example `ollama run {model}` or `copilot -p {prompt} --model {model}`. `{model}` becomes the invitee's model and `{prompt}` the prompt; without `{prompt}` the prompt goes to stdin. You list the model ids to offer.

- **Open models (Ollama).** Opens the Models window; see [Open models](#open-models).

Added providers are kept in the `dilemma.customProviders` setting. The × on any provider removes it from Dilemma, the built-in ones included (they are listed in `dilemma.hiddenProviders`); **Add provider** brings a built-in one back.

### <a name="open-models" href="#open-models"><img src="assets/icons/models.svg" width="24" height="24" alt="" align="absmiddle" /></a> Open models

Dilemma can download open-weight models and hold meetings with them on your computer, with no account, key or usage limit. It runs them through [Ollama](https://ollama.com), a free program that downloads and runs models locally. Open the **Models** window (**Open models** in the Providers window, `/models`, or **Dilemma: Open Models…**):

- **On this computer** lists the models Ollama has, with their size, parameters, quantization, context window and what they can do (*reads files*, *thinks*, *vision*). **Invite** seats an invitee on one; the bin deletes it.
- **Ollama library** searches [ollama.com/library](https://ollama.com/library). Open a model to see its sizes and download one; *Other precisions and formats* shows the q8_0, fp16 and other builds of the same model.
- **Hugging Face** searches every GGUF repository on [huggingface.co](https://huggingface.co/models?library=gguf) (trending ones first when you haven't typed anything). Open one to pick a quantization: Q4_K_M is marked *recommended*, smaller ones (Q3, IQ2) trade quality for memory, larger ones (Q6, Q8) the other way.
- **Cloud** lists the large models Ollama runs on its own servers (DeepSeek V4, Kimi, GLM, gpt-oss and others), live from ollama.com. **Sign in to Ollama** connects this computer's Ollama to your ollama.com account in your browser, with no API key; **Add** makes a model available to invitees, with nothing to download. Cloud turns run on Ollama's servers, and Ollama bills their tokens to your ollama.com account.
- **Download by name** takes anything Ollama can pull: `qwen3:8b`, `hf.co/owner/repo:Q4_K_M`, or a Hugging Face or ollama.com link.

Each download shows whether it **fits** in this computer's memory (a model needs about its download size plus room for the conversation), a progress bar, and a × that stops it; downloading it again resumes where it stopped.

If Ollama isn't installed, the window offers to install it: with Homebrew on macOS, Ollama's install script on Linux, winget on Windows, or from its download page. If it is installed but not running, Dilemma starts its server when a meeting needs it and stops it when VS Code closes. Ollama becomes a provider once it has a model.

Things to know about open models:

- **Speed and memory.** Turns run on your CPU and GPU. Small models (1–9B parameters) answer in seconds; 30B and larger ones need a lot of memory and take longer, and the first turn on a model includes loading it ("loading the model").
- **The chair.** The conclusion and the alignment maps are the hardest jobs, so make the strongest model the chair (`/chair`). Dilemma holds open models to the exact JSON shape of an alignment map, but a very small model may still misjudge who stands where.
- **Files.** Models that can use tools (*reads files*) open the shared folders with the same read-only tools as Copilot models. The others only see attached files.
- **Thinking.** For models that think before answering, the invitee's effort turns it off (`none`) or on (`high`; gpt-oss takes `low`, `medium` or `high`). Thinking is slower but often better.
- **Context.** Dilemma sizes each turn's context window to its prompt, up to what the model supports, so long meetings aren't silently cut short. `dilemma.ollama.contextLength` fixes it instead.
- **What can't be downloaded.** Cloud models aren't downloads, so the library leaves them out; they are in the **Cloud** tab. Ollama can't download a GGUF quantization that is split into several files; those are listed with their number of parts. Gated Hugging Face repositories need you to accept their terms on Hugging Face and to add your Ollama key (the text of `~/.ollama/id_ed25519.pub`) at [huggingface.co/settings/keys](https://huggingface.co/settings/keys).

## <a name="install" href="#install"><img src="assets/icons/install.svg" width="28" height="28" alt="" align="absmiddle" /></a> Install

From the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=JavadMAlizadeh.dilemma): click **Install** there, or search for **Dilemma** in the Extensions view (by JavadMAlizadeh) and install it.

From a packaged build:

```sh
npm install
npm run package          # writes dist-vsix/dilemma-1.0.2.vsix
code --install-extension dist-vsix/dilemma-1.0.2.vsix
```

Then reload the VS Code window. If the `code` command isn't on your `PATH`, use **Extensions: Install from VSIX…** from the Command Palette instead.

To run from source, open this folder in VS Code and press F5 (**Run Dilemma**).

## <a name="meeting" href="#meeting"><img src="assets/icons/meeting.svg" width="28" height="28" alt="" align="absmiddle" /></a> Holding a meeting

The Dilemma view is one chat, in the style of Claude Code. It starts in the Activity Bar; drag it into the secondary sidebar to keep it beside Claude Code, Codex and Antigravity. **+** at the top of the view starts a new meeting and the clock opens **History**. You can also select text in an editor and choose **Discuss Selection in a Meeting**; the selection is attached.

<p align="center">
  <img src="assets/meeting-flow.svg" alt="How a meeting runs, in three phases. Set up in the composer: seat invitees, choose how it runs, add files and folders, then send the dilemma. Discuss round by round: every invitee speaks, the chair's model maps the alignment, and you take the floor; more rounds loop back. Wrap up: closing statements, the conclusion and the final alignment." width="100%" />
</p>

There is no setup form: everything happens in the composer at the bottom.

1. **Seat your invitees.** They sit in the composer's bottom row as chips showing their model and effort, for example "● Opus 5.5 High". The 👥 icon opens the Invitees window, where **Invite another** seats someone new; click a chip to change its provider, model, effort, name, role, character (one of the presets or your own) and color. Hover over a chip and click its × to remove that invitee. The same brand can sit at the table several times, on different models, up to 8 invitees. New invitees are named after their seat, such as "Claude - Opus 5.5"; the name follows the model until you type your own.
2. **Write the dilemma and press Enter.** What you send first becomes the question on the table, and the meeting starts. Be specific: the options, the constraints and what a good outcome looks like. If something is missing (nobody is invited, say), Dilemma tells you in the chat and offers a fix; the dilemma stays and **Start meeting** (or `/start`) starts it later.

Each section of the old setup has one icon in the bottom row, which opens its window:

| Icon | Window | What's in it |
| --- | --- | --- |
| 📎 | **Attachments and folders** | Attach files, share a folder that invitees may open and search (read-only), or attach the editor selection. |
| 👥 | **Invitees** | You (your name, role and stake) and every invitee, plus **Invite another**. The flask button asks an invitee to introduce themselves, a quick way to check its model works. |
| ⚙ | **How the meeting runs** | Discussion rounds, answer length (brief, standard, detailed), speaking order, who writes the conclusion, the floor after each round, a blind first round, skipping the discussion when all agree, closing statements, alignment maps, reading this workspace, the title and the background. |
| 🔌 | **Providers** | Sign in or out, remove a provider, **Add provider**, **Re-check**. |

Next to the icons, **Floor / Auto** switches between waiting for you after each round and running to the conclusion on its own.

You can also drop files on the composer or paste them. Pasted text stays text in the box, however long.

### <a name="slash-commands" href="#slash-commands"><img src="assets/icons/commands.svg" width="24" height="24" alt="" align="absmiddle" /></a> Slash commands

Type `/` for the command menu. It completes command names, then each argument (providers, models, invitees, presets, levels). Invitees can be named in full, in part, or by number (`/model 2 sonnet`).

| Command | What it does |
| --- | --- |
| `/invite [provider] [model] [character]` | Seat an invitee, e.g. `/invite codex gpt-6.3-astra skeptic` |
| `/remove`, `/model`, `/provider`, `/effort`, `/character`, `/role`, `/rename` `<invitee> …` | Change an invitee before the meeting starts |
| `/test <invitee>` | Ask an invitee to introduce themselves |
| `/name`, `/me` | Your name, and your stake or perspective |
| `/title`, `/background` | Name the meeting; facts everyone should know |
| `/rounds <n>`, `/length`, `/order`, `/chair` | How the meeting runs; these work during the meeting too |
| `/floor`, `/blind`, `/closing`, `/automap`, `/workspace` `[on\|off]` | Toggles; without an argument they flip (`/blind` only before the meeting starts) |
| `/attach`, `/folder`, `/selection` | Add files, a folder, the editor selection |
| `/ask`, `/mute`, `/unmute`, `/continue`, `/pause`, `/stop`, `/skip`, `/conclude`, `/retry`, `/reopen` | Run the meeting |
| `/map`, `/align` | Map stages that have no alignment map; jump to the latest one |
| `/models` | Download open models and run them on this computer |
| `/new`, `/history`, `/export`, `/duplicate`, `/copy`, `/providers`, `/help` | Everything else |

Up and Down in an empty composer walk through what you sent.

### <a name="in-the-meeting" href="#in-the-meeting"><img src="assets/icons/room.svg" width="24" height="24" alt="" align="absmiddle" /></a> In the meeting

- Round 1 is blind: every invitee gives an opening position without seeing anyone else's, so nobody just echoes whoever spoke first. If you take the floor between rounds, the meeting asks for your own answer first (or **Skip my answer**); nobody sees it until everyone has answered. From round 2 everyone sees every answer, marked *blind*, and the discussion starts. A remark or `@mention` during round 1 is heard once the blind answers are in. To have invitees speak in turn from the start, as in Dilemma 1.0, turn off **Blind first round** in **How the meeting runs** (or `/blind off`) before you start.
- If everyone, you included when you answered, gives the same answer in the blind round, the meeting stops and offers **Skip to the conclusion**: the chair writes it straight away, with no discussion and no closing statements, which saves most of the meeting's calls. **Discuss anyway** (or anything you write) starts round 2 as usual. Whether the answers match is the chair's reading of round 1 in its alignment map, an estimate, so the offer needs the alignment maps on. Members who agree can still share a mistake, so the choice stays yours. Turn off **Skip the discussion when all agree** in **How the meeting runs** before you start to always hold the discussion.
- Speak at any time. A remark you send while someone is talking is queued above the composer and heard as soon as they finish. Files you attach go with your remark, and every invitee sees them from then on.
- Write `@name` to put a question to one invitee; they answer next, in place of their regular turn that round. With seat names, `@Opus 5.5` or the full name works, and `@Claude` asks every Claude invitee. Clicking an invitee's chip opens their card, where **Give the floor** lets them speak next.
- Mute an invitee (the speaker icon on their card, or `/mute`) and they sit out the rounds and closing statements until you unmute them; for example, mute Claude for round 2 and unmute it before round 3. Muting takes effect at once, unmuting from the next round. A muted invitee still answers when you `@mention` them or give them the floor, and the chair still writes the conclusion.
- While someone speaks, their chip pulses and their message streams in. **Esc** (or the stop button) cuts them off and keeps what they said so far; **Pause** stops after them; **Conclude** moves on to the closing statements and the conclusion.
- Settings changed during the meeting (rounds, answer length, order, chair, the floor, folders) apply from the next turn.
- When you have the floor, start the next round, conclude, or ask for one more round once the planned rounds are done.
- If a model fails to answer, its message offers **Retry**. You can also carry on without that invitee, or go back to the setup if nobody has spoken yet.
- Writing after the conclusion reopens the meeting for an extra round.
- **Meetings** (the clock icon in the view's title bar, or `/history`) fills the view with every meeting, newest first: search them, open one (a **← Meetings** link takes you back), or **Select** several to delete them.
- **Export minutes** (or `/export`) saves the meeting as Markdown: the dilemma, the participants and their models, the conclusion, the alignment and the full transcript.

### <a name="alignment" href="#alignment"><img src="assets/icons/alignment.svg" width="24" height="24" alt="" align="absmiddle" /></a> Alignment

Alignment is part of the chat. After each round, a card shows where everyone stands:

<p align="center">
  <img src="assets/alignment.svg" alt="Alignment over a meeting: after each round the chair's model places every member on a position. Antigravity starts on Rust now while Claude and Codex hold TypeScript now; round by round they meet on TypeScript with the Rust hot path later, and consensus rises from 41 to 65, 72 and 88." width="100%" />
</p>

- **Consensus**: the mean agreement between every pair of members, 0–100, with the change since the last map.
- **Position record**: counts beside the consensus, such as *2 of 3 answered B · 1 switched*, marked *exact* or *estimate* (see below).
- **Positions**: each position and who holds it, with their confidence. *switched* marks a member who changed position.
- **Who agrees with whom** (folded): pairwise agreement for that stage.

After the conclusion, the final card of a multiple-choice question adds a **reliability label**, such as *Right in 97% of our tests · groups the chair rated 90 or more*, and every final card adds each member's **agreement with the decision**, the whole **position record** (each stage's counts, and every switch: who, from what, to what, when, and whether to the position most of the others held the stage before; click one to read that turn), and **how the meeting evolved**: consensus over the rounds and every member's position at every stage. The exported minutes have the position record too.

#### Reading the alignment cards

Each card has a folded **How to read this** with a short version of what follows.

- **An estimate, not a measurement.** After each round, the chair's model reads the transcript and judges where everyone stands. The numbers are its reading of the debate, so check them against what was actually said, especially before relying on them.
- **Positions.** Each position is one recommendation, worded by the chair's model. Members who recommend substantially the same thing share a position even if their reasons differ, and a position keeps its color on every card. The % after a name is that member's confidence: what they stated, or else the chair's estimate from how firmly they argued.
- **Agreement and consensus.** Each pair of members gets an agreement score: 100 means the same recommendation for the same reasons, about 50 means partial overlap, and 0 means opposed. Consensus is the average over every pair. As a rough guide, 80 or more is broad agreement, 50–80 is partial, and under 50 is a real split. The number after it is the change since the previous map.
- **Position record: exact or estimate.** When every member ends every turn with a line such as `Answer: B` (a multiple-choice question; ask for it in the dilemma), the record counts those letters, so its counts are exact and marked *exact*. Otherwise it counts the positions in the chair's maps, so it is an estimate like the rest of the card, and marked *estimate*. Either way it stands beside the consensus, which is always the chair's estimate.
- **switched** marks a member who took a different position than at the previous stage. *To the position most others held* means they moved to the position most of the other members held the stage before. That records the switch, not its cause: models also change their answers with nobody to follow. Read that member's turn: what changed their mind is often the most useful part of the meeting.
- **Agreement with the decision** (final card only) shows how closely each member's final position matches the conclusion, from 100 (fully) to 0 (opposed). Before acting on the decision, read the closing statement of anyone who scores low: they are telling you what the decision may have missed.
- **Reliability label** (final card, multiple-choice questions only). How often the group's answer was right in our tests when the chair rated the final consensus in the same band: 70% under 80, 90% from 80 to 89, 97% at 90 or more. The tests were 198 science multiple-choice questions (GPQA-Diamond), each debated by three models from different companies (Claude Haiku, Codex and Gemini) and concluded by each of them as chair. There, the chair's rating told right answers from wrong ones far better than counting who agreed. It is a share from past tests, not a guarantee: other models, other questions or another chair may do better or worse. Dilemma shows it only when every member ended every turn with an answer letter and the members are not all the same model (with copies of one model the rating told nothing); it never shows it for open questions, which have no answer key. Hover over it for the interval and the counts.
- **High consensus is not proof.** AI models tend to give way to one another, so a quick rise in consensus can be politeness rather than persuasion. Look at whether someone moved because of an argument or a fact, or simply fell in line. A split that lasts to the end is useful too: it shows where the decision rests on your own judgment.

Hover over or focus a member, a cell or a point for their own words. Maps are made in the background, so the meeting never waits for them. If a map fails, its card offers **Try again**; if alignment maps were off, `/map` (or the button after the conclusion) maps the missing stages.

A meeting keeps running while the view shows another one.

## <a name="how-it-works" href="#how-it-works"><img src="assets/icons/architecture.svg" width="28" height="28" alt="" align="absmiddle" /></a> How it works

Each turn starts the speaking invitee's CLI in headless mode. Its system prompt carries the character and the rules of the meeting, and its prompt carries the dilemma, the background, the attachments, the transcript so far (in the blind first round, without anyone else's answer) and what is expected of the invitee now. The CLI sends that to the provider using your existing sign-in, so usage counts against your Claude, ChatGPT or Google plan, as it would in the agent's own chat. Turns are stateless: every invitee rereads the transcript each time, so they all work from the same record.

<p align="center">
  <img src="assets/architecture.svg" alt="Where a meeting runs: inside VS Code the Dilemma view talks to the extension host, which keeps meetings as JSON, shares folders read-only and reaches VS Code models. Turns run on agent CLIs in headless, read-only modes (Claude Code, Codex, Antigravity or any CLI) with your existing sign-in, or on open models that Ollama runs on this computer." width="100%" />
</p>

<p align="center">
  <img src="assets/turn.svg" alt="One turn as a sequence: you ask an invitee, the view sends the remark and files to the meeting engine, which queues the invitee and starts its agent CLI (or asks Ollama, for an open model) with the character, rules, dilemma, files and transcript. The CLI calls your account, or the open model runs on this computer, and streams the answer back live into the chat, and after the round the chair's model maps the alignment into a card." width="100%" />
</p>

Invitees are meant to talk, not act:

- **Claude Code** gets no tools. With folders to read it gets only `Read`, `Grep` and `Glob`, plus `--add-dir` for each extra folder. MCP servers and slash commands are off, and no session is saved.
- **Codex** runs in its read-only sandbox, never asks for approval, and saves no session. By default it also ignores your `~/.codex/config.toml` (plugins, MCP servers, notify hooks) and your execpolicy `.rules` files, while still using your default model.
- **Antigravity** runs in plan mode, where file edits and commands are denied but reading works. It has no system-prompt option, so the meeting instructions are sent with the prompt. Each turn creates an Antigravity conversation, which Dilemma deletes afterwards by default.

Alignment maps run the same way on the conclusion writer's seat. The model gets the transcript up to the end of that stage and returns the positions, pairwise agreement scores and, for the final stage, each member's agreement with the decision, as JSON. The scores are the model's judgement, not a measurement: read them as a summary of the discussion.

- **GitHub Copilot and other VS Code models** get three read-only tools from Dilemma (list, read and search files), limited to the meeting's folders.
- **Grok Build** runs over the Agent Client Protocol (`grok agent stdio`) in its read-only sandbox, with its file-writing tool and cross-session memory off. Dilemma answers every permission request itself: reading and searching are allowed, edits, commands and web fetches are refused.
- **GitHub Copilot CLI** gets the prompt on stdin and only its `view`, `glob` and `grep` tools; shell and file writes are denied, and your custom instructions and built-in MCP servers are left out.
- **Command-line tools** run in the first folder and are told where the others are; whether they read them depends on the tool.
- **Open models** run through Ollama's API on your computer (`http://127.0.0.1:11434`, or `dilemma.ollama.url`). Models that can use tools get the same three read-only file tools; nothing leaves your computer except the downloads themselves. Cloud models are the exception: Ollama sends their turns to its servers.

Without folders, invitees run in an empty folder inside Dilemma's storage. With them, they run in the first added folder (or your workspace folder, when **Invitees may read this workspace** is on).

Meetings are saved as JSON files on your computer; [Privacy](#privacy) says where, and what else Dilemma keeps.

### Claude Code and `ANTHROPIC_API_KEY`

If `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` is set in your environment (for example exported from `~/.zshrc`, which VS Code loads on macOS), the Claude CLI uses that key instead of your Claude Code login. Dilemma removes both variables for Claude turns, so meetings use your login. To use the key instead, turn off `dilemma.claude.useLogin`.

## <a name="settings" href="#settings"><img src="assets/icons/settings.svg" width="28" height="28" alt="" align="absmiddle" /></a> Settings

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
| `dilemma.ollama.url` | | Ollama's address. Empty: `OLLAMA_HOST`, else `http://127.0.0.1:11434`. |
| `dilemma.ollama.path` | | Path to `ollama`, if Dilemma doesn't find it. |
| `dilemma.ollama.contextLength` | `0` | Context window for open-model turns, in tokens. `0` sizes it to each turn. |
| `dilemma.ollama.keepAlive` | `10m` | How long Ollama keeps a model loaded after a turn (`0` unloads it at once). |
| `dilemma.ollama.cloudModels` | `[]` | Ollama cloud models invitees can use, added from the **Cloud** tab. |
| `dilemma.customProviders` | `[]` | Providers you added: VS Code language model vendors, Ollama, agent CLIs and command-line tools. |
| `dilemma.hiddenProviders` | `[]` | Built-in providers you removed. |

The path settings are machine-specific and never sync between computers.

Model lists come from each provider: Claude Code's aliases and current model ids, the models Codex lists in `~/.codex/models_cache.json`, the output of `agy models`, and the chat models Ollama has downloaded.

## <a name="privacy" href="#privacy"><img src="assets/icons/privacy.svg" width="28" height="28" alt="" align="absmiddle" /></a> Privacy

Dilemma runs on your computer, inside VS Code. It has no server and no account of its own, and it collects no telemetry or analytics. What it keeps stays on your computer.

**What Dilemma keeps, on your computer only**

- **Your meetings**: your name as it appears in the meeting, the dilemma, the background, the text of attached files, the transcript, the conclusion and the alignment maps. Each meeting is a JSON file in VS Code's storage for the extension:
  - macOS: `~/Library/Application Support/Code/User/globalStorage/javadmalizadeh.dilemma/meetings`
  - Windows: `%APPDATA%\Code\User\globalStorage\javadmalizadeh.dilemma\meetings`
  - Linux: `~/.config/Code/User/globalStorage/javadmalizadeh.dilemma/meetings`

  They are never uploaded, and VS Code's Settings Sync doesn't copy them to other computers. Delete meetings on the **Meetings** page (`/history`; **Select** deletes several at once), which removes their files, or delete the folder.
- **Text you haven't sent yet**, so it's still in the composer when you come back.
- **Your Dilemma settings**: the providers you added, paths, model names and, if you set it, `dilemma.yourName`. They're ordinary VS Code settings. If you use Settings Sync, VS Code syncs them like your other settings, except the paths.
- **The Dilemma log** (**Dilemma: Show Log**): which provider and model ran each turn, the folders it ran in, and error messages. VS Code keeps it with its other logs on your computer.

**What Dilemma never stores**

Passwords, tokens or API keys; sign-in links or codes; the name or email address of your accounts. You sign in on each provider's own website ([Signing in](#signing-in)), and the provider's CLI or Ollama keeps that sign-in, as it does when you use it without Dilemma. Dilemma only shows how you're signed in, such as "Claude Pro" or Ollama's "free plan", and forgets it when VS Code closes.

**What leaves your computer**

- **A turn goes to that invitee's provider.** To answer, an invitee's model needs the meeting: the dilemma, the background, attached files, the transcript so far, and any files it opens in the folders you share. Dilemma sends that to the provider you seated it on, and to no one else: Anthropic (Claude Code), OpenAI (Codex), Google (Antigravity), xAI (Grok Build), GitHub (Copilot), the extension behind a VS Code language model, or ollama.com for Ollama cloud models. Each provider handles it under its own terms and privacy policy, as in its own chat, so seat only providers you're comfortable sharing the meeting with.
- **Open models on your computer send nothing.** Their turns run on your own computer through Ollama.
- **Finding models.** Searches in the Models window go to ollama.com or huggingface.co, which is also where downloads come from. The Cloud tab reads the public list of cloud models from ollama.com.

**What invitees can do on your computer**

Invitees read; they never change anything. Dilemma runs every provider in its read-only mode: no file edits, and no commands that change anything ([How it works](#how-it-works) has the details for each provider). How far they can read depends on the provider:

- **Claude Code, the GitHub Copilot CLI, VS Code models and open models** can open only the folders you share. Without shared folders they see no files at all, only what you attach.
- **Codex, Antigravity and Grok Build** read through their own read-only sandboxes. Those stop any writing, but they don't limit reading to the shared folders, and Codex can also search the web. If a computer has files that shouldn't reach those providers, keep them out of meetings there.

## <a name="troubleshooting" href="#troubleshooting"><img src="assets/icons/troubleshooting.svg" width="28" height="28" alt="" align="absmiddle" /></a> Troubleshooting

- **A provider shows as not found.** Run **Dilemma: Check Providers**. Set the CLI's path in the settings if it's installed somewhere unusual.
- **A turn fails.** Use the invitee's test button on the setup screen, then open **Dilemma: Show Log** to see the command's output. Signing in again through the provider's own extension or CLI fixes most authentication errors.
- **Claude says "Invalid API key".** An API key in your environment is overriding your login. Keep `dilemma.claude.useLogin` on, or fix the key.
- **Codex answers appear all at once.** Codex doesn't stream text in headless mode, so its answers arrive whole. Claude and Antigravity stream as they write.
- **An open model is slow or fails to load.** Pick a smaller model or quantization (the Models window says which ones fit), set the invitee's effort to `none` for thinking models, or seat fewer different open models: each one has to be loaded in turn.
- **An open model's answers are off topic or cut short.** Small models follow long instructions less well. Make a larger model the chair, and keep `dilemma.ollama.contextLength` at `0` so the window grows with the meeting.
- **Long meetings.** When the transcript exceeds `dilemma.maxTranscriptChars`, invitees see the newest remarks and a note that earlier ones were left out.

## <a name="development" href="#development"><img src="assets/icons/development.svg" width="28" height="28" alt="" align="absmiddle" /></a> Development

The extension lives in the `extension/` folder of the repository; run everything from there. **Run Dilemma** in VS Code's Run view (with the repository folder open) builds it and starts it in a new window.

```sh
cd extension
npm install
npm run build        # bundle the extension and the webview into dist/
npm run watch        # rebuild on change
npm run typecheck    # TypeScript checks for the extension and the webview
npm test             # meeting-engine tests with fake providers
npm run smoke        # one real meeting through all installed CLIs with cheap models
npm run preview      # write out/harness-*.html: the UI with sample data, for a browser
npm run package      # build dist-vsix/dilemma-<version>.vsix
```

`npm run smoke` makes real model calls on your accounts: a one-round meeting with closing statements and two alignment maps, about nine short calls on Claude Haiku, a small Codex model and the smallest Antigravity model. Add `-- --chair codex` or `-- --chair antigravity` to have that invitee write the conclusion and the maps. `npm run smoke -- --detect` only lists the providers and models it finds. `npm run smoke -- --ollama` holds the same meeting on two open models through Ollama (`-- --ollama qwen3:14b,llama3.2` picks them; the first one chairs).

| Path | Contents |
| --- | --- |
| `src/extension.ts` | Activation, commands, settings |
| `src/providers/` | Finding the providers and running one turn on each (`claude.ts`, `codex.ts`, `antigravity.ts`, `vscodeLm.ts` for VS Code language models, `command.ts` for command-line tools, `fileTools.ts` for their read-only file tools, `agents/` for agent CLIs such as Grok Build and Copilot CLI, `ollama/` for open models: the API client, the server and downloads, the adapter and the catalogs) |
| `src/meeting/session.ts` | The meeting engine: rounds, the queue, @mentions, pause, stop, retry, closing statements, the conclusion |
| `src/meeting/prompts.ts` | System prompts and turn prompts |
| `src/meeting/alignment.ts` | The alignment analyst's prompt and parsing its answer |
| `src/meeting/store.ts`, `minutes.ts` | Saving meetings, exporting minutes |
| `src/ui/` | The Dilemma view and its message handling; `openModels.ts` is the Models window's host side; `signIn.ts` is the browser sign-in |
| `src/shared/` | Types, character presets and helpers shared with the webview |
| `webview/` | The chat (`main.ts`), slash commands (`commands.ts`), DOM helpers (`dom.ts`) and the alignment cards and charts (`alignment.ts`) |
| `scripts/` | Engine tests, the smoke test, the UI preview, the README figures (`figures.mjs`) and the Marketplace README (`readme-vsix.mjs`) |

## License

Dilemma is an independent project. It isn't affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google, GitHub, Microsoft, xAI or Ollama. Claude, Claude Code, Codex, ChatGPT, Antigravity, Gemini, GitHub Copilot, Grok, VS Code and Ollama are trademarks of their owners, named here only to say which tools Dilemma works with. Dilemma runs each provider's own tool on your own account, so that provider's terms of use apply to everything it does in a meeting. If you'd rather run Claude under Anthropic's API terms, set `ANTHROPIC_API_KEY` and turn off `dilemma.claude.useLogin` (see [Claude Code and `ANTHROPIC_API_KEY`](#claude-code-and-anthropic_api_key)).

Dilemma is free for personal, research, educational and other non-commercial use under the [PolyForm Noncommercial License 1.0.0](LICENSE). Using it for a business or any other commercial purpose needs a separate commercial license from the author: please open an issue on [GitHub](https://github.com/JavadMAlizadeh/Dilemma/issues) to ask.
