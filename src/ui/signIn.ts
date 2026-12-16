// Signing in to a provider's account in the browser, the way Claude Code does it:
// Dilemma asks, VS Code opens the sign-in page (after its own "open this website?"
// check), you authorize in your browser, and the provider's own CLI keeps the sign-in.
//
// Dilemma keeps nothing: the CLI's output, the sign-in link and any one-time code live
// in memory for the length of the sign-in, are never logged, and are dropped after.

import * as os from 'node:os';
import * as vscode from 'vscode';
import { childEnv, runProcess, type ProcessIO } from '../providers/process';
import { deviceCode, signInLink, wantsPastedCode } from '../providers/signInOutput';
import type { Logger } from '../providers/types';

export interface SignInSpec {
  /** Product name, e.g. "Grok Build". */
  label: string;
  /** The account to sign in with, e.g. "your xAI account". */
  account?: string;
  /** A sign-in page to open directly; then no CLI runs. */
  url?: string;
  /** The CLI command that signs in, when there is no page to open directly. */
  command?: { bin: string; args: string[]; dropEnv: string[] };
  /** Whether the sign-in has landed; undefined when it can't tell. */
  check(): Promise<boolean | undefined>;
}

const WAIT_MS = 10 * 60_000;
/** How long a CLI may run without showing a sign-in link before Dilemma offers a terminal. */
const NO_LINK_MS = 25_000;

export async function browserSignIn(spec: SignInSpec, log: Logger): Promise<boolean> {
  if (spec.url) return openAndWait(spec, spec.url, undefined);
  if (!spec.command) return false;
  return runCli(spec, spec.command, log);
}

/** Asks to open the page; resolves once the user has chosen. */
async function offerPage(spec: SignInSpec, url: string, code: string | undefined): Promise<boolean> {
  const open = 'Open Sign-in Page';
  const copyLink = 'Copy Link';
  const copyCode = 'Copy Code';
  const detail =
    `Dilemma opens ${spec.label}'s sign-in page in your browser. Sign in${spec.account ? ` with ${spec.account}` : ''} and authorize the request there; ${spec.label} keeps the sign-in on this computer, Dilemma stores nothing.` +
    (code ? `\n\nWhen the page asks for a code, enter ${code}.` : '');
  for (;;) {
    const pick = await vscode.window.showInformationMessage(`Sign in to ${spec.label}`, { modal: true, detail }, open, copyLink, ...(code ? [copyCode] : []));
    if (pick === open) {
      if (code) await vscode.env.clipboard.writeText(code);
      return vscode.env.openExternal(vscode.Uri.parse(url, true));
    }
    if (pick === copyLink) {
      await vscode.env.clipboard.writeText(url);
      void vscode.window.showInformationMessage(`The ${spec.label} sign-in link is copied. Open it in your browser.`);
      return true;
    }
    if (pick === copyCode && code) {
      await vscode.env.clipboard.writeText(code);
      continue;
    }
    return false;
  }
}

/** Opens the page, then waits for the sign-in to land. */
async function openAndWait(spec: SignInSpec, url: string, code: string | undefined): Promise<boolean> {
  if (!(await offerPage(spec, url, code))) return false;
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Waiting for you to authorize ${spec.label} in your browser…`, cancellable: true },
    async (_p, token) => {
      const started = Date.now();
      while (!token.isCancellationRequested && Date.now() - started < WAIT_MS) {
        await new Promise((r) => setTimeout(r, 2500));
        if ((await spec.check().catch(() => undefined)) === true) return true;
      }
      return false;
    },
  );
}

/** Runs the CLI's sign-in out of sight, takes the link from its output, and opens it once you agree. */
async function runCli(spec: SignInSpec, cmd: NonNullable<SignInSpec['command']>, log: Logger): Promise<boolean> {
  const abort = new AbortController();
  let output = '';
  let io: ProcessIO | undefined;
  let offered = false;
  let needsCode = false;
  let pageOpen = false;
  let codeBox: vscode.InputBox | undefined;
  // Some CLIs (Claude Code) offer to take a code from the page in case the browser can't
  // reach them. The box goes away by itself when the sign-in lands without it.
  const askForCode = () => {
    if (codeBox) return;
    const box = vscode.window.createInputBox();
    codeBox = box;
    box.title = `Sign in to ${spec.label}`;
    box.prompt = `If the sign-in page shows a code, paste it here. It goes straight to ${spec.label}; Dilemma doesn't keep it.`;
    box.password = true;
    box.ignoreFocusOut = true;
    box.onDidAccept(() => {
      const code = box.value.trim();
      box.value = '';
      if (code) io?.write(code + '\n');
      box.hide();
    });
    box.show();
  };
  let fallback = false;
  let landed = false;

  // Many CLIs open a browser themselves; asking first means stopping that where the CLI allows.
  const env = childEnv(cmd.dropEnv);
  if (process.platform !== 'win32') env.BROWSER = '/usr/bin/true';

  let linkSeen: (v: { url: string; code?: string }) => void = () => undefined;
  const link = new Promise<{ url: string; code?: string }>((r) => (linkSeen = r));

  const run = runProcess({
    bin: cmd.bin,
    args: cmd.args,
    cwd: os.tmpdir(),
    env,
    signal: abort.signal,
    timeoutMs: WAIT_MS,
    interactive: (x) => (io = x),
    onData: (chunk) => {
      // Kept only while the sign-in runs, and only as much as it takes to find the link.
      output = (output + chunk).slice(-8000);
      const url = signInLink(output);
      if (url && !offered) {
        offered = true;
        linkSeen({ url, code: deviceCode(output) });
      }
      if (!needsCode && wantsPastedCode(output)) {
        needsCode = true;
        if (pageOpen) askForCode();
      }
    },
  });

  let noLinkTimer: NodeJS.Timeout | undefined;
  const noLink = new Promise<'none'>((r) => (noLinkTimer = setTimeout(() => r('none'), NO_LINK_MS)));
  const exited = run.then(
    () => 'exited' as const,
    () => 'exited' as const,
  );
  const first = await Promise.race([link, noLink, exited]);
  clearTimeout(noLinkTimer);

  if (first === 'none' || first === 'exited') {
    // No sign-in page: the CLI asks something Dilemma can't answer, or failed.
    abort.abort();
    const res = await run.catch(() => undefined);
    output = '';
    if (first === 'exited' && res?.code === 0 && (await spec.check().catch(() => undefined)) !== false) return true;
    log.warn(`${spec.label} sign-in ${first === 'none' ? 'showed no sign-in page' : `exited with code ${res?.code ?? '?'}`}.`);
    const terminal = 'Sign In in a Terminal';
    const pick = await vscode.window.showWarningMessage(
      `${spec.label} didn't show a sign-in page Dilemma can open.`,
      { modal: true, detail: `You can run its sign-in in a terminal instead and follow the steps there.` },
      terminal,
    );
    if (pick === terminal) {
      fallback = true;
      signInInTerminal(spec, cmd);
    }
    return false;
  }

  const { url, code } = first;
  const opened = await offerPage(spec, url, code);
  pageOpen = opened;
  if (opened && needsCode) askForCode();
  if (!opened) {
    abort.abort();
    await run.catch(() => undefined);
    output = '';
    return false;
  }

  landed = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `Waiting for you to authorize ${spec.label} in your browser…`, cancellable: true },
    async (_p, token) => {
      token.onCancellationRequested(() => abort.abort());
      let exited: { code: number | null } | undefined;
      void run.then((r) => (exited = r), () => (exited = { code: -1 }));
      const started = Date.now();
      while (!token.isCancellationRequested && Date.now() - started < WAIT_MS) {
        await new Promise((r) => setTimeout(r, 2000));
        const state = await spec.check().catch(() => undefined);
        if (state === true) return true;
        if (exited) {
          // The CLI finished: it says how it went when the account can't be checked.
          if (state === undefined) return exited.code === 0;
          if (exited.code !== 0) return false;
        }
      }
      return false;
    },
  );
  codeBox?.dispose();
  if (!landed) abort.abort();
  else setTimeout(() => abort.abort(), 5000);
  await run.catch(() => undefined);
  output = '';
  if (!landed && !fallback) log.warn(`${spec.label} sign-in didn't finish.`);
  return landed;
}

function signInInTerminal(spec: SignInSpec, cmd: NonNullable<SignInSpec['command']>): void {
  const t = vscode.window.createTerminal({
    name: `Sign in to ${spec.label}`,
    shellPath: cmd.bin,
    shellArgs: cmd.args,
    env: Object.fromEntries(cmd.dropEnv.map((k) => [k, null])),
    message: `Dilemma: signing in to ${spec.label}. Follow the steps below; this terminal can be closed afterwards.`,
  });
  t.show();
}
