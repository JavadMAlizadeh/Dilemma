// Agent CLIs Dilemma can seat once they are installed: each is described here as data,
// and AgentCliAdapter runs any of them. The user installs the vendor's own CLI and signs
// in with it; Dilemma runs it on this computer and never reads or stores the sign-in.
//
// A preset is listed only after its vendor's terms were checked for being run by another
// app on the user's own sign-in (see the `terms` field). Checked and left out on
// 2026-12-16: Gemini CLI (Google's terms forbid using its sign-in from other software),
// Qwen Code (the free sign-in ended; no terms found on other apps), Cursor CLI (Cursor
// became Grok Build), DeepSeek's dsh (a local web app with no one-shot mode, set up with
// an API key).

import type { ModelOption } from '../../shared/types';

/** Runs the CLI as an Agent Client Protocol agent: JSON-RPC over stdin and stdout. */
export interface AcpRun {
  protocol: 'acp';
  args: string[];
  /** Environment variable that picks the model, when the CLI has no ACP model switch. */
  modelEnv?: string;
  /** ACP auth method that uses the CLI's own sign-in. Never an API-key method. */
  authMethod?: string;
}

/** Runs the CLI once per turn: the prompt goes to stdin, the answer is what it prints. */
export interface PrintRun {
  protocol: 'print';
  args: string[];
  modelFlag?: string;
  effortFlag?: string;
  /** Flag that gives read access to one more folder; repeated per folder. */
  folderFlag?: string;
}

export interface AgentPreset {
  id: string;
  /** Product name, e.g. "Grok Build". */
  label: string;
  vendor: string;
  /** Starts an invitee's default name, e.g. "Grok". */
  brand: string;
  color: string;
  /** Program names to look for on PATH. */
  binaries: string[];
  /** Install locations to check as well, relative to the home folder. */
  homePaths?: string[];
  /** Where to get it. */
  installUrl: string;
  /** One line on signing in, shown in Add provider. */
  signInHint: string;
  /** Arguments that start an interactive sign-in, run in a terminal. */
  loginArgs?: string[];
  logoutArgs?: string[];
  run: AcpRun | PrintRun;
  /** Models to offer after "Default"; the CLI may know more. */
  models: ModelOption[];
  /** Arguments that print the models the CLI offers, one per line, the id first. */
  modelsArgs?: string[];
  efforts: string[];
  /** Set for every run. */
  env?: Record<string, string>;
  /** Removed for every run: tokens that would replace the CLI's own sign-in. */
  dropEnv?: string[];
  terms: { checked: string; note: string; source: string };
}

export const AGENT_PRESETS: AgentPreset[] = [
  {
    id: 'grok',
    label: 'Grok Build',
    vendor: 'xAI',
    brand: 'Grok',
    color: '#8E7CC3',
    binaries: ['grok'],
    homePaths: ['.grok/bin/grok', '.local/bin/grok'],
    installUrl: 'https://docs.grok.com/build/overview',
    signInHint: 'Sign in with your xAI account (a SuperGrok plan): Manage provider → Sign in opens the page in your browser.',
    loginArgs: ['login'],
    logoutArgs: ['logout'],
    run: { protocol: 'acp', args: ['agent', 'stdio'], modelEnv: 'GROK_DEFAULT_MODEL', authMethod: 'cached_token' },
    models: [
      { id: 'grok-build', label: 'Grok Build', name: 'Grok Build' },
      { id: 'grok-4.7', label: 'Grok 4.7', name: 'Grok 4.7' },
    ],
    modelsArgs: ['models'],
    efforts: [],
    // Read-only, whatever the user's Grok config says: the sandbox allows writes only to
    // ~/.grok and temp, the write tool is off, and cross-session memory stays out of meetings.
    env: { GROK_SANDBOX: 'read-only', GROK_WRITE_FILE: '0', GROK_MEMORY: '0' },
    terms: {
      checked: '2026-12-16',
      note: 'xAI documents running Grok Build headless in scripts and bots, and through ACP in other apps, on the local sign-in. The x.ai legal pages could not be read (403), and no rule against it was found.',
      source: 'https://docs.grok.com/build/overview',
    },
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    brand: 'Copilot',
    color: '#6E7681',
    binaries: ['copilot'],
    installUrl: 'https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-cli',
    signInHint: 'Sign in with your GitHub account (a Copilot plan): Manage provider → Sign in opens the page in your browser.',
    loginArgs: ['login'],
    run: {
      protocol: 'print',
      // Answer only, no colors; only the tools that read and search files; no ask_user,
      // no custom instructions or built-in MCP servers from the user's setup.
      args: [
        '--silent',
        '--no-color',
        '--no-ask-user',
        '--no-custom-instructions',
        '--disable-builtin-mcps',
        '--no-auto-update',
        '--available-tools=view,glob,grep',
        '--deny-tool=shell',
        '--deny-tool=write',
      ],
      modelFlag: '--model',
      effortFlag: '--effort',
      folderFlag: '--add-dir',
    },
    models: [
      { id: 'auto', label: 'Auto', description: 'Copilot picks the model' },
      { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5.5', label: 'Claude Opus 5.5', name: 'Claude Opus 5.5' },
      { id: 'gpt-5.4', label: 'GPT-5.4', name: 'GPT-5.4' },
      { id: 'gpt-5.3-codex', label: 'GPT-5.3-Codex', name: 'GPT-5.3-Codex' },
      { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', name: 'Gemini 4 Hydrogen' },
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', name: 'Gemini 3.8 Flash' },
    ],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    // A GH_TOKEN or GITHUB_TOKEN set for other tools would replace the Copilot sign-in
    // (and classic tokens don't work with Copilot). COPILOT_GITHUB_TOKEN is kept: that one
    // is set for Copilot on purpose.
    dropEnv: ['GH_TOKEN', 'GITHUB_TOKEN'],
    terms: {
      checked: '2026-12-16',
      note: 'GitHub documents running Copilot CLI programmatically "in scripts, CI/CD pipelines, and automation workflows".',
      source: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically',
    },
  },
];

export function agentPreset(id: string | undefined): AgentPreset | undefined {
  return AGENT_PRESETS.find((p) => p.id === id);
}

/** Provider id for a preset the user added. */
export function agentProviderId(preset: AgentPreset): string {
  return `agent:${preset.id}`;
}
