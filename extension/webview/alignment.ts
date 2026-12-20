// The Alignment view: how far the members' positions overlap, round by round
// and after the conclusion. Charts are plain SVG and HTML; every value is also
// printed (in a cell, a label or the stage buttons), so tooltips only add detail.

import {
  countText,
  participantName,
  positionRecord,
  recordStageName,
  recordSummary,
  sourceText,
  switchCountText,
  switchText,
  type PositionRecord,
  type RecordStage,
} from '../src/shared/record';
import { bandText, RELIABILITY_CAVEAT, RELIABILITY_TESTED, reliabilityLabel, reliabilityText, type ReliabilityLabel } from '../src/shared/reliability';
import type { AlignmentSnapshot, Meeting, Participant, SessionState, WebviewToHost } from '../src/shared/types';

type Child = Node | string | null | undefined | false;
type H = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: (Child | Child[])[]
) => HTMLElementTagNameMap[K];

export interface AlignDeps {
  h: H;
  avatar(p: Participant | undefined): HTMLElement;
  button(label: string, icon: string | null, onclick: () => void, opts?: { kind?: 'primary' | 'secondary' | 'ghost'; small?: boolean; title?: string }): HTMLButtonElement;
  post(msg: WebviewToHost): void;
  /** Scroll the chat to a turn and highlight it. */
  jump?(messageId: string): void;
}

const SVG = 'http://www.w3.org/2000/svg';
/** Categorical slots for positions; past eight, positions share a neutral gray rather than a made-up hue. */
const GROUP_SLOTS = 8;

let tip: HTMLElement | undefined;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...children: (SVGElement | string)[]): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of children) el.append(c);
  return el;
}

export function stageName(s: { stage: string; round: number }, short = false): string {
  if (s.stage === 'final') return 'Final';
  return short ? `R${s.round}` : `Round ${s.round}`;
}

function stageLong(stage: string): string {
  return stage === 'final' ? 'the final positions' : `round ${stage.slice(1)}`;
}

/** Position keys in order of first appearance, so a position keeps its color all meeting. */
function groupOrder(snaps: AlignmentSnapshot[]): Map<string, { index: number; label: string }> {
  const order = new Map<string, { index: number; label: string }>();
  for (const s of snaps) {
    for (const g of s.groups) {
      const known = order.get(g.key);
      if (known) known.label = g.label;
      else order.set(g.key, { index: order.size, label: g.label });
    }
  }
  return order;
}

function groupColor(order: Map<string, { index: number }>, key: string | null): string {
  const i = key ? order.get(key)?.index : undefined;
  return i === undefined || i >= GROUP_SLOTS ? 'var(--g-other)' : `var(--g${i + 1})`;
}

/** Stages that have been spoken in but not mapped yet. */
function missingStages(m: Meeting, s: SessionState | undefined): string[] {
  const have = new Set((m.alignment ?? []).filter((x) => !x.error).map((x) => x.stage));
  const busy = new Set(s?.analyzing ?? []);
  const ais = new Set(m.participants.filter((p) => p.kind === 'ai').map((p) => p.id));
  const out: string[] = [];
  for (let r = 1; r <= m.round; r++) {
    if (r === m.round && s?.running && s.phase === 'discussion') continue;
    const st = `r${r}`;
    if (have.has(st) || busy.has(st)) continue;
    if (m.messages.some((x) => x.round === r && x.kind === 'speech' && ais.has(x.speakerId))) out.push(st);
  }
  if (m.status === 'concluded' && !have.has('final') && !busy.has('final') && m.messages.some((x) => x.kind === 'conclusion')) out.push('final');
  return out;
}

// ---------------------------------------------------------------- tooltip

function tooltip(): HTMLElement {
  if (!tip || !tip.isConnected) {
    tip = document.createElement('div');
    tip.className = 'viz-tip';
    tip.setAttribute('role', 'tooltip');
    document.body.append(tip);
  }
  return tip;
}

/** Value first and strong, then what it is; text only (labels come from model output). */
function showTip(anchor: { x: number; y: number }, value: string, label: string, detail?: string): void {
  const t = tooltip();
  const v = document.createElement('div');
  v.className = 'viz-tip-value';
  v.textContent = value;
  const l = document.createElement('div');
  l.className = 'viz-tip-label';
  l.textContent = label;
  t.replaceChildren(v, l);
  if (detail) {
    const d = document.createElement('div');
    d.className = 'viz-tip-detail';
    d.textContent = detail;
    t.append(d);
  }
  t.classList.add('on');
  const w = t.offsetWidth;
  const hgt = t.offsetHeight;
  const x = Math.min(window.innerWidth - w - 8, Math.max(8, anchor.x - w / 2));
  const y = anchor.y - hgt - 10 < 8 ? anchor.y + 14 : anchor.y - hgt - 10;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
}

function hideTip(): void {
  tip?.classList.remove('on');
}

function bindTip(el: Element, content: () => [string, string, string?]): void {
  const show = () => {
    const r = el.getBoundingClientRect();
    const [v, l, d] = content();
    showTip({ x: r.left + r.width / 2, y: r.top }, v, l, d);
  };
  el.addEventListener('pointerenter', show);
  el.addEventListener('focus', show);
  el.addEventListener('pointerleave', hideTip);
  el.addEventListener('blur', hideTip);
}

// ---------------------------------------------------------------- view

export interface AlignContext {
  meeting: Meeting;
  session: SessionState | undefined;
  participantById(id: string): Participant | undefined;
}

function consensusCard(ok: AlignmentSnapshot[], width: number, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const pts = ok.filter((x) => x.consensus !== undefined);
  const last = pts.at(-1)!;
  const first = pts[0];
  const delta = pts.length > 1 ? last.consensus! - first.consensus! : 0;
  const trend =
    pts.length < 2
      ? `${stageName(last)}`
      : `${stageName(last)} · ${delta === 0 ? 'unchanged' : `${delta > 0 ? 'up' : 'down'} ${Math.abs(delta)}`} since ${stageName(first).toLowerCase()}`;

  const H = 176;
  const pad = { top: 14, right: 44, bottom: 30, left: 34 };
  const pw = width - pad.left - pad.right;
  const ph = H - pad.top - pad.bottom;
  const x = (i: number) => pad.left + (pts.length === 1 ? pw / 2 : (pw * i) / (pts.length - 1));
  const y = (v: number) => pad.top + ph - (ph * v) / 100;

  const chart = svg('svg', { width, height: H, viewBox: `0 0 ${width} ${H}`, class: 'trend', role: 'img', 'aria-label': `Consensus by stage: ${pts.map((p) => `${stageName(p)} ${p.consensus}`).join(', ')}` });
  for (const v of [0, 50, 100]) {
    chart.append(svg('line', { x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v), class: v === 0 ? 'axis' : 'grid' }));
    chart.append(svg('text', { x: pad.left - 8, y: y(v) + 4, 'text-anchor': 'end', class: 'tick' }, String(v)));
  }
  pts.forEach((p, i) => chart.append(svg('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', class: 'tick' }, stageName(p))));
  if (pts.length > 1) {
    chart.append(svg('path', { d: pts.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.consensus!)}`).join(' '), class: 'line' }));
  }
  const cross = svg('line', { x1: 0, x2: 0, y1: pad.top, y2: pad.top + ph, class: 'crosshair' });
  chart.append(cross);
  const marks = pts.map((p, i) => {
    const c = svg('circle', { cx: x(i), cy: y(p.consensus!), r: 4, class: 'marker', tabindex: 0, 'aria-label': `${stageName(p)}: consensus ${p.consensus}` });
    chart.append(c);
    return c;
  });
  // Direct label on the latest value only.
  chart.append(svg('text', { x: x(pts.length - 1) + 10, y: y(last.consensus!) + 4, class: 'value-label' }, String(last.consensus)));

  const show = (i: number) => {
    const p = pts[i];
    cross.setAttribute('x1', String(x(i)));
    cross.setAttribute('x2', String(x(i)));
    cross.classList.add('on');
    marks.forEach((mk, j) => mk.classList.toggle('hot', j === i));
    const r = chart.getBoundingClientRect();
    showTip({ x: r.left + x(i), y: r.top + y(p.consensus!) }, `${p.consensus} / 100`, `Consensus · ${stageName(p)}`, p.summary || undefined);
  };
  const hide = () => {
    cross.classList.remove('on');
    marks.forEach((mk) => mk.classList.remove('hot'));
    hideTip();
  };
  // The whole plot is the hit area: the crosshair snaps to the nearest stage.
  const hit = svg('rect', { x: pad.left - 12, y: 0, width: pw + 24, height: H - pad.bottom + 6, class: 'hit' });
  hit.addEventListener('pointermove', (e) => {
    const r = chart.getBoundingClientRect();
    const px = (e as PointerEvent).clientX - r.left;
    let best = 0;
    pts.forEach((_, i) => {
      if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i;
    });
    show(best);
  });
  hit.addEventListener('pointerleave', hide);
  chart.insertBefore(hit, marks[0]);
  marks.forEach((mk, i) => {
    mk.addEventListener('focus', () => show(i));
    mk.addEventListener('blur', hide);
  });

  return h(
    'section',
    { class: 'viz-card' },
    h('div', { class: 'viz-title' }, h('h3', null, 'Consensus'), h('span', { class: 'muted' }, 'Mean agreement between every pair of members, 0–100')),
    h('div', { class: 'stat' }, h('span', { class: 'stat-value' }, String(last.consensus)), h('span', { class: 'stat-sub' }, trend)),
    chart,
  );
}

// ---------------------------------------------------------------- positions by stage

function positionsCard(snaps: AlignmentSnapshot[], order: Map<string, { index: number; label: string }>, ctx: AlignContext, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const people = ctx.meeting.participants.filter((p) => snaps.some((s) => s.positions.some((x) => x.participantId === p.id)));
  const legend =
    order.size > 1
      ? h(
          'div',
          { class: 'legend' },
          ...[...order.entries()].map(([k, g]) =>
            h('span', { class: 'legend-item' }, h('span', { class: 'legend-swatch', style: { '--g': groupColor(order, k) } }), g.label),
          ),
        )
      : null;

  const headRow = h(
    'tr',
    null,
    h('th', { class: 'who' }, 'Member'),
    ...snaps.map((s) =>
      h('th', { class: s.stage === 'final' ? 'final' : '' }, stageName(s), s.error ? h('span', { class: 'th-note' }, ' · not mapped') : null),
    ),
  );
  const rows = people.map((p) => {
    let prev: string | null | undefined;
    const cells = snaps.map((s) => {
      if (s.error) return h('td', { class: 'pos none' }, '—');
      const pos = s.positions.find((x) => x.participantId === p.id);
      if (!pos?.group) {
        prev = undefined;
        return h('td', { class: 'pos none' }, 'No position');
      }
      const label = s.groups.find((g) => g.key === pos.group)?.label ?? pos.group;
      const moved = prev !== undefined && prev !== pos.group;
      prev = pos.group;
      const cell = h(
        'td',
        { class: 'pos', style: { '--g': groupColor(order, pos.group) }, tabindex: 0 },
        h('div', { class: 'pos-label' }, label),
        h(
          'div',
          { class: 'pos-meta' },
          pos.confidence !== undefined ? h('span', null, `${pos.confidence}% sure`) : null,
          moved ? h('span', { class: 'moved' }, 'switched') : null,
        ),
      );
      bindTip(cell, () => [
        pos.confidence !== undefined ? `${pos.confidence}% sure` : label,
        `${p.name} · ${stageName(s)}`,
        pos.stance || label,
      ]);
      return cell;
    });
    return h('tr', null, h('th', { class: 'who', scope: 'row' }, deps.avatar(p), h('span', { class: 'who-name', title: p.name }, p.name)), ...cells);
  });

  return h(
    'section',
    { class: 'viz-card' },
    h('div', { class: 'viz-title' }, h('h3', null, 'Positions by stage'), h('span', { class: 'muted' }, 'Same color, same position: that is where their thinking overlaps')),
    legend,
    // In a narrow sidebar the table scrolls sideways rather than squeezing the labels.
    h(
      'div',
      { class: 'table-scroll' },
      h('table', { class: 'positions', style: { 'min-width': `${172 + snaps.length * 120}px` } }, h('thead', null, headRow), h('tbody', null, ...rows)),
    ),
  );
}

// ---------------------------------------------------------------- stage selector

// ---------------------------------------------------------------- one stage in detail

function stageDetail(s: AlignmentSnapshot, order: Map<string, { index: number; label: string }>, ctx: AlignContext, deps: AlignDeps): HTMLElement[] {
  const { h } = deps;
  if (s.error) {
    return [
      h(
        'section',
        { class: 'viz-card failed' },
        h('div', { class: 'viz-title' }, h('h3', null, `${stageName(s)} couldn't be mapped`)),
        h('p', { class: 'muted' }, s.error),
        deps.button('Try again', 'refresh', () => deps.post({ type: 'analyze', stage: s.stage }), { small: true }),
      ),
    ];
  }
  const out: HTMLElement[] = [];
  const placed = s.positions.filter((x) => x.group).map((x) => ctx.participantById(x.participantId)).filter((p): p is Participant => !!p);
  const score = (a: string, b: string) => s.agreement.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))?.score;
  const stanceOf = (id: string) => s.positions.find((x) => x.participantId === id);
  const labelOf = (key: string | null | undefined) => s.groups.find((g) => g.key === key)?.label ?? '';

  const matrix = h('table', { class: 'matrix' });
  matrix.append(
    h(
      'tr',
      null,
      h('th'),
      ...placed.map((p) => h('th', { class: 'col', title: p.name }, deps.avatar(p), h('span', { class: 'col-name' }, p.name.split(/\s+/)[0]))),
    ),
  );
  for (const a of placed) {
    const tr = h('tr', null, h('th', { class: 'who', scope: 'row' }, deps.avatar(a), h('span', { class: 'who-name', title: a.name }, a.name)));
    for (const b of placed) {
      if (a.id === b.id) {
        tr.append(h('td', { class: 'self', 'aria-label': 'same person' }));
        continue;
      }
      const v = score(a.id, b.id);
      if (v === undefined) {
        tr.append(h('td', { class: 'empty' }, '—'));
        continue;
      }
      const mix = Math.round(8 + v * 0.82);
      const td = h('td', { class: `heat${mix >= 55 ? ' dark' : ''}`, style: { '--mix': `${mix}%` }, tabindex: 0 }, String(v));
      bindTip(td, () => {
        const sa = stanceOf(a.id);
        const sb = stanceOf(b.id);
        const same = sa?.group && sa.group === sb?.group;
        return [
          `${v} / 100`,
          `${a.name} and ${b.name}${same ? ` · both: ${labelOf(sa.group)}` : ''}`,
          `${a.name}: ${sa?.stance || labelOf(sa?.group)}\n${b.name}: ${sb?.stance || labelOf(sb?.group)}`,
        ];
      });
      tr.append(td);
    }
    matrix.append(tr);
  }

  const groupsLine = h(
    'div',
    { class: 'stage-groups' },
    ...s.groups.map((g) => {
      const names = s.positions.filter((x) => x.group === g.key).map((x) => ctx.participantById(x.participantId)?.name ?? '?');
      return h(
        'div',
        { class: 'stage-group', style: { '--g': groupColor(order, g.key) } },
        h('span', { class: 'pos-label' }, g.label),
        h('span', { class: 'muted' }, names.join(', ')),
      );
    }),
  );

  out.push(
    h(
      'section',
      { class: 'viz-card' },
      h(
        'div',
        { class: 'viz-title' },
        h('h3', null, `Who agrees with whom · ${stageName(s)}`),
        s.consensus !== undefined ? h('span', { class: 'muted' }, `Consensus ${s.consensus}`) : null,
      ),
      s.summary ? h('p', { class: 'summary' }, s.summary) : null,
      groupsLine,
      placed.length > 1
        ? h(
            'div',
            { class: 'matrix-wrap' },
            h('div', { class: 'table-scroll' }, matrix),
            h(
              'div',
              { class: 'scale' },
              h('span', null, '0 opposed'),
              h('span', { class: 'scale-bar' }),
              h('span', null, '100 same view'),
            ),
          )
        : h('p', { class: 'muted' }, 'Only one member had taken a position, so there are no pairs to compare.'),
    ),
  );

  if (s.decision?.length) {
    out.push(
      h(
        'section',
        { class: 'viz-card' },
        h(
          'div',
          { class: 'viz-title' },
          h('h3', null, 'Agreement with the decision'),
          h('span', { class: 'muted' }, 'How closely each final position matches the conclusion, 0–100'),
        ),
        h(
          'div',
          { class: 'meters' },
          ...s.decision.map((d) => {
            const p = ctx.participantById(d.participantId);
            const row = h(
              'div',
              { class: 'meter', tabindex: 0 },
              h('span', { class: 'meter-name' }, deps.avatar(p), h('span', { class: 'meter-who', title: p?.name }, p?.name ?? '?')),
              h('span', { class: 'meter-track' }, h('span', { class: 'meter-fill', style: { width: `${Math.max(d.score, 1)}%` } })),
              h('span', { class: 'meter-value' }, String(d.score)),
            );
            bindTip(row, () => [`${d.score} / 100`, `${p?.name ?? '?'} and the decision`, stanceOf(d.participantId)?.stance || undefined]);
            return row;
          }),
        ),
      ),
    );
  }
  return out;
}

// ---------------------------------------------------------------- position record

/** One stage's counts, beside the chair's consensus: "2 of 3 answered B · 1 switched", and where they come from. */
function recordLine(rs: RecordStage, rec: PositionRecord, ctx: AlignContext, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const name = participantName(ctx.meeting);
  const exact = rec.source === 'letters';
  const el = h(
    'div',
    { class: 'ac-record', tabindex: 0 },
    h('span', { class: 'ac-record-icon', 'aria-hidden': 'true' }),
    h('strong', null, countText(rs, rec.source)),
    switchCountText(rs) ? h('span', null, ` · ${switchCountText(rs)}`) : null,
    h('span', { class: `ac-source${exact ? ' exact' : ''}` }, exact ? 'exact' : 'estimate'),
  );
  bindTip(el, () => [
    countText(rs, rec.source),
    `Position record · ${sourceText(rec.source)}`,
    rs.switches.length ? rs.switches.map((x) => switchText(x, rec, name)).join('\n') : 'Nobody switched at this stage.',
  ]);
  return el;
}

/** The whole record, on the final card: each stage's counts, and every switch with a link to its turn. */
function recordCard(rec: PositionRecord, ctx: AlignContext, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const name = participantName(ctx.meeting);
  const exact = rec.source === 'letters';
  const rows = rec.stages.map((s) =>
    h(
      'li',
      { class: 'rec-stage' },
      h('span', { class: 'rec-when' }, recordStageName(s.stage), s.blind ? h('span', { class: 'tag' }, 'blind') : null),
      h('span', { class: 'rec-count' }, countText(s, rec.source)),
      s.switches.length
        ? h(
            'ul',
            { class: 'rec-switches' },
            ...s.switches.map((x) => {
              const text = switchText(x, rec, name);
              const p = ctx.participantById(x.participantId);
              return h(
                'li',
                null,
                deps.avatar(p),
                x.messageId && deps.jump
                  ? h('button', { class: 'linkish', type: 'button', title: 'Read the turn in which they switched', onclick: () => deps.jump!(x.messageId!) }, text)
                  : h('span', null, text),
              );
            }),
          )
        : null,
    ),
  );
  let grid: HTMLElement | null = null;
  if (exact) {
    const people = ctx.meeting.participants.filter((p) => rec.stages.some((s) => s.positions.some((x) => x.participantId === p.id)));
    const switchedAt = (id: string, stage: string) => rec.stages.find((s) => s.stage === stage)?.switches.some((x) => x.participantId === id);
    grid = h(
      'div',
      { class: 'table-scroll' },
      h(
        'table',
        { class: 'rec-grid' },
        h('thead', null, h('tr', null, h('th', { class: 'who' }, 'Member'), ...rec.stages.map((s) => h('th', null, s.stage === 'final' ? 'Final' : `R${s.round}`)))),
        h(
          'tbody',
          null,
          ...people.map((p) =>
            h(
              'tr',
              null,
              h('th', { class: 'who', scope: 'row' }, deps.avatar(p), h('span', { class: 'who-name', title: p.name }, p.name)),
              ...rec.stages.map((s) => {
                const pos = s.positions.find((x) => x.participantId === p.id);
                return h('td', { class: switchedAt(p.id, s.stage) ? 'switched' : '' }, pos?.label ?? '—');
              }),
            ),
          ),
        ),
      ),
    );
  }
  return h(
    'section',
    { class: 'viz-card rec-card' },
    h(
      'div',
      { class: 'viz-title' },
      h('h3', null, 'Position record'),
      h('span', { class: 'muted' }, exact ? 'Exact: counted from the answer letters' : 'The chair’s estimate, from its maps: check it against the turns'),
    ),
    h('p', { class: 'rec-summary' }, recordSummary(rec)),
    grid,
    h('ol', { class: 'rec-stages' }, ...rows),
  );
}

/** The reliability label, on the final card: how often groups rated like this one were right in our tests. */
function reliabilityLine(label: ReliabilityLabel, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const el = h(
    'div',
    { class: 'ac-reliability', tabindex: 0 },
    h('span', { class: 'ac-reliability-icon', 'aria-hidden': 'true' }),
    h('strong', null, `Right in ${label.percent}% of our tests`),
    h('span', null, ` · groups the chair rated ${bandText(label)} (${label.band.right} of ${label.band.cases})`),
    h('span', { class: 'ac-source' }, 'tested on science multiple choice'),
  );
  bindTip(el, () => [
    `${label.percent}% right`,
    `Reliability label · 95% interval ${label.band.low}–${label.band.high}%`,
    `${reliabilityText(label)}\n${RELIABILITY_TESTED}\n${RELIABILITY_CAVEAT}`,
  ]);
  return el;
}

// ---------------------------------------------------------------- inline, in the chat

/**
 * One stage's map as a card in the chat: consensus, who holds which position,
 * the summary, and (folded) who agrees with whom. The final card also carries
 * agreement with the decision and how the meeting evolved.
 */
export function stageCard(stage: string, ctx: AlignContext, deps: AlignDeps, width: number): HTMLElement | null {
  const { h } = deps;
  const m = ctx.meeting;
  const snaps = m.alignment ?? [];
  const s = snaps.find((x) => x.stage === stage);
  const busy = (ctx.session?.analyzing ?? []).includes(stage);
  const round = stage === 'final' ? m.round : Number(stage.slice(1));
  const title = stage === 'final' ? 'Final alignment' : `Alignment after round ${round}`;
  const head = (...extra: (Node | null)[]) =>
    h('div', { class: 'ac-head' }, h('span', { class: 'ac-icon' }), h('span', { class: 'ac-title' }, title), ...extra);

  if (!s || busy) {
    if (!busy) return null;
    return h(
      'section',
      { class: 'align-card busy' },
      head(h('span', { class: 'align-busy' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), 'Mapping where everyone stands…')),
    );
  }
  if (s.error) {
    return h(
      'section',
      { class: 'align-card failed' },
      head(deps.button('Try again', 'refresh', () => deps.post({ type: 'analyze', stage }), { small: true })),
      h('p', { class: 'muted small' }, `Couldn't map ${stageLong(stage)}: ${s.error}`),
    );
  }

  const ok = snaps.filter((x) => !x.error);
  const order = groupOrder(ok);
  const prev = ok.filter((x) => x.ts < s.ts && x.stage !== s.stage).at(-1);
  const delta = prev?.consensus !== undefined && s.consensus !== undefined ? s.consensus - prev.consensus : undefined;
  const moved = (id: string, group: string | null) => {
    const before = prev?.positions.find((x) => x.participantId === id)?.group;
    return !!prev && before !== undefined && before !== group;
  };

  const consensus =
    s.consensus !== undefined
      ? h(
          'span',
          { class: 'ac-consensus', title: 'Consensus: the mean agreement between every pair of members, 0–100' },
          h('span', { class: 'ac-meter' }, h('span', { style: { width: `${Math.max(2, s.consensus)}%` } })),
          h('strong', null, String(s.consensus)),
          delta ? h('span', { class: `ac-delta ${delta > 0 ? 'up' : 'down'}` }, `${delta > 0 ? '+' : ''}${delta}`) : null,
        )
      : null;

  const groups = h(
    'div',
    { class: 'ac-groups' },
    ...s.groups.map((g) => {
      const members = s.positions.filter((x) => x.group === g.key);
      return h(
        'div',
        { class: 'ac-group', style: { '--g': groupColor(order, g.key) } },
        h('span', { class: 'ac-label' }, g.label),
        h(
          'span',
          { class: 'ac-members' },
          ...members.map((x) => {
            const p = ctx.participantById(x.participantId);
            const el = h(
              'span',
              { class: `ac-member${moved(x.participantId, x.group) ? ' moved' : ''}`, tabindex: 0 },
              deps.avatar(p),
              h('span', null, p?.name ?? '?'),
              x.confidence !== undefined ? h('span', { class: 'muted' }, `${x.confidence}%`) : null,
            );
            bindTip(el, () => [
              p?.name ?? '?',
              `${g.label}${moved(x.participantId, x.group) ? ' · switched position' : ''}`,
              x.stance || undefined,
            ]);
            return el;
          }),
        ),
      );
    }),
  );

  // The position record's counts stand beside the chair's consensus. On the final card they are
  // those of the final positions; when the record has no final stage (no closing statements), the last one.
  const rec = positionRecord(m);
  const recStage = rec?.stages.find((x) => x.stage === stage) ?? (stage === 'final' ? rec?.stages.at(-1) : undefined);
  const label = stage === 'final' ? reliabilityLabel(m) : undefined;
  const detail = h('details', { class: 'ac-more' }, h('summary', null, 'Who agrees with whom'), ...stageDetail(s, order, ctx, deps).filter((el) => !el.querySelector('.meters')));
  const card = h(
    'section',
    { class: `align-card${stage === 'final' ? ' final' : ''}` },
    head(consensus),
    rec && recStage ? recordLine(recStage, rec, ctx, deps) : null,
    label ? reliabilityLine(label, deps) : null,
    s.summary ? h('p', { class: 'ac-summary' }, s.summary) : null,
    groups,
  );

  if (s.decision?.length) {
    card.append(
      h(
        'div',
        { class: 'meters' },
        h('div', { class: 'mini-label' }, 'Agreement with the decision'),
        ...s.decision.map((d) => {
          const p = ctx.participantById(d.participantId);
          return h(
            'div',
            { class: 'meter' },
            h('span', { class: 'meter-name' }, deps.avatar(p), h('span', { class: 'meter-who', title: p?.name }, p?.name ?? '?')),
            h('span', { class: 'meter-track' }, h('span', { class: 'meter-fill', style: { width: `${Math.max(d.score, 1)}%` } })),
            h('span', { class: 'meter-value' }, String(d.score)),
          );
        }),
      ),
    );
  }
  card.append(detail);
  if (stage === 'final' && rec && rec.stages.length > 1) {
    card.append(h('details', { class: 'ac-more', open: true }, h('summary', null, 'Position record'), recordCard(rec, ctx, deps)));
  }
  if (stage === 'final' && ok.length > 1) {
    const plotWidth = Math.max(220, Math.min(880, width) - 60);
    const evolved = h('details', { class: 'ac-more', open: true }, h('summary', null, 'How the meeting evolved'));
    if (ok.some((x) => x.consensus !== undefined)) evolved.append(consensusCard(ok, plotWidth, deps));
    evolved.append(positionsCard(snaps, order, ctx, deps));
    card.append(evolved);
  }
  card.append(readingHelp(stage === 'final' && !!s.decision?.length, rec?.source, !!label, deps));
  return card;
}

/** "How to read this", folded: where the numbers come from and what they do and don't say. */
function readingHelp(withDecision: boolean, source: PositionRecord['source'] | undefined, withLabel: boolean, deps: AlignDeps): HTMLElement {
  const { h } = deps;
  const item = (label: string, text: string) => h('li', null, h('strong', null, label), ' ', text);
  return h(
    'details',
    { class: 'ac-more ac-help' },
    h('summary', null, 'How to read this'),
    h(
      'ul',
      null,
      item('An estimate, not a measurement.', 'The chair’s model reads the transcript after each round and judges where everyone stands. Treat the numbers as a summary to check against what was said.'),
      item('Positions.', 'Each position is one recommendation; the same color means the same position across cards. The % after a name is their confidence: what they said, or else the chair’s estimate from how firmly they argued.'),
      item('Agreement and consensus.', 'Two members score 100 when they recommend the same thing for the same reasons, about 50 when they partly overlap, 0 when they are opposed. Consensus is the average over every pair. As a rough guide: 80 or more is broad agreement, 50–80 partial, under 50 a real split.'),
      source
        ? item(
            'Position record.',
            source === 'letters'
              ? 'The line under the title counts who gave the same answer and who switched. Every member ended each turn with an answer letter, so these counts are exact, unlike the consensus beside them.'
              : 'The line under the title counts who holds the same position and who switched, from the chair’s map. With no answer letters to count, it is an estimate too: check it against the turns.',
          )
        : null,
      item(
        'switched.',
        'The member changed position since the previous stage. “To the position most others held” means they moved to the position most of the others held the stage before. That records the switch, not its cause (models also change answers with nobody to follow), so read their turn: what changed their mind is often the most useful part of the meeting.',
      ),
      withDecision
        ? item('Agreement with the decision.', 'How closely each member’s final position matches the conclusion, from 100 (fully) to 0 (opposed). Before acting, read the closing statement of anyone who scores low.')
        : null,
      withLabel
        ? item(
            'Reliability label.',
            `How often the group’s answer was right in our tests when the chair rated the final consensus in the same band. ${RELIABILITY_TESTED} The chair’s rating told right answers from wrong ones far better than counting who agreed. It is a share from past tests, not a guarantee: other models, other questions or a different chair may do better or worse. It is shown only for multiple-choice questions, never for open ones, which have no answer key.`,
          )
        : null,
      item('High consensus is not proof.', 'AI models tend to give way to each other, so a quick rise can be politeness rather than persuasion. A split that lasts shows where the decision rests on your own judgment.'),
    ),
  );
}

/** Stages that were spoken in but have no map, for a "Map them" prompt. */
export function unmappedStages(m: Meeting, s: SessionState | undefined): string[] {
  return missingStages(m, s);
}
