// The Dilemma view: one chat. A new meeting is an empty chat whose composer
// holds everything: the dilemma is the first thing you send, invitees sit in
// the composer's bottom row, and one icon per section (attachments, invitees,
// how the meeting runs, providers) opens that section's window. Slash commands
// do the same from the keyboard.

import { fitOf, formatBytes, formatCount, memoryNeeded, parsePullName, type Fit } from '../src/shared/models';
import { LENGTH_WORDS, PARTICIPANT_COLORS } from '../src/shared/presets';
import type {
  Attachment,
  CatalogModel,
  CatalogSource,
  CatalogVariant,
  HistoryItem,
  LocalModel,
  ModelsState,
  HostToWebview,
  Meeting,
  MeetingMessage,
  MeetingSettings,
  Participant,
  PersonaPreset,
  ProviderId,
  ProviderInfo,
  SessionState,
  TurnKind,
  WebviewToHost,
} from '../src/shared/types';
import { displayTitle, initials, isAutoName, modelName, relativeTime, seatName, uniqueName, validateMeeting } from '../src/shared/util';
import { stageCard, unmappedStages, type AlignContext, type AlignDeps } from './alignment';
import { argsOf, missingArg, parse, suggestions, usage, type Command, type MenuItem, type Opt } from './commands';
import { avatar, button, h, icon, lineCount, logo, md, truncate, type IconName } from './dom';

interface VsCodeApi {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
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

interface Live {
  messageId: string;
  participantId: string;
  kind: TurnKind;
  text: string;
}
let live: Live | undefined;

/** Output of slash commands and other local notes; shown in the chat, never saved. */
interface Notice {
  id: string;
  ts: number;
  echo?: string;
  text: string;
  level: 'info' | 'error';
  actions?: { label: string; icon?: IconName; run: () => void; primary?: boolean }[];
}
let notices: Notice[] = [];

/** Files to send with your next remark, in a meeting that has started. */
let outgoing: Attachment[] = [];

type PopKind = 'files' | 'invitees' | 'settings' | 'providers' | 'models';
let pop: { kind: PopKind; focus?: string } | undefined;
/** The invitee whose details are open in the Invitees window. */
let expanded: string | undefined;

/** Open models: Ollama's state, the catalogs as last searched, and the variants looked up. */
let models: ModelsState | undefined;
type ModelTab = 'installed' | CatalogSource;
let modelTab: ModelTab = 'installed';
interface CatalogView {
  query: string;
  /** The query whose answer is awaited or shown. */
  sent?: string;
  loading: boolean;
  items?: CatalogModel[];
  error?: string;
}
const catalogs: Record<CatalogSource, CatalogView> = { library: { query: '', loading: false }, hf: { query: '', loading: false }, cloud: { query: '', loading: false } };
const variantsOf = new Map<string, { loading: boolean; items?: CatalogVariant[]; note?: string; error?: string }>();
/** The catalog entry whose downloads are shown ("library:qwen3"). */
let openEntry: string | undefined;
/** Catalog entries showing every precision and format, not only the main sizes. */
const showAllVariants = new Set<string>();
let pullName = '';
const OLLAMA_ID = 'ollama';
/** The meetings for the Meetings window, newest first, and what its search box holds. */
let historyItems: HistoryItem[] | undefined;
let historyQuery = '';
/** The Meetings page fills the view in place of the chat. */
let meetingsPage = false;
/** Meetings ticked in the page's select mode; undefined outside it. */
let selecting: Set<string> | undefined;
/** The meeting last opened from the Meetings page, which gets a way back to it. */
let openedFromPage: string | undefined;
/** Where the Models window was opened from, for its back arrow. */
let modelsFrom: 'addProvider' | 'providers' | undefined;

const sent: string[] = [];
let sentIndex = -1;

const MAX_INVITEES = 8;
const MAX_ATTACHMENT_CHARS = 40_000;

// ===================================================================== helpers

const isDraft = () => meeting?.status === 'draft';
const aiList = (): Participant[] => meeting?.participants.filter((p) => p.kind === 'ai') ?? [];
const human = (): Participant | undefined => meeting?.participants.find((p) => p.kind === 'human');
const participantById = (id: string): Participant | undefined => meeting?.participants.find((p) => p.id === id);
const providerInfo = (id: ProviderId | undefined): ProviderInfo | undefined => providers.find((p) => p.id === id);

function modelLabel(provider: ProviderId | undefined, model: string | undefined): string {
  if (!model) return 'Default';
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
  return h('span', { class: 'seat', title: providerInfo(p.provider)?.label ?? p.provider }, seatText(p, model));
}

function newId(prefix = 'p-'): string {
  try {
    return prefix + crypto.randomUUID().slice(0, 8);
  } catch {
    return prefix + Math.random().toString(36).slice(2, 10);
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function val(e: Event): string {
  return (e.target as HTMLInputElement).value;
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

// ===================================================================== notices

function notice(text: string, level: Notice['level'] = 'info', opts: { echo?: string; actions?: Notice['actions'] } = {}): void {
  notices.push({ id: newId('n-'), ts: Date.now(), text, level, ...opts });
  if (notices.length > 40) notices = notices.slice(-40);
  renderTranscript(true);
}

// ===================================================================== messages from the extension

window.addEventListener('message', (event: MessageEvent<HostToWebview>) => {
  const msg = event.data;
  switch (msg.type) {
    case 'init': {
      const switched = meeting?.id !== msg.meeting.id;
      meeting = msg.meeting;
      providers = msg.providers;
      presets = msg.presets;
      session = msg.state;
      hasWorkspace = msg.hasWorkspace;
      live = msg.live ? { ...msg.live } : undefined;
      if (switched && msg.meeting.id !== openedFromPage) openedFromPage = undefined;
      // Showing a meeting (the + in the title bar, a new or duplicated meeting) leaves the Meetings page.
      if (!msg.keepPage) {
        meetingsPage = false;
        selecting = undefined;
      }
      if (switched || !els) {
        notices = [];
        outgoing = [];
        pop = undefined;
        expanded = undefined;
        alignCache.clear();
      }
      build();
      break;
    }
    case 'meeting': {
      const before = meeting?.status;
      if (msg.meeting.status === 'draft' && before === 'draft' && meeting) {
        // While a meeting is being set up, this view is the source of truth; only pick up a rename.
        meeting.title = msg.meeting.title;
        break;
      }
      meeting = msg.meeting;
      if (before === 'draft' && meeting.status !== 'draft') {
        // The meeting started: the setup notes have done their job.
        notices = [];
        pop = undefined;
      }
      renderAll();
      break;
    }
    case 'state': {
      const was = (session?.analyzing ?? []).join(',');
      session = msg.state;
      renderChrome();
      if ((session.analyzing ?? []).join(',') !== was) renderTranscript();
      if (pop?.kind === 'invitees' && !isDraft()) renderPop();
      break;
    }
    case 'providers':
      providers = msg.providers;
      renderAll();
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
      addAttachments(msg.attachments);
      break;
    case 'folders':
      addFolders(msg.folders);
      break;
    case 'toast':
      toast(msg.text, msg.level);
      break;
    case 'models': {
      const before = models ? modelsShape(models) : '';
      models = msg.state;
      // Progress alone moves the bars; rebuilding the list would swallow clicks.
      if (before === modelsShape(models)) updateProgress();
      else renderModels();
      break;
    }
    case 'catalog': {
      const c = catalogs[msg.source];
      if (c.sent !== msg.query) break;
      c.loading = false;
      c.items = msg.items;
      c.error = msg.error;
      renderModels();
      break;
    }
    case 'variants':
      variantsOf.set(`${msg.source}:${msg.id}`, { loading: false, items: msg.items, note: msg.note, error: msg.error });
      renderModels();
      break;
    case 'openModels':
      modelsFrom = msg.from;
      openPop('models');
      break;
    case 'history':
      historyItems = msg.items;
      if (selecting) for (const id of [...selecting]) if (!msg.items.some((m) => m.id === id)) selecting.delete(id);
      renderMeetings(false);
      break;
    case 'openHistory':
      openMeetingsPage();
      break;
  }
});

// ===================================================================== draft and settings changes

let draftTimer: number | undefined;

function draftChanged(): void {
  if (!meeting || meeting.status !== 'draft') return;
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = window.setTimeout(() => {
    draftTimer = undefined;
    if (meeting) post({ type: 'updateDraft', meeting });
  }, 300);
}

function flushDraft(): void {
  if (draftTimer) {
    clearTimeout(draftTimer);
    draftTimer = undefined;
  }
}

/** Changes how the meeting runs, before or during it. */
function setSettings(patch: Partial<MeetingSettings>): void {
  const m = meeting;
  if (!m) return;
  if (m.status === 'draft') {
    Object.assign(m.settings, patch);
    draftChanged();
  } else {
    Object.assign(m.settings, patch);
    post({ type: 'configure', patch: { settings: patch } });
  }
  renderToolbar();
  if (pop?.kind === 'settings') renderPop();
}

function setTitle(title: string): void {
  const m = meeting;
  if (!m) return;
  m.title = title.trim().slice(0, 200);
  if (m.status === 'draft') draftChanged();
  else post({ type: 'configure', patch: { title: m.title } });
  renderChrome();
}

function addAttachments(list: Attachment[]): void {
  const m = meeting;
  if (!m || !list.length) return;
  if (m.status === 'draft') {
    for (const a of list) {
      const same = a.path ? m.attachments.findIndex((x) => x.path === a.path) : -1;
      if (same >= 0) m.attachments[same] = a;
      else m.attachments.push(a);
    }
    draftChanged();
  } else {
    outgoing.push(...list);
  }
  renderChips();
  renderToolbar();
  if (pop?.kind === 'files') renderPop();
}

function removeAttachment(a: Attachment): void {
  const m = meeting;
  if (!m) return;
  if (outgoing.includes(a)) outgoing = outgoing.filter((x) => x !== a);
  else if (m.status === 'draft') {
    m.attachments = m.attachments.filter((x) => x !== a);
    draftChanged();
  }
  renderChips();
  renderToolbar();
  if (pop?.kind === 'files') renderPop();
}

function setFolders(folders: string[]): void {
  const m = meeting;
  if (!m) return;
  m.folders = [...new Set(folders)];
  if (m.status === 'draft') draftChanged();
  else post({ type: 'configure', patch: { folders: m.folders } });
  renderChips();
  renderToolbar();
  if (pop) renderPop();
}

function addFolders(list: string[]): void {
  if (!meeting || !list.length) return;
  setFolders([...meeting.folders, ...list]);
}

/** Invitees can read something in this meeting: an added folder, or the workspace. */
function readsFiles(): boolean {
  const m = meeting;
  return !!m && (m.folders.length > 0 || (m.settings.workspaceAccess && hasWorkspace));
}

// ---------------------------------------------------------------- invitees

function effortsFor(p: Participant): string[] {
  const prov = providerInfo(p.provider);
  const model = prov?.models.find((m) => m.id === p.model);
  return model?.efforts?.length ? model.efforts : (prov?.efforts ?? []);
}

/** Names an invitee after its seat, "Claude - Opus 5.5", unique in the meeting. */
function renameToSeat(p: Participant): void {
  const others = meeting!.participants.filter((o) => o.id !== p.id).map((o) => o.name);
  p.name = uniqueName(seatName(providerInfo(p.provider), p.provider, p.model), others);
}

function addInvitee(provider: ProviderId, model?: string, presetId?: string): Participant | string {
  const m = meeting!;
  if (aiList().length >= MAX_INVITEES) return `Up to ${MAX_INVITEES} AI invitees can sit at the table.`;
  const prov = providerInfo(provider);
  if (!prov) return `There is no provider called "${provider}".`;
  const mdl = model ?? prov.suggestedModel;
  const used = new Set(m.participants.map((p) => p.persona));
  const preset =
    presets.find((x) => x.id === presetId) ?? presets.find((x) => !used.has(x.persona)) ?? presets[aiList().length % presets.length];
  const color =
    PARTICIPANT_COLORS.find((c) => !m.participants.some((p) => p.color === c)) ??
    PARTICIPANT_COLORS[m.participants.length % PARTICIPANT_COLORS.length];
  const efforts = prov.models.find((x) => x.id === mdl)?.efforts ?? prov.efforts;
  const p: Participant = {
    id: newId(),
    kind: 'ai',
    name: '',
    role: preset?.role ?? '',
    persona: preset?.persona ?? '',
    provider,
    model: mdl,
    effort: prov.suggestedEffort && efforts.includes(prov.suggestedEffort) ? prov.suggestedEffort : '',
    color,
  };
  renameToSeat(p);
  m.participants.push(p);
  if (!m.settings.chairId) m.settings.chairId = p.id;
  draftChanged();
  renderAll();
  return p;
}

function removeInvitee(id: string): void {
  const m = meeting!;
  m.participants = m.participants.filter((p) => p.id !== id);
  if (m.settings.chairId === id) m.settings.chairId = aiList()[0]?.id ?? '';
  if (expanded === id) expanded = undefined;
  draftChanged();
  renderAll();
}

function setProvider(p: Participant, providerId: string): void {
  const np = providerInfo(providerId);
  const auto = isAutoName(p, providerInfo(p.provider));
  p.provider = providerId;
  p.model = np?.suggestedModel ?? '';
  p.effort = np?.suggestedEffort && effortsFor(p).includes(np.suggestedEffort) ? np.suggestedEffort : '';
  if (auto) renameToSeat(p);
  draftChanged();
}

function setModel(p: Participant, model: string): void {
  const auto = isAutoName(p, providerInfo(p.provider));
  p.model = model;
  if (p.effort && !effortsFor(p).includes(p.effort)) p.effort = '';
  if (auto) renameToSeat(p);
  draftChanged();
}

function applyPreset(p: Participant, presetId: string): boolean {
  const pr = presets.find((x) => x.id === presetId);
  if (!pr) return false;
  p.role = pr.role;
  p.persona = pr.persona;
  draftChanged();
  return true;
}

function seatOneOfEach(): void {
  for (const prov of providers.filter((x) => x.available)) {
    if (aiList().length >= MAX_INVITEES) break;
    addInvitee(prov.id);
  }
}

// ---------------------------------------------------------------- finding things by name

function findInvitee(q: string): Participant | string {
  const s = q.trim().replace(/^@/, '').toLowerCase();
  const ais = aiList();
  if (!s) return 'Name an invitee.';
  if (/^\d+$/.test(s)) return ais[Number(s) - 1] ?? `There is no invitee number ${s}.`;
  const exact = ais.find((p) => p.name.toLowerCase() === s);
  if (exact) return exact;
  const hits = ais.filter((p) => p.name.toLowerCase().startsWith(s) || p.name.toLowerCase().includes(s));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return `"${q}" could be ${hits.map((p) => p.name).join(' or ')}.`;
  return `Nobody at the table is called "${q}".`;
}

function findProvider(q: string): ProviderInfo | string {
  const s = q.trim().toLowerCase();
  const hit =
    providers.find((p) => [p.id, p.brand, p.label].some((n) => n.toLowerCase() === s)) ??
    providers.find((p) => [p.id, p.brand, p.label].some((n) => n.toLowerCase().startsWith(s)));
  return hit ?? `There is no provider called "${q}". Providers: ${providers.map((p) => p.brand.toLowerCase()).join(', ')}.`;
}

function findModel(prov: ProviderInfo, q: string): string | { error: string } {
  const s = q.trim().toLowerCase();
  if (s === 'default') return '';
  const hit =
    prov.models.find((m) => m.id.toLowerCase() === s || m.label.toLowerCase() === s || m.name?.toLowerCase() === s) ??
    prov.models.find((m) => m.id.toLowerCase().startsWith(s) || m.label.toLowerCase().startsWith(s));
  if (hit) return hit.id;
  return { error: `${prov.brand} has no model "${q}". Models: ${prov.models.map(modelToken).join(', ')}.` };
}

function findPreset(q: string): PersonaPreset | undefined {
  const s = q.trim().toLowerCase();
  return (
    presets.find((p) => p.id === s || p.role.toLowerCase() === s) ??
    presets.find((p) => p.id.startsWith(s) || p.role.toLowerCase().startsWith(s) || p.role.toLowerCase().includes(s))
  );
}

function onOff(q: string | undefined, current: boolean): boolean | { error: string } {
  const s = (q ?? '').trim().toLowerCase();
  if (!s || s === 'toggle') return !current;
  if (['on', 'yes', 'true', '1'].includes(s)) return true;
  if (['off', 'no', 'false', '0'].includes(s)) return false;
  return { error: `Use on or off.` };
}

const modelToken = (m: { id: string }) => m.id || 'default';

// ===================================================================== slash commands

const inviteeOpts = (): Opt[] => aiList().map((p) => ({ value: p.name, detail: p.role, color: p.color }));
const providerOpts = (): Opt[] =>
  providers.map((p) => ({
    value: p.brand.toLowerCase(),
    label: p.brand.toLowerCase(),
    detail: `${p.label}${p.available ? '' : p.signedIn === false ? ' · signed out' : ' · not found'}`,
    color: p.color,
  }));
const modelOpts = (prov: ProviderInfo | undefined): Opt[] =>
  (prov?.models ?? []).map((m) => ({ value: modelToken(m), label: modelToken(m), detail: m.label }));
const presetOpts = (): Opt[] => presets.map((p) => ({ value: p.id, detail: p.role }));
const onOffOpts = (): Opt[] => [
  { value: 'on', detail: 'Turn on' },
  { value: 'off', detail: 'Turn off' },
];
const providerOf = (q: string | undefined): ProviderInfo | undefined => {
  const r = q ? findProvider(q) : undefined;
  return typeof r === 'object' ? r : undefined;
};
const inviteeOf = (q: string | undefined): Participant | undefined => {
  const r = q ? findInvitee(q) : undefined;
  return typeof r === 'object' ? r : undefined;
};

/** Runs a draft-only change on an invitee, or explains what's wrong. */
function withInvitee(q: string, fn: (p: Participant) => string): string | { error: string } {
  const p = findInvitee(q);
  if (typeof p === 'string') return { error: p };
  const out = fn(p);
  renderAll();
  return out;
}

const started = () => !!meeting && meeting.status !== 'draft';
const draftOnly = () => isDraft();

function toggleSetting(key: 'pauseAfterRound' | 'closingStatements' | 'trackAlignment' | 'workspaceAccess' | 'blindFirstRound', label: string) {
  return (args: string[]) => {
    const v = onOff(args[0], !!meeting!.settings[key]);
    if (typeof v === 'object') return v;
    if (key === 'workspaceAccess' && v && !hasWorkspace) return { error: 'Open a folder in VS Code first, or share one with /folder.' };
    setSettings({ [key]: v });
    return `${label}: ${v ? 'on' : 'off'}.`;
  };
}

const COMMANDS: Command[] = [
  // ---- the table
  {
    name: 'invite',
    group: 'Invitees',
    desc: 'Seat an invitee: provider, model and character',
    available: draftOnly,
    args: [
      { name: 'provider', kind: 'word', optional: true, options: providerOpts },
      { name: 'model', kind: 'word', optional: true, options: (prev) => modelOpts(providerOf(prev[0])) },
      { name: 'character', kind: 'word', optional: true, options: presetOpts },
    ],
    run: ([prov, model, character]) => {
      const pi = prov ? findProvider(prov) : (providers.find((p) => p.available) ?? providers[0]);
      if (!pi || typeof pi === 'string') return { error: pi ?? 'No provider is set up. Use /providers.' };
      let mdl: string | undefined;
      if (model) {
        const r = findModel(pi, model);
        if (typeof r === 'object') return r;
        mdl = r;
      }
      const preset = character ? findPreset(character) : undefined;
      if (character && !preset) return { error: `No character called "${character}". Try: ${presets.map((p) => p.id).join(', ')}.` };
      const p = addInvitee(pi.id, mdl, preset?.id);
      if (typeof p === 'string') return { error: p };
      return `Seated **${p.name}** as ${p.role || 'an invitee'}.${pi.available ? '' : ` ${pi.label} isn't available yet.`}`;
    },
  },
  {
    name: 'remove',
    group: 'Invitees',
    desc: 'Take an invitee off the table',
    available: draftOnly,
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) =>
      withInvitee(q, (p) => {
        removeInvitee(p.id);
        return `Removed ${p.name}.`;
      }),
  },
  {
    name: 'model',
    group: 'Invitees',
    desc: "Change an invitee's model",
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      { name: 'model', kind: 'word', options: (prev) => modelOpts(providerInfo(inviteeOf(prev[0])?.provider)) },
    ],
    run: ([q, model]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      const prov = providerInfo(p.provider);
      if (!prov) return { error: `${p.name}'s provider is no longer set up.` };
      const r = findModel(prov, model);
      if (typeof r === 'object') return r;
      const before = p.name;
      setModel(p, r);
      renderAll();
      return `${before} now runs on ${modelLabel(p.provider, r)}${p.name !== before ? ` and is called **${p.name}**` : ''}.`;
    },
  },
  {
    name: 'provider',
    group: 'Invitees',
    desc: "Move an invitee to another provider",
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      { name: 'provider', kind: 'word', options: providerOpts },
    ],
    run: ([q, prov]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      const pi = findProvider(prov);
      if (typeof pi === 'string') return { error: pi };
      setProvider(p, pi.id);
      renderAll();
      return `${p.name} now runs on ${pi.label}.`;
    },
  },
  {
    name: 'effort',
    group: 'Invitees',
    desc: "Set an invitee's reasoning effort",
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      {
        name: 'level',
        kind: 'word',
        options: (prev) => {
          const p = inviteeOf(prev[0]);
          return [{ value: 'default', detail: "The model's own" }, ...(p ? effortsFor(p) : []).map((e) => ({ value: e }))];
        },
      },
    ],
    run: ([q, level]) =>
      withInvitee(q, (p) => {
        const l = level.toLowerCase();
        if (l === 'default') p.effort = '';
        else if (effortsFor(p).includes(l)) p.effort = l;
        else return `${p.name}'s model takes these levels: ${effortsFor(p).join(', ') || 'none'}.`;
        draftChanged();
        return `${p.name}: effort ${p.effort || 'default'}.`;
      }),
  },
  {
    name: 'character',
    aliases: ['persona'],
    group: 'Invitees',
    desc: "Give an invitee a preset character, or describe one",
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      { name: 'preset or description', kind: 'text', options: presetOpts },
    ],
    run: ([q, text]) =>
      withInvitee(q, (p) => {
        const t = text.trim();
        const preset = /\s/.test(t) ? undefined : findPreset(t);
        if (preset) applyPreset(p, preset.id);
        else {
          p.persona = t.slice(0, 4000);
          draftChanged();
        }
        return preset ? `${p.name} is now ${preset.role}.` : `${p.name}'s character is updated.`;
      }),
  },
  {
    name: 'role',
    group: 'Invitees',
    desc: "Change an invitee's role, e.g. CTO",
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      { name: 'role', kind: 'text' },
    ],
    run: ([q, role]) =>
      withInvitee(q, (p) => {
        p.role = role.trim().slice(0, 80);
        draftChanged();
        return `${p.name}: ${p.role}.`;
      }),
  },
  {
    name: 'rename',
    group: 'Invitees',
    desc: 'Rename an invitee',
    available: draftOnly,
    args: [
      { name: 'invitee', kind: 'invitee', options: inviteeOpts },
      { name: 'new name', kind: 'text' },
    ],
    run: ([q, name]) =>
      withInvitee(q, (p) => {
        const n = name.trim().slice(0, 60);
        if (meeting!.participants.some((o) => o.id !== p.id && o.name.toLowerCase() === n.toLowerCase())) return `Someone is already called ${n}.`;
        const before = p.name;
        p.name = n;
        draftChanged();
        return `${before} is now **${n}**.`;
      }),
  },
  {
    name: 'test',
    group: 'Invitees',
    desc: 'Ask an invitee to introduce themselves, to check its model works',
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      post({ type: 'testParticipant', participant: p });
      return `Asking ${p.name} to introduce themselves…`;
    },
  },
  {
    name: 'me',
    group: 'Invitees',
    desc: 'Your stake or perspective; the invitees will know it',
    available: draftOnly,
    args: [{ name: 'stake', kind: 'text' }],
    run: ([text]) => {
      const me = human();
      if (!me) return { error: 'There is no host seat.' };
      me.persona = text.trim().slice(0, 4000);
      draftChanged();
      return 'The invitees will know your stake.';
    },
  },
  {
    name: 'name',
    group: 'Invitees',
    desc: 'Your name in this meeting',
    available: draftOnly,
    args: [{ name: 'your name', kind: 'text' }],
    run: ([text]) => {
      const me = human();
      if (!me) return { error: 'There is no host seat.' };
      me.name = text.trim().slice(0, 60);
      draftChanged();
      return `You are **${me.name}** in this meeting.`;
    },
  },
  {
    name: 'invitees',
    aliases: ['table'],
    group: 'Invitees',
    desc: 'Open the Invitees window',
    run: () => openPop('invitees'),
  },
  // ---- the dilemma
  {
    name: 'title',
    group: 'Dilemma',
    desc: 'Name the meeting',
    args: [{ name: 'title', kind: 'text' }],
    run: ([t]) => {
      setTitle(t);
      return `Title: ${meeting!.title}`;
    },
  },
  {
    name: 'background',
    aliases: ['context'],
    group: 'Dilemma',
    desc: 'Facts, numbers or earlier decisions everyone should know',
    available: draftOnly,
    args: [{ name: 'text', kind: 'text' }],
    run: ([t]) => {
      meeting!.context = t.trim();
      draftChanged();
      renderTranscript();
      return meeting!.context ? 'Background noted.' : 'Background cleared.';
    },
  },
  {
    name: 'start',
    group: 'Dilemma',
    desc: 'Start the meeting on the dilemma you wrote',
    available: draftOnly,
    run: () => startMeeting(''),
  },
  // ---- how the meeting runs
  {
    name: 'rounds',
    group: 'Meeting',
    desc: 'How many times everyone speaks',
    args: [{ name: '1-12', kind: 'word', options: () => Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1) })) }],
    run: ([n]) => {
      const v = Math.round(Number(n));
      if (!(v >= 1 && v <= 12)) return { error: 'Rounds go from 1 to 12.' };
      setSettings({ rounds: v });
      return `${v} discussion round${v === 1 ? '' : 's'}.`;
    },
  },
  {
    name: 'length',
    group: 'Meeting',
    desc: 'Answer length: brief, standard or detailed',
    args: [
      {
        name: 'brief|standard|detailed',
        kind: 'word',
        options: () => (['brief', 'standard', 'detailed'] as const).map((v) => ({ value: v, detail: `~${LENGTH_WORDS[v]} words` })),
      },
    ],
    run: ([v]) => {
      const l = (['brief', 'standard', 'detailed'] as const).find((x) => x.startsWith(v.toLowerCase()));
      if (!l) return { error: 'Use brief, standard or detailed.' };
      setSettings({ responseLength: l });
      return `${cap(l)} answers (~${LENGTH_WORDS[l]} words).`;
    },
  },
  {
    name: 'order',
    group: 'Meeting',
    desc: 'Speaking order: fixed or shuffle',
    args: [
      {
        name: 'fixed|shuffle',
        kind: 'word',
        options: () => [
          { value: 'fixed', detail: 'Same order every round' },
          { value: 'shuffle', detail: 'Shuffle every round' },
        ],
      },
    ],
    run: ([v]) => {
      const o = v.toLowerCase().startsWith('s') ? 'shuffle' : v.toLowerCase().startsWith('f') ? 'fixed' : undefined;
      if (!o) return { error: 'Use fixed or shuffle.' };
      setSettings({ turnOrder: o });
      return o === 'fixed' ? 'Same order every round.' : 'Shuffled every round.';
    },
  },
  {
    name: 'chair',
    group: 'Meeting',
    desc: 'Who writes the conclusion',
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      setSettings({ chairId: p.id });
      return `${p.name} will write the conclusion.`;
    },
  },
  {
    name: 'floor',
    group: 'Meeting',
    desc: 'Give me the floor after each round (off: run on its own)',
    args: [{ name: 'on|off', kind: 'word', optional: true, options: onOffOpts }],
    run: toggleSetting('pauseAfterRound', 'The floor after each round'),
  },
  {
    name: 'blind',
    group: 'Meeting',
    desc: 'Blind first round: everyone answers without seeing the others',
    available: draftOnly,
    args: [{ name: 'on|off', kind: 'word', optional: true, options: onOffOpts }],
    run: toggleSetting('blindFirstRound', 'Blind first round'),
  },
  {
    name: 'closing',
    group: 'Meeting',
    desc: 'Closing statements before the conclusion',
    args: [{ name: 'on|off', kind: 'word', optional: true, options: onOffOpts }],
    run: toggleSetting('closingStatements', 'Closing statements'),
  },
  {
    name: 'automap',
    group: 'Meeting',
    desc: 'Map the alignment after each round',
    args: [{ name: 'on|off', kind: 'word', optional: true, options: onOffOpts }],
    run: toggleSetting('trackAlignment', 'Alignment maps after each round'),
  },
  {
    name: 'workspace',
    group: 'Meeting',
    desc: 'Let invitees read this workspace (read-only)',
    args: [{ name: 'on|off', kind: 'word', optional: true, options: onOffOpts }],
    run: toggleSetting('workspaceAccess', 'Reading this workspace'),
  },
  {
    name: 'settings',
    group: 'Meeting',
    desc: 'Open the meeting settings window',
    run: () => openPop('settings'),
  },
  // ---- files
  {
    name: 'attach',
    group: 'Files',
    desc: 'Attach files (you can also drop or paste them)',
    run: () => {
      post({ type: 'attachFiles' });
    },
  },
  {
    name: 'folder',
    group: 'Files',
    desc: 'Let every invitee open and search a folder (read-only)',
    run: () => {
      post({ type: 'addFolders' });
    },
  },
  {
    name: 'selection',
    group: 'Files',
    desc: 'Attach the text selected in the editor',
    run: () => {
      post({ type: 'attachSelection' });
    },
  },
  {
    name: 'files',
    group: 'Files',
    desc: 'Open the attachments window',
    run: () => openPop('files'),
  },
  // ---- in the meeting
  {
    name: 'ask',
    group: 'In the meeting',
    desc: 'Give an invitee the floor next',
    available: started,
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      post({ type: 'ask', participantId: p.id });
      return `${p.name} speaks next.`;
    },
  },
  {
    name: 'mute',
    group: 'In the meeting',
    desc: 'An invitee sits out the rounds until unmuted',
    available: started,
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      if (p.muted) return `${p.name} is already muted.`;
      setMuted(p, true);
      return `${p.name} is muted. @mentions still reach them.`;
    },
  },
  {
    name: 'unmute',
    group: 'In the meeting',
    desc: 'A muted invitee speaks again from the next round',
    available: started,
    args: [{ name: 'invitee', kind: 'invitee', options: inviteeOpts }],
    run: ([q]) => {
      const p = findInvitee(q);
      if (typeof p === 'string') return { error: p };
      if (!p.muted) return `${p.name} isn't muted.`;
      setMuted(p, false);
      return `${p.name} speaks again from the next round.`;
    },
  },
  { name: 'continue', group: 'In the meeting', desc: 'Resume, or start the next round', available: started, run: () => void post({ type: 'continue' }) },
  { name: 'pause', group: 'In the meeting', desc: 'Stop after the current speaker', available: started, run: () => void post({ type: 'pause' }) },
  { name: 'stop', group: 'In the meeting', desc: 'Cut the current speaker off now (Esc)', available: started, run: () => void post({ type: 'stop' }) },
  {
    name: 'skip',
    group: 'In the meeting',
    desc: 'Everyone answered the blind round alike: skip the discussion, go to the conclusion',
    available: () => !!session?.skipOffer,
    run: () => void post({ type: 'skipToConclusion' }),
  },
  { name: 'conclude', group: 'In the meeting', desc: 'Closing statements, then the conclusion', available: started, run: () => void post({ type: 'conclude' }) },
  {
    name: 'retry',
    group: 'In the meeting',
    desc: 'Run the failed turn again',
    available: started,
    run: () => {
      const err = [...meeting!.messages].reverse().find((x) => x.kind === 'error' && x.retry);
      if (!err) return { error: 'Nothing failed.' };
      post({ type: 'retry', messageId: err.id });
      return undefined;
    },
  },
  {
    name: 'reopen',
    group: 'In the meeting',
    desc: 'Reopen a concluded meeting',
    available: () => meeting?.status === 'concluded',
    run: () => void post({ type: 'reopen' }),
  },
  {
    name: 'align',
    aliases: ['alignment'],
    group: 'In the meeting',
    desc: 'Jump to the latest alignment map',
    available: started,
    run: () => {
      const cards = els?.list.querySelectorAll('.align-card');
      const last = cards?.[cards.length - 1];
      if (!last) return { error: 'Nothing is mapped yet. Maps appear in the chat after each round; /map makes the missing ones.' };
      last.scrollIntoView({ block: 'start', behavior: 'smooth' });
      return undefined;
    },
  },
  {
    name: 'map',
    group: 'In the meeting',
    desc: 'Map the alignment for stages that have no map',
    available: started,
    run: () => {
      post({ type: 'analyze' });
      return 'Mapping the alignment…';
    },
  },
  {
    name: 'setup',
    group: 'In the meeting',
    desc: 'Back to the setup (before anyone has spoken)',
    available: started,
    run: () => void post({ type: 'editSetup' }),
  },
  // ---- session
  { name: 'new', group: 'Session', desc: 'Start a new meeting', run: () => void post({ type: 'newMeeting' }) },
  { name: 'history', group: 'Session', desc: 'All meetings, to open a past one', run: () => openMeetingsPage() },
  { name: 'export', aliases: ['minutes'], group: 'Session', desc: 'Save the minutes as Markdown', available: started, run: () => void post({ type: 'exportMinutes' }) },
  { name: 'duplicate', group: 'Session', desc: 'New meeting with the same setup', run: () => void post({ type: 'duplicate' }) },
  {
    name: 'copy',
    group: 'Session',
    desc: 'Copy the conclusion',
    available: () => !!meeting?.conclusion,
    run: () => void post({ type: 'copyText', text: meeting!.conclusion ?? '' }),
  },
  { name: 'providers', group: 'Session', desc: 'Sign in or out, add or remove providers', run: () => openPop('providers') },
  {
    name: 'models',
    group: 'Session',
    desc: 'Download open models and run them on this computer',
    run: () => {
      modelsFrom = undefined;
      openPop('models');
    },
  },
  { name: 'help', group: 'Session', desc: 'List the commands', run: () => helpText() },
];

function helpText(): string {
  const groups = new Map<string, Command[]>();
  for (const c of COMMANDS) {
    if (c.available?.() === false) continue;
    groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  }
  const out: string[] = [];
  for (const [g, list] of groups) {
    out.push(`**${g}**`, '', ...list.map((c) => `- \`${usage(c)}\` ${c.desc}`), '');
  }
  out.push('Invitees can be named in part or by number: `/model 2 sonnet`. Write `@name` in a remark to ask one invitee.');
  return out.join('\n');
}

function runCommand(text: string): void {
  const parsed = parse(COMMANDS, text);
  const echo = text.trim();
  const cmd = parsed.cmd;
  if (!cmd) {
    notice(`Unknown command \`/${parsed.name}\`. Type \`/help\` for the list.`, 'error', { echo });
    return;
  }
  if (cmd.available?.() === false) {
    notice(isDraft() ? `\`/${cmd.name}\` works once the meeting has started.` : `\`/${cmd.name}\` only works before the meeting starts.`, 'error', { echo });
    return;
  }
  const args = argsOf(parsed);
  // The last argument may be free text: take everything typed for it.
  const specs = cmd.args ?? [];
  if (specs.length && specs[specs.length - 1].kind === 'text' && parsed.index === specs.length - 1) {
    args[specs.length - 1] = parsed.partial.trim();
  }
  const missing = missingArg(cmd, args);
  if (missing) {
    notice(missing, 'error', { echo });
    return;
  }
  const res = cmd.run(args);
  if (res && typeof res === 'object') notice(res.error, 'error', { echo });
  else if (typeof res === 'string') notice(res, 'info', { echo });
}

// ===================================================================== the shell

interface Els {
  head: HTMLElement;
  title: HTMLElement;
  status: HTMLElement;
  round: HTMLElement;
  headActions: HTMLElement;
  transcript: HTMLElement;
  list: HTMLElement;
  liveSlot: HTMLElement;
  queued: HTMLElement;
  activity: HTMLElement;
  pop: HTMLElement;
  menu: HTMLElement;
  box: HTMLElement;
  chips: HTMLElement;
  ta: HTMLTextAreaElement;
  left: HTMLElement;
  right: HTMLElement;
  root: HTMLElement;
  page: HTMLElement;
  backbar: HTMLElement;
}
let els: Els | undefined;

const alignDeps: AlignDeps = {
  h,
  avatar: (p) => avatar(p),
  button: (label, iconName, onclick, opts) => button(label, iconName as IconName | null, onclick, opts),
  post,
  jump: (messageId) => {
    const el = els?.list.querySelector<HTMLElement>(`[data-msg="${CSS.escape(messageId)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash');
    void el.offsetWidth;
    el.classList.add('flash');
  },
};

function build(): void {
  const title = h('h1', { class: 'chat-title' });
  const status = h('span', { class: 'status-chip' });
  const round = h('span', { class: 'round-label' });
  const headActions = h('div', { class: 'head-actions' });
  const head = h(
    'header',
    { class: 'chat-head' },
    logo(true),
    h('div', { class: 'title-block' }, title, h('div', { class: 'subline' }, status, round)),
    headActions,
  );
  const list = h('div', { class: 'messages' });
  const liveSlot = h('div', { class: 'live-slot' });
  const transcript = h('main', { class: 'transcript' }, h('div', { class: 'transcript-inner' }, list, liveSlot));

  const ta = h('textarea', { class: 'composer-input', rows: 1, 'aria-label': 'Message' });
  const chips = h('div', { class: 'chips' });
  const left = h('div', { class: 'tb-left' });
  const right = h('div', { class: 'tb-right' });
  const box = h('div', { class: 'box' }, chips, ta, h('div', { class: 'toolbar' }, left, right));
  const queued = h('div', { class: 'queued' });
  const activity = h('div', { class: 'activity' });
  const popEl = h('div', { class: 'pop hidden', role: 'dialog' });
  const menu = h('div', { class: 'menu hidden', role: 'listbox' });
  const composer = h('footer', { class: 'composer' }, h('div', { class: 'composer-inner' }, popEl, menu, queued, activity, box));

  const backbar = h('div', { class: 'backbar hidden' });
  const page = h('section', { class: 'meetings-page', 'aria-label': 'Meetings' });
  const root = h('div', { class: 'chat' }, backbar, head, transcript, composer, page);
  app.replaceChildren(root);
  els = { head, title, status, round, headActions, transcript, list, liveSlot, queued, activity, pop: popEl, menu, box, chips, ta, left, right, root, page, backbar };
  rendered.clear();
  setupComposer(ta, box, root);
  const saved = savedText();
  ta.value = saved;
  autoGrow(ta);
  renderAll(true);
  scrollToBottom();
  renderMeetings(true);
}

function renderAll(forceScroll = false): void {
  if (!els || !meeting) return;
  document.body.classList.toggle('drafting', isDraft());
  renderChrome();
  renderTranscript(forceScroll);
  renderLive();
  renderChips();
  if (pop) renderPop();
}

// ---------------------------------------------------------------- header, toolbar, activity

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

function renderChrome(): void {
  if (!els || !meeting) return;
  const m = meeting;
  if (!isDraft()) {
    els.title.textContent = displayTitle(m);
    els.title.title = displayTitle(m);
    const st = statusInfo();
    els.status.className = `status-chip ${st.cls}`;
    els.status.textContent = st.text;
    els.round.textContent = roundText();
    els.headActions.replaceChildren(
      button('', 'download', () => post({ type: 'exportMinutes' }), { kind: 'ghost', title: 'Export the minutes as Markdown' }),
      button('', 'copy', () => post({ type: 'duplicate' }), { kind: 'ghost', title: 'New meeting with the same setup' }),
    );
  }
  renderToolbar();
  renderActivity();
  renderQueued();
  updatePlaceholder();
}

function toolIcon(kind: PopKind, iconName: IconName, title: string, badge?: string | number, warn = false): HTMLElement {
  return h(
    'button',
    {
      class: `tool${pop?.kind === kind ? ' on' : ''}${warn ? ' warn' : ''}`,
      title,
      'aria-label': title,
      'aria-expanded': pop?.kind === kind ? 'true' : 'false',
      'data-pop-opener': '',
      onclick: () => togglePop(kind),
    },
    icon(iconName),
    badge ? h('span', { class: 'badge' }, String(badge)) : null,
  );
}

/** One chip per invitee in the bottom row: model and effort, like a model picker. */
function seatChip(p: Participant): HTMLElement {
  const s = session;
  const speaking = s?.speakingId === p.id;
  const next = !!s?.running && !speaking && s.queue[0] === p.id;
  const prov = providerInfo(p.provider);
  const broken = isDraft() && (!prov || !prov.available);
  const tip = [
    `${p.name}${p.role ? ` — ${p.role}` : ''}`,
    seatText(p),
    broken ? (prov ? `${prov.label} isn't available: ${prov.error ?? 'not found'}` : 'Its provider is no longer set up') : '',
    p.muted && !isDraft() ? 'Muted: sits out the rounds until you unmute them' : '',
    isDraft() ? 'Click to change the model or character' : speaking ? 'Speaking' : 'Click to mute them or give them the floor',
  ]
    .filter(Boolean)
    .join('\n');
  const chipEl = h(
    'button',
    {
      class: `seat-chip${speaking ? ' speaking' : ''}${next ? ' next' : ''}${broken ? ' broken' : ''}${p.muted && !isDraft() ? ' muted' : ''}${pop?.kind === 'invitees' && pop.focus === p.id ? ' on' : ''}`,
      style: { '--c': p.color },
      title: tip,
      'data-pop-opener': '',
      onclick: () => openPop('invitees', p.id),
    },
    p.muted && !isDraft() ? h('span', { class: 'seat-muted' }, icon('muted')) : h('span', { class: 'dot' }),
    h('span', { class: 'seat-model' }, modelName(prov, p.model)),
    p.effort ? h('span', { class: 'seat-effort' }, cap(p.effort)) : null,
  );
  // On hover, a corner button: remove the invitee before the meeting, mute or unmute them once it runs.
  // It shows the action: the muted icon to mute, the sound icon to unmute.
  const corner = isDraft()
    ? h(
        'button',
        {
          class: 'seat-x',
          title: `Remove ${p.name}`,
          'aria-label': `Remove ${p.name}`,
          onclick: (e: Event) => {
            e.stopPropagation();
            removeInvitee(p.id);
          },
        },
        icon('x'),
      )
    : h(
        'button',
        {
          class: 'seat-x',
          title: p.muted ? `Unmute ${p.name}: they speak again from the next round` : `Mute ${p.name}: they sit out the rounds until you unmute them`,
          'aria-label': p.muted ? `Unmute ${p.name}` : `Mute ${p.name}`,
          // Keeps an open Invitees window open, so it shows the change.
          'data-pop-opener': '',
          onclick: (e: Event) => {
            e.stopPropagation();
            setMuted(p, !p.muted);
          },
        },
        icon(p.muted ? 'sound' : 'muted'),
      );
  return h('span', { class: 'seat-wrap' }, chipEl, corner);
}

function renderToolbar(): void {
  if (!els || !meeting) return;
  const m = meeting;
  const s = session;
  const files = (isDraft() ? m.attachments.length : outgoing.length) + m.folders.length;
  const missing = providers.filter((p) => !p.available).length;
  const ais = aiList();
  els.left.replaceChildren(
    toolIcon('files', 'clip', 'Attachments and folders', files || undefined),
    h(
      'button',
      {
        class: 'tool',
        title: 'Commands (/)',
        'aria-label': 'Commands',
        onclick: () => {
          const ta = els!.ta;
          if (!ta.value.startsWith('/')) ta.value = '/' + ta.value;
          ta.focus();
          ta.setSelectionRange(1, 1);
          updateMenu();
        },
      },
      icon('slash'),
    ),
    toolIcon('invitees', 'users', ais.length < MAX_INVITEES && isDraft() ? 'Invitees: see, change or invite' : 'Invitees', undefined),
    ...(ais.length ? [h('div', { class: 'seats' }, ...ais.map(seatChip))] : []),
  );
  const auto = !m.settings.pauseAfterRound;
  const text = els.ta.value.trim();
  const running = !!s?.running;
  const stopMode = running && !text && !outgoing.length;
  const canSend = isDraft() ? !!text || !!m.agenda.trim() : !!text || outgoing.length > 0;
  els.right.replaceChildren(
    h(
      'button',
      {
        class: `tool text${auto ? ' accent' : ''}`,
        title: auto
          ? 'Auto: the invitees run every round and the conclusion on their own. Click to take the floor after each round.'
          : 'Floor: the meeting waits for you after each round. Click to let it run on its own.',
        onclick: () => setSettings({ pauseAfterRound: auto }),
      },
      icon(auto ? 'play' : 'hand'),
      h('span', null, auto ? 'Auto' : 'Floor'),
    ),
    toolIcon('settings', 'sliders', 'How the meeting runs'),
    toolIcon('providers', 'plug', missing ? `Providers: ${missing} not available` : 'Providers', undefined, missing > 0),
    h(
      'button',
      {
        class: `send${stopMode ? ' stop' : ''}`,
        title: stopMode ? 'Stop the speaker (Esc)' : isDraft() ? 'Start the meeting (Enter)' : 'Send (Enter)',
        'aria-label': stopMode ? 'Stop' : 'Send',
        disabled: !stopMode && !canSend,
        onclick: () => (stopMode ? post({ type: 'stop' }) : submit()),
      },
      icon(stopMode ? 'stop' : 'up'),
    ),
  );
}

const SPIN = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
let spinTimer = 0;

/**
 * The meeting stopped mid-round or mid-wrap-up (Pause or Stop) and waits to carry on.
 * The bar above the box then shows Continue where Pause was, instead of a card in the chat.
 */
function pausedInBar(): boolean {
  const s = session;
  const m = meeting;
  if (!s || !m || s.running || !s.awaitingUser || m.status !== 'active' || s.blindAnswerDue) return false;
  const last = [...m.messages].reverse().find((x) => x.kind !== 'system');
  if (last?.kind === 'error') return false;
  if (s.phase === 'closing' || s.phase === 'conclusion') return true;
  return s.queue.length > 0;
}

function renderActivity(): void {
  if (!els || !meeting) return;
  const s = session;
  const paused = pausedInBar();
  if (s && (s.running || paused)) {
    // Who is speaking shows in the chat; this line holds the controls, in the same places running or paused:
    // Pause (Continue once paused), Stop, Conclude.
    els.activity.classList.remove('hidden');
    if (spinTimer) clearInterval(spinTimer);
    spinTimer = 0;
    els.activity.replaceChildren(
      h(
        'span',
        { class: 'act-hint' },
        paused
          ? 'paused'
          : s.pauseRequested
            ? 'pausing after this speaker'
            : !s.speakingId && (s.analyzing ?? []).includes('r1') && meeting.settings.skipWhenAgreed && meeting.round === 1
              ? 'mapping the blind answers'
              : '',
      ),
      h(
        'span',
        { class: 'act-actions' },
        paused
          ? link('Continue', 'Carry on where the meeting stopped', () => post({ type: 'continue' }))
          : link('Pause', 'Stop after the current speaker', () => post({ type: 'pause' }), s.pauseRequested),
        link('Stop', 'Stop the speaker now (Esc)', () => post({ type: 'stop' }), paused),
        meeting.status === 'active' && s.phase === 'discussion'
          ? link('Conclude', 'Wrap up: closing statements, then the conclusion', () => post({ type: 'conclude' }))
          : null,
      ),
    );
    return;
  }
  // When the meeting waits for the user (a round is done, a turn failed, it concluded), its choices
  // sit on the left of this bar, never as a card in the chat, with a short note on the right.
  const bar = floorBar();
  const concluded = bar ? h('span', { class: 'act-actions start' }, ...bar.actions) : null;
  const analyzing = !!s && !!(s.analyzing ?? []).length;
  if (spinTimer && !analyzing) {
    clearInterval(spinTimer);
    spinTimer = 0;
  }
  if (!concluded && !analyzing) {
    els.activity.replaceChildren();
    els.activity.classList.add('hidden');
    return;
  }
  els.activity.classList.remove('hidden');
  if (analyzing && !spinTimer) {
    let i = 0;
    spinTimer = window.setInterval(() => {
      i = (i + 1) % SPIN.length;
      const el = els?.activity.querySelector('.spin');
      if (el) el.textContent = SPIN[i];
    }, 120);
  }
  els.activity.replaceChildren(
    ...(concluded ? [concluded] : []),
    ...(analyzing
      ? [
          h(
            'span',
            { class: `act-status${concluded ? ' end' : ''}` },
            h('span', { class: 'spin', style: { '--c': 'var(--fg)' } }, SPIN[0]),
            h('span', { class: 'act-text muted' }, 'Mapping the alignment…'),
          ),
        ]
      : bar?.hint
        ? [h('span', { class: 'act-hint end', title: bar.hint }, bar.hint)]
        : []),
  );
}

/**
 * What the user can do while the meeting waits for them: links for the bar above the box, and a short note.
 * A pause mid-round or mid-wrap-up is not here: the running controls show Continue in Pause's place.
 */
function floorBar(): { actions: HTMLElement[]; hint?: string } | undefined {
  const m = meeting;
  const s = session;
  if (!m || m.status === 'draft' || s?.running) return undefined;
  if (m.status === 'concluded') {
    // Stages without a map (mapping is off, or it failed) can be mapped from here; cut-off maps resume on their own.
    const missing = unmappedStages(m, s);
    return {
      actions: [
        link('Export minutes', 'Save the minutes as Markdown', () => post({ type: 'exportMinutes' })),
        link('Reopen', 'Reopen the meeting for more discussion (or just write below)', () => post({ type: 'reopen' })),
        ...(missing.length
          ? [link('Map the alignment', `${missing.length === 1 ? 'One stage has' : `${missing.length} stages have`} no map yet: see who agrees with whom and how positions moved`, () => post({ type: 'analyze' }))]
          : []),
      ],
    };
  }
  if (!s?.awaitingUser || pausedInBar()) return undefined;
  const conclude = (label: string) => link(label, 'Wrap up: closing statements, then the conclusion', () => post({ type: 'conclude' }));
  if (s.blindAnswerDue) {
    return {
      hint: 'blind round: your answer first',
      actions: [
        link('Skip my answer', "Let the invitees answer without yours; they still don't see each other's answers in round 1", () => post({ type: 'continue' })),
      ],
    };
  }
  if (s.skipOffer) {
    const { position, count } = s.skipOffer;
    return {
      hint: `${count === 2 ? 'both' : `all ${count}`} answered alike: ${truncate(position, 48)}`,
      actions: [
        link(
          'Skip to the conclusion',
          `By the chair's map, ${count === 2 ? 'both' : `all ${count}`} gave the same answer in the blind round ("${position}"). The chair writes the conclusion now, without discussion or closing statements. Agreement is not proof: members can share a mistake.`,
          () => post({ type: 'skipToConclusion' }),
        ),
        link('Discuss anyway', `Start round ${m.round + 1}: everyone sees the blind answers and discusses them`, () => post({ type: 'continue' })),
      ],
    };
  }
  const last = [...m.messages].reverse().find((x) => x.kind !== 'system');
  if (last?.kind === 'error') {
    const who = participantById(last.speakerId)?.name ?? 'An invitee';
    const aiSpoke = m.messages.some((x) => x.kind === 'speech' && participantById(x.speakerId)?.kind === 'ai');
    return {
      hint: `${who} couldn't respond`,
      actions: [
        link('Retry', `Ask ${who} again`, () => post({ type: 'retry', messageId: last.id })),
        link('Continue without them', 'Carry on with the next speaker', () => post({ type: 'continue' })),
        ...(aiSpoke ? [] : [link('Back to setup', 'Go back to the setup to pick another model', () => post({ type: 'editSetup' }))]),
      ],
    };
  }
  if (s.plannedRoundsDone && !s.queue.length) {
    return {
      hint: `all ${m.settings.rounds} planned round${m.settings.rounds === 1 ? '' : 's'} done`,
      actions: [conclude('Conclude meeting'), link('One more round', 'Hold an extra round', () => post({ type: 'continue' }))],
    };
  }
  if (!s.queue.length && aiList().every((p) => p.muted)) {
    return {
      hint: 'everyone is muted',
      actions: [link('Invitees', 'Unmute someone to start the next round', () => openPop('invitees')), conclude('Conclude now')],
    };
  }
  return {
    hint: `round ${m.round} done`,
    actions: [link(`Start round ${m.round + 1}`, 'Start the next round', () => post({ type: 'continue' })), conclude('Conclude now')],
  };
}

function link(label: string, title: string, run: () => void, disabled = false): HTMLElement {
  return h('button', { class: 'linkish', title, disabled, onclick: run }, label);
}

function renderQueued(): void {
  if (!els) return;
  els.queued.replaceChildren(
    ...(session?.pendingUser ?? []).map((t) => h('div', { class: 'queued-item' }, icon('clock'), h('span', null, truncate(t, 160)))),
  );
}

function updatePlaceholder(): void {
  if (!els || !meeting) return;
  const s = session;
  let text: string;
  if (isDraft()) text = meeting.agenda.trim() ? 'Press Enter to start, or write the dilemma again…' : 'Describe your dilemma…  (/ for commands)';
  else if (s?.blindAnswerDue) text = 'Your answer first, sealed until everyone has answered…';
  else if (s?.running) text = 'Queue a remark… @name asks someone';
  else if (meeting.status === 'concluded') text = 'Write to reopen the meeting…';
  else text = 'Speak to the room… @name asks someone';
  els.ta.placeholder = text;
}

// ---------------------------------------------------------------- composer chips

function chip(label: string, iconName: IconName, title: string, onRemove?: () => void, extra?: string): HTMLElement {
  return h(
    'span',
    { class: 'chip', title },
    icon(iconName),
    h('span', { class: 'chip-label' }, label),
    extra ? h('span', { class: 'chip-extra' }, extra) : null,
    onRemove
      ? h(
          'button',
          {
            class: 'chip-x',
            title: 'Remove',
            'aria-label': `Remove ${label}`,
            onclick: (e: Event) => {
              e.preventDefault();
              onRemove();
            },
          },
          icon('x'),
        )
      : null,
  );
}

const folderName = (f: string) => f.split(/[\\/]/).filter(Boolean).pop() ?? f;

function attachmentChip(a: Attachment, removable: boolean): HTMLElement {
  const lines = a.path ? '' : `+${lineCount(a.content)} lines`;
  return chip(a.name, a.path ? 'clip' : 'selection', a.path || a.name, removable ? () => removeAttachment(a) : undefined, a.truncated ? 'truncated' : lines);
}

function renderChips(): void {
  if (!els || !meeting) return;
  const m = meeting;
  const files = isDraft() ? m.attachments : outgoing;
  const nodes: HTMLElement[] = files.map((a) => attachmentChip(a, true));
  // Shared folders stay with the meeting; in a running one they are listed in the attachments window.
  if (isDraft()) {
    for (const f of m.folders) {
      nodes.push(chip(folderName(f), 'folder', `${f}\nInvitees can open and search every file in it (read-only).`, () => setFolders(m.folders.filter((x) => x !== f))));
    }
  }
  els.chips.replaceChildren(...nodes);
  els.chips.classList.toggle('hidden', !nodes.length);
}

// ===================================================================== windows (one per section)

function openPop(kind: PopKind, focus?: string): void {
  pop = { kind, focus };
  if (kind === 'models') {
    post({ type: 'modelsOpen' });
    if (modelTab !== 'installed') searchCatalog(modelTab, false);
  }
  if (kind === 'invitees' && focus && focus !== 'add') expanded = focus;
  closeMenu();
  renderPop();
  renderToolbar();
  document.addEventListener('mousedown', pressPop, true);
  document.addEventListener('click', outsidePop, true);
}

function togglePop(kind: PopKind): void {
  if (pop?.kind === kind) closePop();
  else openPop(kind);
}

function closePop(): void {
  pop = undefined;
  els?.pop.classList.add('hidden');
  els?.pop.replaceChildren();
  document.removeEventListener('mousedown', pressPop, true);
  document.removeEventListener('click', outsidePop, true);
  renderToolbar();
}

/** Whether the press started in the window or on a button that opens one; then its click leaves the window alone. */
let pressInPop = false;

function inPop(t: EventTarget | null): boolean {
  if (!els || !(t instanceof Node)) return false;
  if (els.pop.contains(t)) return true;
  return t instanceof Element && !!t.closest('[data-pop-opener]');
}

function pressPop(e: Event): void {
  pressInPop = inPop(e.target);
}

// A click anywhere else closes the window. This runs on click, not on press: closing re-renders the toolbar,
// and on press that would swap the clicked button out before its click, so the click would be lost.
// Buttons that open a window handle it themselves, and a text selection dragged out of the window keeps it open.
function outsidePop(e: Event): void {
  const started = pressInPop;
  pressInPop = false;
  if (started || inPop(e.target)) return;
  closePop();
}

function popShell(title: string, iconName: IconName, subtitle: string, ...body: (HTMLElement | null)[]): HTMLElement[] {
  return [
    h(
      'div',
      { class: 'pop-head' },
      icon(iconName),
      h('div', { class: 'grow' }, h('h2', null, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
      button('', 'x', closePop, { kind: 'ghost', title: 'Close (Esc)' }),
    ),
    h('div', { class: 'pop-body' }, ...body),
  ];
}

function renderPop(): void {
  if (!els || !pop || !meeting) return;
  // Don't pull the rug out from under someone typing in the window.
  const active = document.activeElement;
  if (active && els.pop.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
  const scroll = els.pop.querySelector('.pop-body')?.scrollTop ?? 0;
  let content: HTMLElement[];
  switch (pop.kind) {
    case 'files':
      content = filesPop();
      break;
    case 'invitees':
      content = inviteesPop();
      break;
    case 'settings':
      content = settingsPop();
      break;
    case 'providers':
      content = providersPop();
      break;
    case 'models':
      content = modelsPop();
      break;
  }
  els.pop.replaceChildren(...content);
  els.pop.classList.remove('hidden');
  els.pop.dataset.kind = pop.kind;
  const body = els.pop.querySelector('.pop-body');
  if (body) body.scrollTop = scroll;
  if (pop.focus) {
    const target = els.pop.querySelector(`[data-id="${CSS.escape(pop.focus)}"]`);
    target?.scrollIntoView({ block: 'nearest' });
  }
  growAll(els.pop);
}

// ---------------------------------------------------------------- attachments and folders

function filesPop(): HTMLElement[] {
  const m = meeting!;
  const draft = isDraft();
  const fileList = draft ? m.attachments : outgoing;
  const body = h(
    'div',
    { class: 'pop-body' },
    h(
      'div',
      { class: 'pop-actions' },
      button('Attach files…', 'clip', () => post({ type: 'attachFiles' }), { small: true }),
      button('Add folder…', 'folder', () => post({ type: 'addFolders' }), { small: true, title: 'Let every invitee open and search a folder (read-only)' }),
      button('Editor selection', 'selection', () => post({ type: 'attachSelection' }), { small: true }),
      h('span', { class: 'grow' }),
      button('', 'x', closePop, { kind: 'ghost', title: 'Close (Esc)' }),
    ),
    h('div', { class: 'pop-section' }, h('div', { class: 'mini-label' }, draft ? 'Attached' : 'With your next remark'),
      fileList.length
        ? h('div', { class: 'chip-list' }, ...fileList.map((a) => attachmentChip(a, true)))
        : h('p', { class: 'muted small' }, 'Nothing yet. Drop files on the box below or paste them.'),
    ),
    !draft && m.attachments.length
      ? h('div', { class: 'pop-section' }, h('div', { class: 'mini-label' }, 'Everyone already has'), h('div', { class: 'chip-list' }, ...m.attachments.map((a) => attachmentChip(a, false))))
      : null,
    h(
      'div',
      { class: 'pop-section' },
      h('div', { class: 'mini-label' }, 'Shared folders'),
      m.folders.length
        ? h(
            'div',
            { class: 'chip-list' },
            ...m.folders.map((f) => chip(folderName(f), 'folder', f, () => setFolders(m.folders.filter((x) => x !== f)), f)),
          )
        : h('p', { class: 'muted small' }, 'None. Add a folder to let invitees read its files.'),
    ),
  );
  return [body];
}

// ---------------------------------------------------------------- invitees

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

function labeled(label: string, control: Node, cls = ''): HTMLElement {
  return h('label', { class: `labeled ${cls}` }, h('span', { class: 'mini-label' }, label), control);
}

function providerOptions(current?: ProviderId): { value: string; label: string; title?: string }[] {
  const out = providers.map((x) => ({ value: x.id, label: x.available ? x.brand : `${x.brand} (${x.signedIn === false ? 'signed out' : 'not found'})`, title: x.label }));
  if (current && !providers.some((x) => x.id === current)) out.push({ value: current, label: `${current} (removed)`, title: current });
  return out;
}

function modelOptions(p: Participant): { value: string; label: string; title?: string }[] {
  const prov = providerInfo(p.provider);
  const models = [...(prov?.models ?? [])];
  if (prov && !p.model && prov.defaultModel && !models.some((x) => x.id === '')) p.model = prov.defaultModel;
  if (p.model !== undefined && !models.some((x) => x.id === p.model)) models.push({ id: p.model, label: p.model || 'Default' });
  return models.map((x) => ({ value: x.id, label: x.label, title: x.description }));
}

function colorRow(p: Participant): HTMLElement {
  return h(
    'div',
    { class: 'swatches', role: 'listbox', 'aria-label': 'Color' },
    ...PARTICIPANT_COLORS.map((c) =>
      h('button', {
        class: `swatch${c === p.color ? ' on' : ''}`,
        style: { '--s': c },
        title: c,
        role: 'option',
        'aria-selected': String(c === p.color),
        onclick: () => {
          p.color = c;
          draftChanged();
          renderAll();
        },
      }),
    ),
  );
}

function youRow(): HTMLElement | null {
  const me = human();
  if (!me) return null;
  const draft = isDraft();
  const av = avatar(me);
  return h(
    'div',
    { class: 'person-row you', style: { '--c': me.color }, 'data-id': me.id },
    h(
      'div',
      { class: 'person-line' },
      av,
      h('div', { class: 'person-text' }, h('span', { class: 'person-name' }, me.name || 'You'), h('span', { class: 'person-sub' }, `${me.role || 'Host'} · you`)),
    ),
    draft
      ? h(
          'div',
          { class: 'person-edit' },
          h(
            'div',
            { class: 'field-row' },
            labeled(
              'Your name',
              h('input', {
                value: me.name,
                placeholder: 'Your name',
                oninput: (e: Event) => {
                  me.name = val(e);
                  av.textContent = initials(me.name);
                  draftChanged();
                },
              }),
            ),
            labeled(
              'Your role',
              h('input', {
                value: me.role,
                placeholder: 'Host, Founder, Tech lead…',
                oninput: (e: Event) => {
                  me.role = val(e);
                  draftChanged();
                },
              }),
            ),
          ),
          labeled(
            'Your stake (optional)',
            h('textarea', {
              class: 'grow-ta',
              rows: 2,
              value: me.persona,
              placeholder: 'Your stake or perspective. The invitees will know it.',
              oninput: (e: Event) => {
                me.persona = val(e);
                draftChanged();
              },
            }),
          ),
        )
      : null,
  );
}

/** Mutes or unmutes an invitee in a meeting that has started. */
function setMuted(p: Participant, muted: boolean): void {
  p.muted = muted || undefined;
  post({ type: 'mute', participantId: p.id, muted });
  renderToolbar();
  renderPop();
  renderActivity();
}

function inviteeRow(p: Participant): HTMLElement {
  const draft = isDraft();
  const open = draft && expanded === p.id;
  const prov = providerInfo(p.provider);
  const s = session;
  const speaking = s?.speakingId === p.id;
  const muted = !draft && !!p.muted;
  const row = h('div', { class: `person-row${open ? ' open' : ''}${speaking ? ' speaking' : ''}${muted ? ' muted' : ''}`, style: { '--c': p.color }, 'data-id': p.id });
  const line = h(
    'div',
    {
      class: 'person-line',
      role: draft ? 'button' : undefined,
      tabindex: draft ? '0' : undefined,
      'aria-expanded': draft ? String(open) : undefined,
      onclick: draft
        ? () => {
            expanded = open ? undefined : p.id;
            pop = { kind: 'invitees', focus: expanded };
            renderPop();
          }
        : undefined,
    },
    avatar(p, speaking),
    h(
      'div',
      { class: 'person-text' },
      h(
        'span',
        { class: 'person-name' },
        p.name,
        meeting!.settings.chairId === p.id ? h('span', { class: 'tag' }, 'writes the conclusion') : null,
        muted ? h('span', { class: 'tag' }, 'muted') : null,
      ),
      h('span', { class: 'person-sub' }, [p.role, seatText(p)].filter(Boolean).join(' · ')),
    ),
    draft
      ? h(
          'span',
          { class: 'row-actions' },
          button('', 'beaker', () => post({ type: 'testParticipant', participant: p }), { kind: 'ghost', title: 'Test: ask this invitee to introduce themselves' }),
          button('', 'trash', () => removeInvitee(p.id), { kind: 'ghost', title: 'Remove this invitee' }),
          h('span', { class: `chev${open ? ' up' : ''}` }, icon('chevron')),
        )
      : h(
          'span',
          { class: 'row-actions' },
          button('', muted ? 'muted' : 'sound', () => setMuted(p, !muted), {
            kind: 'ghost',
            title: muted ? `Unmute ${p.name}: they speak again from the next round` : `Mute ${p.name}: they sit out the rounds until you unmute them (@mentions still reach them)`,
          }),
          speaking
            ? h('span', { class: 'tag live' }, 'speaking')
            : button('Give the floor', 'hand', () => post({ type: 'ask', participantId: p.id }), { small: true, title: `${p.name} speaks next` }),
        ),
  );
  row.append(line);
  if (draft && prov && !prov.available) row.append(h('div', { class: 'warn-line' }, `${prov.label} isn't available: ${prov.error ?? 'not found'}`));
  if (draft && !prov && p.provider) row.append(h('div', { class: 'warn-line' }, `The provider "${p.provider}" is no longer set up. Pick another one.`));
  if (!open) return row;

  const efforts = effortsFor(p);
  const effortOpts = [{ value: '', label: 'Default' }, ...efforts.map((e) => ({ value: e, label: cap(e) }))];
  if (p.effort && !efforts.includes(p.effort)) effortOpts.push({ value: p.effort, label: p.effort });
  const presetId = presets.find((pr) => pr.persona === p.persona)?.id ?? '';
  row.append(
    h(
      'div',
      { class: 'person-edit' },
      h(
        'div',
        { class: 'field-row three' },
        labeled('Provider', selectEl(providerOptions(p.provider), p.provider ?? '', (v) => {
          setProvider(p, v);
          renderAll();
        })),
        labeled('Model', selectEl(modelOptions(p), p.model ?? '', (v) => {
          setModel(p, v);
          renderAll();
        })),
        efforts.length || p.effort
          ? labeled('Effort', selectEl(effortOpts, p.effort ?? '', (v) => {
              p.effort = v;
              draftChanged();
              renderAll();
            }))
          : null,
      ),
      h(
        'div',
        { class: 'field-row' },
        labeled(
          'Name',
          h('input', {
            value: p.name,
            placeholder: 'Name',
            oninput: (e: Event) => {
              p.name = val(e);
              draftChanged();
              renderToolbar();
            },
            onchange: () => renderAll(),
          }),
        ),
        labeled(
          'Role',
          h('input', {
            value: p.role,
            placeholder: 'e.g. The Skeptic, CTO',
            oninput: (e: Event) => {
              p.role = val(e);
              draftChanged();
            },
            onchange: () => renderAll(),
          }),
        ),
      ),
      labeled(
        'Character',
        selectEl(
          [{ value: '', label: 'Custom (write below) or pick a preset…' }, ...presets.map((pr) => ({ value: pr.id, label: pr.role }))],
          presetId,
          (v) => {
            if (applyPreset(p, v)) renderAll();
          },
        ),
      ),
      h('textarea', {
        class: 'grow-ta',
        rows: 3,
        value: p.persona,
        'aria-label': 'Character',
        placeholder: 'Who is this invitee? Their point of view, expertise, temperament, what they care about…',
        oninput: (e: Event) => {
          p.persona = val(e);
          draftChanged();
        },
      }),
      h('div', { class: 'edit-foot' }, h('span', { class: 'mini-label' }, 'Color'), colorRow(p)),
      prov && !prov.fileAccess && readsFiles()
        ? h('p', { class: 'note' }, `${prov.label} is told where the folders are, but whether it can open them depends on the tool.`)
        : prov?.fileAccess && readsFiles() && prov.models.find((x) => x.id === p.model)?.fileAccess === false
          ? h('p', { class: 'note' }, `${modelLabel(p.provider, p.model)} can't use tools, so it can't open the shared folders. Attached files still reach it.`)
          : null,
    ),
  );
  return row;
}

/** What the "Invite another" row is set to, kept across re-renders. */
const adding = { provider: '', model: '' };

function addRow(): HTMLElement {
  const full = aiList().length >= MAX_INVITEES;
  if (!providers.some((p) => p.id === adding.provider)) {
    adding.provider = (providers.find((p) => p.available) ?? providers[0])?.id ?? '';
    adding.model = providerInfo(adding.provider)?.suggestedModel ?? '';
  }
  const prov = providerInfo(adding.provider);
  if (prov && !prov.models.some((x) => x.id === adding.model)) adding.model = prov.suggestedModel;
  const preview = h('span', { class: 'muted small' }, `Joins as “${seatName(prov, adding.provider, adding.model)}”`);
  const models = (prov?.models ?? []).map((x) => ({ value: x.id, label: x.label, title: x.description }));
  return h(
    'div',
    { class: 'add-row', 'data-id': 'add' },
    h('div', { class: 'add-title' }, icon('plus'), 'Invite another'),
    full
      ? h('p', { class: 'muted small' }, `Up to ${MAX_INVITEES} AI invitees.`)
      : h(
          'div',
          { class: 'field-row add-fields' },
          labeled(
            'Provider',
            selectEl(providerOptions(), adding.provider, (v) => {
              adding.provider = v;
              adding.model = providerInfo(v)?.suggestedModel ?? '';
              renderPop();
            }),
          ),
          labeled(
            'Model',
            selectEl(models, adding.model, (v) => {
              adding.model = v;
              preview.textContent = `Joins as “${seatName(providerInfo(adding.provider), adding.provider, v)}”`;
            }, { disabled: !models.length }),
          ),
          button('Add', 'plus', () => {
            const p = addInvitee(adding.provider, adding.model);
            if (typeof p === 'string') toast(p, 'error');
          }, { kind: 'primary', small: true, disabled: !adding.provider }),
        ),
    full ? null : preview,
  );
}

function inviteesPop(): HTMLElement[] {
  const draft = isDraft();
  const ais = aiList();
  return popShell(
    'Invitees',
    'users',
    draft
      ? 'Everyone at the table. Each invitee runs on the model you pick and plays the character you give it. Click one to change it.'
      : 'Mute someone to skip their turns, give them the floor to hear them next, or write @name in a remark.',
    youRow(),
    ...ais.map(inviteeRow),
    !ais.length ? h('p', { class: 'muted small empty-note' }, 'Nobody is invited yet.') : null,
    draft ? addRow() : null,
    draft
      ? h(
          'div',
          { class: 'pop-foot' },
          ais.length < 2 && providers.filter((p) => p.available).length > 1
            ? button('Seat one of each provider', 'users', seatOneOfEach, { small: true, kind: 'ghost' })
            : null,
          h('button', { class: 'linkish', onclick: () => openPop('providers') }, 'Missing a provider? Manage providers…'),
        )
      : null,
  );
}

// ---------------------------------------------------------------- how the meeting runs

function segmented<T extends string>(options: { value: T; label: string; title?: string }[], value: T, onPick: (v: T) => void): HTMLElement {
  return h(
    'div',
    { class: 'segmented', role: 'radiogroup' },
    ...options.map((o) =>
      h(
        'button',
        {
          class: o.value === value ? 'on' : '',
          role: 'radio',
          'aria-checked': String(o.value === value),
          title: o.title,
          onclick: () => onPick(o.value),
        },
        o.label,
      ),
    ),
  );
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

function settingsPop(): HTMLElement[] {
  const m = meeting!;
  const s = m.settings;
  const draft = isDraft();
  const ais = aiList();
  const chair = ais.some((p) => p.id === s.chairId) ? s.chairId : (ais[0]?.id ?? '');
  const stepper = h(
    'div',
    { class: 'stepper' },
    button('', 'minus', () => setSettings({ rounds: Math.max(1, s.rounds - 1) }), { kind: 'ghost', small: true, title: 'Fewer rounds', disabled: s.rounds <= 1 }),
    h('span', { class: 'stepper-value' }, String(s.rounds)),
    button('', 'plus', () => setSettings({ rounds: Math.min(12, s.rounds + 1) }), { kind: 'ghost', small: true, title: 'More rounds', disabled: s.rounds >= 12 }),
  );
  return popShell(
    'How the meeting runs',
    'sliders',
    draft ? '' : 'Changes apply from the next turn.',
    h(
      'div',
      { class: 'set-grid' },
      labeled('Discussion rounds', stepper),
      labeled(
        'Answer length',
        segmented(
          (['brief', 'standard', 'detailed'] as const).map((v) => ({ value: v, label: cap(v), title: `~${LENGTH_WORDS[v]} words` })),
          s.responseLength,
          (v) => setSettings({ responseLength: v }),
        ),
      ),
      labeled(
        'Speaking order',
        segmented(
          [
            { value: 'fixed' as const, label: 'Same', title: 'Same order every round' },
            { value: 'shuffle' as const, label: 'Shuffle', title: 'Shuffle every round' },
          ],
          s.turnOrder,
          (v) => setSettings({ turnOrder: v }),
        ),
      ),
      labeled(
        'Conclusion written by',
        selectEl(
          ais.length ? ais.map((p) => ({ value: p.id, label: p.name || '(unnamed)' })) : [{ value: '', label: 'The first invitee you add' }],
          chair,
          (v) => setSettings({ chairId: v }),
          { disabled: !ais.length },
        ),
      ),
    ),
    h(
      'div',
      { class: 'toggles' },
      toggle(
        'Give me the floor after each round',
        'The meeting waits for you between rounds. Off (Auto): the invitees run all rounds and the conclusion on their own; you can still interject.',
        s.pauseAfterRound,
        (v) => setSettings({ pauseAfterRound: v }),
      ),
      // Only round 1 can be blind, so the setting goes once the meeting has started.
      draft
        ? toggle(
            'Blind first round',
            "In round 1 everyone answers without seeing anyone else's answer; you give yours first if you take the floor. Then all answers are shown and the discussion starts. Off: invitees speak in turn and see the earlier answers.",
            !!s.blindFirstRound,
            (v) => setSettings({ blindFirstRound: v }),
          )
        : null,
      draft
        ? toggle(
            'Skip the discussion when all agree',
            s.blindFirstRound && s.trackAlignment
              ? "If everyone gives the same answer in the blind round (by the chair's map of it), the meeting offers to go straight to the conclusion. You can still start the discussion. Agreement is not proof: members can share a mistake."
              : 'Needs the blind first round and the alignment map after each round.',
            !!s.skipWhenAgreed && !!s.blindFirstRound && s.trackAlignment,
            (v) => setSettings({ skipWhenAgreed: v }),
            !s.blindFirstRound || !s.trackAlignment,
          )
        : null,
      toggle('Closing statements', 'Before the conclusion, each invitee states a final recommendation and how confident they are.', s.closingStatements, (v) =>
        setSettings({ closingStatements: v }),
      ),
      toggle(
        'Map the alignment after each round',
        "The conclusion writer's model maps where everyone stands, for the Alignment charts. One short extra call each time.",
        s.trackAlignment,
        (v) => setSettings({ trackAlignment: v }),
      ),
      toggle(
        'Invitees may read this workspace',
        hasWorkspace
          ? 'Read-only: they can open and search files in the first workspace folder. Turns get slower.'
          : 'Open a folder in VS Code to use this, or share a folder in the attachments window.',
        s.workspaceAccess,
        (v) => setSettings({ workspaceAccess: v }),
        !hasWorkspace,
      ),
    ),
    h(
      'div',
      { class: 'pop-section' },
      labeled(
        'Title',
        h('input', {
          value: m.title,
          placeholder: `Optional; otherwise “${displayTitle({ title: '', agenda: m.agenda || 'the first line of the dilemma' })}”`,
          onchange: (e: Event) => setTitle(val(e)),
        }),
      ),
      draft
        ? labeled(
            'Background',
            h('textarea', {
              class: 'grow-ta',
              rows: 2,
              value: m.context,
              placeholder: 'Optional facts, numbers, links or earlier decisions everyone should know.',
              oninput: (e: Event) => {
                m.context = val(e);
                draftChanged();
              },
              onchange: () => renderTranscript(),
            }),
          )
        : null,
    ),
  );
}

// ---------------------------------------------------------------- providers

function providersPop(): HTMLElement[] {
  return popShell(
    'Providers',
    'plug',
    'The coding agents your invitees run on, with your own sign-in. Click one to sign in or out.',
    h(
      'div',
      { class: 'prov-list' },
      ...providers.map((p) => {
        const state = p.signedIn === false ? 'signed out' : p.available ? (p.version ?? 'ready') : 'not found';
        return h(
          'div',
          { class: `prov-row${p.available ? '' : ' missing'}`, style: { '--pc': p.color } },
          h('span', { class: 'dot' }),
          h(
            'div',
            { class: 'person-text' },
            h('span', { class: 'person-name' }, p.label),
            h(
              'span',
              { class: 'person-sub' },
              [state, p.signedIn ? `signed in${p.account ? ` (${p.account})` : ''}` : '', p.available ? '' : (p.error ?? '')].filter(Boolean).join(' · '),
            ),
          ),
          p.signedIn === false
            ? button('Sign in', null, () => post({ type: 'manageProvider', id: p.id }), { kind: 'primary', small: true })
            : button('Manage', null, () => post({ type: 'manageProvider', id: p.id }), {
                small: true,
                kind: 'ghost',
                title: p.canSignIn ? 'Sign out or check again' : 'Check again or remove',
              }),
          button('', 'x', () => post({ type: 'removeProvider', id: p.id }), {
            kind: 'ghost',
            title: p.kind === 'builtin' ? `Remove ${p.label} from Dilemma (Add provider brings it back)` : `Remove ${p.label}`,
          }),
        );
      }),
      !providers.length ? h('p', { class: 'muted small' }, 'No providers yet.') : null,
    ),
    h(
      'div',
      { class: 'pop-actions' },
      button('Add provider', 'plus', () => post({ type: 'addProvider' }), {
        small: true,
        title: 'GitHub Copilot and other models VS Code offers, or any command-line tool',
      }),
      button('Open models', 'download', () => {
        modelsFrom = 'providers';
        openPop('models');
      }, {
        small: true,
        title: 'Download open models (Qwen, Llama, Gemma, Mistral, DeepSeek…) and run them on this computer with Ollama',
      }),
      button('Re-check', 'refresh', () => post({ type: 'refreshProviders' }), { small: true, kind: 'ghost', title: 'Look for the providers again' }),
    ),
  );
}

// ---------------------------------------------------------------- the Meetings page (history)

function openMeetingsPage(): void {
  if (!els) return;
  meetingsPage = true;
  historyQuery = '';
  selecting = undefined;
  if (pop) closePop();
  closeMenu();
  post({ type: 'history' });
  renderMeetings(true);
}

function closeMeetingsPage(): void {
  meetingsPage = false;
  selecting = undefined;
  renderMeetings(true);
  els?.ta.focus();
}

function historyMatches(): HistoryItem[] {
  const words = historyQuery.toLowerCase().split(/\s+/).filter(Boolean);
  return (historyItems ?? []).filter((m) => words.every((w) => m.title.toLowerCase().includes(w)));
}

function openMeeting(id: string): void {
  openedFromPage = id;
  meetingsPage = false;
  selecting = undefined;
  if (id !== meeting?.id) post({ type: 'openMeeting', id });
  else renderMeetings(true);
}

/** Shows the page or the chat. `full` rebuilds the page; otherwise only its header and list change, so the search box keeps focus. */
function renderMeetings(full: boolean): void {
  if (!els) return;
  els.root.classList.toggle('page-open', meetingsPage);
  renderBackbar();
  if (!meetingsPage) {
    els.page.replaceChildren();
    return;
  }
  const head = els.page.querySelector('.mp-head');
  const list = els.page.querySelector('.mp-list');
  if (!full && head && list) {
    head.replaceWith(meetingsHead());
    list.replaceWith(meetingsList());
    return;
  }
  const input = h('input', {
    type: 'search',
    value: historyQuery,
    placeholder: 'Search meetings…',
    'aria-label': 'Search meetings',
    oninput: (e: Event) => {
      historyQuery = val(e);
      renderMeetings(false);
    },
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !selecting) {
        // Enter opens the first match.
        e.preventDefault();
        const first = historyMatches()[0];
        if (first) openMeeting(first.id);
      }
    },
  });
  els.page.replaceChildren(h('div', { class: 'mp-inner' }, meetingsHead(), h('label', { class: 'mp-search' }, icon('search'), input), meetingsList()));
  setTimeout(() => input.focus(), 0);
}

function meetingsHead(): HTMLElement {
  const back = h(
    'button',
    { class: 'mp-back', title: 'Back to the meeting (Esc)', 'aria-label': 'Back to the meeting', onclick: () => closeMeetingsPage() },
    icon('back'),
  );
  if (!selecting) {
    return h(
      'div',
      { class: 'mp-head' },
      back,
      h('h1', { class: 'mp-title' }, 'Meetings'),
      h(
        'div',
        { class: 'mp-actions' },
        historyItems?.length
          ? h('button', { class: 'mp-btn ghost', onclick: () => { selecting = new Set(); renderMeetings(false); } }, 'Select')
          : null,
      ),
    );
  }
  const visible = historyMatches();
  const all = visible.length > 0 && visible.every((m) => selecting!.has(m.id));
  return h(
    'div',
    { class: 'mp-head' },
    back,
    h('h1', { class: 'mp-title' }, 'Meetings'),
    h(
      'div',
      { class: 'mp-actions' },
      h('span', { class: 'mp-count' }, `${selecting.size} selected`),
      h('button', {
        class: 'mp-btn ghost',
        onclick: () => {
          for (const m of visible) all ? selecting!.delete(m.id) : selecting!.add(m.id);
          renderMeetings(false);
        },
      }, all ? 'Deselect all' : 'Select all'),
      h('button', {
        class: 'mp-btn danger',
        disabled: selecting.size ? undefined : 'true',
        onclick: () => post({ type: 'deleteMeetings', ids: [...selecting!] }),
      }, 'Delete'),
      h('button', { class: 'mp-btn ghost', onclick: () => { selecting = undefined; renderMeetings(false); } }, 'Cancel'),
    ),
  );
}

function meetingsList(): HTMLElement {
  const wrap = (...nodes: HTMLElement[]) => h('div', { class: 'mp-list' }, ...nodes);
  if (!historyItems) return wrap(h('p', { class: 'mp-empty' }, 'Loading…'));
  const items = historyMatches();
  if (!items.length) {
    return wrap(h('p', { class: 'mp-empty' }, historyItems.length ? `No meeting matches “${historyQuery.trim()}”.` : 'No meetings yet.'));
  }
  return wrap(
    ...items.map((m) => {
      const checked = !!selecting?.has(m.id);
      const current = m.id === meeting?.id;
      const toggle = () => {
        if (selecting) {
          checked ? selecting.delete(m.id) : selecting.add(m.id);
          renderMeetings(false);
        } else openMeeting(m.id);
      };
      return h(
        'button',
        {
          class: `mp-row${checked ? ' checked' : ''}${current ? ' current' : ''}`,
          title: selecting ? m.title : current ? `${m.title} (open now)` : `Open “${m.title}”`,
          'aria-pressed': selecting ? String(checked) : undefined,
          onclick: toggle,
        },
        selecting ? h('span', { class: `mp-check${checked ? ' on' : ''}` }, checked ? icon('check') : null) : null,
        h('span', { class: 'mp-icon' }, m.running ? h('span', { class: 'live-dot', title: 'In session' }) : icon('chat')),
        h('span', { class: 'mp-row-title' }, m.title),
        meetingStatus(m),
        // The round of a meeting in progress; empty otherwise, so the statuses line up in one column.
        h('span', { class: 'mp-meta' }, m.status === 'active' && !m.running && m.statusText !== 'open' ? m.statusText : ''),
        h('span', { class: 'mp-time' }, relativeTime(m.updatedAt)),
      );
    }),
  );
}

/** A meeting's state on the Meetings page, as a dot and a word like the header's: concluded or not at a glance. */
function meetingStatus(m: { running: boolean; status: string }): HTMLElement {
  const [text, cls] = m.running
    ? ['Running', 'live']
    : m.status === 'concluded'
      ? ['Concluded', 'done']
      : m.status === 'draft'
        ? ['Draft', 'idle']
        : ['In progress', 'idle'];
  return h('span', { class: `status-chip mp-status ${cls}` }, text);
}

/** "← Meetings" above a meeting opened from the Meetings page. */
function renderBackbar(): void {
  if (!els) return;
  const show = !meetingsPage && !!openedFromPage && openedFromPage === meeting?.id;
  els.backbar.classList.toggle('hidden', !show);
  els.backbar.replaceChildren(
    ...(show ? [h('button', { class: 'mp-backlink', onclick: () => openMeetingsPage() }, icon('back'), 'Meetings')] : []),
  );
}

// ---------------------------------------------------------------- open models

const FIT_TEXT: Record<Fit, string> = { fits: 'Fits', tight: 'Tight fit', 'too-large': 'Too large' };

function fitBadge(sizeBytes: number | undefined): HTMLElement | null {
  const mem = models?.memoryBytes ?? 0;
  const fit = fitOf(sizeBytes, mem);
  if (!fit || !sizeBytes) return null;
  const tip =
    `Needs about ${formatBytes(memoryNeeded(sizeBytes))} of memory to run; this computer has ${formatBytes(mem)}.` +
    (fit === 'tight' ? ' It may run slowly or crowd out other apps.' : fit === 'too-large' ? ' It will be very slow, or fail to load.' : '');
  return h('span', { class: `fit ${fit}`, title: tip }, FIT_TEXT[fit]);
}

function capBadges(caps: string[]): HTMLElement[] {
  const shown: Record<string, string> = { tools: 'reads files', thinking: 'thinks', vision: 'vision' };
  return caps.filter((c) => shown[c]).map((c) => h('span', { class: 'cap', title: c === 'tools' ? 'Can use tools, so it can open the shared folders' : undefined }, shown[c]));
}

function isInstalled(name: string): boolean {
  const n = name.includes(':') || name.startsWith('hf.co/') ? name : `${name}:latest`;
  return !!models?.installed.some((m) => m.name === n || m.name === name || m.name.toLowerCase() === n.toLowerCase());
}

function downloadOf(name: string) {
  return models?.downloads.find((d) => d.name === name);
}

function pull(name: string): void {
  if (!models?.ollama.running && !models?.ollama.installed) {
    toast('Install Ollama first: it downloads and runs the models.', 'error');
    return;
  }
  post({ type: 'modelPull', name });
  // Show the download at once; Ollama's progress follows.
  if (models && !downloadOf(name)) models.downloads = [...models.downloads.filter((d) => d.name !== name), { name, status: 'starting', completed: 0, total: 0 }];
  renderModels();
}

/** Everything in the models state except download progress. */
function modelsShape(s: ModelsState): string {
  return JSON.stringify([s.ollama, s.providerAdded, s.cloud, s.installed.map((m) => m.name), s.downloads.map((d) => [d.name, d.error, !!d.total])]);
}

function progressText(d: { status: string; completed: number; total: number }): string {
  return d.total && d.completed < d.total ? `${formatBytes(d.completed)} of ${formatBytes(d.total)}` : cap(d.status);
}

function updateProgress(): void {
  if (!els || pop?.kind !== 'models') return;
  for (const d of models?.downloads ?? []) {
    for (const row of els.pop.querySelectorAll<HTMLElement>('.dl[data-name]')) {
      if (row.dataset.name !== d.name) continue;
      const pct = d.total ? Math.min(100, (d.completed / d.total) * 100) : 0;
      const bar = row.querySelector<HTMLElement>('.bar > span');
      if (bar) bar.style.width = `${pct}%`;
      row.querySelector('.bar')?.setAttribute('aria-valuenow', String(Math.round(pct)));
      const text = row.querySelector('.dl-text');
      if (text) text.textContent = progressText(d);
    }
  }
}

function progressRow(name: string): HTMLElement | null {
  const d = downloadOf(name);
  if (!d) return null;
  if (d.error) {
    return h(
      'div',
      { class: 'dl error' },
      h('span', { class: 'dl-text' }, d.error),
      button('Retry', 'refresh', () => pull(name), { small: true, kind: 'ghost' }),
      button('', 'x', () => post({ type: 'modelCancel', name }), { kind: 'ghost', title: 'Dismiss' }),
    );
  }
  const pct = d.total ? Math.min(100, (d.completed / d.total) * 100) : 0;
  return h(
    'div',
    { class: 'dl', 'data-name': name },
    h('div', { class: 'bar', role: 'progressbar', 'aria-label': `Downloading ${name}`, 'aria-valuenow': String(Math.round(pct)), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', { style: { width: `${pct}%` } })),
    h('span', { class: 'dl-text' }, progressText(d)),
    button('', 'x', () => post({ type: 'modelCancel', name }), { kind: 'ghost', title: 'Stop the download (it resumes where it stopped next time)' }),
  );
}

/** Ollama's state, with what to do when it's missing or stopped; on the Cloud tab, the ollama.com sign-in. */
function ollamaBanner(): HTMLElement {
  const o = models?.ollama;
  let body: (HTMLElement | string)[];
  const cloud = models?.cloud;
  if (modelTab === 'cloud' && o?.running && cloud) {
    const signedIn = cloud.signedIn === true;
    body = signedIn
      ? [
          h('span', { class: 'grow muted' }, `Signed in to Ollama${cloud.plan ? ` (${cloud.plan} plan)` : ''} · cloud models run on Ollama’s servers and their tokens are billed to your ollama.com account`),
          button('Sign out', null, () => post({ type: 'cloudSignOut' }), { small: true, kind: 'ghost' }),
        ]
      : [
          h('span', { class: 'grow' }, 'Cloud models run on Ollama’s servers, with no download, once this computer’s Ollama is signed in to ollama.com. No API key.'),
          button('Sign in to Ollama', 'external', () => post({ type: 'cloudSignIn' }), { small: true, kind: 'primary' }),
        ];
    return h('div', { class: `models-status${signedIn ? '' : ' warn'}` }, ...body);
  }
  if (!o) body = [h('span', { class: 'muted' }, 'Looking for Ollama…')];
  else if (!o.installed) {
    body = [
      h('span', { class: 'grow' }, 'Dilemma runs open models with Ollama, a free program that downloads and runs them on this computer. It isn’t installed yet.'),
      button('Install Ollama', 'download', () => post({ type: 'ollamaInstall' }), { small: true, kind: 'primary' }),
    ];
  } else if (!o.running) {
    body = [
      h('span', { class: 'grow' }, o.local ? (o.error ?? 'Ollama is installed but not running.') : `Ollama isn’t answering at ${o.url}.`),
      o.local ? button('Start Ollama', 'play', () => post({ type: 'ollamaStart' }), { small: true, kind: 'primary' }) : '',
    ];
  } else {
    body = [
      h(
        'span',
        { class: 'grow muted' },
        [`Ollama ${o.version ?? ''}`.trim(), models!.memoryBytes ? `${formatBytes(models!.memoryBytes)} of memory` : '', 'runs here, no account or key'].filter(Boolean).join(' · '),
      ),
    ];
  }
  return h('div', { class: `models-status${o && !o.running ? ' warn' : ''}` }, ...body);
}

function searchCatalog(source: CatalogSource, force = true): void {
  const c = catalogs[source];
  const q = c.query.trim();
  if (!force && (c.items || c.loading) && c.sent === q) return;
  c.sent = q;
  c.loading = true;
  c.error = undefined;
  post({ type: 'modelSearch', source, query: q });
  renderModels();
}

function setModelTab(tab: ModelTab): void {
  modelTab = tab;
  openEntry = undefined;
  renderPop();
  if (tab !== 'installed') searchCatalog(tab, false);
  els?.pop.querySelector<HTMLInputElement>('.models-search input')?.focus();
}

function modelsPop(): HTMLElement[] {
  const installedCount = models?.installed.length ?? 0;
  const downloading = models?.downloads.filter((d) => !d.error).length ?? 0;
  const tabs = segmented<ModelTab>(
    [
      { value: 'installed', label: `On this computer${installedCount ? ` (${installedCount})` : ''}${downloading ? ' ↓' : ''}` },
      { value: 'library', label: 'Ollama library', title: 'Models packaged by Ollama (ollama.com/library)' },
      { value: 'hf', label: 'Hugging Face', title: 'Any GGUF model on Hugging Face (huggingface.co)' },
      {
        value: 'cloud',
        label: `Cloud${models?.cloud.added.length ? ` (${models.cloud.added.length})` : ''}`,
        title: 'Large models that run on Ollama’s servers after you sign in to ollama.com',
      },
    ],
    modelTab,
    setModelTab,
  );
  let search: HTMLElement | null = null;
  if (modelTab !== 'installed') {
    const source = modelTab;
    let timer: number | undefined;
    const input = h('input', {
      type: 'search',
      value: catalogs[source].query,
      placeholder:
        source === 'library'
          ? 'Search Ollama’s library, e.g. qwen, gemma, coder'
          : source === 'cloud'
            ? 'Search Ollama’s cloud models, e.g. deepseek, kimi, glm'
            : 'Search Hugging Face, e.g. qwen 8b, llama, mistral',
      'aria-label': 'Search models',
      oninput: (e: Event) => {
        catalogs[source].query = val(e);
        if (timer) clearTimeout(timer);
        timer = window.setTimeout(() => searchCatalog(source), 500);
      },
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (timer) clearTimeout(timer);
          searchCatalog(source);
        }
      },
    });
    search = h('div', { class: 'models-search' }, icon('search'), input);
  }
  const byName = h('input', {
    value: pullName,
    placeholder: 'qwen3:8b, hf.co/owner/repo:Q4_K_M or a Hugging Face link',
    'aria-label': 'Model to download by name',
    oninput: (e: Event) => (pullName = val(e)),
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        pullByName();
      }
    },
  });
  const shell = popShell(
    'Open models',
    'chip',
    'Download open-weight models and hold meetings with them on this computer, or use Ollama’s cloud.',
    ollamaBanner(),
    tabs,
    search,
    h('div', { class: 'models-list' }, ...modelsList()),
    modelTab === 'cloud'
      ? null
      : h(
          'div',
          { class: 'pop-section' },
          h('div', { class: 'mini-label' }, 'Download by name'),
          h('div', { class: 'models-byname' }, byName, button('Download', 'download', pullByName, { small: true })),
        ),
  );
  if (modelsFrom) {
    const from = modelsFrom;
    shell[0].prepend(
      button('', 'back', () => {
        modelsFrom = undefined;
        // Back to the Providers window; from Add provider, its list opens over it again.
        openPop('providers');
        if (from === 'addProvider') post({ type: 'addProvider' });
      }, { kind: 'ghost', title: from === 'addProvider' ? 'Back to Add provider' : 'Back to Providers' }),
    );
    shell[0].classList.add('has-back');
  }
  return shell;
}

function pullByName(): void {
  const name = parsePullName(pullName);
  if (typeof name !== 'string') {
    toast(name.error, 'error');
    return;
  }
  pullName = '';
  modelTab = 'installed';
  pull(name);
  renderPop();
}

/** Updates the list and the status in the open Models window, leaving the search box alone. */
function renderModels(): void {
  if (!els || pop?.kind !== 'models') return;
  const list = els.pop.querySelector('.models-list');
  const status = els.pop.querySelector('.models-status');
  if (!list || !status) {
    renderPop();
    return;
  }
  status.replaceWith(ollamaBanner());
  list.replaceChildren(...modelsList());
  const tabs = els.pop.querySelector('.segmented');
  const fresh = modelsPop()[1].querySelector('.segmented');
  if (tabs && fresh) tabs.replaceWith(fresh);
}

function modelsList(): HTMLElement[] {
  if (modelTab === 'installed') return installedList();
  const c = catalogs[modelTab];
  if (c.loading && !c.items) return [h('p', { class: 'muted small' }, 'Searching…')];
  if (c.error) return [h('p', { class: 'note error' }, c.error)];
  if (!c.items?.length) return [h('p', { class: 'muted small' }, c.sent ? `Nothing found for “${c.sent}”.` : 'Type to search.')];
  if (modelTab === 'cloud') {
    // Models already added come first.
    const added = new Set(models?.cloud.added ?? []);
    const items = [...c.items].sort((a, b) => Number(added.has(b.id)) - Number(added.has(a.id)));
    return [
      ...(c.loading ? [h('p', { class: 'muted small' }, 'Searching…')] : []),
      ...items.map(cloudRow),
      h('p', { class: 'muted small' }, 'Live from ollama.com. Ollama retires cloud models over time; this list is always the current one.'),
    ];
  }
  return [
    ...(c.loading ? [h('p', { class: 'muted small' }, 'Searching…')] : []),
    ...c.items.map((item) => catalogRow(item)),
    h(
      'p',
      { class: 'muted small' },
      modelTab === 'library'
        ? 'From ollama.com/library. '
        : `GGUF repositories on huggingface.co, ${c.sent ? 'most downloaded first' : 'trending now'}. `,
      'Sizes are downloads; models need a little more memory than that to run.',
    ),
  ];
}

function installedList(): HTMLElement[] {
  const out: HTMLElement[] = [];
  const pending = (models?.downloads ?? []).filter((d) => !models?.installed.some((m) => m.name === d.name));
  for (const d of pending) {
    out.push(h('div', { class: 'model-row' }, h('div', { class: 'model-head' }, h('span', { class: 'model-name mono' }, d.name)), progressRow(d.name)));
  }
  for (const m of models?.installed ?? []) out.push(installedRow(m));
  if (!out.length) {
    out.push(
      h(
        'p',
        { class: 'muted small' },
        models?.ollama.running
          ? 'No models yet. Find one in Ollama’s library or on Hugging Face, or download one by name below. Small ones (1–9B parameters) are quick to try.'
          : 'Downloaded models show up here.',
      ),
    );
  }
  return out;
}

function installedRow(m: LocalModel): HTMLElement {
  const chat = !m.capabilities.length || m.capabilities.includes('completion');
  const prov = providerInfo(OLLAMA_ID);
  const canInvite = chat && isDraft() && !!prov?.models.some((x) => x.id === m.name);
  const facts = [formatBytes(m.sizeBytes), m.parameterSize, m.quantization, m.contextLength ? `${Math.round(m.contextLength / 1024)}K context` : '']
    .filter(Boolean)
    .join(' · ');
  return h(
    'div',
    { class: 'model-row' },
    h(
      'div',
      { class: 'model-head' },
      h('span', { class: 'model-name', title: m.name }, m.label),
      h('span', { class: 'model-id mono' }, m.name),
      h('span', { class: 'grow' }),
      canInvite
        ? button('Invite', 'plus', () => {
            const r = addInvitee(OLLAMA_ID, m.name);
            if (typeof r === 'string') toast(r, 'error');
            else toast(`${r.name} is invited.`);
          }, { small: true, title: 'Seat an invitee on this model' })
        : null,
      button('', 'trash', () => post({ type: 'modelDelete', name: m.name }), { kind: 'ghost', title: `Delete ${m.name}` }),
    ),
    h('div', { class: 'model-facts' }, h('span', { class: 'muted' }, facts), ...capBadges(m.capabilities), chat ? null : h('span', { class: 'cap' }, 'not a chat model'), fitBadge(m.sizeBytes)),
  );
}

/** A cloud model: added to Dilemma or not, and invited from here once added. */
function cloudRow(item: CatalogModel): HTMLElement {
  const added = !!models?.cloud.added.includes(item.id);
  const signedIn = models?.cloud.signedIn === true;
  const prov = providerInfo(OLLAMA_ID);
  const canInvite = added && signedIn && isDraft() && !!prov?.models.some((x) => x.id === item.id);
  const actions: (HTMLElement | null)[] = added
    ? [
        h('span', { class: 'installed' }, icon('check'), 'Added'),
        canInvite
          ? button('Invite', 'plus', () => {
              const r = addInvitee(OLLAMA_ID, item.id);
              if (typeof r === 'string') toast(r, 'error');
              else toast(`${r.name} is invited.`);
            }, { small: true, title: 'Seat an invitee on this model' })
          : null,
        button('', 'x', () => post({ type: 'cloudRemove', name: item.id }), { kind: 'ghost', title: `Take ${item.id} off Dilemma’s list` }),
      ]
    : [
        button('Add', 'plus', () => post({ type: 'cloudAdd', name: item.id }), {
          small: true,
          kind: signedIn ? 'secondary' : 'ghost',
          title: signedIn ? 'Let invitees use this model (nothing is downloaded)' : 'Sign in to Ollama to use it; you can add it now',
        }),
      ];
  return h(
    'div',
    { class: 'model-row' },
    h('div', { class: 'model-head' }, h('span', { class: 'model-name mono' }, item.id), h('span', { class: 'grow' }), ...actions),
    h(
      'div',
      { class: 'model-facts' },
      h('span', { class: 'muted' }, [item.sizeBytes ? `${formatBytes(item.sizeBytes)} of weights` : '', 'runs on Ollama’s servers'].filter(Boolean).join(' · ')),
      ...capBadges(item.capabilities),
    ),
  );
}

function catalogRow(item: CatalogModel): HTMLElement {
  const key = `${item.source}:${item.id}`;
  const open = openEntry === key;
  const facts = [
    item.downloads !== undefined ? `${formatCount(item.downloads)} downloads` : '',
    item.likes ? `${formatCount(item.likes)} likes` : '',
    item.updated && item.source === 'library' ? `updated ${item.updated}` : '',
  ].filter(Boolean);
  const url = item.source === 'library' ? `https://ollama.com/library/${item.id}` : `https://huggingface.co/${item.id}`;
  const head = h(
    'button',
    {
      class: `model-head as-button${open ? ' open' : ''}`,
      'aria-expanded': open ? 'true' : 'false',
      onclick: () => {
        openEntry = open ? undefined : key;
        if (!open && !variantsOf.get(key)?.items) {
          variantsOf.set(key, { loading: true });
          post({ type: 'modelVariants', source: item.source, id: item.id });
        }
        renderModels();
      },
    },
    icon('chevron'),
    h('span', { class: 'model-name' }, item.id),
    ...item.sizes.slice(0, 6).map((s) => h('span', { class: 'size-tag' }, s)),
    ...capBadges(item.capabilities),
  );
  const body: (HTMLElement | null)[] = [];
  if (open) {
    const v = variantsOf.get(key);
    body.push(
      h(
        'div',
        { class: 'variants' },
        ...(v?.loading || !v
          ? [h('p', { class: 'muted small' }, 'Looking up the downloads…')]
          : v.error
            ? [h('p', { class: 'note error' }, v.error)]
            : [
                ...(v.note ? [h('p', { class: 'note' }, v.note)] : []),
                ...(v.items ?? []).filter((x) => !x.more || showAllVariants.has(key)).map(variantRow),
                ...((v.items ?? []).some((x) => x.more) && !showAllVariants.has(key)
                  ? [
                      h(
                        'a',
                        {
                          class: 'small',
                          href: '#',
                          onclick: (e: Event) => {
                            e.preventDefault();
                            showAllVariants.add(key);
                            renderModels();
                          },
                        },
                        `Other precisions and formats (${(v.items ?? []).filter((x) => x.more).length})`,
                      ),
                    ]
                  : []),
                h('a', { class: 'small', href: '#', onclick: (e: Event) => { e.preventDefault(); post({ type: 'openUrl', url }); } }, icon('external'), item.source === 'library' ? ' See it on ollama.com' : ' See it on Hugging Face'),
              ]),
      ),
    );
  }
  return h(
    'div',
    { class: `model-row${open ? ' open' : ''}` },
    head,
    item.description ? h('div', { class: 'model-desc' }, item.description) : null,
    facts.length ? h('div', { class: 'model-facts muted' }, facts.join(' · ')) : null,
    ...body,
  );
}

function variantRow(v: CatalogVariant): HTMLElement {
  const installed = isInstalled(v.pull);
  const dl = downloadOf(v.pull);
  let action: HTMLElement | null;
  if (installed) action = h('span', { class: 'installed' }, icon('check'), 'Downloaded');
  else if (v.parts) action = h('span', { class: 'muted small', title: 'Ollama can’t download a model split into several files.' }, `${v.parts} parts`);
  else if (dl && !dl.error) action = null;
  else {
    const fit = fitOf(v.sizeBytes, models?.memoryBytes ?? 0);
    action = button('Download', 'download', () => pull(v.pull), {
      small: true,
      kind: v.recommended && fit !== 'too-large' ? 'primary' : 'secondary',
      title: `ollama pull ${v.pull}`,
    });
  }
  return h(
    'div',
    { class: `variant${v.parts ? ' disabled' : ''}` },
    h(
      'div',
      { class: 'variant-head' },
      h('span', { class: 'variant-name mono' }, v.label),
      v.recommended ? h('span', { class: 'cap rec', title: v.pull.startsWith('hf.co/') ? 'A good balance of size and quality' : 'Ollama’s default for this model' }, 'recommended') : null,
      h('span', { class: 'muted' }, formatBytes(v.sizeBytes)),
      fitBadge(v.sizeBytes),
      h('span', { class: 'grow' }),
      action,
    ),
    v.detail ? h('div', { class: 'variant-detail muted small' }, v.detail) : null,
    dl ? progressRow(v.pull) : null,
  );
}

// ===================================================================== the chat

const rendered = new Map<string, { key: string; el: HTMLElement }>();

function isNearBottom(): boolean {
  const t = els?.transcript;
  return !t || t.scrollHeight - t.scrollTop - t.clientHeight < 140;
}

function scrollToBottom(): void {
  const t = els?.transcript;
  if (t) t.scrollTop = t.scrollHeight;
}

function welcome(): HTMLElement {
  const m = meeting!;
  const ais = aiList();
  const available = providers.filter((p) => p.available);
  const used = new Set(ais.map((p) => p.provider));
  const trouble = providers.filter((p) => !p.available && (used.has(p.id) || !available.length));
  return h(
    'section',
    { class: 'welcome' },
    logo(),
    h('h1', null, "What's the dilemma?"),
    h(
      'p',
      { class: 'muted lead' },
      'Describe the decision below and press Enter. Your invitees argue it out round by round, with you in the room, and finish with a written conclusion.',
    ),
    ...trouble.map((p) =>
      h(
        'div',
        { class: 'banner warn' },
        h('span', { class: 'dot', style: { '--pc': p.color } }),
        h('span', { class: 'grow' }, p.signedIn === false ? `You're signed out of ${p.label}.` : `${p.label} isn't available: ${p.error ?? 'not found'}`),
        button(p.signedIn === false ? 'Sign in' : 'Manage', null, () => post({ type: 'manageProvider', id: p.id }), { small: true }),
      ),
    ),
    !ais.length
      ? h(
          'div',
          { class: 'banner' },
          icon('users'),
          h('span', { class: 'grow' }, 'Nobody is invited yet.'),
          ...available.slice(0, 3).map((p) =>
            button(seatName(p, p.id, p.suggestedModel), 'plus', () => addInvitee(p.id), { small: true, title: `Seat ${p.label} on ${modelLabel(p.id, p.suggestedModel)}` }),
          ),
          available.length > 1 ? button('One of each', 'users', seatOneOfEach, { small: true, kind: 'ghost' }) : null,
        )
      : null,
    m.agenda.trim() ? dilemmaBubble(true) : null,
    h(
      'ul',
      { class: 'tips' },
      h('li', null, icon('users'), h('span', null, h('strong', null, 'Invitees'), ' sit in the bottom row. Click one to change its model or character; the invitees icon seats another.')),
      h('li', null, icon('sliders'), h('span', null, 'One icon per section: ', h('strong', null, 'attachments'), ', ', h('strong', null, 'invitees'), ', ', h('strong', null, 'how the meeting runs'), ' and ', h('strong', null, 'providers'), '.')),
      h('li', null, icon('slash'), h('span', null, 'Type ', h('code', null, '/'), ' for commands: ', h('code', null, '/invite codex'), ', ', h('code', null, '/rounds 4'), ', ', h('code', null, '/length brief'), ', ', h('code', null, '/help'), '.')),
      h('li', null, icon('clip'), h('span', null, 'Drop or paste files on the box to attach them.')),
    ),
  );
}

/** The dilemma as your first message. */
function dilemmaBubble(draft = false): HTMLElement {
  const m = meeting!;
  const me = human();
  return h(
    'article',
    { class: 'msg human dilemma' },
    h(
      'div',
      { class: 'meta' },
      h('span', { class: 'dilemma-label' }, 'The dilemma'),
      draft
        ? h(
            'span',
            { class: 'msg-tools' },
            button('', 'edit', () => {
              if (!els) return;
              els.ta.value = m.agenda;
              autoGrow(els.ta);
              els.ta.focus();
              renderToolbar();
            }, { kind: 'ghost', small: true, title: 'Edit the dilemma' }),
          )
        : h('span', { class: 'time' }, me?.name ?? ''),
    ),
    h('div', { class: 'text md', html: md(m.agenda) }),
    m.context.trim() ? h('details', { class: 'bg' }, h('summary', null, 'Background'), h('div', { class: 'md', html: md(m.context) })) : null,
    !draft && (m.attachments.length || m.folders.length)
      ? h(
          'div',
          { class: 'chip-list' },
          ...m.attachments.filter((a) => !isRemarkAttachment(a.name)).map((a) => attachmentChip(a, false)),
          ...m.folders.map((f) => chip(folderName(f), 'folder', f)),
        )
      : null,
    draft ? h('div', { class: 'msg-actions' }, button('Start meeting', 'play', () => startMeeting(''), { kind: 'primary', small: true })) : null,
  );
}

/** Files attached with a later remark are shown on that remark, not on the dilemma. */
function isRemarkAttachment(name: string): boolean {
  return !!meeting?.messages.some((x) => x.attachments?.includes(name));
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

function speakerLine(p: Participant | undefined, extra: (Node | null)[], pulse = false): HTMLElement {
  return h(
    'div',
    { class: 'meta' },
    h('span', { class: `bullet${pulse ? ' pulse' : ''}` }),
    h('span', { class: 'name' }, p?.name ?? 'Invitee'),
    p?.role ? h('span', { class: 'role' }, p.role) : null,
    ...extra,
  );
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
        button('', 'copy', () => post({ type: 'copyText', text: msg.text }), { kind: 'ghost', title: 'Copy the conclusion' }),
        button('', 'download', () => post({ type: 'exportMinutes' }), { kind: 'ghost', title: 'Export the minutes' }),
      ),
      h('div', { class: 'md', html: md(msg.text) }),
    );
  }
  if (msg.kind === 'error') {
    return h(
      'article',
      { class: 'msg ai error', style: { '--c': color } },
      speakerLine(p, [seatBadge(p), h('span', { class: 'tag err' }, "couldn't respond")]),
      h('div', { class: 'text error-text' }, msg.text),
      h('div', { class: 'msg-actions' }, button('Retry', 'refresh', () => post({ type: 'retry', messageId: msg.id }), { small: true })),
    );
  }
  if (p?.kind === 'human') {
    return h(
      'article',
      { class: 'msg human', style: { '--c': color }, 'data-msg': msg.id },
      msg.blind ? h('div', { class: 'meta' }, h('span', { class: 'dilemma-label', title: "Given in the blind round, without seeing anyone else's answer" }, 'Your blind answer')) : null,
      h('div', { class: 'text md', html: md(msg.text) }),
      msg.attachments?.length
        ? h(
            'div',
            { class: 'chip-list' },
            ...msg.attachments.map((n) => {
              const a = meeting!.attachments.find((x) => x.name === n);
              return a ? attachmentChip(a, false) : chip(n, 'clip', n);
            }),
          )
        : null,
    );
  }
  return h(
    'article',
    { class: `msg ai ${msg.kind}`, style: { '--c': color }, 'data-msg': msg.id },
    speakerLine(p, [
      seatBadge(p, msg.model),
      msg.kind === 'closing' ? h('span', { class: 'tag' }, 'Closing statement') : null,
      msg.blind ? h('span', { class: 'tag', title: "Given in the blind round, without seeing anyone else's answer" }, 'blind') : null,
      msg.interrupted ? h('span', { class: 'tag warn' }, 'cut off') : null,
      h('span', { class: 'time', title: detailsText(msg) }, timeText(msg)),
    ]),
    h('div', { class: 'text md', html: md(msg.text) }),
  );
}

function noticeEl(n: Notice): HTMLElement {
  return h(
    'div',
    { class: `notice ${n.level}` },
    n.echo ? h('div', { class: 'echo' }, h('span', { class: 'prompt' }, '›'), n.echo) : null,
    h(
      'div',
      { class: 'out' },
      h('span', { class: 'elbow' }, '⎿'),
      h('div', { class: 'md', html: md(n.text) }),
    ),
    n.actions?.length
      ? h('div', { class: 'msg-actions' }, ...n.actions.map((a) => button(a.label, a.icon ?? null, a.run, { small: true, kind: a.primary ? 'primary' : 'secondary' })))
      : null,
  );
}

function renderTranscript(forceScroll = false): void {
  if (!els || !meeting) return;
  const stick = forceScroll || isNearBottom();
  const nodes: HTMLElement[] = [];
  if (isDraft()) {
    nodes.push(welcome(), ...notices.map(noticeEl));
  } else {
    nodes.push(dilemmaBubble());
    const items: { ts: number; el: () => HTMLElement }[] = [];
    for (const msg of meeting.messages) {
      const key = `${msg.kind}|${msg.text.length}|${msg.interrupted ? 1 : 0}|${msg.blind ? 1 : 0}|${msg.model ?? ''}|${(msg.attachments ?? []).join(',')}`;
      items.push({
        ts: msg.ts,
        el: () => {
          let entry = rendered.get(msg.id);
          if (!entry || entry.key !== key) {
            entry = { key, el: messageEl(msg) };
            rendered.set(msg.id, entry);
          }
          return entry.el;
        },
      });
    }
    // Alignment maps sit in the chat: after the last speech of their round, and after the conclusion.
    const after = alignmentAnchors();
    for (const [i, msg] of meeting.messages.entries()) {
      for (const stage of after.get(msg.id) ?? []) {
        items.push({ ts: msg.ts + 0.001 * (i + 1), el: () => alignEl(stage) ?? h('span', { class: 'hidden' }) });
      }
    }
    for (const n of notices) items.push({ ts: n.ts, el: () => noticeEl(n) });
    items.sort((a, b) => a.ts - b.ts);
    nodes.push(...items.map((x) => x.el()));
  }
  els.list.replaceChildren(...nodes);
  if (live && meeting.messages.some((x) => x.id === live!.messageId)) {
    live = undefined;
    renderLive();
  }
  if (stick) scrollToBottom();
}

// ---------------------------------------------------------------- alignment, in the chat

const alignCache = new Map<string, { key: string; el: HTMLElement | null }>();

/** Which message each stage's map follows. */
function alignmentAnchors(): Map<string, string[]> {
  const m = meeting!;
  const out = new Map<string, string[]>();
  const stages = new Set([...(m.alignment ?? []).map((x) => x.stage), ...(session?.analyzing ?? [])]);
  const isAi = (id: string) => participantById(id)?.kind === 'ai';
  for (const stage of stages) {
    let anchor: MeetingMessage | undefined;
    if (stage === 'final') anchor = [...m.messages].reverse().find((x) => x.kind === 'conclusion');
    else {
      const r = Number(stage.slice(1));
      anchor = [...m.messages].reverse().find((x) => x.round === r && x.kind === 'speech' && isAi(x.speakerId));
    }
    if (!anchor) continue;
    out.set(anchor.id, [...(out.get(anchor.id) ?? []), stage]);
  }
  return out;
}

function alignEl(stage: string): HTMLElement | null {
  const m = meeting!;
  const s = m.alignment?.find((x) => x.stage === stage);
  const width = els?.list.clientWidth ?? 600;
  alignWidth = width;
  const key = [
    s ? `${s.ts}:${s.error ?? ''}` : '',
    (session?.analyzing ?? []).includes(stage) ? 'busy' : '',
    stage === 'final' ? (m.alignment ?? []).map((x) => x.ts).join(',') : '',
    // The position record counts answer letters from the turns, so new turns can change the card.
    m.messages.length,
    m.participants.map((p) => p.name + p.color).join(','),
    stage === 'final' ? Math.round(width / 40) : 0,
  ].join('|');
  const hit = alignCache.get(stage);
  if (hit && hit.key === key) return hit.el;
  const ctx: AlignContext = { meeting: m, session, participantById };
  const el = stageCard(stage, ctx, alignDeps, width);
  // Keep folds the way the user left them.
  const old = hit?.el?.querySelectorAll('details');
  el?.querySelectorAll('details').forEach((d, i) => {
    const o = old?.[i];
    if (o) d.open = o.open;
  });
  alignCache.set(stage, { key, el });
  return el;
}

let liveFrame = 0;
function scheduleLive(): void {
  if (liveFrame) return;
  liveFrame = requestAnimationFrame(() => {
    liveFrame = 0;
    renderLive();
  });
}

function renderLive(): void {
  if (!els) return;
  const stick = isNearBottom();
  if (!live) {
    els.liveSlot.replaceChildren();
    renderActivity();
    return;
  }
  const p = participantById(live.participantId);
  const tag = live.kind === 'conclusion' ? 'Writing the conclusion' : live.kind === 'closing' ? 'Closing statement' : null;
  els.liveSlot.replaceChildren(
    h(
      'article',
      { class: 'msg ai live', style: { '--c': p?.color ?? '#888888' } },
      speakerLine(p, [seatBadge(p), tag ? h('span', { class: 'tag' }, tag) : null], true),
      live.text ? h('div', { class: 'text md streaming', html: md(live.text) }) : null,
    ),
  );
  renderActivity();
  if (stick) scrollToBottom();
}

// ===================================================================== sending

function startMeeting(text: string): string | void {
  const m = meeting!;
  if (text.trim()) m.agenda = text.trim();
  const errors = validateMeeting(m, providers);
  if (errors.length) {
    const actions: Notice['actions'] = [];
    if (!aiList().length) {
      const first = providers.find((p) => p.available);
      if (first) actions.push({ label: `Seat ${seatName(first, first.id, first.suggestedModel)}`, icon: 'plus', run: () => addInvitee(first.id), primary: true });
      if (providers.filter((p) => p.available).length > 1) actions.push({ label: 'One of each', icon: 'users', run: seatOneOfEach });
    }
    actions.push({ label: 'Invitees', icon: 'users', run: () => openPop('invitees') });
    if (m.agenda.trim() && aiList().length) actions.unshift({ label: 'Start meeting', icon: 'play', run: () => startMeeting(''), primary: true });
    draftChanged();
    notice(errors.map((e) => `- ${e}`).join('\n'), 'error', { actions });
    return;
  }
  if (!m.title.trim()) m.title = displayTitle(m);
  flushDraft();
  post({ type: 'start', meeting: m });
}

function submit(): void {
  if (!els || !meeting) return;
  const raw = els.ta.value;
  const text = raw.trim();
  if (text.startsWith('/')) {
    remember(text);
    setText('');
    closeMenu();
    // A command may open a window of its own; close the old one first.
    if (pop) closePop();
    runCommand(text);
    return;
  }
  // Sending closes every window and menu, so nothing open is left over from before the prompt.
  if (isDraft() ? !text && !meeting.agenda.trim() : !text && !outgoing.length) return;
  closeMenu();
  if (pop) closePop();
  if (isDraft()) {
    if (text) remember(text);
    setText('');
    startMeeting(text);
    renderAll();
    return;
  }
  remember(text);
  post({ type: 'send', text, attachments: outgoing.length ? outgoing : undefined });
  outgoing = [];
  setText('');
  renderChips();
  renderToolbar();
}

function remember(text: string): void {
  if (text && sent[sent.length - 1] !== text) sent.push(text);
  sentIndex = -1;
}

function setText(text: string): void {
  if (!els) return;
  els.ta.value = text;
  autoGrow(els.ta);
  saveText();
  renderToolbar();
}

// ---------------------------------------------------------------- unsent text survives reloads

function savedText(): string {
  const st = vscode.getState() as { texts?: Record<string, string> } | undefined;
  return (meeting && st?.texts?.[meeting.id]) || '';
}

let saveTimer = 0;
function saveText(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!meeting || !els) return;
    const st = (vscode.getState() as { texts?: Record<string, string> } | undefined) ?? {};
    const texts = { ...(st.texts ?? {}) };
    if (els.ta.value) texts[meeting.id] = els.ta.value;
    else delete texts[meeting.id];
    vscode.setState({ ...st, texts });
  }, 250);
}

// ---------------------------------------------------------------- composer: keys, menus, drop and paste

const menu = { open: false, items: [] as MenuItem[], index: 0, mode: 'slash' as 'slash' | 'mention', mentionStart: 0, mentions: [] as Participant[] };

function setupComposer(ta: HTMLTextAreaElement, box: HTMLElement, root: HTMLElement): void {
  ta.addEventListener('input', () => {
    autoGrow(ta);
    saveText();
    updateMenu();
    renderToolbar();
  });
  ta.addEventListener('click', updateMenu);
  ta.addEventListener('keydown', (e) => {
    if (menu.open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = menu.mode === 'slash' ? menu.items.length : menu.mentions.length;
        menu.index = (menu.index + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        renderMenu();
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
        e.preventDefault();
        chooseMenu(e.key === 'Enter');
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        closeMenu();
        return;
      }
    }
    if (e.key === 'Escape') {
      if (pop) {
        e.preventDefault();
        closePop();
        return;
      }
      if (session?.running) {
        e.preventDefault();
        post({ type: 'stop' });
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submit();
      return;
    }
    // Up and down walk through what you sent, when the caret is at the edge.
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && sent.length && !e.shiftKey) {
      const atStart = ta.selectionStart === 0 && ta.selectionEnd === 0;
      const atEnd = ta.selectionStart === ta.value.length;
      if (e.key === 'ArrowUp' && atStart && (!ta.value || sentIndex >= 0)) {
        e.preventDefault();
        sentIndex = sentIndex < 0 ? sent.length - 1 : Math.max(0, sentIndex - 1);
        setText(sent[sentIndex]);
        ta.setSelectionRange(0, 0);
      } else if (e.key === 'ArrowDown' && atEnd && sentIndex >= 0) {
        e.preventDefault();
        sentIndex = sentIndex + 1 < sent.length ? sentIndex + 1 : -1;
        setText(sentIndex >= 0 ? sent[sentIndex] : '');
      }
    }
  });
  ta.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement !== ta) closeMenu();
  }, 150));
  box.addEventListener('mousedown', (e) => {
    // Clicking the empty part of the box puts the caret in the text.
    if (e.target === box) {
      e.preventDefault();
      ta.focus();
    }
  });

  // Pasted files are attached; pasted text, however long, goes into the box as text.
  ta.addEventListener('paste', (e) => {
    const data = e.clipboardData;
    if (!data?.files.length) return;
    e.preventDefault();
    void readFiles([...data.files]);
  });

  let depth = 0;
  root.addEventListener('dragenter', (e) => {
    if (!hasDropData(e)) return;
    depth++;
    root.classList.add('dropping');
  });
  root.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1);
    if (!depth) root.classList.remove('dropping');
  });
  root.addEventListener('dragover', (e) => {
    if (!hasDropData(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  root.addEventListener('drop', (e) => {
    depth = 0;
    root.classList.remove('dropping');
    const dt = e.dataTransfer;
    if (!dt) return;
    e.preventDefault();
    const uriList = dt.getData('application/vnd.code.uri-list') || dt.getData('text/uri-list');
    const uris = uriList
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'));
    if (uris.length) {
      post({ type: 'attachUris', uris });
      return;
    }
    if (dt.files.length) {
      void readFiles([...dt.files]);
      return;
    }
    const text = dt.getData('text/plain');
    if (text) {
      const ta2 = els!.ta;
      ta2.setRangeText(text, ta2.selectionStart, ta2.selectionEnd, 'end');
      autoGrow(ta2);
      renderToolbar();
    }
  });
}

function hasDropData(e: DragEvent): boolean {
  const types = [...(e.dataTransfer?.types ?? [])];
  return types.includes('Files') || types.includes('text/uri-list') || types.includes('application/vnd.code.uri-list');
}

async function readFiles(files: File[]): Promise<void> {
  const ok: Attachment[] = [];
  const skipped: string[] = [];
  for (const f of files) {
    try {
      const text = await f.text();
      if (text.slice(0, 8000).includes('\u0000')) {
        skipped.push(`${f.name} (binary)`);
        continue;
      }
      ok.push({ name: f.name, path: '', content: text.slice(0, MAX_ATTACHMENT_CHARS), truncated: text.length > MAX_ATTACHMENT_CHARS || undefined });
    } catch {
      skipped.push(f.name);
    }
  }
  addAttachments(ok);
  if (skipped.length) toast(`Not attached: ${skipped.join(', ')}. Only text files can be attached.`, 'error');
}

function autoGrow(ta: HTMLTextAreaElement, max = 240): void {
  ta.style.height = 'auto';
  const border = ta.offsetHeight - ta.clientHeight;
  ta.style.height = `${Math.min(ta.scrollHeight + border, max)}px`;
}

function growAll(root: ParentNode): void {
  root.querySelectorAll<HTMLTextAreaElement>('textarea.grow-ta').forEach((t) => autoGrow(t, 260));
}

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t instanceof HTMLTextAreaElement && t.classList.contains('grow-ta')) autoGrow(t, 260);
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && meetingsPage) {
    e.preventDefault();
    if (selecting) {
      selecting = undefined;
      renderMeetings(false);
    } else closeMeetingsPage();
    return;
  }
  if (e.key === 'Escape' && pop && document.activeElement !== els?.ta) {
    closePop();
    els?.ta.focus();
  }
});

let alignFrame = 0;
let alignWidth = 0;
window.addEventListener('resize', () => {
  if (alignFrame || isDraft()) return;
  alignFrame = requestAnimationFrame(() => {
    alignFrame = 0;
    // The evolution chart is drawn to the chat's width.
    if (Math.abs((els?.list.clientWidth ?? 0) - alignWidth) > 40) renderTranscript();
  });
});

function updateMenu(): void {
  if (!els) return;
  const ta = els.ta;
  const value = ta.value;
  const pos = ta.selectionStart ?? value.length;
  if (value.startsWith('/') && !value.includes('\n')) {
    const { items } = suggestions(COMMANDS, value.slice(0, pos));
    if (!items.length) return closeMenu();
    if (menu.mode !== 'slash' || !menu.open) menu.index = 0;
    menu.mode = 'slash';
    menu.items = items.slice(0, 60);
    menu.index = Math.min(menu.index, menu.items.length - 1);
    menu.open = true;
    renderMenu();
    return;
  }
  const m = /(^|\s)@([\p{L}\p{N}._-]*)$/u.exec(value.slice(0, pos));
  if (m) {
    const q = m[2].toLowerCase();
    const items = aiList()
      .filter((p) => p.name.toLowerCase().includes(q))
      .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)));
    if (items.length) {
      if (menu.mode !== 'mention' || !menu.open) menu.index = 0;
      menu.mode = 'mention';
      menu.mentions = items;
      menu.index = Math.min(menu.index, items.length - 1);
      menu.mentionStart = pos - m[2].length - 1;
      menu.open = true;
      renderMenu();
      return;
    }
  }
  closeMenu();
}

function renderMenu(): void {
  if (!els) return;
  els.menu.classList.toggle('hidden', !menu.open);
  if (!menu.open) return;
  if (pop) closePop();
  if (menu.mode === 'mention') {
    els.menu.replaceChildren(
      ...menu.mentions.map((p, i) =>
        h(
          'div',
          {
            class: `menu-item${i === menu.index ? ' active' : ''}`,
            role: 'option',
            onmousedown: (e: Event) => {
              e.preventDefault();
              menu.index = i;
              chooseMenu(false);
            },
          },
          h('span', { class: 'dot', style: { '--pc': p.color } }),
          h('span', { class: 'menu-label' }, p.name),
          h('span', { class: 'menu-detail' }, p.role),
        ),
      ),
    );
  } else {
    els.menu.replaceChildren(
      ...menu.items.map((it, i) =>
        h(
          'div',
          {
            class: `menu-item${i === menu.index ? ' active' : ''}${it.kind === 'run' ? ' run' : ''}`,
            role: 'option',
            onmousedown: (e: Event) => {
              e.preventDefault();
              menu.index = i;
              chooseMenu(true);
            },
          },
          it.color ? h('span', { class: 'dot', style: { '--pc': it.color } }) : null,
          h('span', { class: `menu-label${it.kind === 'command' ? ' mono' : ''}` }, it.label),
          it.detail ? h('span', { class: 'menu-detail' }, it.detail) : null,
        ),
      ),
    );
  }
  els.menu.querySelector('.menu-item.active')?.scrollIntoView({ block: 'nearest' });
}

/** Takes the highlighted suggestion. With run, a finished command runs too. */
function chooseMenu(run: boolean): void {
  if (!els || !menu.open) return;
  const ta = els.ta;
  if (menu.mode === 'mention') {
    const p = menu.mentions[menu.index];
    const pos = ta.selectionStart ?? ta.value.length;
    ta.value = `${ta.value.slice(0, menu.mentionStart)}@${p.name} ${ta.value.slice(pos)}`;
    const caret = menu.mentionStart + p.name.length + 2;
    ta.setSelectionRange(caret, caret);
    closeMenu();
    autoGrow(ta);
    renderToolbar();
    return;
  }
  const it = menu.items[menu.index];
  if (!it) return;
  const before = ta.value.slice(0, ta.selectionStart ?? ta.value.length);
  const parsed = parse(COMMANDS, before);
  if (it.kind === 'run') {
    submit();
    return;
  }
  if (it.kind === 'command') {
    const cmd = it.cmd!;
    const needsArgs = (cmd.args ?? []).length > 0;
    const exact = parsed.name.toLowerCase() === cmd.name;
    if (run && (!needsArgs || (cmd.args ?? []).every((a) => a.optional)) && (exact || !needsArgs)) {
      setText(`/${cmd.name}`);
      submit();
      return;
    }
    setText(`/${cmd.name}${needsArgs ? ' ' : ''}`);
    ta.focus();
    updateMenu();
    return;
  }
  // An argument value.
  const next = `${ta.value.slice(0, parsed.partialStart)}${it.value} `;
  setText(next);
  ta.setSelectionRange(next.length, next.length);
  const cmd = parsed.cmd;
  const last = !cmd || parsed.index >= (cmd.args?.length ?? 0) - 1;
  if (run && last) {
    submit();
    return;
  }
  updateMenu();
}

function closeMenu(): void {
  menu.open = false;
  menu.index = 0;
  els?.menu.classList.add('hidden');
}

// ===================================================================== go

post({ type: 'ready' });
