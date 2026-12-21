# Changelog

## 1.1.0 (2026-12-21)

- **Blind first round.** In round 1 every invitee answers without seeing anyone else's answer; when you take the floor between rounds, you give yours first. From round 2 everyone sees every answer, marked *blind*. It is on for new meetings; turn it off in **How the meeting runs** or with `/blind off` to have invitees speak in turn from the start, as before. Exported minutes mark the blind answers.
- **Debate only when needed.** When everyone gives the same answer in the blind round, by the chair's alignment map of it, the meeting stops and offers to skip the discussion and go straight to the conclusion (**Skip to the conclusion** or `/skip`); **Discuss anyway** starts round 2. On for new meetings; turn off **Skip the discussion when all agree** in **How the meeting runs** to always hold the discussion. It needs the blind first round and the alignment maps.
- **Position record.** Every alignment card now has counts beside the chair's consensus, such as *2 of 3 answered B · 1 switched*. When every member ends every turn with an answer letter (`Answer: B`), the counts are exact and marked so; otherwise they come from the chair's map and are marked as an estimate. The final card lists every switch (who, from what, to what, when, and whether to the position most of the others held the stage before), each linked to its turn, and the exported minutes have a **Position record** section. *moved* and *changed* are now *switched*.
- **Reliability label.** On the final alignment card of a multiple-choice question, a line such as *Right in 97% of our tests · groups the chair rated 90 or more (507 of 522)*: how often the group's answer was right in our tests when the chair rated the final consensus in the same band. Calibrated on 198 science questions (GPQA-Diamond) debated by three models from different companies; shown only when every member gave an answer letter and the members are not all the same model, never for open questions. The exported minutes carry it under the conclusion, and **How to read this** explains it.

## 1.0.2 (2026-12-17)

- A 30-second demo of a sample meeting at the top of the README and the Marketplace page.

## 1.0.1 (2026-12-16)

- A new Dilemma logo: the extension icon, the Activity Bar icon, the logo in the view and the README figures.

## 1.0.0 (2026-12-16)

The first public release.

- Every alignment card has a folded **How to read this**: the numbers are the chair's estimate, not a measurement; what agreement, consensus, confidence and *moved* mean; and why high consensus among AI models isn't proof. The README has the long version in **Reading the alignment cards**.
- Dilemma is licensed under the PolyForm Noncommercial License 1.0.0: free for personal, research, educational and other non-commercial use. Commercial use needs a separate license.
- Open models: download Qwen, Llama, Gemma, Mistral, DeepSeek and thousands of other open-weight models and hold meetings with them on your computer, through Ollama. The **Models** window (`/models`, **Open models** in the Providers window, or **Dilemma: Open Models…**) searches Ollama's library and every GGUF repository on Hugging Face, says which downloads fit in this computer's memory, shows download progress, and deletes models. It installs Ollama if it's missing and starts its server when a meeting needs it.
- Open models that can use tools read the meeting's folders with the same read-only tools as VS Code models; thinking models take an effort of `none` or `high`; each turn's context window grows with the meeting. Alignment maps from open models are held to the exact JSON shape, so small models can't break them.
- Ollama's cloud models, such as DeepSeek V4, Kimi and GLM: the **Cloud** tab of the Models window lists the ones ollama.com offers right now, signs this computer's Ollama in to ollama.com (`ollama signin`, no API key), and adds a model with nothing to download. Their turns run on Ollama's servers, and Ollama bills the tokens to your ollama.com account.
- Long invitee names in the alignment cards end in "…" instead of running into the next column; hover for the full name.
- Signing in happens in your browser, as in Claude Code: Dilemma asks, VS Code opens the provider's sign-in page after its usual "open this website?" check, and you authorize there. The provider keeps the sign-in; Dilemma stores no token, link, code, name or email, and doesn't log them. A CLI that can't show a sign-in page can still sign in in a terminal.
- Agent CLIs: **Add provider** offers Grok Build (xAI) and the GitHub Copilot CLI when they are installed. Dilemma runs the official CLI on your own sign-in and keeps it read-only: Grok Build runs in its read-only sandbox over the Agent Client Protocol, and Dilemma refuses every request except reading and searching; Copilot gets only its view, glob and grep tools.

- The Dilemma view is one chat, in the style of Claude Code. The setup form is gone: the first thing you send is the dilemma and starts the meeting.
- The composer does the setup. Invitees sit in its bottom row as model chips (click one to change it, hover and click × to remove it; the invitees icon seats another), and one icon per section opens its window: attachments and folders, invitees, how the meeting runs, providers. **Floor / Auto** switches whether the meeting waits for you after each round.
- Slash commands with completion for every setting and action: `/invite`, `/model`, `/rounds`, `/length`, `/conclude`, `/help` and more.
- Drop or paste files on the composer to attach them. Pasted text stays text in the box, however long. Files can be attached during the meeting too: they go with your remark and every invitee sees them from then on.
- Rounds, answer length, order, chair, the floor and folders can be changed while the meeting runs.
- Alignment is in the chat: a card after each round, and after the conclusion the agreement with the decision and how the meeting evolved. The separate Alignment view is gone.
- Mute an invitee for as many rounds as you like: they sit out the rounds and closing statements until you unmute them, but still answer @mentions. Use the speaker icon on their card, or `/mute` and `/unmute`.
- **Meetings** (the clock icon or `/history`) fills the view with every meeting: short titles, status and when each last changed, with search and **Select** to delete several at once. A meeting opened from it has a **← Meetings** link back.
- The line above the composer while someone speaks is just **esc to stop**.
- The view remembers unsent text, and Up and Down recall what you sent.

## 0.3.0

- Add providers: GitHub Copilot and any other models VS Code offers through its language model API, or any command-line tool (for example Ollama). Use **Add provider** in the provider bar; the × removes one.
- Folders: **Add folder…** lets every invitee open and search a folder's files, read-only. Claude Code and Antigravity get it through `--add-dir`, Codex through its read-only sandbox, and VS Code models through read-only file tools.
- A new meeting starts with just you as host and the **Invite another** card.
- An **Invite another** card picks the provider and model of a new invitee, so the same brand can sit at the table on several models.
- Invitees are named after their seat, such as "Claude - Opus 5.5", and the name follows the model until you type your own. `@Claude` asks every Claude invitee; `@Opus 5.5` asks one.
- Dilemma knows whether Claude Code, Codex and Antigravity are signed in, re-checks when the view opens or VS Code regains focus, and can sign in or out: click the provider in the provider bar.
- Any provider can be removed with its ×, the built-in ones included; **Add provider** brings those back. Provider chips read like invitee names, such as "Claude - 2.1.347".
- An invitee's color is one dot that opens the palette.
- Cards, messages and Alignment cells have a colored outline instead of a colored left edge and tint.
- Model lists have no repeats: Claude lists Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 once each (always the newest of each), and a "Default (…)" entry is left out when the model it means is listed.
- Fixed: the invitee color picker was hidden by a style from the Alignment charts, and attachments didn't show when the setup first opened.

## 0.2.0

- Alignment view: consensus per round, each member's position at every stage (shared color = shared position), pairwise agreement for any stage, and agreement with the final decision.
- Maps are made in the background after each round and after the conclusion by the conclusion writer's model. Turn this off in the setup; you can still map stages on demand.
- Minutes include an Alignment section.
- The Dilemma view is now the meeting itself: it opens on a new meeting's setup (seating your last lineup), runs meetings in place instead of in editor tabs, and has a History button for past meetings.

## 0.1.0

First version.

- Meetings with AI invitees from Claude Code, Codex and Antigravity, each on the model and reasoning effort you pick, playing a character you write or choose from 12 presets.
- You take part as an invitee: speak at any time, address someone with `@name`, give someone the floor, pause, stop or conclude.
- Rounds with the floor after each round, or on autopilot; optional closing statements; a structured conclusion written by the chair you pick.
- Retry for failed turns, reopening after the conclusion, Markdown minutes.
- Optional read-only access to the workspace. Codex runs in its read-only sandbox, Claude Code only gets read and search tools, and Antigravity runs in plan mode.
- Uses your existing sign-ins. Claude turns ignore `ANTHROPIC_API_KEY` unless you turn off `dilemma.claude.useLogin`.
