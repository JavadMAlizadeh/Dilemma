import { marked } from 'marked';
import { LENGTH_WORDS, PARTICIPANT_COLORS, UNKNOWN_PROVIDER_COLOR } from '../src/shared/presets';
import type {
  HostToWebview,
  Meeting,
  MeetingMessage,
  Participant,
  PersonaPreset,
  ProviderId,
  ProviderInfo,
  SessionState,
  TurnKind,
  WebviewToHost,
} from '../src/shared/types';
import { displayTitle, initials, isAutoName, seatName, uniqueName, validateMeeting } from '../src/shared/util';
import { renderAlignment, type AlignDeps } from './alignment';

interface VsCodeApi {
  postMessage(msg: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const post = (msg: WebviewToHost) => vscode.postMessage(msg);
const app = document.getElementById('app') as HTMLElement;

// ===================================================================== state

let meeting: Meeting | undefined;
let providers: ProviderInfo[] = [];
let presets: PersonaPreset[] = [];
let session: SessionState | undefined;
let hasWorkspace = false;
let mode: 'setup' | 'room' | undefined;

interface Live {
  messageId: string;
  participantId: string;
  kind: TurnKind;
  text: string;
}
let live: Live | undefined;

const MAX_INVITEES = 8;

// ===================================================================== helpers

function escapeHtml(s: string): string {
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

function md(src: string): string {
  try {
    return marked.parse(src, { async: false }) as string;
  } catch {
    return `<p>${escapeHtml(src)}</p>`;
  }
}

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(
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

const ICONS: Record<string, string> = {
  play: '<path d="M5 3.2v9.6L12.8 8z" fill="currentColor" stroke="none"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9" stroke-width="2"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none"/>',
  flag: '<path d="M3.5 14V2.5M3.5 3h8.5l-2 3 2 3H3.5"/>',
  send: '<path d="M14 2 7 9M14 2 9.5 14 7 9 2 6.5z"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
  beaker: '<path d="M6 2.5h4M6.5 2.5v4l-3 6a1 1 0 0 0 .9 1.5h7.2a1 1 0 0 0 .9-1.5l-3-6v-4M5 10h6"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/>',
  download: '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>',
  clip: '<path d="M10.5 5 6 9.5a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4-4"/>',
  selection: '<path d="M3 4h10M3 8h7M3 12h9"/>',
  edit: '<path d="M11 2.5 13.5 5 6 12.5H3.5V10z"/>',
  x: '<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>',
  mic: '<rect x="6" y="2" width="4" height="7.5" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2"/>',
  clock: '<circle cx="8" cy="8" r="5.5"/><path d="M8 5v3.2l2 1.3"/>',
  chat: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/>',
  overlap: '<circle cx="6" cy="8" r="3.8"/><circle cx="10" cy="8" r="3.8"/>',
  folder: '<path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.5H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/>',
};

function icon(name: keyof typeof ICONS): HTMLElement {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

function logo(small = false): HTMLElement {
  const span = document.createElement('span');
  span.className = small ? 'logo small' : 'logo';
  span.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true">
    <circle cx="32" cy="32" r="12.5" fill="none" stroke="currentColor" stroke-width="3.5"/>
    <path d="M32 37.5v-4.5m0 0-4.5-5m4.5 5 4.5-5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="32" cy="9" r="6" fill="#D97757"/><circle cx="55" cy="32" r="6" fill="#10A37F"/>
    <circle cx="32" cy="55" r="6" fill="#4285F4"/><circle cx="9" cy="32" r="6" fill="#A371F7"/></svg>`;
  return span;
}

function avatar(p: Participant | undefined, pulse = false): HTMLElement {
  return h('span', { class: `avatar${pulse ? ' pulse' : ''}`, style: { '--c': p?.color ?? '#888888' } }, initials(p?.name ?? '?'));
}

function participantById(id: string): Participant | undefined {
  return meeting?.participants.find((p) => p.id === id);
}

function aiList(): Participant[] {
  return meeting?.participants.filter((p) => p.kind === 'ai') ?? [];
}

function providerInfo(id: ProviderId | undefined): ProviderInfo | undefined {
  return providers.find((p) => p.id === id);
}

function providerColor(id: ProviderId | undefined): string {
  return providerInfo(id)?.color ?? UNKNOWN_PROVIDER_COLOR;
}

function providerLabel(id: ProviderId | undefined): string {
  return providerInfo(id)?.label ?? id ?? '';
}

function modelLabel(provider: ProviderId | undefined, model: string | undefined): string {
  if (!model) return 'default';
  return providerInfo(provider)?.models.find((m) => m.id === model)?.label ?? model;
}

function seatText(p: Participant, model?: string): string {
  if (!p.provider) return '';
  const parts = [providerInfo(p.provider)?.brand ?? p.provider, modelLabel(p.provider, model || p.model)];
  if (p.effort) parts.push(p.effort);
  return parts.join(' · ');
}

function seatBadge(p: Participant | undefined, model?: string): HTMLElement | null {
  if (!p?.provider) return null;
  return h(
    'span',
    { class: 'seat', style: { '--pc': providerColor(p.provider) }, title: providerLabel(p.provider) },
    h('span', { class: 'dot' }),
    seatText(p, model),
  );
}

function val(e: Event): string {
  return (e.target as HTMLInputElement).value;
}

function truncate(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

function button(
  label: string,
  iconName: keyof typeof ICONS | null,
  onclick: () => void,
  opts: { kind?: 'primary' | 'secondary' | 'ghost' | 'danger'; title?: string; disabled?: boolean; small?: boolean } = {},
): HTMLButtonElement {
  return h(
    'button',
    {
      class: `btn ${opts.kind ?? 'secondary'}${opts.small ? ' small' : ''}${label ? '' : ' icon-only'}`,
      title: opts.title,
      disabled: !!opts.disabled,
      onclick,
    },
    iconName ? icon(iconName) : null,
    label || null,
  );
}

// ===================================================================== toasts

const toastBox = h('div', { class: 'toasts' });
document.body.append(toastBox);

function toast(text: string, level: 'info' | 'error' = 'info'): void {
  const el = h('div', { class: `toast ${level}`, title: 'Click to dismiss' }, text);
  el.addEventListener('click', () => el.remove());
  toastBox.append(el);
  const ttl = level === 'error' ? 10000 : 6000;
  setTimeout(() => el.classList.add('hide'), ttl);
  setTimeout(() => el.remove(), ttl + 400);
}

// ===================================================================== messages from the extension

window.addEventListener('message', (event: MessageEvent<HostToWebview>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init':
      meeting = msg.meeting;
      providers = msg.providers;
      presets = msg.presets;
      session = msg.state;
      hasWorkspace = msg.hasWorkspace;
      // The view may have switched to another meeting: start from its own state.
      live = msg.live ? { ...msg.live } : undefined;
      roomView = 'discussion';
      render(true);
      break;
    case 'meeting': {
      const before = meeting?.status;
      if (msg.meeting.status === 'draft' && before === 'draft' && meeting) {
        // While editing, the form is the source of truth; only pick up a rename.
        if (msg.meeting.title !== meeting.title) {
          meeting.title = msg.meeting.title;
          const input = document.getElementById('title-input') as HTMLInputElement | null;
          if (input) input.value = meeting.title;
        }
        break;
      }
      meeting = msg.meeting;
      render(before !== meeting.status && (before === 'draft' || meeting.status === 'draft'));
      break;
    }
    case 'state':
      session = msg.state;
      if (mode === 'room') updateRoomChrome();
      break;
    case 'providers':
      providers = msg.providers;
      if (mode === 'setup') renderSetup();
      else if (mode === 'room') updateRoomChrome();
      break;
    case 'turnStart':
      live = { messageId: msg.messageId, participantId: msg.participantId, kind: msg.kind, text: '' };
      renderLive();
      break;
    case 'delta':
      if (live?.messageId === msg.messageId) {
        live.text += msg.text;
        scheduleLive();
      }
      break;
    case 'reset':
      if (live?.messageId === msg.messageId) {
        live.text = '';
        scheduleLive();
      }
      break;
    case 'turnEnd':
      if (live?.messageId === msg.messageId) {
        live = undefined;
        renderLive();
      }
      break;
    case 'attachments':
      if (meeting && mode === 'setup') {
        meeting.attachments.push(...msg.attachments);
        renderAttachmentChips();
        draftChanged();
      }
      break;
    case 'folders':
      if (meeting && mode === 'setup') {
        for (const f of msg.folders) if (!meeting.folders.includes(f)) meeting.folders.push(f);
        renderFolderChips();
        refreshFolderWarnings();
        draftChanged();
      }
      break;
    case 'toast':
      toast(msg.text, msg.level);
      break;
  }
});

function render(full: boolean): void {
  if (!meeting) return;
  const want = meeting.status === 'draft' ? 'setup' : 'room';
  document.body.classList.toggle('room-mode', want === 'room');
  if (want !== mode || full) {
    mode = want;
    if (mode === 'setup') renderSetup();
    else buildRoom();
  } else if (mode === 'room') {
    renderTranscript();
    updateRoomChrome();
  }
}

// ===================================================================== setup screen

let draftTimer: number | undefined;

function draftChanged(): void {
  if (!meeting || meeting.status !== 'draft') return;
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    draftTimer = undefined;
    if (meeting) post({ type: 'updateDraft', meeting });
  }, 350);
}

function field(label: string, control: Node, hint?: string): HTMLElement {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), control, hint ? h('span', { class: 'hint' }, hint) : null);
}

function labeled(label: string, control: Node): HTMLElement {
  return h('label', { class: 'labeled' }, h('span', { class: 'mini-label' }, label), control);
}

function selectEl(
  options: { value: string; label: string; title?: string }[],
  value: string,
  onChange: (v: string) => void,
  attrs: Record<string, unknown> = {},
): HTMLSelectElement {
  const sel = h(
    'select',
    { ...attrs, onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value) },
    ...options.map((o) => h('option', { value: o.value, title: o.title }, o.label)),
  );
  sel.value = value;
  return sel;
}

function section(title: string, subtitle: string, children: Child[]): HTMLElement {
  return h(
    'section',
    { class: 'setup-section' },
    h('div', { class: 'section-head' }, h('h2', null, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
    ...children,
  );
}

function renderSetup(): void {
  const m = meeting!;
  const scroll = window.scrollY;
  const root = h(
    'div',
    { class: 'setup' },
    h(
      'header',
      { class: 'setup-head' },
      logo(),
      h(
        'div',
        null,
        h('h1', null, 'New meeting'),
        h(
          'p',
          { class: 'muted' },
          'Put a dilemma on the table, seat your invitees and give each one a character. They argue it out critically, with you in the room, and finish with a conclusion.',
        ),
      ),
    ),
    providerBar(),
    section('The dilemma', 'What the meeting has to decide.', [
      field(
        'Title',
        h('input', {
          id: 'title-input',
          type: 'text',
          value: m.title,
          placeholder: 'Optional, e.g. "Rewrite the billing service in Rust?"',
          oninput: (e: Event) => {
            m.title = val(e);
            draftChanged();
          },
        }),
      ),
      field(
        'The question on the table',
        h('textarea', {
          class: 'grow',
          rows: 5,
          value: m.agenda,
          placeholder:
            'e.g. Should we split our monolith into microservices this year, or modularise it first? Team of 8, two big launches planned, on-call already stretched.',
          oninput: (e: Event) => {
            m.agenda = val(e);
            draftChanged();
          },
        }),
        'Be specific: the options, the constraints, and what a good outcome looks like.',
      ),
      field(
        'Background',
        h('textarea', {
          class: 'grow',
          rows: 3,
          value: m.context,
          placeholder: 'Optional facts, numbers, links or earlier decisions everyone should know.',
          oninput: (e: Event) => {
            m.context = val(e);
            draftChanged();
          },
        }),
      ),
      attachmentsField(),
    ]),
    section(
      'Invitees',
      'Everyone at the table. Each AI invitee runs on the provider and model you pick and plays the character you give it.',
      [h('div', { class: 'cards' }, ...m.participants.map((p) => (p.kind === 'human' ? humanCard(p) : inviteeCard(p))), addCard())],
    ),
    section('How the meeting runs', '', [settingsBlock()]),
    h(
      'div',
      { class: 'setup-foot' },
      h('div', { id: 'setup-errors', class: 'errors' }),
      button('Start meeting', 'play', startMeeting, { kind: 'primary' }),
    ),
  );
  app.replaceChildren(root);
  renderAttachmentChips();
  renderFolderChips();
  refreshFolderWarnings();
  growAll();
  window.scrollTo(0, scroll);
}

function providerBar(): HTMLElement {
  return h(
    'div',
    { class: 'provider-bar' },
    ...providers.map((p) =>
      h(
        'span',
        {
          class: `prov ${p.available ? 'ok' : 'missing'}${p.signedIn === false ? ' signed-out' : ''}`,
          style: { '--pc': p.color },
          role: 'button',
          tabindex: '0',
          title: [
            p.label,
            p.signedIn === false ? 'Signed out' : p.signedIn ? `Signed in${p.account ? ` (${p.account})` : ''}` : '',
            p.available ? (p.version ?? '') : (p.error ?? 'Not found'),
            p.canSignIn ? (p.signedIn === false ? 'Click to sign in' : 'Click to sign out or check again') : 'Click to check again or remove',
          ]
            .filter(Boolean)
            .join('\n'),
          onclick: () => post({ type: 'manageProvider', id: p.id }),
          onkeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              post({ type: 'manageProvider', id: p.id });
            }
          },
        },
        h('span', { class: 'dot' }),
        // Same format as invitee names: "Claude - 2.1.347".
        p.brand,
        h('span', { class: 'ver' }, `- ${p.signedIn === false ? 'signed out' : p.available ? (p.version ?? 'ready') : 'not found'}`),
        p.signedIn === false ? h('span', { class: 'sign-in' }, 'Sign in') : null,
        h(
          'button',
          {
            class: 'chip-x',
            title: p.kind === 'builtin' ? `Remove ${p.label} from Dilemma (Add provider brings it back)` : `Remove ${p.label} from Dilemma`,
            'aria-label': `Remove ${p.label}`,
            onclick: (e: Event) => {
              e.stopPropagation();
              post({ type: 'removeProvider', id: p.id });
            },
          },
          icon('x'),
        ),
      ),
    ),
    button('Add provider', 'plus', () => post({ type: 'addProvider' }), {
      kind: 'ghost',
      small: true,
      title: 'Add more models: GitHub Copilot and other models VS Code offers, or any command-line tool',
    }),
    button('Re-check', 'refresh', () => post({ type: 'refreshProviders' }), {
      kind: 'ghost',
      small: true,
      title: 'Look for the providers again and reload the model lists',
    }),
  );
}

function attachmentsField(): HTMLElement {
  return h(
    'div',
    { class: 'field' },
    h('span', { class: 'label' }, 'Attachments and folders'),
    h('div', { class: 'attachments', id: 'attachments' }),
    h('div', { class: 'attachments', id: 'folders' }),
    h(
      'div',
      { class: 'row' },
      button('Attach files…', 'clip', () => post({ type: 'attachFiles' }), { small: true }),
      button('Add folder…', 'folder', () => post({ type: 'addFolders' }), {
        small: true,
        title: 'Let every invitee open and search the files in a folder (read-only)',
      }),
      button('Add editor selection', 'selection', () => post({ type: 'attachSelection' }), { small: true }),
    ),
    h(
      'span',
      { class: 'hint' },
      'Attached text is shown to every invitee. In an added folder, invitees can open and search any file themselves, read-only.',
    ),
  );
}

function renderFolderChips(): void {
  const list = document.getElementById('folders');
  const m = meeting;
  if (!list || !m) return;
  list.classList.toggle('hidden', !m.folders.length);
  list.replaceChildren(
    ...m.folders.map((f, i) =>
      h(
        'span',
        { class: 'chip folder', title: `${f}\nInvitees can open and search every file in it (read-only).` },
        icon('folder'),
        f.split(/[\\/]/).filter(Boolean).pop() ?? f,
        h('span', { class: 'chip-path' }, f),
        h(
          'button',
          {
            class: 'chip-x',
            title: 'Remove',
            onclick: (e: Event) => {
              e.preventDefault();
              m.folders.splice(i, 1);
              renderFolderChips();
              refreshFolderWarnings();
              draftChanged();
            },
          },
          icon('x'),
        ),
      ),
    ),
  );
}

/** Invitees can read something in this meeting: an added folder, or the workspace. */
function readsFiles(): boolean {
  const m = meeting;
  return !!m && (m.folders.length > 0 || (m.settings.workspaceAccess && hasWorkspace));
}

/** Notes on invitee cards whose provider can't open the meeting's folders. */
function refreshFolderWarnings(): void {
  document.querySelectorAll<HTMLElement>('[data-folder-note]').forEach((el) => {
    el.classList.toggle('hidden', !readsFiles());
  });
}

function renderAttachmentChips(): void {
  const list = document.getElementById('attachments');
  const m = meeting;
  if (!list || !m) return;
  if (!m.attachments.length) {
    list.replaceChildren(h('span', { class: 'muted small' }, 'No attachments'));
    return;
  }
  list.replaceChildren(
    ...m.attachments.map((a, i) =>
      h(
        'span',
        { class: 'chip', title: a.path },
        icon('clip'),
        a.name,
        a.truncated ? h('em', null, ' (truncated)') : null,
        h(
          'button',
          {
            class: 'chip-x',
            title: 'Remove',
            onclick: (e: Event) => {
              e.preventDefault();
              m.attachments.splice(i, 1);
              renderAttachmentChips();
              draftChanged();
            },
          },
          icon('x'),
        ),
      ),
    ),
  );
}

function humanCard(p: Participant): HTMLElement {
  const av = avatar(p);
  return h(
    'div',
    { class: 'card human', style: { '--c': p.color } },
    h(
      'div',
      { class: 'card-top' },
      av,
      h(
        'div',
        { class: 'name-role' },
        h('input', {
          class: 'name-input',
          value: p.name,
          placeholder: 'Your name',
          oninput: (e: Event) => {
            p.name = val(e);
            av.textContent = initials(p.name);
            draftChanged();
          },
        }),
        h('input', {
          class: 'role-input',
          value: p.role,
          placeholder: 'Your role, e.g. Host, Founder, Tech lead',
          oninput: (e: Event) => {
            p.role = val(e);
            draftChanged();
          },
        }),
      ),
      h('span', { class: 'you-badge' }, 'You'),
    ),
    h('textarea', {
      class: 'persona grow',
      rows: 2,
      value: p.persona,
      placeholder: 'Your stake or perspective (optional). The invitees will know it.',
      oninput: (e: Event) => {
        p.persona = val(e);
        draftChanged();
      },
    }),
    h(
      'p',
      { class: 'card-note' },
      "You're at the table too. Speak any time: what you say is heard as soon as the current speaker finishes. Use @name to put a question to one invitee.",
    ),
  );
}

function effortsFor(p: Participant): string[] {
  const prov = providerInfo(p.provider);
  const model = prov?.models.find((m) => m.id === p.model);
  return model?.efforts?.length ? model.efforts : (prov?.efforts ?? []);
}

function effortSelect(p: Participant): HTMLSelectElement {
  const efforts = effortsFor(p);
  const options = [{ value: '', label: 'Default' }, ...efforts.map((e) => ({ value: e, label: e }))];
  if (p.effort && !efforts.includes(p.effort)) options.push({ value: p.effort, label: p.effort });
  return selectEl(
    options,
    p.effort ?? '',
    (v) => {
      p.effort = v;
      draftChanged();
    },
    { id: `effort-${p.id}` },
  );
}

function presetIdFor(p: Participant): string {
  return presets.find((pr) => pr.persona === p.persona)?.id ?? '';
}

function inviteeCard(p: Participant): HTMLElement {
  const prov = providerInfo(p.provider);
  const av = avatar(p);
  const models = [...(prov?.models ?? [])];
  // "Default (opus)" is no longer listed when it repeats Opus: seat the model it meant.
  if (prov && !p.model && prov.defaultModel && !models.some((x) => x.id === '')) {
    p.model = prov.defaultModel;
    draftChanged();
  }
  if (p.model !== undefined && !models.some((x) => x.id === p.model)) models.push({ id: p.model, label: p.model || 'Default' });

  const card = h('div', { class: 'card invitee', style: { '--c': p.color } });
  const effortWrap = h('span', { class: 'effort-wrap' }, effortSelect(p));
  const effortField = labeled('Effort', effortWrap);
  // Providers without effort levels (Copilot, command-line tools) get no Effort picker.
  const showEffort = () => effortField.classList.toggle('hidden', !effortsFor(p).length && !p.effort);
  showEffort();
  const nameInput = h('input', {
    class: 'name-input',
    value: p.name,
    placeholder: 'Name',
    title: p.name,
    oninput: (e: Event) => {
      p.name = val(e);
      av.textContent = initials(p.name);
      refreshChairSelect();
      draftChanged();
    },
  });
  card.append(
    h(
      'div',
      { class: 'card-top' },
      av,
      h(
        'div',
        { class: 'name-role' },
        nameInput,
        h('input', {
          class: 'role-input',
          value: p.role,
          placeholder: 'Role, e.g. The Skeptic',
          oninput: (e: Event) => {
            p.role = val(e);
            draftChanged();
          },
        }),
      ),
      colorPicker(p, (c) => {
        card.style.setProperty('--c', c);
        av.style.setProperty('--c', c);
      }),
      button('', 'beaker', () => post({ type: 'testParticipant', participant: p }), {
        kind: 'ghost',
        title: 'Test: ask this invitee to introduce themselves',
      }),
      button('', 'trash', () => removeInvitee(p.id), { kind: 'ghost', title: 'Remove this invitee' }),
    ),
    h(
      'div',
      { class: 'seat-row' },
      labeled(
        'Provider',
        selectEl(
          providerOptions(p.provider),
          p.provider ?? '',
          (v) => {
            const np = providerInfo(v);
            const auto = isAutoName(p, prov);
            p.provider = v;
            p.model = np?.suggestedModel ?? '';
            p.effort = np?.suggestedEffort ?? '';
            if (auto) renameToSeat(p);
            renderSetup();
            draftChanged();
          },
        ),
      ),
      labeled(
        'Model',
        selectEl(
          models.map((x) => ({ value: x.id, label: x.label, title: x.description })),
          p.model ?? '',
          (v) => {
            const auto = isAutoName(p, prov);
            p.model = v;
            if (p.effort && !effortsFor(p).includes(p.effort)) p.effort = '';
            effortWrap.replaceChildren(effortSelect(p));
            showEffort();
            if (auto) {
              renameToSeat(p);
              nameInput.value = p.name;
              av.textContent = initials(p.name);
              refreshChairSelect();
            }
            draftChanged();
          },
        ),
      ),
      effortField,
    ),
    labeled(
      'Character',
      selectEl(
        [{ value: '', label: 'Custom (write below) or pick a preset…' }, ...presets.map((pr) => ({ value: pr.id, label: pr.role }))],
        presetIdFor(p),
        (v) => applyPreset(p, v),
      ),
    ),
    h('textarea', {
      class: 'persona grow',
      rows: 3,
      value: p.persona,
      placeholder: 'Who is this invitee? Their point of view, expertise, temperament, what they care about…',
      oninput: (e: Event) => {
        p.persona = val(e);
        draftChanged();
      },
    }),
  );
  if (prov && !prov.available) card.append(h('div', { class: 'warn-line' }, `${prov.label} isn't available: ${prov.error ?? 'not found'}`));
  if (!prov && p.provider) card.append(h('div', { class: 'warn-line' }, `The provider "${p.provider}" is no longer set up. Pick another one.`));
  if (prov && !prov.fileAccess) {
    card.append(
      h(
        'div',
        { class: 'card-note hidden', 'data-folder-note': '' },
        `${prov.label} is told where the folders are, but whether it can open them depends on the tool.`,
      ),
    );
  }
  return card;
}

/** One color dot; clicking it opens the palette. */
function colorPicker(p: Participant, onPick: (color: string) => void): HTMLElement {
  const dot = h('span', { class: 'color-dot', style: { '--s': p.color } });
  const pop = h('div', { class: 'color-pop hidden', role: 'listbox', 'aria-label': 'Color' });
  const close = () => {
    pop.classList.add('hidden');
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', onKey, true);
  };
  const outside = (e: Event) => {
    if (!wrap.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      trigger.focus();
    }
  };
  const fill = () =>
    pop.replaceChildren(
      ...PARTICIPANT_COLORS.map((c) =>
        h('button', {
          class: `swatch${c === p.color ? ' on' : ''}`,
          style: { '--s': c },
          title: c,
          role: 'option',
          'aria-selected': String(c === p.color),
          onclick: () => {
            p.color = c;
            dot.style.setProperty('--s', c);
            onPick(c);
            close();
            draftChanged();
          },
        }),
      ),
    );
  const trigger = h(
    'button',
    {
      class: 'btn ghost color-btn',
      title: 'Color',
      'aria-label': 'Change color',
      'aria-haspopup': 'listbox',
      onclick: () => {
        if (!pop.classList.contains('hidden')) return close();
        fill();
        pop.classList.remove('hidden');
        document.addEventListener('mousedown', outside, true);
        document.addEventListener('keydown', onKey, true);
        (pop.querySelector('.swatch.on') as HTMLElement | null)?.focus();
      },
    },
    dot,
  );
  const wrap = h('span', { class: 'color-wrap' }, trigger, pop);
  return wrap;
}

function applyPreset(p: Participant, presetId: string): void {
  const pr = presets.find((x) => x.id === presetId);
  if (!pr || !meeting) return;
  if (!p.name.trim()) renameToSeat(p);
  p.role = pr.role;
  p.persona = pr.persona;
  renderSetup();
  draftChanged();
}

/** Names an invitee after its seat, "Claude - Opus 5.5", unique in the meeting. */
function renameToSeat(p: Participant): void {
  const others = meeting!.participants.filter((o) => o.id !== p.id).map((o) => o.name);
  p.name = uniqueName(seatName(providerInfo(p.provider), p.provider, p.model), others);
}

function providerOptions(current?: ProviderId): { value: string; label: string; title?: string }[] {
  const out: { value: string; label: string; title?: string }[] = providers.map((x) => ({ value: x.id, label: x.available ? x.brand : `${x.brand} (not found)`, title: x.label }));
  if (current && !providers.some((x) => x.id === current)) out.push({ value: current, label: `${current} (removed)` });
  return out;
}

function newId(): string {
  try {
    return 'p-' + crypto.randomUUID().slice(0, 8);
  } catch {
    return 'p-' + Math.random().toString(36).slice(2, 10);
  }
}

function addInvitee(provider: ProviderId, model: string): void {
  const m = meeting!;
  if (aiList().length >= MAX_INVITEES) return;
  const usedPersonas = new Set(m.participants.map((p) => p.persona));
  const preset = presets.find((x) => !usedPersonas.has(x.persona)) ?? presets[aiList().length % presets.length];
  const prov = providerInfo(provider);
  const color =
    PARTICIPANT_COLORS.find((c) => !m.participants.some((p) => p.color === c)) ??
    PARTICIPANT_COLORS[m.participants.length % PARTICIPANT_COLORS.length];
  const efforts = prov?.models.find((x) => x.id === model)?.efforts ?? prov?.efforts ?? [];
  const effort = prov?.suggestedEffort && efforts.includes(prov.suggestedEffort) ? prov.suggestedEffort : '';
  const p: Participant = {
    id: newId(),
    kind: 'ai',
    name: '',
    role: preset?.role ?? '',
    persona: preset?.persona ?? '',
    provider,
    model,
    effort,
    color,
  };
  renameToSeat(p);
  m.participants.push(p);
  if (!m.settings.chairId) m.settings.chairId = p.id;
  renderSetup();
  draftChanged();
}

function removeInvitee(id: string): void {
  const m = meeting!;
  m.participants = m.participants.filter((p) => p.id !== id);
  if (m.settings.chairId === id) m.settings.chairId = aiList()[0]?.id ?? '';
  renderSetup();
  draftChanged();
}

/** What the "+" card is set to, kept across re-renders. */
const adding = { provider: '', model: '' };

/** The last card in the grid: pick a provider and model, then add an invitee with them. */
function addCard(): HTMLElement {
  const full = aiList().length >= MAX_INVITEES;
  if (!providers.some((p) => p.id === adding.provider)) {
    adding.provider = (providers.find((p) => p.available) ?? providers[0])?.id ?? '';
    adding.model = providerInfo(adding.provider)?.suggestedModel ?? '';
  }
  const prov = providerInfo(adding.provider);
  if (prov && !prov.models.some((x) => x.id === adding.model)) adding.model = prov.suggestedModel;
  const preview = h('span', { class: 'add-preview' }, `Joins as “${seatName(prov, adding.provider, adding.model)}”`);
  const modelWrap = h('span', { class: 'effort-wrap' });
  const fillModels = () => {
    const pi = providerInfo(adding.provider);
    modelWrap.replaceChildren(
      selectEl(
        (pi?.models ?? []).map((x) => ({ value: x.id, label: x.label, title: x.description })),
        adding.model,
        (v) => {
          adding.model = v;
          preview.textContent = `Joins as “${seatName(providerInfo(adding.provider), adding.provider, v)}”`;
        },
        { 'aria-label': 'Model of the new invitee', disabled: full || !pi?.models.length },
      ),
    );
  };
  fillModels();
  return h(
    'div',
    { class: `card add-card${full ? ' full' : ''}` },
    h('div', { class: 'add-head' }, h('span', { class: 'add-plus' }, icon('plus')), h('span', { class: 'add-title' }, 'Invite another')),
    h(
      'div',
      { class: 'add-row' },
      labeled(
        'Provider',
        selectEl(
          providerOptions(),
          adding.provider,
          (v) => {
            adding.provider = v;
            adding.model = providerInfo(v)?.suggestedModel ?? '';
            fillModels();
            preview.textContent = `Joins as “${seatName(providerInfo(v), v, adding.model)}”`;
          },
          { 'aria-label': 'Provider of the new invitee', disabled: full },
        ),
      ),
      labeled('Model', modelWrap),
    ),
    h(
      'div',
      { class: 'add-foot' },
      full ? h('span', { class: 'muted small' }, `Up to ${MAX_INVITEES} AI invitees.`) : preview,
      button('Add', 'plus', () => addInvitee(adding.provider, adding.model), {
        kind: 'primary',
        small: true,
        disabled: full || !adding.provider,
        title: 'Seat a new invitee with this provider and model',
      }),
    ),
    h(
      'button',
      { class: 'linkish', onclick: () => post({ type: 'addProvider' }), title: 'Add GitHub Copilot, other VS Code models, or a command-line tool' },
      'Missing a provider? Add one…',
    ),
  );
}

function chairSelect(): HTMLSelectElement {
  const m = meeting!;
  const ais = aiList();
  const current = ais.some((p) => p.id === m.settings.chairId) ? m.settings.chairId : (ais[0]?.id ?? '');
  return selectEl(
    ais.length ? ais.map((p) => ({ value: p.id, label: p.name || '(unnamed)' })) : [{ value: '', label: 'The first invitee you add' }],
    current,
    (v) => {
      m.settings.chairId = v;
      draftChanged();
    },
    { id: 'chair-select' },
  );
}

function refreshChairSelect(): void {
  const old = document.getElementById('chair-select');
  if (old) old.replaceWith(chairSelect());
}

function toggle(label: string, hint: string, checked: boolean, onChange: (v: boolean) => void, disabled = false): HTMLElement {
  return h(
    'label',
    { class: `toggle${disabled ? ' disabled' : ''}` },
    h('input', {
      type: 'checkbox',
      checked: checked && !disabled,
      disabled,
      onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked),
    }),
    h('span', { class: 'switch' }),
    h('span', { class: 'toggle-text' }, h('span', { class: 'toggle-label' }, label), h('span', { class: 'hint' }, hint)),
  );
}

function settingsBlock(): HTMLElement {
  const s = meeting!.settings;
  return h(
    'div',
    { class: 'settings' },
    h(
      'div',
      { class: 'settings-grid' },
      labeled(
        'Discussion rounds',
        selectEl(
          Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) })),
          String(s.rounds),
          (v) => {
            s.rounds = Number(v);
            draftChanged();
          },
        ),
      ),
      labeled(
        'Answer length',
        selectEl(
          [
            { value: 'brief', label: `Brief (~${LENGTH_WORDS.brief} words)` },
            { value: 'standard', label: `Standard (~${LENGTH_WORDS.standard} words)` },
            { value: 'detailed', label: `Detailed (~${LENGTH_WORDS.detailed} words)` },
          ],
          s.responseLength,
          (v) => {
            s.responseLength = v as typeof s.responseLength;
            draftChanged();
          },
        ),
      ),
      labeled(
        'Speaking order',
        selectEl(
          [
            { value: 'fixed', label: 'Same order every round' },
            { value: 'shuffle', label: 'Shuffle every round' },
          ],
          s.turnOrder,
          (v) => {
            s.turnOrder = v as typeof s.turnOrder;
            draftChanged();
          },
        ),
      ),
      labeled('Conclusion written by', chairSelect()),
    ),
    toggle(
      'Give me the floor after each round',
      'The meeting waits for you between rounds. Turn this off to let the invitees run all rounds and the conclusion on their own; you can still interject at any time.',
      s.pauseAfterRound,
      (v) => {
        s.pauseAfterRound = v;
        draftChanged();
      },
    ),
    toggle(
      'Closing statements',
      'Before the conclusion, each invitee states a final recommendation and how confident they are.',
      s.closingStatements,
      (v) => {
        s.closingStatements = v;
        draftChanged();
      },
    ),
    toggle(
      'Map the alignment after each round',
      "After each round and after the conclusion, the conclusion writer's model maps where everyone stands and how far their positions overlap, for the Alignment charts. One short extra call each time.",
      s.trackAlignment,
      (v) => {
        s.trackAlignment = v;
        draftChanged();
      },
    ),
    toggle(
      'Invitees may read this workspace',
      hasWorkspace
        ? 'Read-only: they can open and search files in the first workspace folder to ground their arguments. Turns get slower. To share other folders, use Add folder… above.'
        : 'Open a folder in VS Code to use this, or use Add folder… above.',
      s.workspaceAccess,
      (v) => {
        s.workspaceAccess = v;
        refreshFolderWarnings();
        draftChanged();
      },
      !hasWorkspace,
    ),
  );
}

function startMeeting(): void {
  const m = meeting!;
  const errors = validateMeeting(m, providers);
  const box = document.getElementById('setup-errors');
  box?.replaceChildren(...errors.map((e) => h('div', null, e)));
  if (errors.length) {
    box?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = undefined;
  }
  post({ type: 'start', meeting: m });
}

// ===================================================================== meeting room

interface RoomEls {
  title: HTMLElement;
  status: HTMLElement;
  round: HTMLElement;
  actions: HTMLElement;
  people: HTMLElement;
  transcript: HTMLElement;
  list: HTMLElement;
  liveSlot: HTMLElement;
  floor: HTMLElement;
  textarea: HTMLTextAreaElement;
  hint: HTMLElement;
  pending: HTMLElement;
  mention: HTMLElement;
  tabs: HTMLElement;
  alignView: HTMLElement;
}
let room: RoomEls | undefined;
let roomView: 'discussion' | 'alignment' = 'discussion';

const alignDeps: AlignDeps = {
  h,
  avatar: (p) => avatar(p),
  button: (label, iconName, onclick, opts) => button(label, iconName as keyof typeof ICONS | null, onclick, opts),
  post,
};
const rendered = new Map<string, { key: string; el: HTMLElement }>();
let agendaEl: HTMLDetailsElement | undefined;
let agendaKey = '';

function buildRoom(): void {
  const title = h('h1', { class: 'room-title' });
  const status = h('span', { class: 'status-chip' });
  const round = h('span', { class: 'round-label' });
  const actions = h('div', { class: 'room-actions' });
  const people = h('div', { class: 'people' });
  const list = h('div', { class: 'messages' });
  const liveSlot = h('div', { class: 'live-slot' });
  const floor = h('div', { class: 'floor-slot' });
  const transcript = h('main', { class: 'transcript' }, h('div', { class: 'transcript-inner' }, list, liveSlot, floor));
  const alignView = h('main', { class: 'align-view hidden' });
  const tabs = h('div', { class: 'view-tabs', role: 'tablist', 'aria-label': 'View' });
  const textarea = h('textarea', {
    class: 'composer-input',
    rows: 1,
    placeholder: 'Speak to the room… @name asks someone',
    title: 'Enter sends · Shift+Enter adds a line · @name puts your question to one invitee',
  });
  const mention = h('div', { class: 'mention-box hidden' });
  const pending = h('div', { class: 'pending' });
  const hint = h('div', { class: 'composer-hint' });
  const composer = h(
    'footer',
    { class: 'composer' },
    h(
      'div',
      { class: 'composer-inner' },
      pending,
      mention,
      h('div', { class: 'composer-row' }, textarea, button('Send', 'send', sendRemark, { kind: 'primary', title: 'Send (Enter)' })),
      hint,
    ),
  );
  const head = h(
    'header',
    { class: 'room-head' },
    h('div', { class: 'title-row' }, logo(true), h('div', { class: 'title-block' }, title, h('div', { class: 'subline' }, status, round)), tabs, actions),
    people,
  );
  app.replaceChildren(h('div', { class: 'room' }, head, transcript, alignView, composer));
  room = { title, status, round, actions, people, transcript, list, liveSlot, floor, textarea, hint, pending, mention, tabs, alignView };
  rendered.clear();
  agendaEl = undefined;
  setupComposer(textarea);
  renderTranscript(true);
  updateRoomChrome();
  renderLive();
  scrollToBottom();
}

function isNearBottom(): boolean {
  const t = room?.transcript;
  return !t || t.scrollHeight - t.scrollTop - t.clientHeight < 140;
}

function scrollToBottom(): void {
  const t = room?.transcript;
  if (t) t.scrollTop = t.scrollHeight;
}

function agendaCard(): HTMLElement {
  const m = meeting!;
  const key = `${m.agenda}\u0000${m.context}\u0000${m.attachments.map((a) => a.name).join(',')}`;
  if (agendaEl && key === agendaKey) return agendaEl;
  const open = agendaEl ? agendaEl.open : true;
  agendaKey = key;
  agendaEl = h(
    'details',
    { class: 'agenda', open },
    h('summary', null, h('span', { class: 'agenda-label' }, 'The dilemma'), h('span', { class: 'agenda-peek' }, truncate(m.agenda, 140))),
    h('div', { class: 'md', html: md(m.agenda) }),
    m.context.trim() ? h('div', { class: 'agenda-bg' }, h('div', { class: 'mini-label' }, 'Background'), h('div', { class: 'md', html: md(m.context) })) : null,
    m.attachments.length
      ? h('div', { class: 'attachments' }, ...m.attachments.map((a) => h('span', { class: 'chip', title: a.path }, icon('clip'), a.name)))
      : null,
  );
  return agendaEl;
}

function timeText(msg: MeetingMessage): string {
  const t = new Date(msg.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return msg.durationMs ? `${t} · ${(msg.durationMs / 1000).toFixed(msg.durationMs < 10000 ? 1 : 0)} s` : t;
}

function detailsText(msg: MeetingMessage): string {
  const parts: string[] = [new Date(msg.ts).toLocaleString()];
  if (msg.model) parts.push(`model: ${msg.model}`);
  if (msg.durationMs) parts.push(`took ${(msg.durationMs / 1000).toFixed(1)} s`);
  if (msg.tokens) parts.push(`${msg.tokens.toLocaleString()} tokens`);
  if (msg.costUsd) parts.push(`≈ $${msg.costUsd.toFixed(4)} (API-equivalent)`);
  return parts.join('\n');
}

function messageEl(msg: MeetingMessage): HTMLElement {
  if (msg.kind === 'system') return h('div', { class: 'divider' }, h('span', null, msg.text));
  const p = participantById(msg.speakerId);
  const color = p?.color ?? '#888888';
  if (msg.kind === 'conclusion') {
    return h(
      'section',
      { class: 'conclusion', style: { '--c': color } },
      h(
        'div',
        { class: 'conclusion-head' },
        h('span', { class: 'conclusion-icon' }, icon('flag')),
        h('div', { class: 'grow' }, h('h2', null, 'Conclusion'), h('div', { class: 'conclusion-by' }, `Written by ${p?.name ?? 'the chair'}`, seatBadge(p, msg.model))),
        button('Copy', 'copy', () => post({ type: 'copyText', text: msg.text }), { small: true }),
        button('Export minutes', 'download', () => post({ type: 'exportMinutes' }), { small: true }),
      ),
      h('div', { class: 'md', html: md(msg.text) }),
    );
  }
  if (msg.kind === 'error') {
    return h(
      'article',
      { class: 'msg error', style: { '--c': color } },
      avatar(p),
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'meta' }, h('span', { class: 'name' }, p?.name ?? 'Invitee'), seatBadge(p), h('span', { class: 'tag err' }, "couldn't respond")),
        h('div', { class: 'text error-text' }, msg.text),
        h('div', { class: 'msg-actions' }, button('Retry', 'refresh', () => post({ type: 'retry', messageId: msg.id }), { small: true })),
      ),
    );
  }
  const human = p?.kind === 'human';
  return h(
    'article',
    { class: `msg ${human ? 'human' : 'ai'} ${msg.kind}`, style: { '--c': color } },
    avatar(p),
    h(
      'div',
      { class: 'body' },
      h(
        'div',
        { class: 'meta' },
        h('span', { class: 'name' }, p?.name ?? 'Unknown'),
        p?.role ? h('span', { class: 'role' }, p.role) : null,
        human ? h('span', { class: 'badge-you' }, 'You') : seatBadge(p, msg.model),
        msg.kind === 'closing' ? h('span', { class: 'tag' }, 'Closing statement') : null,
        msg.interrupted ? h('span', { class: 'tag warn' }, 'cut off') : null,
        h('span', { class: 'time', title: detailsText(msg) }, timeText(msg)),
      ),
      h('div', { class: 'text md', html: md(msg.text) }),
    ),
  );
}

function renderTranscript(forceScroll = false): void {
  if (!room || !meeting) return;
  const stick = forceScroll || isNearBottom();
  const nodes: HTMLElement[] = [agendaCard()];
  for (const msg of meeting.messages) {
    const key = `${msg.kind}|${msg.text.length}|${msg.interrupted ? 1 : 0}|${msg.model ?? ''}`;
    let entry = rendered.get(msg.id);
    if (!entry || entry.key !== key) {
      entry = { key, el: messageEl(msg) };
      rendered.set(msg.id, entry);
    }
    nodes.push(entry.el);
  }
  room.list.replaceChildren(...nodes);
  if (live && meeting.messages.some((x) => x.id === live!.messageId)) {
    live = undefined;
    renderLive();
  }
  if (stick) scrollToBottom();
}

let liveFrame = 0;
function scheduleLive(): void {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    renderLive();
  });
}

function activityText(p: Participant | undefined, kind: TurnKind): string {
  const name = p?.name ?? 'The invitee';
  const activity = session?.speakingId === p?.id ? session?.activity : undefined;
  if (activity && activity !== 'thinking') return `${name} is ${activity}…`;
  if (kind === 'conclusion') return `${name} is writing the conclusion…`;
  return `${name} is thinking…`;
}

function renderLive(): void {
  if (!room) return;
  const stick = isNearBottom();
  if (!live) {
    room.liveSlot.replaceChildren();
    return;
  }
  const p = participantById(live.participantId);
  const tag = live.kind === 'conclusion' ? 'Writing the conclusion' : live.kind === 'closing' ? 'Closing statement' : null;
  const body = live.text
    ? h('div', { class: 'text md streaming', html: md(live.text) })
    : h('div', { class: 'typing' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), h('span', null, activityText(p, live.kind)));
  room.liveSlot.replaceChildren(
    h(
      'article',
      { class: 'msg ai live', style: { '--c': p?.color ?? '#888888' } },
      avatar(p, true),
      h(
        'div',
        { class: 'body' },
        h('div', { class: 'meta' }, h('span', { class: 'name' }, p?.name ?? 'Invitee'), p?.role ? h('span', { class: 'role' }, p.role) : null, seatBadge(p), tag ? h('span', { class: 'tag' }, tag) : null),
        body,
      ),
    ),
  );
  if (stick) scrollToBottom();
}

function statusInfo(): { text: string; cls: string } {
  const m = meeting!;
  const s = session;
  if (m.status === 'concluded' && !s?.running) return { text: 'Concluded', cls: 'done' };
  if (s?.running) {
    if (s.phase === 'closing') return { text: 'Closing statements', cls: 'live' };
    if (s.phase === 'conclusion') return { text: 'Writing the conclusion', cls: 'live' };
    return { text: s.pauseRequested ? 'Pausing after this speaker' : 'In discussion', cls: 'live' };
  }
  if (s?.awaitingUser) return { text: 'Your turn', cls: 'you' };
  return { text: 'Paused', cls: 'idle' };
}

function roundText(): string {
  const m = meeting!;
  if (!m.round) return '';
  return m.round <= m.settings.rounds ? `Round ${m.round} of ${m.settings.rounds}` : `Extra round ${m.round}`;
}

function personChip(p: Participant): HTMLElement {
  const s = session;
  const speaking = s?.speakingId === p.id;
  const next = !!s?.running && !speaking && s.queue[0] === p.id;
  const isAi = p.kind === 'ai';
  const title = isAi
    ? `${p.name}${p.role ? ` — ${p.role}` : ''}\n${seatText(p)}\n\nClick to give ${p.name} the floor next.${p.persona ? `\n\n${p.persona}` : ''}`
    : `${p.name} (you)${p.role ? ` — ${p.role}` : ''}`;
  return h(
    isAi ? 'button' : 'div',
    {
      class: `person ${p.kind}${speaking ? ' speaking' : ''}`,
      style: { '--c': p.color },
      title,
      onclick: isAi ? () => post({ type: 'ask', participantId: p.id }) : undefined,
    },
    avatar(p, speaking),
    h('span', { class: 'person-text' }, h('span', { class: 'person-name' }, p.name), h('span', { class: 'person-sub' }, isAi ? seatText(p) : p.role || 'You')),
    speaking ? h('span', { class: 'person-state' }, 'speaking') : next ? h('span', { class: 'person-state next' }, 'next') : null,
  );
}

function updateRoomChrome(): void {
  if (!room || !meeting) return;
  const m = meeting;
  const s = session;
  room.title.textContent = displayTitle(m);
  const st = statusInfo();
  room.status.className = `status-chip ${st.cls}`;
  room.status.textContent = st.text;
  room.round.textContent = roundText();

  const actions: HTMLElement[] = [];
  if (s?.running) {
    actions.push(
      button(s.pauseRequested ? 'Pausing…' : 'Pause', 'pause', () => post({ type: 'pause' }), {
        disabled: s.pauseRequested,
        title: 'Stop after the current speaker',
        small: true,
      }),
      button('Stop', 'stop', () => post({ type: 'stop' }), { title: 'Cut the current speaker off now', small: true }),
    );
  }
  if (m.status === 'active' && s?.phase === 'discussion') {
    actions.push(
      button('Conclude', 'flag', () => post({ type: 'conclude' }), {
        title: 'Wrap up: closing statements, then the conclusion',
        small: true,
      }),
    );
  }
  actions.push(
    button('', 'download', () => post({ type: 'exportMinutes' }), { kind: 'ghost', title: 'Export the minutes as Markdown' }),
    button('', 'copy', () => post({ type: 'duplicate' }), { kind: 'ghost', title: 'New meeting with the same setup' }),
  );
  room.actions.replaceChildren(...actions);
  room.people.replaceChildren(...m.participants.map(personChip));
  updateComposer();
  updateFloor();
  if (live) renderLive();
  updateViewTabs();
}

// ----------------------------------------------------------------- discussion / alignment

function setRoomView(view: 'discussion' | 'alignment'): void {
  roomView = view;
  updateViewTabs();
  if (view === 'discussion') scrollToBottom();
}

function updateViewTabs(): void {
  if (!room || !meeting) return;
  const mapped = (meeting.alignment ?? []).filter((x) => !x.error).length;
  const busy = (session?.analyzing ?? []).length > 0;
  const tab = (view: 'discussion' | 'alignment', label: string, iconName: keyof typeof ICONS, extra?: Node | null) =>
    h(
      'button',
      {
        class: `view-tab${roomView === view ? ' on' : ''}`,
        role: 'tab',
        'aria-selected': roomView === view ? 'true' : 'false',
        onclick: () => setRoomView(view),
      },
      icon(iconName),
      label,
      extra,
    );
  room.tabs.replaceChildren(
    tab('discussion', 'Discussion', 'chat'),
    tab(
      'alignment',
      'Alignment',
      'overlap',
      busy ? h('span', { class: 'tab-busy', title: 'Mapping…' }) : mapped ? h('span', { class: 'tab-count' }, String(mapped)) : null,
    ),
  );
  room.transcript.classList.toggle('hidden', roomView !== 'discussion');
  room.alignView.classList.toggle('hidden', roomView !== 'alignment');
  if (roomView === 'alignment') {
    renderAlignment(room.alignView, { meeting, session, participantById }, alignDeps);
  }
}

function updateComposer(): void {
  if (!room || !meeting) return;
  const s = session;
  const speaker = s?.speakingId ? participantById(s.speakingId) : undefined;
  room.pending.replaceChildren(
    ...(s?.pendingUser ?? []).map((t) => h('div', { class: 'pending-item' }, icon('clock'), h('span', null, 'Queued: '), h('em', null, truncate(t, 140)))),
  );
  let hint = '';
  if (s?.running && speaker) hint = `${speaker.name} has the floor. Anything you send is heard as soon as they finish.`;
  else if (meeting.status === 'concluded') hint = 'Writing here reopens the meeting.';
  else if (s?.awaitingUser) hint = 'You have the floor.';
  room.hint.textContent = hint;
}

function updateFloor(): void {
  if (!room || !meeting) return;
  const m = meeting;
  const s = session;
  let el: HTMLElement | null = null;
  const text = (strong: string, rest: string) => h('div', { class: 'floor-text' }, h('strong', null, strong), ` ${rest}`);
  if (m.status === 'concluded' && !s?.running) {
    el = h(
      'div',
      { class: 'floor done' },
      text('The meeting has concluded.', 'Write below to reopen the discussion, or export the minutes.'),
      h(
        'div',
        { class: 'floor-actions' },
        button('New meeting', 'plus', () => post({ type: 'newMeeting' }), { kind: 'primary', small: true }),
        button('Export minutes', 'download', () => post({ type: 'exportMinutes' }), { small: true }),
        button('Reopen', 'refresh', () => post({ type: 'reopen' }), { small: true }),
      ),
    );
  } else if (s?.awaitingUser) {
    const last = [...m.messages].reverse().find((x) => x.kind !== 'system');
    const aiSpoke = m.messages.some((x) => x.kind === 'speech' && participantById(x.speakerId)?.kind === 'ai');
    if (last?.kind === 'error') {
      const who = participantById(last.speakerId)?.name ?? 'An invitee';
      el = h(
        'div',
        { class: 'floor warn' },
        text(`${who} couldn't respond.`, aiSpoke ? 'Retry, or carry on without them.' : 'Retry, carry on without them, or go back to the setup to pick another model.'),
        h(
          'div',
          { class: 'floor-actions' },
          button('Retry', 'refresh', () => post({ type: 'retry', messageId: last.id }), { kind: 'primary', small: true }),
          button('Continue without them', 'play', () => post({ type: 'continue' }), { small: true }),
          aiSpoke ? null : button('Back to setup', 'edit', () => post({ type: 'editSetup' }), { small: true }),
        ),
      );
    } else if (s.phase === 'closing' || s.phase === 'conclusion') {
      el = h(
        'div',
        { class: 'floor' },
        text('The wrap-up is paused.', 'Continue to hear the remaining closing statements and the conclusion.'),
        h('div', { class: 'floor-actions' }, button('Continue', 'play', () => post({ type: 'continue' }), { kind: 'primary', small: true })),
      );
    } else if (s.plannedRoundsDone && !s.queue.length) {
      el = h(
        'div',
        { class: 'floor' },
        text(
          'You have the floor.',
          `All ${m.settings.rounds} planned round${m.settings.rounds === 1 ? ' is' : 's are'} done. Add your final thoughts, ask someone with @name, or wrap up.`,
        ),
        h(
          'div',
          { class: 'floor-actions' },
          button('Conclude meeting', 'flag', () => post({ type: 'conclude' }), { kind: 'primary', small: true }),
          button('One more round', 'play', () => post({ type: 'continue' }), { small: true }),
        ),
      );
    } else {
      const paused = s.queue.length > 0;
      el = h(
        'div',
        { class: 'floor' },
        text(
          'You have the floor.',
          `${paused ? 'The round is paused.' : `Round ${m.round} is done.`} Share your view, ask someone directly with @name, or let the discussion continue.`,
        ),
        h(
          'div',
          { class: 'floor-actions' },
          button(paused ? 'Continue' : `Start round ${m.round + 1}`, 'play', () => post({ type: 'continue' }), { kind: 'primary', small: true }),
          button('Conclude now', 'flag', () => post({ type: 'conclude' }), { small: true }),
        ),
      );
    }
  }
  const stick = isNearBottom();
  room.floor.replaceChildren(...(el ? [el] : []));
  if (stick) scrollToBottom();
}

// ----------------------------------------------------------------- composer

const mention = { open: false, items: [] as Participant[], index: 0, start: 0 };

function setupComposer(ta: HTMLTextAreaElement): void {
  ta.addEventListener('input', () => {
    autoGrow(ta);
    updateMention();
  });
  ta.addEventListener('keydown', (e) => {
    if (mention.open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        mention.index = (mention.index + (e.key === 'ArrowDown' ? 1 : -1) + mention.items.length) % mention.items.length;
        renderMention();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        chooseMention();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMention();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendRemark();
    }
  });
  ta.addEventListener('blur', () => setTimeout(closeMention, 150));
}

function autoGrow(ta: HTMLTextAreaElement, max = 220): void {
  ta.style.height = 'auto';
  // Inputs use border-box sizing, so the borders have to be added back.
  const border = ta.offsetHeight - ta.clientHeight;
  ta.style.height = `${Math.min(ta.scrollHeight + border, max)}px`;
}

/**
 * Setup textareas grow with their text, up to a limit. They sit in column
 * flexboxes, where one may also be stretched to fill its card, so the text's
 * own height is measured with flexing switched off.
 */
const GROW_MAX = 340;
function growToText(ta: HTMLTextAreaElement): void {
  ta.style.flex = 'none';
  autoGrow(ta, GROW_MAX);
  ta.style.flex = '';
}
function growAll(): void {
  document.querySelectorAll<HTMLTextAreaElement>('textarea.grow').forEach(growToText);
}
let alignFrame = 0;
window.addEventListener('resize', () => {
  if (mode !== 'room' || roomView !== 'alignment' || alignFrame) return;
  alignFrame = requestAnimationFrame(() => {
    alignFrame = 0;
    updateViewTabs();
  });
});

let growFrame = 0;
window.addEventListener('resize', () => {
  if (mode !== 'setup' || growFrame) return;
  growFrame = requestAnimationFrame(() => {
    growFrame = 0;
    growAll();
  });
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t instanceof HTMLTextAreaElement && t.classList.contains('grow')) growToText(t);
});

function sendRemark(): void {
  if (!room) return;
  const text = room.textarea.value.trim();
  if (!text) return;
  post({ type: 'send', text });
  room.textarea.value = '';
  autoGrow(room.textarea);
  closeMention();
}

function updateMention(): void {
  if (!room) return;
  const ta = room.textarea;
  const pos = ta.selectionStart ?? ta.value.length;
  const m = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(ta.value.slice(0, pos));
  if (!m) return closeMention();
  const q = m[2].toLowerCase();
  const items = aiList()
    .filter((p) => p.name.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)));
  if (!items.length) return closeMention();
  mention.open = true;
  mention.items = items;
  mention.index = Math.min(mention.index, items.length - 1);
  mention.start = pos - m[2].length - 1;
  renderMention();
}

function renderMention(): void {
  if (!room) return;
  room.mention.classList.toggle('hidden', !mention.open);
  room.mention.replaceChildren(
    ...mention.items.map((p, i) =>
      h(
        'div',
        {
          class: `mention-item${i === mention.index ? ' active' : ''}`,
          onmousedown: (e: Event) => {
            e.preventDefault();
            mention.index = i;
            chooseMention();
          },
        },
        avatar(p),
        h('span', { class: 'mention-name' }, p.name),
        h('span', { class: 'muted small' }, p.role),
      ),
    ),
  );
}

function chooseMention(): void {
  if (!room || !mention.open) return;
  const p = mention.items[mention.index];
  const ta = room.textarea;
  const pos = ta.selectionStart ?? ta.value.length;
  ta.value = `${ta.value.slice(0, mention.start)}@${p.name} ${ta.value.slice(pos)}`;
  const caret = mention.start + p.name.length + 2;
  ta.setSelectionRange(caret, caret);
  closeMention();
  ta.focus();
}

function closeMention(): void {
  mention.open = false;
  mention.index = 0;
  room?.mention.classList.add('hidden');
}

// ===================================================================== go

post({ type: 'ready' });
