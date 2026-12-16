// Small DOM helpers shared by the chat, its panels and the Alignment view.

import { marked } from 'marked';
import type { Participant } from '../src/shared/types';
import { initials } from '../src/shared/util';

export type Child = Node | string | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'style' && typeof v === 'object') {
      for (const [prop, value] of Object.entries(v as Record<string, string>)) el.style.setProperty(prop, value);
    } else if (k === 'html') el.innerHTML = String(v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (typeof v === 'boolean' || k === 'value') (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    // Model output is text, never markup.
    html({ text }) {
      return escapeHtml(text);
    },
    link({ href, title, tokens }) {
      const inner = this.parser.parseInline(tokens);
      if (!/^(https?:|mailto:)/i.test(href)) return inner;
      return `<a href="${escapeHtml(href)}"${title ? ` title="${escapeHtml(title)}"` : ''}>${inner}</a>`;
    },
    image({ text }) {
      return escapeHtml(text ? `[image: ${text}]` : '[image]');
    },
  },
});

export function md(src: string): string {
  try {
    return marked.parse(src, { async: false }) as string;
  } catch {
    return `<p>${escapeHtml(src)}</p>`;
  }
}

export const ICONS = {
  play: '<path d="M5 3.2v9.6L12.8 8z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9" stroke-width="2"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>',
  flag: '<path d="M3.5 14V2.5M3.5 3h8.5l-2 3 2 3H3.5"/>',
  up: '<path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" stroke-width="1.8"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  minus: '<path d="M3 8h10"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
  beaker: '<path d="M6 2.5h4M6.5 2.5v4l-3 6a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5l-3-6v-4M5 10h6"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/>',
  download: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 13.5 13.5"/>',
  chip: '<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 2v2M9.5 2v2M6.5 12v2M9.5 12v2M2 6.5h2M2 9.5h2M12 6.5h2M12 9.5h2"/>',
  external: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/>',
  clip: '<path d="M10.5 5 6 9.5a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4-4"/>',
  selection: '<path d="M3 4h10M3 8h7M3 12h9"/>',
  edit: '<path d="M11 2.5 13.5 5 6 12.5H3.5V10z"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>',
  chat: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>',
  overlap: '<circle cx="6" cy="8" r="3.8"/><circle cx="10" cy="8" r="3.8"/>',
  folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
  users: '<circle cx="6" cy="5.5" r="2.3"/><path d="M2 13c.4-2.3 2-3.6 4-3.6s3.6 1.3 4 3.6"/><path d="M10.5 3.4a2.2 2.2 0 0 1 0 4.2M12 9.6c1.1.5 1.8 1.6 2 3.4"/>',
  sliders: '<path d="M3 4.5h6M12 4.5h1M3 11.5h1M7 11.5h6"/><circle cx="10.5" cy="4.5" r="1.5"/><circle cx="5.5" cy="11.5" r="1.5"/>',
  slash: '<path d="M10.5 2.5 5.5 13.5"/>',
  chevron: '<path d="M4.5 6.5 8 10l3.5-3.5"/>',
  back: '<path d="M13 8H3.5M7.5 4 3.5 8l4 4"/>',
  plug: '<path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2"/>',
  history: '<path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.8M2.5 2.8v2.6h2.6"/><path d="M8 5.3v2.9l1.9 1.2"/>',
  check: '<path d="M3.5 8.5 6.5 11.5 12.5 4.5"/>',
  sound: '<path d="M2.5 6v4h2.5l3.5 3V3L5 6z"/><path d="M10.5 5.8a3 3 0 0 1 0 4.4M12.3 4a5.5 5.5 0 0 1 0 8"/>',
  muted: '<path d="M2.5 6v4h2.5l3.5 3V3L5 6z"/><path d="m10.5 6.2 3.5 3.6M14 6.2l-3.5 3.6"/>',
  hand: '<path d="M5.5 8V3.8a1 1 0 0 1 2 0V7.5M7.5 7V3a1 1 0 0 1 2 0v4M9.5 7.2V4a1 1 0 0 1 2 0v5.5a4.5 4.5 0 0 1-8.3 2.4L2 9.5a1 1 0 0 1 1.6-1.2L5.5 10"/>',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): HTMLElement {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

/** The Dilemma mark (media/logo.png, 1024 px) in the theme's text color. */
export function logo(small = false): HTMLElement {
  const span = document.createElement('span');
  span.className = small ? 'logo small' : 'logo';
  span.innerHTML = `<svg viewBox="0 0 512 512" aria-hidden="true">
    <circle cx="243.08" cy="268.92" r="151.4" fill="currentColor"/>
    <g fill="none" stroke="currentColor" stroke-width="19">
      <circle cx="91.06" cy="116.9" r="29.86"/><circle cx="427.22" cy="84.78" r="75.28"/>
      <circle cx="69.64" cy="442.36" r="60.14"/><circle cx="405.8" cy="431.65" r="45"/>
    </g></svg>`;
  return span;
}

export function avatar(p: Participant | undefined, pulse = false): HTMLElement {
  return h('span', { class: `avatar${pulse ? ' pulse' : ''}`, style: { '--c': p?.color ?? '#888888' } }, initials(p?.name ?? '?'));
}

export type ButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger';

export function button(
  label: string,
  iconName: IconName | null,
  onclick: () => void,
  opts: { kind?: ButtonKind; title?: string; disabled?: boolean; small?: boolean } = {},
): HTMLButtonElement {
  return h(
    'button',
    {
      class: `btn ${opts.kind ?? 'secondary'}${opts.small ? ' small' : ''}${label ? '' : ' icon-only'}`,
      title: opts.title,
      'aria-label': label ? undefined : opts.title,
      disabled: !!opts.disabled,
      onclick,
    },
    iconName ? icon(iconName) : null,
    label || null,
  );
}

export function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export function lineCount(s: string): number {
  return s ? s.split(/\r?\n/).length : 0;
}
