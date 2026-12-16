// The Alignment view: how far the members' positions overlap, round by round
// and after the conclusion. Charts are plain SVG and HTML; every value is also
// printed (in a cell, a label or the stage buttons), so tooltips only add detail.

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
}

const SVG = 'http://www.w3.org/2000/svg';
/** Categorical slots for positions; past eight, positions share a neutral gray rather than a made-up hue. */
const GROUP_SLOTS = 8;

let selected: string | undefined;
let lastKey = '';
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

/** Renders into root; skips the work when nothing it shows has changed. */
export function renderAlignment(root: HTMLElement, ctx: AlignContext, deps: AlignDeps, force = false): void {
  const { meeting: m, session: s } = ctx;
  const snaps = m.alignment ?? [];
  const width = root.clientWidth;
  const key = [
    snaps.map((x) => `${x.stage}:${x.ts}:${x.error ? 1 : 0}`).join(','),
    (s?.analyzing ?? []).join(','),
    m.status,
    m.round,
    s?.running ? 1 : 0,
    m.settings.chairId,
    m.participants.map((p) => p.name + p.color).join(','),
    width,
    selected,
  ].join('|');
  if (!force && key === lastKey) return;
  lastKey = key;
  hideTip();

  const { h } = deps;
  const ok = snaps.filter((x) => !x.error);
  if (!selected || !snaps.some((x) => x.stage === selected)) selected = ok.at(-1)?.stage ?? snaps.at(-1)?.stage;

  const analyst = ctx.participantById(m.settings.chairId) ?? m.participants.find((p) => p.kind === 'ai');
  const missing = missingStages(m, s);
  const busy = s?.analyzing ?? [];

  const status = busy.length
    ? h('span', { class: 'align-busy' }, h('span', { class: 'dots' }, h('i'), h('i'), h('i')), `Mapping ${busy.map(stageLong).join(' and ')}…`)
    : null;
  const mapButton = missing.length
    ? deps.button(missing.length === 1 ? `Map ${stageLong(missing[0])}` : `Map ${missing.length} stages`, 'refresh', () => deps.post({ type: 'analyze' }), {
        small: true,
        title: `Ask ${analyst?.name ?? 'the chair'}'s model to map the stages that have no chart yet. One short call per stage.`,
      })
    : null;

  const head = h(
    'div',
    { class: 'align-head' },
    h(
      'div',
      { class: 'grow' },
      h('h2', null, 'Alignment'),
      h(
        'p',
        { class: 'muted' },
        `Where each member stands and how far their positions overlap, after every round and after the conclusion. Mapped by ${analyst?.name ?? 'the chair'}'s model${m.settings.trackAlignment ? '' : ' when you ask'}.`,
      ),
    ),
    h('div', { class: 'align-actions' }, status, mapButton),
  );

  if (!snaps.length) {
    root.replaceChildren(
      h(
        'div',
        { class: 'align-inner' },
        head,
        h(
          'div',
          { class: 'viz-card empty' },
          busy.length
            ? 'The first map is on its way.'
            : missing.length
              ? 'Nothing is mapped yet. Map the rounds held so far to see who agrees with whom.'
              : 'The first map appears when the first round ends.',
        ),
      ),
    );
    return;
  }

  const order = groupOrder(ok);
  const inner = h('div', { class: 'align-inner' }, head);
  const plotWidth = Math.max(240, Math.min(880, width) - 40 - 34);
  if (ok.some((x) => x.consensus !== undefined)) inner.append(consensusCard(ok, plotWidth, deps));
  inner.append(positionsCard(snaps, order, ctx, deps));
  inner.append(stageRow(snaps, deps, () => renderAlignment(root, ctx, deps, true)));
  const current = snaps.find((x) => x.stage === selected);
  if (current) inner.append(...stageDetail(current, order, ctx, deps));
  root.replaceChildren(inner);
}

// ---------------------------------------------------------------- consensus trend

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
          moved ? h('span', { class: 'moved' }, 'changed') : null,
        ),
      );
      bindTip(cell, () => [
        pos.confidence !== undefined ? `${pos.confidence}% sure` : label,
        `${p.name} · ${stageName(s)}`,
        pos.stance || label,
      ]);
      return cell;
    });
    return h('tr', null, h('th', { class: 'who', scope: 'row' }, deps.avatar(p), h('span', null, p.name)), ...cells);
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
      h('table', { class: 'positions', style: { 'min-width': `${130 + snaps.length * 120}px` } }, h('thead', null, headRow), h('tbody', null, ...rows)),
    ),
  );
}

// ---------------------------------------------------------------- stage selector

function stageRow(snaps: AlignmentSnapshot[], deps: AlignDeps, rerender: () => void): HTMLElement {
  const { h } = deps;
  return h(
    'div',
    { class: 'stage-row', role: 'tablist', 'aria-label': 'Stage' },
    h('span', { class: 'muted' }, 'Show'),
    ...snaps.map((s) =>
      h(
        'button',
        {
          class: `stage-btn${s.stage === selected ? ' on' : ''}${s.error ? ' failed' : ''}`,
          role: 'tab',
          'aria-selected': s.stage === selected ? 'true' : 'false',
          onclick: () => {
            selected = s.stage;
            rerender();
          },
        },
        stageName(s),
        h('span', { class: 'stage-val' }, s.error ? 'failed' : s.consensus !== undefined ? String(s.consensus) : '—'),
      ),
    ),
  );
}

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
    const tr = h('tr', null, h('th', { class: 'who', scope: 'row' }, deps.avatar(a), h('span', null, a.name)));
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
              h('span', { class: 'meter-name' }, deps.avatar(p), h('span', null, p?.name ?? '?')),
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
