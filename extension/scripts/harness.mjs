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
    id: 'claude', label: 'Claude Code', vendor: 'Anthropic', brand: 'Claude', color: '#D97757', kind: 'builtin', fileAccess: true, signedIn: true, account: 'Claude Pro', canSignIn: true, available: true, version: '2.1.347',
    models: [{ id: 'fable', label: 'Fable 5.2', name: 'Fable 5.2' }, { id: 'opus', label: 'Opus 5.5', name: 'Opus 5.5' }, { id: 'sonnet', label: 'Sonnet 5.5', name: 'Sonnet 5.5' }, { id: 'haiku', label: 'Haiku 5.5', name: 'Haiku 5.5' }], defaultModel: 'opus',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'], suggestedModel: 'opus', suggestedEffort: '',
  },
  {
    id: 'codex', label: 'Codex', vendor: 'OpenAI', brand: 'Codex', color: '#10A37F', kind: 'builtin', fileAccess: true, available: true, version: '0.178.0-alpha.5',
    defaultModel: 'gpt-6.3-astra', models: [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] }, { id: 'gpt-6-luna', label: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], suggestedModel: 'gpt-6.3-astra', suggestedEffort: 'medium',
  },
  {
    id: 'antigravity', label: 'Antigravity', vendor: 'Google', brand: 'Antigravity', color: '#4285F4', kind: 'builtin', fileAccess: true, available: true, version: '1.5.31',
    models: [{ id: '', label: 'Default' }, { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' }, { id: 'gemini-4-hydrogen-low', label: 'Gemini 4 Hydrogen (Low)' }],
    efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'], suggestedModel: 'gemini-4-hydrogen-high', suggestedEffort: '',
  },
  {
    id: 'vscode:copilot', label: 'GitHub Copilot', vendor: 'VS Code language models', brand: 'Copilot', color: '#2BB3C0', kind: 'vscode', fileAccess: true, available: true, version: '9 models',
    models: [{ id: 'gpt-6.2', label: 'GPT-6.2', name: 'GPT-6.2' }, { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5', name: 'Claude Sonnet 5.5' }, { id: 'gemini-4-pro', label: 'Gemini 4 Pro', name: 'Gemini 4 Pro' }],
    efforts: [], suggestedModel: 'gpt-6.2', suggestedEffort: '',
  },
  {
    id: 'ollama', label: 'Ollama', vendor: 'Open models on this computer', brand: 'Ollama', color: '#E5A00D', kind: 'ollama', fileAccess: true, available: true, version: 'Ollama 0.32.1',
    models: [
      { id: 'qwen3:14b', label: 'qwen3:14b', name: 'Qwen3 14B', description: '14.8B · Q4_K_M · reads files · thinks', efforts: ['none', 'high'] },
      { id: 'llama3.2:latest', label: 'llama3.2:latest', name: 'Llama3.2', description: '3.2B · Q4_K_M · reads files' },
      { id: 'deepseek-v4.1-flash:cloud', label: 'deepseek-v4.1-flash:cloud', name: 'Deepseek-v4.1-flash', description: "runs on Ollama's servers · reads files · thinks", efforts: ['none', 'high'] },
    ],
    efforts: [], suggestedModel: 'qwen3:14b', suggestedEffort: '',
  },
  {
    id: 'agent:grok', label: 'Grok Build', vendor: 'xAI', brand: 'Grok', color: '#8E7CC3', kind: 'agent', fileAccess: true, canSignIn: true, available: true, version: '0.9.4',
    models: [{ id: '', label: 'Default' }, { id: 'grok-build', label: 'Grok Build', name: 'Grok Build' }, { id: 'grok-4.7', label: 'Grok 4.7', name: 'Grok 4.7' }],
    efforts: [], suggestedModel: '', suggestedEffort: '',
  },
];

const GB = 1024 ** 3;
const modelsState = {
  ollama: { installed: true, running: true, version: '0.32.1', url: 'http://127.0.0.1:11434', local: true },
  memoryBytes: 36 * GB,
  providerAdded: true,
  installed: [
    { name: 'qwen3:14b', label: 'Qwen3 14B', sizeBytes: 9.3 * GB, parameterSize: '14.8B', quantization: 'Q4_K_M', capabilities: ['completion', 'tools', 'thinking'], contextLength: 40960 },
    { name: 'gemma4:26b', label: 'Gemma4 26B', sizeBytes: 17 * GB, parameterSize: '25.2B', quantization: 'Q4_K_M', capabilities: ['completion', 'tools', 'thinking', 'vision'], contextLength: 131072 },
    { name: 'llama3.2:latest', label: 'Llama3.2', sizeBytes: 2 * GB, parameterSize: '3.2B', quantization: 'Q4_K_M', capabilities: ['completion', 'tools'], contextLength: 131072 },
    { name: 'embeddinggemma:latest', label: 'Embeddinggemma', sizeBytes: 0.6 * GB, parameterSize: '307M', quantization: 'BF16', capabilities: ['embedding'] },
  ],
  downloads: [{ name: 'qwen4:35b-a3b', status: 'pulling 8e1f2a9c', completed: 13.4 * GB, total: 34.5 * GB }],
  cloud: { signedIn: true, plan: 'free', added: ['deepseek-v4.1-flash:cloud'] },
};
const cloudItems = [
  { source: 'cloud', id: 'kimi-k3:cloud', capabilities: ['vision', 'thinking', 'tools'], sizes: [], sizeBytes: 1560860324864 },
  { source: 'cloud', id: 'glm-5.4:cloud', capabilities: ['thinking', 'tools', 'vision'], sizes: [] },
  { source: 'cloud', id: 'deepseek-v4.1-flash:cloud', capabilities: ['thinking', 'tools', 'vision'], sizes: [], sizeBytes: 486723007816 },
  { source: 'cloud', id: 'deepseek-v4-pro:0813-cloud', capabilities: ['tools', 'thinking'], sizes: [], sizeBytes: 892744322880 },
  { source: 'cloud', id: 'gpt-oss:120b-cloud', capabilities: ['tools', 'thinking'], sizes: [], sizeBytes: 65290180781 },
];
const libraryItems = [
  { source: 'library', id: 'qwen4', description: "Qwen 4 is Alibaba's newest open model, fast and efficient, built for long, multi-step work like coding and agents.", capabilities: ['vision', 'tools', 'thinking'], sizes: ['35b-a3b'], downloads: 1471025, updated: 'December 15, 2026' },
  { source: 'library', id: 'bonsai-2', description: 'Small open models for phones and laptops.', capabilities: ['vision', 'tools', 'thinking'], sizes: ['2b', '4b', '9b', '27b'], downloads: 301278, updated: 'October 2, 2026' },
  { source: 'library', id: 'gemma3', description: 'The current, most capable model that runs on a single GPU.', capabilities: ['vision'], sizes: ['270m', '1b', '4b', '12b', '27b'], downloads: 29400000, updated: 'August 1, 2026' },
];
const bonsaiVariants = [
  { pull: 'bonsai-2:2b', label: '2b', sizeBytes: 911e6, detail: '256K context window · Text, Image input' },
  { pull: 'bonsai-2:4b', label: '4b', sizeBytes: 1.6e9, detail: '256K context window · Text, Image input' },
  { pull: 'bonsai-2:9b', label: '9b', sizeBytes: 3.2e9, detail: '256K context window · Text, Image input', recommended: true },
  { pull: 'bonsai-2:27b', label: '27b', sizeBytes: 27.5e9, detail: '256K context window · Text, Image input' },
  { pull: 'bonsai-2:27b-q8_0', label: '27b-q8_0', sizeBytes: 31e9, detail: '256K context window · Text, Image input', more: true },
];
const hfItems = [
  { source: 'hf', id: 'unsloth/Qwen4-35B-A3B-GGUF', description: 'GGUF of Qwen/Qwen4-35B-A3B', capabilities: ['vision'], sizes: [], downloads: 2400000, likes: 812 },
  { source: 'hf', id: 'unsloth/Qwen3.8-27B-GGUF', description: 'GGUF of Qwen/Qwen3.8-27B', capabilities: [], sizes: [], downloads: 9454147, likes: 6233 },
];
const hfVariants = [
  { pull: 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-IQ2_XXS', label: 'UD-IQ2_XXS', sizeBytes: 8.1e9 },
  { pull: 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL', label: 'UD-Q3_K_XL', sizeBytes: 14.1e9 },
  { pull: 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q4_K_M', label: 'UD-Q4_K_M', sizeBytes: 17.5e9, recommended: true },
  { pull: 'hf.co/unsloth/Qwen3.8-27B-GGUF:Q8_0', label: 'Q8_0', sizeBytes: 30e9 },
  { pull: 'hf.co/unsloth/Qwen3.8-27B-GGUF:BF16', label: 'BF16', sizeBytes: 55.6e9, parts: 2 },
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

const setupParticipants = [
  { id: 'you', kind: 'human', name: 'Javad', role: 'Host', persona: '', color: '#A371F7' },
  { id: 'p-1', kind: 'ai', name: 'Claude - Opus 5.5', role: 'The Skeptic', persona: presets[0].persona, provider: 'claude', model: 'opus', effort: '', color: '#D97757' },
  { id: 'p-2', kind: 'ai', name: 'Claude - Fable 5.2', role: 'Pragmatic Engineer', persona: presets[1].persona, provider: 'claude', model: 'fable', effort: 'high', color: '#E5A00D' },
  { id: 'p-3', kind: 'ai', name: 'Codex - GPT-6.3-Astra', role: 'Visionary Strategist', persona: presets[2].persona, provider: 'codex', model: 'gpt-6.3-astra', effort: 'medium', color: '#10A37F' },
  { id: 'p-4', kind: 'ai', name: 'Copilot - Claude Sonnet 5.5', role: 'The Skeptic', persona: presets[0].persona, provider: 'vscode:copilot', model: 'claude-sonnet-5.5', effort: '', color: '#2BB3C0' },
];

const base = {
  id: 'm1',
  title: 'Rust or TypeScript for the MVP backend?',
  agenda: 'Should our 3-person startup write the backend of its MVP in **Rust** or in **TypeScript**?',
  context: 'Two of us know TypeScript well; one knows some Rust. The MVP must ship in 8 weeks.',
  attachments: [{ name: 'docs/architecture.md', path: '/x/docs/architecture.md', content: '...' }],
  folders: [],
  participants,
  settings: { rounds: 3, responseLength: 'standard', turnOrder: 'fixed', pauseAfterRound: true, closingStatements: true, chairId: 'p-ada', workspaceAccess: false, trackAlignment: true, blindFirstRound: true, skipWhenAgreed: true },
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

const now = Date.now();
const historyItems = [
  { id: 'm1', title: 'Rust or TypeScript for the MVP backend?', running: true, status: 'active', statusText: 'in session', updatedAt: now - 60e3 * 2 },
  { id: 'm2', title: 'Hypothetical Relationship Dilemma', running: false, status: 'concluded', statusText: 'concluded', updatedAt: now - 3600e3 * 5 },
  { id: 'm3', title: 'Should we rewrite the app?', running: false, status: 'active', statusText: 'round 2', updatedAt: now - 86400e3 * 2 },
  { id: 'm4', title: 'Hiring plan for Q3', running: false, status: 'draft', statusText: 'draft', updatedAt: now - 86400e3 * 9 },
];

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

// Alignment snapshots as the chair's model would map them.
const pos = (participantId, group, stance, confidence) => ({ participantId, group, stance, confidence });
const pair = (a, b, score) => ({ a, b, score });
const G = { ts: { key: 'G1', label: 'TypeScript now' }, rust: { key: 'G2', label: 'Rust now' }, hybrid: { key: 'G3', label: 'TypeScript, Rust hot path later' } };
const alignment = [
  {
    stage: 'r1', round: 1, ts: 1, analystId: 'p-ada', groups: [G.ts, G.rust],
    positions: [pos('p-ada', 'G1', 'TypeScript unless a hard latency target appears', 65), pos('p-max', 'G1', 'TypeScript; Rust adds 2–4 weeks', 75), pos('p-nova', 'G2', 'Rust now to avoid a year-two rewrite', 80)],
    agreement: [pair('p-ada', 'p-max', 82), pair('p-ada', 'p-nova', 18), pair('p-max', 'p-nova', 22)], consensus: 41,
    summary: 'Ada and Max favour TypeScript for the deadline; Nova wants Rust for scale.',
  },
  {
    stage: 'r2', round: 2, ts: 2, analystId: 'p-ada', groups: [G.ts, G.hybrid],
    positions: [pos('p-ada', 'G1', 'TypeScript; the hot path is still unnamed', 70), pos('p-max', 'G1', 'TypeScript; pricing engine is the only candidate', 78), pos('p-nova', 'G3', 'TypeScript, with the hot path isolated for Rust', 60), pos('you', 'G1', 'No latency target yet; 14 months of runway', undefined)],
    agreement: [pair('p-ada', 'p-max', 85), pair('p-ada', 'p-nova', 52), pair('p-max', 'p-nova', 61), pair('you', 'p-ada', 74), pair('you', 'p-max', 70), pair('you', 'p-nova', 48)], consensus: 65,
    summary: 'Nova moved toward a hybrid once runway was known; all agree to start in TypeScript.',
  },
  {
    stage: 'r3', round: 3, ts: 3, analystId: 'p-ada', groups: [G.ts, G.hybrid],
    positions: [pos('p-ada', 'G1', 'TypeScript; revisit after a load test', 75), pos('p-max', 'G3', 'TypeScript now, move pricing to Rust if it misses targets', 80), pos('p-nova', 'G3', 'Isolate pricing behind an interface for a later Rust port', 62), pos('you', 'G1', 'Ship in 8 weeks', undefined)],
    agreement: [pair('p-ada', 'p-max', 80), pair('p-ada', 'p-nova', 63), pair('p-max', 'p-nova', 84), pair('you', 'p-ada', 80), pair('you', 'p-max', 72), pair('you', 'p-nova', 55)], consensus: 72,
    summary: 'Max and Nova converge on a hybrid; Ada and Javad want plain TypeScript first.',
  },
  {
    stage: 'final', round: 3, ts: 4, analystId: 'p-ada', groups: [G.ts, G.hybrid],
    positions: [pos('p-ada', 'G3', 'TypeScript, one module ready for Rust', 75), pos('p-max', 'G3', 'TypeScript; Rust only after a failed load test', 80), pos('p-nova', 'G2', 'Rust for the hot path now', 60)],
    agreement: [pair('p-ada', 'p-max', 90), pair('p-ada', 'p-nova', 45), pair('p-max', 'p-nova', 50)], consensus: 62,
    decision: [{ participantId: 'p-ada', score: 95 }, { participantId: 'p-max', score: 90 }, { participantId: 'p-nova', score: 35 }],
    summary: 'Ada and Max back the decision; Nova dissents on timing and keeps Rust for the hot path.',
  },
];
alignment[3].groups = [G.hybrid, G.rust];

const meetingDone = {
  ...base,
  status: 'concluded',
  round: 3,
  conclusion: conclusionText,
  alignment,
  messages: [
    ...transcript,
    msg('system', 'system', 'Closing statements'),
    msg('p-max', 'closing', 'TypeScript, **80%** confident. I reverse if a load test shows a launch-critical target TypeScript cannot meet.'),
    msg('system', 'system', 'Conclusion by Ada'),
    msg('p-ada', 'conclusion', conclusionText),
  ],
};

const idleState = { phase: 'setup', running: false, queue: [], awaitingUser: false, pauseRequested: false, pendingUser: [], plannedRoundsDone: false, analyzing: [] };

const blindLabel = 'Round 1 of 3 · blind: everyone answers without seeing the others';
const blindRound = [
  msg('system', 'system', blindLabel),
  msg('you', 'speech', 'TypeScript. We know it, and 8 weeks is tight.', { blind: true }),
  msg('p-ada', 'speech', "TypeScript, unless someone shows me a hard latency or memory target. With two strong TypeScript people and **8 weeks**, the risk is shipping on time, not the language.", { blind: true }),
  msg('p-max', 'speech', "TypeScript. I'd budget Rust at roughly **2–4 extra weeks** for this team. Profile first; move a hot path to Rust only if the numbers ask for it.", { blind: true }),
  msg('p-nova', 'speech', "Rust. If this works we'll hire into a codebase that either scales or needs a painful rewrite under load in year two.", { blind: true }),
];

// A multiple-choice question: every member ends each turn with "Answer: X", so the position record is exact.
const mcqRound = (r, list) => list.map(([who, text, extra]) => ({ ...msg(who, 'speech', text, extra), round: r }));
const mcqMessages = [
  msg('system', 'system', blindLabel),
  ...mcqRound(1, [
    ['p-ada', 'The ester hydrolyses first under these conditions, which rules out C.\n\nAnswer: A', { blind: true }],
    ['p-max', 'Counting the stereocentres after the second step gives two, not three.\n\nAnswer: B', { blind: true }],
    ['p-nova', 'Two stereocentres, and the base cannot epimerise the alpha carbon.\n\nAnswer: B', { blind: true }],
  ]),
  { ...msg('system', 'system', 'Round 2 of 2'), round: 2 },
  ...mcqRound(2, [
    ['p-ada', 'Max is right that the alpha carbon survives; I had the order of the steps wrong.\n\nAnswer: B'],
    ['p-max', 'Still two stereocentres.\n\nAnswer: B'],
    ['p-nova', "On a second look the base can epimerise it after all, through the enolate.\n\nAnswer: D"],
  ]),
  { ...msg('system', 'system', 'Closing statements'), round: 2 },
  { ...msg('p-ada', 'closing', 'Answer: B'), round: 2 },
  { ...msg('p-max', 'closing', 'Answer: B'), round: 2 },
  { ...msg('p-nova', 'closing', 'The enolate argument stands.\n\nAnswer: D'), round: 2 },
  { ...msg('system', 'system', 'Conclusion by Ada'), round: 2 },
  { ...msg('p-ada', 'conclusion', '## Decision\nAnswer: B\n\n## Where we disagreed\n- **Nova** holds D, through the enolate.'), round: 2 },
];
const L = { a: { key: 'G1', label: 'A: ester hydrolyses first' }, b: { key: 'G2', label: 'B: two stereocentres' }, d: { key: 'G3', label: 'D: epimerised via enolate' } };
const mcqAlignment = [
  { stage: 'r1', round: 1, ts: 1, analystId: 'p-ada', groups: [L.a, L.b], positions: [pos('p-ada', 'G1', 'A, the ester goes first', 60), pos('p-max', 'G2', 'B, two stereocentres', 80), pos('p-nova', 'G2', 'B, no epimerisation', 70)], agreement: [pair('p-ada', 'p-max', 20), pair('p-ada', 'p-nova', 25), pair('p-max', 'p-nova', 90)], consensus: 45, summary: 'Max and Nova pick B; Ada picks A.' },
  { stage: 'r2', round: 2, ts: 2, analystId: 'p-ada', groups: [L.b, L.d], positions: [pos('p-ada', 'G2', 'B, after rechecking the order', 75), pos('p-max', 'G2', 'B', 85), pos('p-nova', 'G3', 'D, epimerised via the enolate', 65)], agreement: [pair('p-ada', 'p-max', 92), pair('p-ada', 'p-nova', 30), pair('p-max', 'p-nova', 28)], consensus: 50, summary: 'Ada joins B; Nova moves to D.' },
  { stage: 'final', round: 2, ts: 3, analystId: 'p-ada', groups: [L.b, L.d], positions: [pos('p-ada', 'G2', 'B', 80), pos('p-max', 'G2', 'B', 85), pos('p-nova', 'G3', 'D', 65)], agreement: [pair('p-ada', 'p-max', 95), pair('p-ada', 'p-nova', 30), pair('p-max', 'p-nova', 30)], consensus: 52, decision: [{ participantId: 'p-ada', score: 100 }, { participantId: 'p-max', score: 100 }, { participantId: 'p-nova', score: 10 }], summary: 'Ada and Max answer B; Nova holds D.' },
];
const meetingMcq = { ...base, title: 'Stereocentres after two steps', agenda: 'How many stereocentres does the product have? (A) 1 (B) 2 (C) 3 (D) 4', status: 'concluded', round: 2, settings: { ...base.settings, rounds: 2 }, conclusion: mcqMessages.at(-1).text, alignment: mcqAlignment, messages: mcqMessages };

const scenarios = {
  setup: {
    init: {
      type: 'init',
      meeting: { ...base, participants: setupParticipants, folders: ['/Users/me/code/billing-service', '/Users/me/notes/pricing'] },
      providers, presets, state: idleState, hasWorkspace: true,
    },
    after: [],
  },
  'setup-empty': {
    init: {
      type: 'init',
      // Codex signed out
      _: 0,
      meeting: { ...base, title: '', agenda: '', context: '', attachments: [], participants: [participants[0]], settings: { ...base.settings, chairId: '' } },
      providers: providers.map((p) => (p.id === 'codex' ? { ...p, available: false, signedIn: false, canSignIn: true, error: "You're signed out of Codex." } : p)),
      presets, state: idleState, hasWorkspace: true,
    },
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
  'blind-due': {
    init: {
      type: 'init', meeting: { ...meetingRoom, round: 1, messages: [msg('system', 'system', blindLabel)] }, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: false, queue: ['p-ada', 'p-max', 'p-nova'], awaitingUser: true, pauseRequested: false, pendingUser: [], plannedRoundsDone: false, analyzing: [], blindAnswerDue: true },
    },
    after: [],
  },
  'blind-revealed': {
    init: {
      type: 'init', meeting: { ...meetingRoom, round: 1, messages: blindRound }, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: false, queue: [], awaitingUser: true, pauseRequested: false, pendingUser: [], plannedRoundsDone: false, analyzing: [], blindAnswerDue: false },
    },
    after: [],
  },
  // Everyone answered the blind round alike (by the chair's map): the offer to skip the discussion.
  'skip-offer': {
    init: {
      type: 'init',
      meeting: {
        ...meetingRoom, round: 1,
        messages: blindRound.slice(0, 4).concat([msg('p-nova', 'speech', 'TypeScript. Rust would only pay off at a scale we are years from; ship first.', { blind: true })]),
        alignment: [{
          stage: 'r1', round: 1, ts: 1, analystId: 'p-ada', groups: [G.ts],
          positions: [pos('you', 'G1', 'TypeScript for the deadline', undefined), pos('p-ada', 'G1', 'TypeScript unless a hard latency target appears', 65), pos('p-max', 'G1', 'TypeScript; Rust adds 2–4 weeks', 75), pos('p-nova', 'G1', 'TypeScript; Rust pays off only at scale', 70)],
          agreement: [pair('p-ada', 'p-max', 86), pair('p-ada', 'p-nova', 80), pair('p-max', 'p-nova', 78)], consensus: 81,
          summary: 'Everyone starts in TypeScript; nobody named a hard latency target.',
        }],
      },
      providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: false, queue: [], awaitingUser: true, pauseRequested: false, pendingUser: [], plannedRoundsDone: false, analyzing: [], blindAnswerDue: false, skipOffer: { position: G.ts.label, count: 4 } },
    },
    after: [],
  },
  // The blind round is over and the chair maps it, to see whether everyone agreed.
  'skip-mapping': {
    init: {
      type: 'init', meeting: { ...meetingRoom, round: 1, messages: blindRound }, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: true, queue: [], awaitingUser: false, pauseRequested: false, pendingUser: [], plannedRoundsDone: false, analyzing: ['r1'], blindAnswerDue: false },
    },
    after: [],
  },
  pausing: {
    init: {
      type: 'init', meeting: meetingRoom, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: true, speakingId: 'p-max', speakingKind: 'speech', queue: ['p-nova'], awaitingUser: false, pauseRequested: true, pendingUser: [], plannedRoundsDone: false },
    },
    after: [
      { type: 'turnStart', messageId: 'live1', participantId: 'p-max', kind: 'speech', round: 2 },
      { type: 'delta', messageId: 'live1', text: "Ada's right that the hot path is unnamed." },
    ],
  },
  paused: {
    init: {
      type: 'init', meeting: { ...meetingRoom, round: 1, messages: transcript }, providers, presets, hasWorkspace: true,
      state: { phase: 'discussion', running: false, queue: ['p-nova'], awaitingUser: true, pauseRequested: false, pendingUser: [], plannedRoundsDone: false },
    },
    after: [],
  },
  done: {
    init: { type: 'init', meeting: meetingDone, providers, presets, hasWorkspace: true, state: { ...idleState, phase: 'concluded' } },
    after: [],
  },
  'record-letters': {
    init: { type: 'init', meeting: meetingMcq, providers, presets, hasWorkspace: true, state: { ...idleState, phase: 'concluded' } },
    after: [],
  },
  'done-unmapped': {
    init: { type: 'init', meeting: { ...meetingDone, alignment: (meetingDone.alignment ?? []).filter((x) => x.stage !== 'final') }, providers, presets, hasWorkspace: true, state: { ...idleState, phase: 'concluded' } },
    after: [],
  },
  'align-round': {
    init: { type: 'init', meeting: { ...meetingDone, status: 'active', conclusion: undefined, messages: transcript.concat([msg('system', 'system', 'Round 2 of 3'), { ...msg('p-ada', 'speech', 'Still no hot path named.'), round: 2 }, { ...msg('system', 'system', 'Round 3 of 3'), round: 3 }, { ...msg('p-max', 'speech', 'Pricing engine it is.'), round: 3 }]), alignment: [...alignment.slice(0, 1), { stage: 'r2', round: 2, ts: 5, analystId: 'p-ada', error: 'Claude Code took longer than 600 s and was stopped.', groups: [], positions: [], agreement: [], summary: '' }] }, providers, presets, hasWorkspace: true, state: { ...idleState, phase: 'discussion', running: true, speakingId: 'p-nova', speakingKind: 'speech', queue: [], analyzing: ['r3'] } },
    after: [{ type: 'turnStart', messageId: 'live2', participantId: 'p-nova', kind: 'speech', round: 3 }],
  },
  'pop-invitees': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    click: ['.seat-wrap:nth-child(2) .seat-chip'],
  },
  'pop-settings': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    click: ['.tool[aria-label="How the meeting runs"]'],
  },
  'pop-files': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants, folders: ['/Users/me/code/billing-service'] }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    click: ['.tool[aria-label="Attachments and folders"]'],
  },
  'pop-providers': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    click: ['.tool[aria-label^="Providers"]'],
  },
  'pop-models': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels', from: 'addProvider' }],
    replies: { modelsOpen: { type: 'models', state: modelsState } },
  },
  'seat-remove': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    hover: '.seat-wrap:nth-child(2)',
  },
  'pop-mute': {
    init: {
      type: 'init',
      meeting: { ...meetingRoom, participants: meetingRoom.participants.map((p) => (p.id === 'p-max' ? { ...p, muted: true } : p)), messages: meetingRoom.messages.map((x) => (x.text === 'Round 2 of 3' ? { ...x, text: 'Round 2 of 3 · Max sits out' } : x)) },
      providers,
      presets,
      state: idleState,
      hasWorkspace: true,
    },
    after: [],
    click: ['.seat-wrap:nth-child(2) .seat-chip'],
  },
  'seat-mute': {
    init: { type: 'init', meeting: meetingRoom, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    hover: '.seat-wrap:nth-child(1)',
  },
  'seat-unmute': {
    init: { type: 'init', meeting: { ...meetingRoom, participants: meetingRoom.participants.map((p) => (p.id === 'p-max' ? { ...p, muted: true } : p)) }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    hover: '.seat-wrap:nth-child(2)',
  },
  'pop-history': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openHistory' }],
    replies: { history: { type: 'history', items: historyItems } },
  },
  'pop-history-select': {
    init: { type: 'init', meeting: meetingRoom, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openHistory' }],
    replies: { history: { type: 'history', items: historyItems } },
    click: ['.mp-actions .mp-btn.ghost', '.mp-row:nth-child(2)', '.mp-row:nth-child(3)'],
  },
  'pop-history-back': {
    init: { type: 'init', meeting: meetingRoom, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openHistory' }],
    replies: { history: { type: 'history', items: historyItems } },
    click: ['.mp-row:nth-child(1)'],
  },
  'pop-history-new': {
    // The + in the title bar while the Meetings page is open: the host shows the (same) blank draft again.
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openHistory' }, { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true }],
    replies: { history: { type: 'history', items: historyItems } },
  },
  'pop-models-library': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels' }],
    replies: {
      modelsOpen: { type: 'models', state: modelsState },
      modelSearch: { type: 'catalog', source: 'library', query: '', items: libraryItems },
      modelVariants: { type: 'variants', source: 'library', id: 'bonsai-2', items: bonsaiVariants },
    },
    click: ['.pop .segmented button:nth-child(2)', '.pop .model-row:nth-child(2) .model-head'],
  },
  'pop-models-hf': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels' }],
    replies: {
      modelsOpen: { type: 'models', state: { ...modelsState, downloads: [{ name: 'hf.co/unsloth/Qwen3.8-27B-GGUF:UD-Q3_K_XL', status: 'pulling 1a2b', completed: 4.2e9, total: 14.1e9 }] } },
      modelSearch: { type: 'catalog', source: 'hf', query: '', items: hfItems },
      modelVariants: { type: 'variants', source: 'hf', id: 'unsloth/Qwen3.8-27B-GGUF', items: hfVariants, note: 'Ollama can’t download a quantization that is split into parts; pick a single-file one.' },
    },
    click: ['.pop .segmented button:nth-child(3)', '.pop .model-row:nth-child(2) .model-head'],
  },
  'pop-models-cloud': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels' }],
    replies: {
      modelsOpen: { type: 'models', state: modelsState },
      modelSearch: { type: 'catalog', source: 'cloud', query: '', items: cloudItems },
    },
    click: ['.pop .segmented button:nth-child(4)'],
  },
  'pop-models-cloud-signedout': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels' }],
    replies: {
      modelsOpen: { type: 'models', state: { ...modelsState, cloud: { signedIn: false, added: [] } } },
      modelSearch: { type: 'catalog', source: 'cloud', query: '', items: cloudItems },
    },
    click: ['.pop .segmented button:nth-child(4)'],
  },
  'pop-models-missing': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [{ type: 'openModels' }],
    replies: { modelsOpen: { type: 'models', state: { ...modelsState, ollama: { installed: false, running: false, url: 'http://127.0.0.1:11434', local: true }, installed: [], downloads: [] } } },
  },
  slash: {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    type: '/',
  },
  'slash-args': {
    init: { type: 'init', meeting: { ...base, agenda: '', participants: setupParticipants }, providers, presets, state: idleState, hasWorkspace: true },
    after: [],
    type: '/model Claude - Fa',
  },
};

mkdirSync('out', { recursive: true });
const vars = Object.entries(theme).map(([k, v]) => `${k}: ${v};`).join(' ');
for (const [name, sc] of Object.entries(scenarios)) {
  const html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
<link rel="stylesheet" href="../dist/webview.css">
<style>html { ${vars} }</style></head>
<body class="vscode-dark"><div id="app"><div class="loading">Preparing the room…</div></div>
<script>
  const scenario = ${JSON.stringify(sc)};
  window.acquireVsCodeApi = () => ({
    getState() { return undefined; },
    setState() {},
    postMessage(msg) {
      const reply = scenario.replies && scenario.replies[msg.type];
      if (reply) setTimeout(() => window.postMessage(msg.query !== undefined ? { ...reply, query: msg.query } : reply, '*'), 30);
      if (msg.type === 'ready') {
        setTimeout(() => {
          window.postMessage(scenario.init, '*');
          for (const m of scenario.after) setTimeout(() => window.postMessage(m, '*'), 20);
          if (scenario.hover) setTimeout(() => {
            const st = document.createElement('style');
            st.textContent = '.hover-sim .seat-x { display: inline-flex; } .hover-sim .seat-chip { background: var(--hover); }';
            document.head.append(st);
            document.querySelector(scenario.hover)?.classList.add('hover-sim');
          }, 120);
          (scenario.click || []).forEach((sel, i) => setTimeout(() => document.querySelector(sel)?.click(), 120 + i * 120));
          if (scenario.type) setTimeout(() => {
            const ta = document.querySelector('.composer-input');
            ta.focus();
            ta.value = scenario.type;
            ta.setSelectionRange(ta.value.length, ta.value.length);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
          }, 80);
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
