// Finding open models to download: Ollama's library (ollama.com, which has no
// public search API, so its pages are read) and GGUF repositories on Hugging Face.

import { cloudLocalName, isCloudName, quantOf } from '../../shared/models';
import type { CatalogModel, CatalogVariant } from '../../shared/types';

const UA = 'Dilemma-VSCode';
const TIMEOUT = 15_000;

async function get(url: string, accept = 'text/html'): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: accept, 'User-Agent': UA }, signal: AbortSignal.timeout(TIMEOUT), redirect: 'follow' });
  } catch (err) {
    throw new Error(`Couldn't reach ${new URL(url).host}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status} ${res.statusText}.`);
  return res;
}

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** "3.2GB" in bytes. */
export function parseSize(s: string): number | undefined {
  const m = /([\d.]+)\s*(KB|MB|GB|TB)/i.exec(s);
  if (!m) return undefined;
  const mult = { KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 }[m[2].toUpperCase() as 'KB' | 'MB' | 'GB' | 'TB'];
  return Math.round(parseFloat(m[1]) * mult);
}

// ---------------------------------------------------------------- Ollama's library

/** The models on an ollama.com/search page. Cloud-only models and embedding models are left out. */
export function parseLibrarySearch(html: string): CatalogModel[] {
  const out: CatalogModel[] = [];
  for (const item of html.split(/<li\b/).slice(1)) {
    const id = /href="\/library\/([^"?#:]+)"/.exec(item)?.[1];
    if (!id) continue;
    const badges = [...item.matchAll(/<span[^>]*class="[^"]*rounded-md bg-([^\s"]+)[^"]*"[^>]*>([^<]+)</g)].map((m) => ({ bg: m[1], text: decode(m[2]) }));
    // Capabilities are indigo, sizes blue, "cloud" cyan.
    const capabilities = badges.filter((b) => b.bg.startsWith('indigo')).map((b) => b.text.toLowerCase());
    const sizes = badges.filter((b) => b.bg.includes('ddf4ff') || b.bg.startsWith('blue')).map((b) => b.text);
    const cloud = badges.some((b) => b.text.toLowerCase() === 'cloud');
    if (cloud && !sizes.length) continue;
    if (capabilities.includes('embedding')) continue;
    const description = /<p[^>]*>([\s\S]*?)<\/p>/.exec(item)?.[1];
    const downloads = /title="([\d,]+) downloads"/.exec(item)?.[1];
    const updated = /title="Updated ([^"]+)"/.exec(item)?.[1];
    out.push({
      source: 'library',
      id: decode(id),
      description: description ? decode(description.replace(/<[^>]+>/g, '')) : undefined,
      capabilities,
      sizes,
      downloads: downloads ? Number(downloads.replace(/,/g, '')) : undefined,
      updated,
    });
  }
  return out;
}

/** The downloads on an ollama.com/library/<model>/tags page, without cloud tags and repeats. */
export function parseLibraryTags(html: string, model: string): CatalogVariant[] {
  const byDigest = new Map<string, CatalogVariant & { digest: string }>();
  const esc = model.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`<a href="/library/(${esc}:[^"]+)" class="md:hidden[\\s\\S]*?</a>`, 'g');
  for (const m of html.matchAll(re)) {
    const pull = decode(m[1]);
    if (isCloudName(pull)) continue;
    const block = m[0];
    const latest = />\s*latest\s*</.test(block.replace(/<span class="group-hover:underline">[^<]*<\/span>/, ''));
    const line = decode(block.replace(/<[^>]+>/g, ' '));
    // "c8b5462f8688 • 3.2GB • 256K context window • Text, Image input • 2 months ago"
    const parts = line.split('•').map((p) => p.trim());
    const digest = /\b([0-9a-f]{12})\b/.exec(line)?.[1] ?? pull;
    const sizeBytes = parts.map(parseSize).find((n) => n !== undefined);
    const context = parts.find((p) => /context window/i.test(p));
    const input = parts.find((p) => /input$/i.test(p));
    const tag = pull.slice(model.length + 1);
    const prev = byDigest.get(digest);
    // The same download under several names ("latest" and "8b"): keep the descriptive name.
    if (prev) {
      if (latest || tag === 'latest') prev.recommended = true;
      if (prev.label === 'latest' && tag !== 'latest') {
        prev.pull = pull;
        prev.label = tag;
      }
      continue;
    }
    byDigest.set(digest, {
      digest,
      pull,
      label: tag,
      sizeBytes,
      detail: [context, input].filter(Boolean).join(' · ') || undefined,
      recommended: latest || tag === 'latest' || undefined,
    });
  }
  return [...byDigest.values()]
    .map(({ digest: _d, ...v }): CatalogVariant => (isMainTag(v) ? v : { ...v, more: true }))
    .sort((a, b) => Number(!isMainTag(a)) - Number(!isMainTag(b)) || (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
}

/**
 * A tag that names a size only ("8b", "e4b", "35b-a3b", "latest"), as opposed to the
 * same model in another precision or format ("8b-q8_0", "27b-mlx-bf16", "4b-it-qat").
 */
function isMainTag(v: CatalogVariant): boolean {
  return !!v.recommended || /^(latest|e?\d+(\.\d+)?[bmk](-a\d+(\.\d+)?b)?)$/i.test(v.label);
}

export async function searchLibrary(query: string): Promise<CatalogModel[]> {
  const q = query.trim();
  const res = await get(`https://ollama.com/search${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  const html = await res.text();
  const items = parseLibrarySearch(html);
  if (!items.length && /href="\/library\//.test(html)) throw new Error("ollama.com's page has changed and Dilemma couldn't read it. Download by name below instead.");
  return items;
}

export async function libraryVariants(model: string): Promise<CatalogVariant[]> {
  const res = await get(`https://ollama.com/library/${encodeURIComponent(model)}/tags`);
  const items = parseLibraryTags(await res.text(), model);
  if (!items.length) throw new Error(`${model} has nothing to download to this computer (it may run only in Ollama's cloud).`);
  return items;
}

// ---------------------------------------------------------------- Ollama's cloud

interface CloudTag {
  name?: string;
  size?: number;
  modified_at?: string;
  capabilities?: string[];
}

/**
 * The chat models on ollama.com/api/tags, the live list of cloud models, under the names
 * the Ollama on this computer runs them by. Newest first; models that can't chat go.
 */
export function cloudCatalog(tags: CloudTag[], query = ''): CatalogModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return tags
    .filter((t): t is CloudTag & { name: string } => typeof t?.name === 'string' && !!t.name)
    .filter((t) => (t.capabilities ?? ['completion']).includes('completion'))
    .filter((t) => words.every((w) => t.name.toLowerCase().includes(w)))
    .sort((a, b) => (b.modified_at ?? '').localeCompare(a.modified_at ?? ''))
    .map((t) => ({
      source: 'cloud' as const,
      id: cloudLocalName(t.name),
      capabilities: (t.capabilities ?? []).filter((c) => c !== 'completion'),
      sizes: [],
      sizeBytes: t.size || undefined,
    }));
}

export async function searchCloud(query: string): Promise<CatalogModel[]> {
  const res = await get('https://ollama.com/api/tags', 'application/json');
  const body = (await res.json()) as { models?: CloudTag[] };
  return cloudCatalog(body.models ?? [], query);
}

// ---------------------------------------------------------------- Hugging Face

interface HfModel {
  id: string;
  downloads?: number;
  likes?: number;
  pipeline_tag?: string;
  tags?: string[];
  lastModified?: string;
  createdAt?: string;
  gated?: boolean | string;
  private?: boolean;
}

/** Tasks that aren't chat: these repositories are left out of the search. */
const NOT_CHAT = /^(feature-extraction|sentence-similarity|text-to-speech|automatic-speech-recognition|text-to-image|image-to-image|text-to-video|audio|image-classification|object-detection|fill-mask|token-classification|text-ranking|zero-shot)/;

export function hfToCatalog(list: HfModel[]): CatalogModel[] {
  return list
    .filter((m) => !m.private && !(m.pipeline_tag && NOT_CHAT.test(m.pipeline_tag)) && !(m.tags ?? []).some((t) => t === 'sentence-transformers'))
    .map((m) => {
      const base = (m.tags ?? []).find((t) => t.startsWith('base_model:quantized:'))?.slice('base_model:quantized:'.length);
      return {
        source: 'hf' as const,
        id: m.id,
        description: base ? `GGUF of ${base}` : undefined,
        capabilities: m.pipeline_tag === 'image-text-to-text' ? ['vision'] : [],
        sizes: [],
        downloads: m.downloads,
        likes: m.likes,
        updated: m.lastModified ?? m.createdAt,
      };
    });
}

export async function searchHuggingFace(query: string): Promise<CatalogModel[]> {
  // With nothing typed, what people download now; with a search, the most downloaded matches.
  const params = new URLSearchParams({ filter: 'gguf', sort: query.trim() ? 'downloads' : 'trendingScore', direction: '-1', limit: '40' });
  if (query.trim()) params.set('search', query.trim());
  const res = await get(`https://huggingface.co/api/models?${params}`, 'application/json');
  return hfToCatalog((await res.json()) as HfModel[]);
}

interface HfFile {
  type: string;
  path: string;
  size?: number;
  lfs?: { size?: number };
}

/** Files that come with a model but aren't one: vision projectors, importance matrices, draft models. */
const NOT_A_MODEL = /(^|\/)(mmproj|imatrix|mtp-|draft)|(^|\/)mtp\//i;

/** One variant per quantization in a GGUF repository. Split files are listed, but Ollama can't download them. */
export function hfVariants(repo: string, files: HfFile[]): CatalogVariant[] {
  const ggufs = files.filter((f) => f.type === 'file' && /\.gguf$/i.test(f.path));
  const projector = ggufs.filter((f) => /(^|\/)mmproj/i.test(f.path)).map((f) => f.lfs?.size ?? f.size ?? 0);
  const extra = projector.length ? Math.min(...projector) : 0;
  const groups = new Map<string, { label: string; size: number; parts: number; files: number }>();
  for (const f of ggufs) {
    if (NOT_A_MODEL.test(f.path)) continue;
    const name = f.path.split('/').pop()!;
    const quant = quantOf(name) ?? name.replace(/\.gguf$/i, '');
    const split = /-(\d{5})-of-(\d{5})\.gguf$/i.exec(name);
    const key = quant.toUpperCase();
    const g = groups.get(key) ?? { label: quant, size: 0, parts: split ? Number(split[2]) : 1, files: 0 };
    g.size += f.lfs?.size ?? f.size ?? 0;
    g.files += 1;
    groups.set(key, g);
  }
  const out: CatalogVariant[] = [...groups.values()].map((g) => ({
    pull: `hf.co/${repo}:${g.label}`,
    label: g.label,
    sizeBytes: g.size + extra || undefined,
    parts: g.parts > 1 ? g.parts : undefined,
  }));
  // One file only: Ollama picks it without a tag.
  if (out.length === 1 && !quantOf(out[0].label)) out[0].pull = `hf.co/${repo}`;
  const rec = out.find((v) => /^(UD-)?Q4_K_M$/i.test(v.label)) ?? out.find((v) => /Q4_K/i.test(v.label) && !v.parts);
  if (rec) rec.recommended = true;
  return out.sort((a, b) => (a.sizeBytes ?? 0) - (b.sizeBytes ?? 0));
}

export async function huggingFaceVariants(repo: string): Promise<{ items: CatalogVariant[]; note?: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`${repo} isn't a Hugging Face repository name.`);
  const [tree, meta] = await Promise.all([
    get(`https://huggingface.co/api/models/${repo}/tree/main?recursive=true`, 'application/json').then((r) => r.json() as Promise<HfFile[]>),
    get(`https://huggingface.co/api/models/${repo}`, 'application/json')
      .then((r) => r.json() as Promise<HfModel>)
      .catch(() => undefined),
  ]);
  const items = hfVariants(repo, tree);
  if (!items.length) throw new Error(`${repo} has no GGUF files Ollama can run.`);
  const notes: string[] = [];
  if (meta?.gated) {
    notes.push(
      'This repository is gated: accept its terms on Hugging Face first, and add your Ollama key (the text of ~/.ollama/id_ed25519.pub) at huggingface.co/settings/keys so Ollama may download it.',
    );
  }
  if (items.some((v) => v.parts)) notes.push('Ollama can’t download a quantization that is split into parts; pick a single-file one.');
  return { items, note: notes.join(' ') || undefined };
}
