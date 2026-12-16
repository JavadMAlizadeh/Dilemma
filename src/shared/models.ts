// Open-model helpers used by both the extension host and the webview (no Node or VS Code imports).

export type Fit = 'fits' | 'tight' | 'too-large';

const GB = 1024 ** 3;

/**
 * Whether a model of this download size runs well in this much memory. A model needs
 * about its file size plus room for the context (KV cache) and the runtime; the
 * system and VS Code keep the rest.
 */
export function fitOf(sizeBytes: number | undefined, memoryBytes: number): Fit | undefined {
  if (!sizeBytes || !memoryBytes) return undefined;
  const need = memoryNeeded(sizeBytes);
  if (need <= memoryBytes * 0.7) return 'fits';
  if (need <= memoryBytes * 0.9) return 'tight';
  return 'too-large';
}

/** Memory a model of this download size needs to run with a meeting-sized context. */
export function memoryNeeded(sizeBytes: number): number {
  return sizeBytes * 1.15 + 1.5 * GB;
}

export function formatBytes(n: number | undefined): string {
  if (!n || n < 0) return '';
  if (n >= 1000 * GB) return `${(n / 1024 ** 4).toFixed(1)} TB`;
  if (n >= GB) return `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

export function formatCount(n: number | undefined): string {
  if (n === undefined) return '';
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`;
  return String(n);
}

/**
 * A short name for an Ollama model: "qwen3:8b" is "Qwen3 8B", "llama3.2:latest" is
 * "Llama3.2", "hf.co/unsloth/Qwen3-8B-GGUF:Q4_K_M" is "Qwen3-8B Q4_K_M".
 */
export function prettyModelName(name: string): string {
  let base = name.trim();
  let tag = '';
  const colon = base.lastIndexOf(':');
  if (colon > 0 && !base.slice(colon).includes('/')) {
    tag = base.slice(colon + 1);
    base = base.slice(0, colon);
  }
  // hf.co/owner/repo and registry/namespace/model: keep the last part.
  base = base.split('/').pop() ?? base;
  base = base.replace(/[-_.]gguf$/i, '');
  if (tag.toLowerCase() === 'latest') tag = '';
  if (/^(e?\d+(\.\d+)?[bmk]|\d+x\d+(\.\d+)?b)$/i.test(tag)) tag = tag.toUpperCase();
  const head = base.charAt(0).toUpperCase() + base.slice(1);
  return tag ? `${head} ${tag}` : head;
}

/** The quantization in a GGUF file name, e.g. "Q4_K_M", "IQ3_XXS", "UD-Q4_K_XL", "BF16". */
export function quantOf(fileName: string): string | undefined {
  const base = fileName.split('/').pop()!.replace(/-\d{5}-of-\d{5}(?=\.gguf$)/i, '').replace(/\.gguf$/i, '');
  const m = /(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[0-9A-Z]+)*|TQ\d_\d|MXFP4(?:_MOE)?|BF16|F16|F32|FP16|FP8))$/i.exec(base);
  return m?.[1].toUpperCase();
}

/**
 * What Ollama should pull for what someone typed: an Ollama name ("qwen3", "qwen3:8b",
 * "user/model:tag"), a Hugging Face path ("hf.co/owner/repo:Q4_K_M") or a Hugging Face
 * address ("https://huggingface.co/owner/repo", or one of its .gguf files).
 */
export function parsePullName(input: string): string | { error: string } {
  const raw = input.trim();
  if (!raw) return { error: 'Type a model name, e.g. qwen3:8b or hf.co/owner/repo:Q4_K_M.' };
  const url = /^https?:\/\/(?:www\.)?(?:huggingface\.co|hf\.co)\/([^/\s?#]+)\/([^/\s?#]+)(\/[^\s?#]*)?/i.exec(raw);
  if (url) {
    const [, owner, repo, rest = ''] = url;
    const file = /\.gguf$/i.test(rest) ? rest.split('/').pop()! : '';
    const quant = file ? quantOf(file) : undefined;
    return `hf.co/${owner}/${repo}${quant ? `:${quant}` : ''}`;
  }
  if (/^https?:\/\/(?:www\.)?ollama\.com\/(?:library\/)?([^\s?#]+)/i.test(raw)) {
    const path = /^https?:\/\/(?:www\.)?ollama\.com\/(?:library\/)?([^\s?#]+)/i.exec(raw)![1].replace(/\/tags$/, '');
    return validName(path);
  }
  if (/^(hf\.co|huggingface\.co)\//i.test(raw)) {
    const rest = raw.replace(/^(hf\.co|huggingface\.co)\//i, '');
    if (!/^[\w.-]+\/[\w.-]+(:[\w.-]+)?$/.test(rest)) return { error: 'A Hugging Face model looks like hf.co/owner/repo or hf.co/owner/repo:Q4_K_M.' };
    return `hf.co/${rest}`;
  }
  return validName(raw);
}

function validName(name: string): string | { error: string } {
  if (!/^[a-z0-9][\w.-]*(\/[\w.-]+)?(:[\w.-]+)?$/i.test(name)) {
    return { error: `"${name}" isn't a model name Ollama knows how to pull, e.g. qwen3:8b.` };
  }
  return name.toLowerCase().startsWith('library/') ? name.slice('library/'.length) : name;
}

/**
 * Cloud models run on Ollama's servers, not on this computer: the Models window lists
 * them apart, and they never count as downloads.
 */
export function isCloudName(name: string): boolean {
  return /(^|[:-])cloud$/i.test(name.trim());
}

/**
 * The name the Ollama on this computer runs an ollama.com cloud model under:
 * "kimi-k3" is "kimi-k3:cloud", "gpt-oss:120b" is "gpt-oss:120b-cloud".
 */
export function cloudLocalName(name: string): string {
  const n = name.trim();
  if (isCloudName(n)) return n;
  return n.includes(':') ? `${n}-cloud` : `${n}:cloud`;
}

/** A short name for a cloud model: "gpt-oss:120b-cloud" is "Gpt-oss 120B". */
export function prettyCloudName(name: string): string {
  return prettyModelName(name.replace(/:cloud$/i, '').replace(/-cloud$/i, ''));
}
