// Reading a CLI's sign-in output: the page to open, and a code to type or paste.
// Nothing here is kept; see ui/signIn.ts.

/** The sign-in page in a CLI's output: the first https address. */
export function signInLink(output: string): string | undefined {
  const m = /https:\/\/[^\s"'<>`)\]]+/.exec(output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ''));
  return m?.[0].replace(/[.,;:]+$/, '');
}

/** A one-time code to type on the sign-in page ("enter code ABCD-1234"). */
export function deviceCode(output: string): string | undefined {
  const text = output.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
  if (!/code/i.test(text)) return undefined;
  return /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/.exec(text)?.[1];
}

/** The CLI waits for a code from the sign-in page to be pasted back. */
export function wantsPastedCode(output: string): boolean {
  return /paste (the |your )?(authentication |authorization )?code|enter (the )?(authentication |authorization )?code (here|below)|code:\s*$/i.test(output.trim());
}
