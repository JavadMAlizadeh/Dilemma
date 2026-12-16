// Writes out/harness-*.html: the webview bundle with mock data and a VS Code-like
// dark theme, for checking the UI in a browser without VS Code.
//   node esbuild.mjs && node scripts/harness.mjs
import { mkdirSync, writeFileSync } from 'node:fs';

const theme = {
  '--vscode-editor-background': '#1f1f1f',
  '--vscode-foreground': '#cccccc',
  '--vscode-descriptionForeground': '#9d9d9d',
  '--vscode-widget-border': '#313131',
  '--vscode-editorWidget-background': '#202020',
  '--vscode-input-background': '#313131',
  '--vscode-input-foreground': '#cccccc',
  '--vscode-input-border': '#3c3c3c',
  '--vscode-focusBorder': '#0078d4',
  '--vscode-button-background': '#0078d4',
  '--vscode-button-foreground': '#ffffff',
  '--vscode-button-hoverBackground': '#026ec1',
  '--vscode-button-secondaryBackground': '#313131',
  '--vscode-button-secondaryForeground': '#cccccc',
  '--vscode-button-secondaryHoverBackground': '#3c3c3c',
  '--vscode-dropdown-background': '#313131',
  '--vscode-dropdown-border': '#3c3c3c',
  '--vscode-textLink-foreground': '#4daafc',
  '--vscode-textCodeBlock-background': '#2b2b2b',
  '--vscode-font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  '--vscode-font-size': '13px',
  '--vscode-editor-font-family': 'Menlo, Monaco, monospace',
};

const providers = [
  {
    id: 'claude', label: 'Claude Code', vendor: 'Anthropic', available: true, version: '2.1.347',
    models: [{ id: '', label: 'Default (opus)' }, { id: 'fable', label: 'Fable (latest)' }, { id: 'opus', label: 'Opus (latest)' }, { id: 'sonnet', label: 'Sonnet (latest)' }, { id: 'haiku', label: 'Haiku (latest)' }],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'], suggestedModel: 'opus', suggestedEffort: '',
  },
  {
    id: 'codex', label: 'Codex', vendor: 'OpenAI', available: true, version: '0.178.0-alpha.5',
    models: [{ id: '', label: 'Default (gpt-6.3-astra)' }, { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }, { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], suggestedModel: 'gpt-6.3-astra', suggestedEffort: 'medium',
  },
  {
    id: 'antigravity', label: 'Antigravity', vendor: 'Google', available: true, version: '1.5.31',
    models: [{ id: '', label: 'Default' }, { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' }, { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' }],
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], suggestedModel: 'gemini-4-hydrogen-high', suggestedEffort: '',
  },
];

const presets = [
  { id: 'skeptic', name: 'Ada', role: 'The Skeptic', persona: 'Assumes every claim is wrong until it is backed by evidence. Asks for data, base rates and precedents, hunts for hidden assumptions and wishful thinking, and names the most likely way each plan fails. Polite but relentless.' },
  { id: 'engineer', name: 'Max', role: 'Pragmatic Engineer', persona: 'Cares about what can actually be built, shipped and maintained by this team with the time and skills it has. Thinks in effort estimates, complexity, technical debt, migration paths and operational load. Distrusts hype and big-bang rewrites.' },
  { id: 'visionary', name: 'Nova', role: 'Visionary Strategist', persona: 'Thinks three to five years ahead. Pushes for bold options with asymmetric upside, asks what the decision looks like if it goes right, and worries more about missed opportunities than small risks. Impatient with incrementalism.' },
];

const participants = [
  { id: 'you', kind: 'human', name: 'Javad', role: 'Host', persona: '', color: '#A371F7' },
  { id: 'p-ada', kind: 'ai', name: 'Ada', role: 'The Skeptic', persona: presets[0].persona, provider: 'claude', model: 'opus', effort: '', color: '#D97757' },
  { id: 'p-max', kind: 'ai', name: 'Max', role: 'Pragmatic Engineer', persona: presets[1].persona, provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium', color: '#10A37F' },
  { id: 'p-nova', kind: 'ai', name: 'Nova', role: 'Visionary Strategist', persona: presets[2].persona, provider: 'antigravity', model: 'gemini-4-hydrogen-high', effort: '', color: '#4285F4' },
];

const base = {
  id: 'm1',
  title: 'Rust or TypeScript for the MVP backend?',
  agenda: 'Should our 3-person startup write the backend of its MVP in **Rust** or in **TypeScript**?',
  context: 'Two of us know TypeScript well; one knows some Rust. The MVP must ship in 8 weeks.',
  attachments: [{ name: 'docs/architecture.md', path: '/x/docs/architecture.md', content: '...' }],
  participants,
  settings: { rounds: 3, responseLength: 'standard', turnOrder: 'fixed', pauseAfterRound: true, closingStatements: true, chairId: 'p-ada', workspaceAccess: false },
  messages: [],
  status: 'draft',
  round: 0,
  createdAt: Date.now() - 600000,
  updatedAt: Date.now(),
};

let t = Date.now() - 300000;
const msg = (speakerId, kind, text, extra = {}) => ({ id: `m${(t += 23000)}`, speakerId, kind, text, round: 1, ts: t, durationMs: speakerId === 'you' || kind === 'system' ? undefined : 9000 + (t % 7000), ...extra });

const transcript = [
  msg('system', 'system', 'Round 1 of 3'),
  msg('p-ada', 'speech', "Before I pick a side, I want numbers. Two strong TypeScript people and one Rust-literate person with **8 weeks**: the risk isn't the language, it's whether we ship a usable backend on time.\n\nI'd flip to Rust only with a hard latency or memory requirement *and* measured targets. Javad, do we have either?"),
  msg('p-max', 'speech', "I'd budget Rust at roughly **2–4 extra weeks** for this team, mostly slower implementation and debugging with one Rust-literate person. That's a planning guess, not a benchmark.\n\n- TypeScript: ship in 8 weeks, profile later\n- Rust: only if profiling shows a real bottleneck"),
  msg('p-nova', 'speech', "Ada and Max are optimizing for week eight, not year three. If this works we'll hire ten engineers into a codebase that either scales or needs a painful rewrite under load. I'd bet on Rust now."),
  msg('you', 'speech', "@Nova we have no hard latency target yet. Runway is 14 months. Does that change your view?"),
  msg('p-nova', 'speech', "It weakens my case. With 14 months of runway a 2-week slip isn't fatal, but a rewrite in year two would be. I'd still keep the hot path in a Rust service *if* we can isolate it."),
];

const meetingRoom = { ...base, status: 'active', round: 2, messages: [...transcript, msg('system', 'system', 'Round 2 of 3'), msg('p-ada', 'speech', "Nova's \"isolate the hot path\" is the first concrete proposal. But nobody has named the hot path. Until someone does, it's a hypothetical service with a real cost.")] };

const conclusionText = `## Decision
Ship the MVP backend in **TypeScript**, and keep one well-defined module ready to move to Rust if a measured bottleneck appears. Nova dissents.

## Why
- Two strong TypeScript developers and 8 weeks; Rust adds an estimated 2–4 weeks.
- No measured latency, throughput or memory target was presented.
- Nova's scaling argument is a forecast; 14 months of runway makes a later, targeted rewrite affordable.

## Where we disagreed
- **Nova** holds that Rust now avoids a costly year-two rewrite.

## Risks and conditions
- Revisit if a pre-launch load test misses a launch-critical target.

## Next steps
1. Javad: document latency and throughput requirements.
2. Max: write a load-test plan before launch.

## Final positions
| Participant | Final position | Confidence |
|---|---|---|
| Ada | TypeScript | 75% |
| Max | TypeScript | 80% |
| Nova | Rust for the hot path | 60% |
| Javad | — | — |`;

const meetingDone = {
  ...base,
  status: 'concluded',
  round: 3,
  conclusion: conclusionText,
  messages: [
    ...transcript,
    msg('system', 'system', 'Closing statements'),
    msg('p-max', 'closing', 'TypeScript, **80%** confident. I reverse if a load test shows a launch-critical target TypeScript cannot meet.'),
    msg('system', 'system', 'Conclusion by Ada'),
    msg('p-ada', 'conclusion', conclusionText),
  ],
};

const idleState = { phase: 'setup', running: false, queue: [], awaitingUser: false, pauseRequested: false, pendingUser: [], plannedRoundsDone: false };

const scenarios = {
  setup: {
    init: { type: 'init', meeting: base, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
  },
  room: {
    init: {
      type: 'init', meeting: meetingRoom, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: true, speakingId: 'p-max', speakingKind: 'speech', queue: ['p-nova'], awaitingUser: false, pauseRequested: false, pendingUser: ['@Max what would the load test look like?'], plannedRoundsDone: false },
    },
    after: [
      { type: 'turnStart', messageId: 'live1', participantId: 'p-max', kind: 'speech', round: 2 },
      { type: 'delta', messageId: 'live1', text: "Ada's right that the hot path is unnamed. From the architecture doc, the only candidate is the **pricing engine**: it fans out to three services per request. I'd" },
    ],
  },
  floor: {
    init: {
      type: 'init', meeting: { ...meetingRoom, round: 1, messages: transcript }, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: false, queue: [], awaitingUser: true, pauseRequested: false, pendingUser: [], plannedRoundsDone: false },
    },
    after: [],
  },
  done: {
    init: { type: 'init', meeting: meetingDone, providers, presets, hasWorkspace: true, state: { ...idleState, phase: 'concluded' } },
    after: [],
  },
};

mkdirSync('out', { recursive: true });
const vars = Object.entries(theme).map(([k, v]) => `${k}: ${v};`).join(' ');
for (const [name, sc] of Object.entries(scenarios)) {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<link rel="stylesheet" href="../dist/webview.css">
<style>html { ${vars} }</style></head>
<body><div id="app"><div class="loading">Preparing the room…</div></div>
<script>
  const scenario = ${JSON.stringify(sc)};
  window.acquireVsCodeApi = () => ({
    postMessage(msg) {
      if (msg.type === 'ready') {
        setTimeout(() => {
          window.postMessage(scenario.init, '*');
          for (const m of scenario.after) setTimeout(() => window.postMessage(m, '*'), 20);
        }, 0);
      }
    },
  });
</script>
<script src="../dist/webview.js"></script>
</body></html>`;
  writeFileSync(`out/harness-${name}.html`, html);
}
console.log('wrote', Object.keys(scenarios).map((n) => `out/harness-${n}.html`).join(', '));
