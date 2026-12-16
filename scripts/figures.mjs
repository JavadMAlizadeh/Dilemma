// Draws the README figures in assets/: animated SVGs that GitHub plays inside
// <img> (CSS and SMIL animation; no scripts), and the icon tiles for headings.
// Motion stops for people who ask their system for reduced motion.
//   node scripts/figures.mjs
import { mkdirSync, writeFileSync } from 'node:fs';

const SANS = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const C = {
  text: '#eef3ff',
  muted: '#9fb0d4',
  soft: '#b9c6e4',
  eyebrow: '#b4a3ff',
  node: '#0f1b3d',
  claude: '#D97757',
  codex: '#10A37F',
  agy: '#4285F4',
  copilot: '#2BB3C0',
  ollama: '#E5A00D',
  you: '#A371F7',
  blue: '#7aa7ff',
  teal: '#5eead4',
  green: '#86efac',
  amber: '#fbbf24',
  red: '#f87171',
};

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v) => Math.round(v * 10) / 10;

/** A whole figure: dark card, grid, glow, fonts and the shared animations. */
function figure({ w, h, id, title, desc, defs = '', style = '', body }) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-labelledby="${id}t ${id}d">
<title id="${id}t">${esc(title)}</title>
<desc id="${id}d">${esc(desc)}</desc>
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#070b19"/><stop offset="0.6" stop-color="#0d1535"/><stop offset="1" stop-color="#1a1f55"/>
  </linearGradient>
  <radialGradient id="glow" cx="0.88" cy="0.08" r="0.62">
    <stop offset="0" stop-color="#8b5cf6" stop-opacity="0.24"/><stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/>
  </radialGradient>
  <radialGradient id="glow2" cx="0.05" cy="1" r="0.5">
    <stop offset="0" stop-color="#3b82f6" stop-opacity="0.14"/><stop offset="1" stop-color="#3b82f6" stop-opacity="0"/>
  </radialGradient>
  <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
    <path d="M32 0H0V32" fill="none" stroke="#fff" stroke-opacity="0.03"/>
  </pattern>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
  ${markers()}
  ${defs}
  <style>
    .t { font-family: ${SANS}; }
    .m { font-family: ${MONO}; }
    .flow { stroke-dasharray: 5 9; animation: flow 1.8s linear infinite; }
    @keyframes flow { to { stroke-dashoffset: -28; } }
    .breathe { animation: breathe 3s ease-in-out infinite; }
    @keyframes breathe { 0%,100% { opacity: .45; } 50% { opacity: 1; } }
    ${style}
    @media (prefers-reduced-motion: reduce) {
      .flow, .breathe, .anim, .anim * { animation: none !important; }
      .packet { display: none; }
    }
  </style>
</defs>
<rect width="${w}" height="${h}" rx="24" fill="url(#bg)"/>
<rect width="${w}" height="${h}" rx="24" fill="url(#grid)"/>
<rect width="${w}" height="${h}" rx="24" fill="url(#glow)"/>
<rect width="${w}" height="${h}" rx="24" fill="url(#glow2)"/>
<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="23.5" fill="none" stroke="#fff" stroke-opacity="0.08"/>
${body}
</svg>
`;
}

function markers() {
  const m = (id, color) =>
    `<marker id="${id}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`;
  return [m('m-call', '#c9d6ff'), m('m-ret', '#8ea2c9'), m('m-you', C.you), m('m-done', C.green), m('m-flow', '#a9b8e0')].join('');
}

function header(eyebrow, title, note, w = 1280) {
  return `<text class="m" x="48" y="54" font-size="12" letter-spacing="2.4" fill="${C.eyebrow}">${esc(eyebrow)}</text>
<text class="t" x="47" y="86" font-size="26" font-weight="700" fill="${C.text}" letter-spacing="-0.4">${esc(title)}</text>
${note ? `<text class="t" x="${w - 48}" y="82" font-size="12.5" text-anchor="end" fill="${C.muted}">${esc(note)}</text>` : ''}`;
}

/** The Dilemma mark (media/logo.png): a full circle among four rings. */
function mark(x, y, size, color) {
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="239.5 239.5 440 440">
  <circle cx="448.5" cy="470.5" r="130" fill="${color}"/>
  <g fill="none" stroke="${color}" stroke-width="15.5">
    <circle cx="606.5" cy="312.5" r="65.25"/><circle cx="317.5" cy="340" r="26.25"/>
    <circle cx="299.5" cy="619.5" r="52.25"/><circle cx="588.5" cy="610.5" r="39.25"/>
  </g></svg>`;
}

function chip(x, y, label, color) {
  const w = Math.round(label.length * 7.6 + 34);
  return {
    w,
    svg: `<rect x="${x}" y="${y}" width="${w}" height="34" rx="9" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-opacity="0.45"/>
<text class="t" x="${x + w / 2}" y="${y + 22}" text-anchor="middle" font-size="13.5" font-weight="600" fill="${color}">${esc(label)}</text>`,
  };
}

/** A small white dot that travels along a path during one slot of a loop. */
function packet(path, dur, t0, t1, color = '#fff') {
  const k = (v) => Math.min(0.999, Math.max(0, v)).toFixed(4);
  return `<g class="packet" opacity="0">
  <circle r="9" fill="${color}" opacity="0.25" filter="url(#soft)"/><circle r="4.2" fill="${color}"/>
  <animateMotion dur="${dur}s" repeatCount="indefinite" calcMode="linear" keyPoints="0;0;1;1" keyTimes="0;${k(t0)};${k(t1)};1" path="${path}"/>
  <animate attributeName="opacity" values="0;0;0.95;0.95;0;0" keyTimes="0;${k(t0)};${k(t0 + 0.004)};${k(t1)};${k(t1 + 0.004)};1" dur="${dur}s" repeatCount="indefinite"/>
</g>`;
}

// ============================================================ hero

function hero() {
  const w = 1280;
  const h = 420;
  let body = '';
  // badge
  const badge = 'VS Code extension · No API keys';
  const bw = Math.round(badge.length * 7.3 + 46);
  body += `<rect x="72" y="62" width="${bw}" height="32" rx="16" fill="#fff" fill-opacity="0.06" stroke="#fff" stroke-opacity="0.14"/>
<circle class="breathe" cx="92" cy="78" r="4.5" fill="${C.teal}"/>
<text class="t" x="104" y="83" font-size="12.5" font-weight="600" fill="#dbe4ff">${esc(badge)}</text>`;
  // logo tile and wordmark
  body += `<rect x="76" y="122" width="96" height="96" rx="24" fill="#8b5cf6" opacity="0.45" filter="url(#tileShadow)"/>
<rect x="72" y="114" width="96" height="96" rx="24" fill="url(#tile)"/>
<rect x="72.5" y="114.5" width="95" height="95" rx="23.5" fill="none" stroke="#fff" stroke-opacity="0.6"/>
${mark(88, 130, 64, '#1d1c4a')}
<text class="t" x="190" y="194" font-size="86" font-weight="800" letter-spacing="-2.8" fill="url(#word)">Dilemma</text>
<text class="t" x="72" y="258" font-size="22" font-weight="600" fill="#dbe4ff">Put a hard question to a room of AI models —</text>
<text class="t" x="72" y="288" font-size="22" font-weight="600" fill="#dbe4ff">they argue it out and leave you with a decision.</text>`;
  let x = 72;
  for (const [label, color] of [
    ['Round-table meetings', C.blue],
    ['Alignment maps', C.teal],
    ['Your own sign-ins', C.amber],
    ['Open models', C.green],
  ]) {
    const c = chip(x, 320, label, color);
    body += c.svg;
    x += c.w + 12;
  }

  // the table
  const cx = 968;
  const cy = 212;
  const R = 150;
  const seats = [
    { a: -90, name: 'Claude', role: 'The Skeptic', color: C.claude, ini: 'CL', side: 'right' },
    { a: -30, name: 'Codex', role: 'Pragmatic Engineer', color: C.codex, ini: 'CX', side: 'right' },
    { a: 30, name: 'Antigravity', role: 'Visionary', color: C.agy, ini: 'AG', side: 'right' },
    { a: 90, name: 'Qwen · Ollama', role: "Devil's Advocate", color: C.ollama, ini: 'QW', side: 'right' },
    { a: 150, name: 'Copilot', role: 'Risk Officer', color: C.copilot, ini: 'CP', side: 'left' },
    { a: 210, name: 'You', role: 'Host', color: C.you, ini: 'You', side: 'left' },
  ];
  const slot = 2.2;
  const period = slot * seats.length;
  body += `<circle class="spin" cx="${cx}" cy="${cy}" r="186" fill="none" stroke="#fff" stroke-opacity="0.09" stroke-dasharray="2 10"/>
<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#fff" stroke-opacity="0.07"/>`;
  seats.forEach((s, i) => {
    const r = (s.a * Math.PI) / 180;
    s.x = cx + R * Math.cos(r);
    s.y = cy + R * Math.sin(r);
    const ex = cx + 78 * Math.cos(r);
    const ey = cy + 78 * Math.sin(r);
    s.spoke = `M${n(s.x - 26 * Math.cos(r))},${n(s.y - 26 * Math.sin(r))} L${n(ex)},${n(ey)}`;
    body += `<path d="${s.spoke}" stroke="#fff" stroke-opacity="0.1" stroke-width="1.2"/>`;
  });
  // the table top
  body += `<circle cx="${cx}" cy="${cy}" r="76" fill="url(#table)" stroke="#fff" stroke-opacity="0.16"/>
<circle cx="${cx}" cy="${cy}" r="76" fill="none" stroke="#b4a3ff" stroke-opacity="0.35" class="breathe"/>
<text class="m" x="${cx}" y="${cy - 18}" text-anchor="middle" font-size="10" letter-spacing="1.8" fill="${C.eyebrow}">THE DILEMMA</text>
<text class="t" x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="14.5" font-weight="700" fill="${C.text}">Ship now, or</text>
<text class="t" x="${cx}" y="${cy + 23}" text-anchor="middle" font-size="14.5" font-weight="700" fill="${C.text}">rewrite first?</text>
<text class="m" x="${cx}" y="${cy + 44}" text-anchor="middle" font-size="9.5" fill="${C.muted}">round 2 of 3</text>`;
  seats.forEach((s, i) => {
    const delay = `${(i * slot).toFixed(1)}s`;
    // who is speaking: a talking line, a halo and a bubble
    body += `<g class="anim turn" style="animation-delay:${delay}">
  <path d="${s.spoke}" stroke="${s.color}" stroke-width="2.4" stroke-linecap="round" class="flow"/>
  <circle cx="${n(s.x)}" cy="${n(s.y)}" r="24" fill="${s.color}" class="ping" style="transform-origin:${n(s.x)}px ${n(s.y)}px"/>
</g>
<circle cx="${n(s.x)}" cy="${n(s.y)}" r="24" fill="${s.color}"/>
<circle cx="${n(s.x)}" cy="${n(s.y)}" r="24" fill="none" stroke="#fff" stroke-opacity="0.35"/>
<text class="t" x="${n(s.x)}" y="${n(s.y + 4.5)}" text-anchor="middle" font-size="${s.ini.length > 2 ? 11 : 12.5}" font-weight="700" fill="#fff">${s.ini}</text>`;
    const lx = s.side === 'right' ? s.x + 34 : s.x - 34;
    const anchor = s.side === 'right' ? 'start' : 'end';
    body += `<text class="t" x="${n(lx)}" y="${n(s.y - 2)}" text-anchor="${anchor}" font-size="13.5" font-weight="700" fill="${C.text}">${esc(s.name)}</text>
<text class="m" x="${n(lx)}" y="${n(s.y + 14)}" text-anchor="${anchor}" font-size="10.5" fill="${C.muted}">${esc(s.role)}</text>
<g class="anim turn" style="animation-delay:${delay}"><text class="m" x="${n(lx)}" y="${n(s.y + 29)}" text-anchor="${anchor}" font-size="10" fill="${s.color}">● speaking</text></g>`;
  });

  return figure({
    w,
    h,
    id: 'hero',
    title: 'Dilemma',
    desc: 'Dilemma: put a hard question to a room of AI models from Claude Code, Codex, Antigravity, Copilot and open models such as Qwen running on your own computer; they argue it out round by round, with you at the table, and leave you with a decision.',
    defs: `<linearGradient id="word" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#cbbcff"/></linearGradient>
  <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ebe6ff"/></linearGradient>
  <radialGradient id="table" cx="0.5" cy="0.35" r="0.7"><stop offset="0" stop-color="#22265e"/><stop offset="1" stop-color="#11163a"/></radialGradient>
  <filter id="tileShadow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="9"/></filter>`,
    style: `.spin { animation: spin 40s linear infinite; transform-origin: ${cx}px ${cy}px; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .turn { opacity: 0; animation: turn ${period}s linear infinite; }
    @keyframes turn { 0% { opacity: 0; } 2.5% { opacity: 1; } ${n(100 / seats.length - 2.5)}% { opacity: 1; } ${n(100 / seats.length)}% { opacity: 0; } 100% { opacity: 0; } }
    .ping { animation: ping 1.1s ease-out infinite; }
    @keyframes ping { 0% { transform: scale(1); opacity: .55; } 100% { transform: scale(1.9); opacity: 0; } }`,
    body,
  });
}

// ============================================================ how a meeting runs

function meetingFlow() {
  const w = 1280;
  const h = 700;
  const cols = [56, 352, 648, 944];
  const rows = [168, 330, 492];
  const cw = 250;
  const ch = 84;
  const phase = [
    { color: C.you, label: 'SET UP · IN THE COMPOSER', tag: 'you' },
    { color: C.blue, label: 'DISCUSS · ROUND BY ROUND', tag: 'the invitees' },
    { color: C.green, label: 'WRAP UP', tag: 'the chair' },
  ];
  const cards = [
    [0, 0, 'Seat invitees', 'model chips · /invite', 'provider · model · character'],
    [0, 1, 'How it runs', 'rounds · length · order · chair', 'Floor waits · Auto runs on'],
    [0, 2, 'Add context', 'drop or paste files · /attach', 'shared folders, read-only'],
    [0, 3, 'Send the dilemma', 'your first message', 'Enter starts round 1'],
    [1, 3, 'Round', 'every invitee speaks once', 'in character · critical · brief'],
    [1, 2, 'Alignment map', "the chair's model maps positions", 'a card in the chat'],
    [1, 1, 'Your floor', 'speak · @name asks one invitee', 'pause · stop · conclude any time'],
    [1, 0, 'Rounds left?', 'yes → the next round', 'no → wrap up'],
    [2, 0, 'Closing statements', 'a final recommendation', '+ how confident they are'],
    [2, 1, 'Conclusion', 'written by the chair', 'decision · why · risks · next steps'],
    [2, 2, 'Final alignment', 'agreement with the decision', 'how positions moved'],
  ];
  let body = header('MEETING FLOW', 'How a meeting runs', 'Everything happens in one chat; the composer sets it up.');
  phase.forEach((p, i) => {
    const y = rows[i] - 18;
    body += `<circle cx="64" cy="${y - 4}" r="9" fill="none" stroke="${p.color}" stroke-width="1.5"/>
<text class="t" x="64" y="${y}" text-anchor="middle" font-size="11" font-weight="700" fill="${p.color}">${i + 1}</text>
<text class="m" x="82" y="${y}" font-size="12" letter-spacing="1.6" fill="${p.color}">${p.label}</text>
<text class="m" x="${cols[3] + cw}" y="${y}" text-anchor="end" font-size="11" fill="${C.muted}">${p.tag}</text>`;
  });
  // connectors first, cards on top
  const cy = (r) => rows[r] + ch / 2;
  const right = (c) => cols[c] + cw;
  for (let c = 0; c < 3; c++) {
    body += `<path d="M${right(c) + 4},${cy(0)} L${cols[c + 1] - 6},${cy(0)}" stroke="#a9b8e0" stroke-width="1.6" class="flow" marker-end="url(#m-flow)" fill="none"/>`;
    body += `<path d="M${cols[3 - c] - 4},${cy(1)} L${right(2 - c) + 6},${cy(1)}" stroke="#a9b8e0" stroke-width="1.6" class="flow" marker-end="url(#m-flow)" fill="none"/>`;
  }
  for (let c = 0; c < 2; c++) {
    body += `<path d="M${right(c) + 4},${cy(2)} L${cols[c + 1] - 6},${cy(2)}" stroke="#a9b8e0" stroke-width="1.6" class="flow" marker-end="url(#m-flow)" fill="none"/>`;
  }
  body += `<path d="M${right(3)},${cy(0)} C${right(3) + 46},${cy(0)} ${right(3) + 46},${cy(1)} ${right(3) + 6},${cy(1)}" stroke="#a9b8e0" stroke-width="1.6" class="flow" marker-end="url(#m-flow)" fill="none"/>
<path d="M${cols[0]},${cy(1)} C${cols[0] - 46},${cy(1)} ${cols[0] - 46},${cy(2)} ${cols[0] - 6},${cy(2)}" stroke="${C.green}" stroke-opacity="0.8" stroke-width="1.6" class="flow" marker-end="url(#m-done)" fill="none"/>
<text class="t" x="${cols[0] - 22}" y="${n((cy(1) + cy(2)) / 2 + 4)}" text-anchor="middle" font-size="11" font-weight="700" fill="${C.green}" transform="rotate(-90 ${cols[0] - 22} ${n((cy(1) + cy(2)) / 2)})">no</text>`;
  // the loop back to the next round, under row 2
  const ly = rows[1] + ch + 26;
  body += `<path d="M${cols[0] + cw / 2},${rows[1] + ch + 4} L${cols[0] + cw / 2},${ly} L${cols[3] + cw / 2},${ly} L${cols[3] + cw / 2},${rows[1] + ch + 8}" stroke="${C.blue}" stroke-opacity="0.8" stroke-width="1.6" class="flow" marker-end="url(#m-call)" fill="none"/>
<rect x="${(cols[1] + cols[2] + cw) / 2 - 62}" y="${ly - 11}" width="124" height="22" rx="11" fill="#11183d" stroke="${C.blue}" stroke-opacity="0.5"/>
<text class="t" x="${(cols[1] + cols[2] + cw) / 2}" y="${ly + 4}" text-anchor="middle" font-size="11.5" font-weight="700" fill="${C.blue}">yes · next round</text>`;

  const period = cards.length * 1.2;
  cards.forEach(([r, c, title, l1, l2], i) => {
    const x = cols[c];
    const y = rows[r];
    const color = phase[r].color;
    body += `<g>
  <rect class="anim hl" style="animation-delay:${(i * 1.2).toFixed(1)}s" x="${x - 2}" y="${y - 2}" width="${cw + 4}" height="${ch + 4}" rx="14" fill="none" stroke="${color}" stroke-width="3" filter="url(#soft)"/>
  <rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="12" fill="${C.node}" stroke="#fff" stroke-opacity="0.14"/>
  <rect x="${x}" y="${y + 14}" width="3.5" height="${ch - 28}" rx="1.75" fill="${color}"/>
  <text class="t" x="${x + 18}" y="${y + 27}" font-size="15" font-weight="700" fill="${C.text}">${esc(title)}</text>
  <text class="m" x="${x + cw - 16}" y="${y + 26}" text-anchor="end" font-size="11" fill="${C.muted}">${String(i + 1).padStart(2, '0')}</text>
  <text class="m" x="${x + 18}" y="${y + 50}" font-size="11.5" fill="${C.soft}">${esc(l1)}</text>
  <text class="m" x="${x + 18}" y="${y + 67}" font-size="11.5" fill="${C.soft}">${esc(l2)}</text>
</g>`;
  });
  // guarantees
  const bx = cols[3];
  const by = rows[2];
  const items = ['Invitees read, never write', 'Your own sign-ins, no API keys', 'Every turn rereads the record', 'Writing again reopens it', 'Minutes export to Markdown'];
  body += `<rect x="${bx}" y="${by}" width="${cw}" height="${32 + items.length * 24 + 14}" rx="12" fill="#fff" fill-opacity="0.035" stroke="#fff" stroke-opacity="0.12"/>
<text class="m" x="${bx + 18}" y="${by + 26}" font-size="11" letter-spacing="1.6" fill="${C.teal}">IN EVERY MEETING</text>`;
  items.forEach((t, i) => {
    const y = by + 52 + i * 24;
    body += `<path d="M${bx + 18},${y - 4} l4,4 l8,-9" stroke="${C.green}" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
<text class="t" x="${bx + 40}" y="${y}" font-size="12.5" fill="#dbe4ff">${esc(t)}</text>`;
  });

  return figure({
    w,
    h,
    id: 'flow',
    title: 'How a meeting runs',
    desc: 'A meeting in three phases. Set up in the composer: seat invitees, choose how it runs, add files and folders, send the dilemma. Discuss round by round: every invitee speaks, the chair maps the alignment, you have the floor, and another round follows while rounds are left. Wrap up: closing statements, the conclusion written by the chair, and the final alignment.',
    style: `.hl { opacity: 0; animation: hl ${period.toFixed(1)}s linear infinite; }
    @keyframes hl { 0% { opacity: 0; } 2% { opacity: .95; } ${((1.2 / period) * 100).toFixed(1)}% { opacity: .95; } ${((1.5 / period) * 100).toFixed(1)}% { opacity: 0; } 100% { opacity: 0; } }`,
    body,
  });
}

// ============================================================ one turn

function turn() {
  const w = 1280;
  const h = 770;
  const lanes = [
    { x: 130, name: 'You', sub: 'host', color: C.you },
    { x: 380, name: 'Dilemma view', sub: 'chat · composer', color: '#e5e7eb' },
    { x: 630, name: 'Meeting engine', sub: 'session.ts', color: C.blue },
    { x: 880, name: 'Agent CLI or Ollama', sub: 'agent CLIs · ollama', color: C.claude },
    { x: 1130, name: 'The model', sub: 'your plan · or local', color: C.green },
  ];
  const L = Object.fromEntries(lanes.map((l, i) => [i, l.x]));
  let body = header('ONE TURN', 'How an invitee answers', 'The moving packet follows one turn, then the map after the round.');
  // alt box for the round's end
  body += `<rect x="44" y="566" width="1192" height="172" rx="14" fill="#fff" fill-opacity="0.018" stroke="#fff" stroke-opacity="0.12"/>
<path d="M44,580 a14,14 0 0 1 14,-14 h70 l0,22 l-14,14 h-70 z" fill="#1b2350"/>
<text class="m" x="58" y="585" font-size="11" font-weight="700" fill="${C.text}">opt</text>
<text class="m" x="140" y="585" font-size="11" fill="${C.teal}">[the round ends]</text>`;
  // lifelines and heads
  for (const l of lanes) {
    body += `<line x1="${l.x}" y1="168" x2="${l.x}" y2="752" stroke="#fff" stroke-opacity="0.16" stroke-dasharray="3 6"/>
<rect x="${l.x - 92}" y="112" width="184" height="56" rx="12" fill="${C.node}" stroke="${l.color}" stroke-opacity="0.55"/>
<rect x="${l.x - 76}" y="166" width="152" height="2.5" rx="1.25" fill="${l.color}"/>
<text class="t" x="${l.x}" y="137" text-anchor="middle" font-size="14.5" font-weight="650" fill="${C.text}">${esc(l.name)}</text>
<text class="m" x="${l.x}" y="155" text-anchor="middle" font-size="10.5" fill="${C.muted}">${esc(l.sub)}</text>`;
  }
  // activations
  const act = (lane, y1, y2) => `<rect x="${L[lane] - 6}" y="${y1}" width="12" height="${y2 - y1}" rx="3" fill="#1e2b5c" stroke="#7aa7ff" stroke-opacity="0.35"/>`;
  body += act(1, 198, 548) + act(2, 246, 720) + act(3, 336, 506) + act(4, 392, 470) + act(3, 610, 670);

  const msgs = [
    { a: 0, b: 1, y: 212, label: '“@Nova, does the runway change it?”', kind: 'you' },
    { a: 1, b: 2, y: 260, label: 'send', sub: '+ files you attached' },
    { self: 2, y: 300, label: 'queue: Nova answers next' },
    { a: 2, b: 3, y: 350, label: 'system prompt: character + rules', sub: 'prompt: dilemma · files · transcript' },
    { a: 3, b: 4, y: 406, label: 'headless · read-only', sub: 'your sign-in, or a local model' },
    { a: 4, b: 3, y: 456, label: 'streamed tokens', ret: true },
    { a: 3, b: 2, y: 496, label: 'the answer, as it is written', ret: true },
    { a: 2, b: 1, y: 538, label: 'live in the chat · saved', ret: true },
    { a: 2, b: 3, y: 624, label: "map the alignment", sub: "the chair's model · one short call" },
    { a: 3, b: 2, y: 664, label: 'positions · agreement (JSON)', ret: true },
    { a: 2, b: 1, y: 712, label: 'alignment card in the chat', kind: 'done' },
  ];
  const period = 14;
  const slot = period / msgs.length;
  msgs.forEach((m, i) => {
    const num = i + 1;
    if (m.self !== undefined) {
      const x = L[m.self] + 14;
      body += `<rect x="${x}" y="${m.y - 14}" width="196" height="26" rx="8" fill="#16204a" stroke="#7aa7ff" stroke-opacity="0.35"/>
<circle cx="${x + 15}" cy="${m.y - 1}" r="9" fill="#0f1b3d" stroke="#c9d6ff" stroke-width="1.2"/>
<text class="t" x="${x + 15}" y="${m.y + 2.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#c9d6ff">${num}</text>
<text class="m" x="${x + 30}" y="${m.y + 3}" font-size="11" fill="${C.soft}">${esc(m.label)}</text>`;
      return;
    }
    const dir = L[m.b] > L[m.a] ? 1 : -1;
    const x1 = L[m.a] + dir * 6;
    const x2 = L[m.b] - dir * 8;
    const color = m.kind === 'you' ? C.you : m.kind === 'done' ? C.green : m.ret ? '#8ea2c9' : '#c9d6ff';
    const marker = m.kind === 'you' ? 'm-you' : m.kind === 'done' ? 'm-done' : m.ret ? 'm-ret' : 'm-call';
    body += `<line x1="${x1}" y1="${m.y}" x2="${x2}" y2="${m.y}" stroke="${color}" stroke-width="${m.kind === 'done' ? 2.4 : 1.6}" ${m.ret ? 'stroke-dasharray="6 5"' : ''} marker-end="url(#${marker})"/>`;
    const mid = (x1 + x2) / 2;
    if (m.sub) {
      body += `<text class="t" x="${mid}" y="${m.y - 22}" text-anchor="middle" font-size="12.5" font-weight="600" fill="${m.kind === 'done' ? C.green : C.text}">${esc(m.label)}</text>
<text class="m" x="${mid}" y="${m.y - 8}" text-anchor="middle" font-size="10.5" fill="${C.muted}">${esc(m.sub)}</text>`;
    } else {
      body += `<text class="t" x="${mid}" y="${m.y - 9}" text-anchor="middle" font-size="12.5" font-weight="${m.ret ? 500 : 600}" fill="${m.kind === 'done' ? C.green : m.kind === 'you' ? '#dccbff' : m.ret ? C.soft : C.text}">${esc(m.label)}</text>`;
    }
    const nx = x1 + dir * 14;
    body += `<circle cx="${nx}" cy="${m.y}" r="9" fill="#0f1b3d" stroke="${color}" stroke-width="1.2"/>
<text class="t" x="${nx}" y="${m.y + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="${color}">${num}</text>`;
    body += packet(`M${x1},${m.y} L${x2},${m.y}`, period, (i * slot) / period, ((i + 0.85) * slot) / period, m.kind === 'done' ? C.green : '#fff');
  });

  return figure({
    w,
    h,
    id: 'turn',
    title: 'How an invitee answers',
    desc: 'Sequence of one turn: you write a remark that names Nova; the view sends it with any attached files to the meeting engine, which queues Nova next. The engine runs the agent CLI headless and read-only (or asks Ollama, for an open model on this computer) with a system prompt holding the character and rules, and a prompt with the dilemma, files and transcript. The CLI uses your own sign-in, and an open model runs locally; the answer streams back live into the chat and is saved. When the round ends, the chair’s model maps the alignment and a card appears in the chat.',
    body,
  });
}

// ============================================================ alignment

function alignment() {
  const w = 1280;
  const h = 650;
  const groups = [
    { label: 'Rust now', color: '#e76624' },
    { label: 'TypeScript, Rust hot path later', color: '#00a888' },
    { label: 'TypeScript now', color: '#338ced' },
  ];
  const members = [
    { name: 'Claude', ini: 'CL', color: C.claude, path: [2, 2, 2, 1] },
    { name: 'Codex', ini: 'CX', color: C.codex, path: [2, 2, 1, 1] },
    { name: 'Antigravity', ini: 'AG', color: C.agy, path: [0, 1, 1, 1] },
    { name: 'You', ini: 'You', color: C.you, path: [null, 2, 2, 1] },
  ];
  const stages = ['Round 1', 'Round 2', 'Round 3', 'Final'];
  const consensus = [41, 65, 72, 88];
  const step = 2.6;
  const period = step * stages.length + 1.6;
  const pct = (t) => ((t / period) * 100).toFixed(2);

  let body = header('ALIGNMENT', 'How the room converges', "Mapped after every round by the chair's model, right in the chat.");
  // left panel: positions
  const px = 44;
  const py = 120;
  const pw = 760;
  const bandH = 104;
  const panelH = 56 + bandH * 4 + 6;
  body += `<rect x="${px}" y="${py}" width="${pw}" height="${panelH}" rx="14" fill="#fff" fill-opacity="0.025" stroke="#fff" stroke-opacity="0.1"/>
<text class="m" x="${px + 20}" y="${py + 28}" font-size="11" letter-spacing="1.6" fill="${C.muted}">POSITIONS</text>`;
  stages.forEach((s, i) => {
    const x = px + 300 + i * 112;
    body += `<g><rect x="${x}" y="${py + 12}" width="100" height="26" rx="13" fill="#fff" fill-opacity="0.04" stroke="#fff" stroke-opacity="0.12"/>
<rect class="anim stage" style="animation-delay:${(i * step).toFixed(1)}s" x="${x}" y="${py + 12}" width="100" height="26" rx="13" fill="${C.eyebrow}" fill-opacity="0.22" stroke="${C.eyebrow}"/>
<text class="t" x="${x + 50}" y="${py + 29.5}" text-anchor="middle" font-size="12" font-weight="600" fill="${C.text}">${s}</text></g>`;
  });
  const bandY = (g) => py + 56 + g * bandH;
  groups.forEach((g, i) => {
    const y = bandY(i);
    body += `<rect x="${px + 16}" y="${y}" width="${pw - 32}" height="${bandH - 10}" rx="10" fill="${g.color}" fill-opacity="0.07" stroke="${g.color}" stroke-opacity="0.35"/>
<rect x="${px + 16}" y="${y + 12}" width="3.5" height="${bandH - 34}" rx="1.75" fill="${g.color}"/>
<text class="t" x="${px + 34}" y="${y + 40}" font-size="14" font-weight="700" fill="${C.text}">${esc(g.label.split(', ')[0])}${g.label.includes(', ') ? ',' : ''}</text>
${g.label.includes(', ') ? `<text class="t" x="${px + 34}" y="${y + 60}" font-size="14" font-weight="700" fill="${C.text}">${esc(g.label.split(', ')[1])}</text>` : ''}`;
  });
  // no-position shelf
  const shelfY = py + 56 + 3 * bandH;
  body += `<rect x="${px + 16}" y="${shelfY}" width="${pw - 32}" height="${bandH - 10}" rx="10" fill="none" stroke="#fff" stroke-opacity="0.14" stroke-dasharray="4 6"/>
<text class="m" x="${px + 34}" y="${shelfY + 40}" font-size="11.5" fill="${C.muted}">no position yet</text>`;
  const colX = (j) => px + 330 + j * 104;
  const css = [];
  members.forEach((m, j) => {
    const x = colX(j);
    const ys = m.path.map((g) => (g === null ? shelfY + (bandH - 10) / 2 : bandY(g) + (bandH - 10) / 2));
    const y0 = ys[0];
    // keyframes: hold each stage, then move to the next
    const frames = [];
    ys.forEach((y, i) => {
      const start = i * step;
      const d = n(y - y0);
      frames.push(`${pct(start)}% { transform: translateY(${d}px); }`);
      frames.push(`${pct(start + step - 0.6)}% { transform: translateY(${d}px); }`);
    });
    frames.push(`${pct(period - 0.5)}% { transform: translateY(${n(ys[ys.length - 1] - y0)}px); }`);
    frames.push(`100% { transform: translateY(0px); }`);
    css.push(`.mv${j} { animation: mv${j} ${period.toFixed(1)}s ease-in-out infinite; } @keyframes mv${j} { ${frames.join(' ')} }`);
    body += `<g class="anim mv${j}">
  <circle cx="${x}" cy="${y0}" r="19" fill="${m.color}"/>
  <circle cx="${x}" cy="${y0}" r="19" fill="none" stroke="#fff" stroke-opacity="0.4"/>
  <text class="t" x="${x}" y="${y0 + 4}" text-anchor="middle" font-size="${m.ini.length > 2 ? 10 : 11.5}" font-weight="700" fill="#fff">${m.ini}</text>
  <text class="t" x="${x}" y="${y0 + 34}" text-anchor="middle" font-size="11" fill="${C.soft}">${esc(m.name)}</text>
</g>`;
  });

  // right panel: consensus over the rounds
  const cx0 = 840;
  const cw = 396;
  body += `<rect x="${cx0}" y="${py}" width="${cw}" height="${panelH}" rx="14" fill="#fff" fill-opacity="0.025" stroke="#fff" stroke-opacity="0.1"/>
<text class="m" x="${cx0 + 20}" y="${py + 28}" font-size="11" letter-spacing="1.6" fill="${C.muted}">CONSENSUS</text>
<text class="t" x="${cx0 + 20}" y="${py + 48}" font-size="11.5" fill="${C.muted}">mean agreement between every pair, 0–100</text>`;
  const gx = cx0 + 46;
  const gw = cw - 80;
  const gy = py + 90;
  const gh = 330;
  const X = (i) => gx + (i * gw) / (stages.length - 1);
  const Y = (v) => gy + gh - (v / 100) * gh;
  for (const v of [0, 50, 100]) {
    body += `<line x1="${gx}" y1="${Y(v)}" x2="${gx + gw}" y2="${Y(v)}" stroke="#fff" stroke-opacity="${v ? 0.08 : 0.22}"/>
<text class="m" x="${gx - 10}" y="${Y(v) + 4}" text-anchor="end" font-size="10" fill="${C.muted}">${v}</text>`;
  }
  stages.forEach((s, i) => {
    body += `<text class="m" x="${X(i)}" y="${gy + gh + 20}" text-anchor="middle" font-size="10.5" fill="${C.muted}">${s.replace('Round ', 'R')}</text>`;
  });
  const pts = consensus.map((v, i) => [X(i), Y(v)]);
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${n(p[0])},${n(p[1])}`).join(' ');
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  // the line grows one segment per stage
  const segs = [0];
  for (let i = 1; i < pts.length; i++) segs.push(segs[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const dashFrames = [`0% { stroke-dashoffset: ${n(len)}; }`];
  segs.forEach((s, i) => {
    dashFrames.push(`${pct(i * step)}% { stroke-dashoffset: ${n(len - (i ? segs[i - 1] : 0))}; }`);
    dashFrames.push(`${pct(i * step + 0.9)}% { stroke-dashoffset: ${n(len - s)}; }`);
  });
  dashFrames.push(`${pct(period - 0.4)}% { stroke-dashoffset: 0; } 100% { stroke-dashoffset: ${n(len)}; }`);
  css.push(`.grow { stroke-dasharray: ${n(len)}; animation: grow ${period.toFixed(1)}s ease-in-out infinite; } @keyframes grow { ${dashFrames.join(' ')} }`);
  body += `<path d="${line}" fill="none" stroke="#338ced" stroke-opacity="0.18" stroke-width="2.5"/>
<path class="anim grow" d="${line}" fill="none" stroke="#5aa2ff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`;
  pts.forEach(([x, y], i) => {
    css.push(`.pt${i} { opacity: 0; animation: pt${i} ${period.toFixed(1)}s linear infinite; } @keyframes pt${i} { 0% { opacity: 0; } ${pct(i * step + 0.8)}% { opacity: 0; } ${pct(i * step + 1)}% { opacity: 1; } ${pct(period - 0.4)}% { opacity: 1; } 100% { opacity: 0; } }`);
    body += `<g class="anim pt${i}"><circle cx="${n(x)}" cy="${n(y)}" r="5.5" fill="#5aa2ff" stroke="#0d1535" stroke-width="2"/>
<text class="t" x="${n(x)}" y="${n(y - 13)}" text-anchor="middle" font-size="13" font-weight="700" fill="${C.text}">${consensus[i]}</text></g>`;
  });
  // the static story underneath, for reduced motion and as a caption
  body += `<text class="t" x="${cx0 + 20}" y="${py + panelH - 22}" font-size="12" fill="${C.soft}">41 → 88: Antigravity moved first, then the room met.</text>`;

  return figure({
    w,
    h,
    id: 'align',
    title: 'How the room converges',
    desc: 'Alignment across a meeting: after each round the chair’s model places every member on a position. Antigravity starts on Rust now, Claude and Codex on TypeScript now; round by round they move to TypeScript with the Rust hot path later, and consensus rises from 41 in round 1 to 65, 72 and 88 at the end.',
    style: `.stage { opacity: 0; animation: stage ${period.toFixed(1)}s linear infinite; }
    @keyframes stage { 0% { opacity: 0; } 1% { opacity: 1; } ${pct(step - 0.1)}% { opacity: 1; } ${pct(step)}% { opacity: 0; } 100% { opacity: 0; } }
    ${css.join('\n    ')}`,
    body,
  });
}

// ============================================================ architecture

function architecture() {
  const w = 1280;
  const h = 650;
  let body = header('ARCHITECTURE', 'Where a meeting runs', 'Only the turns you start leave your machine, to the providers you seat. Open models never leave it.');
  const box = (x, y, bw, bh, title, sub, lines, color, extra = '') => {
    let s = `<g ${extra}><rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="12" fill="${C.node}" stroke="${color}" stroke-opacity="0.5"/>
<rect x="${x}" y="${y + 14}" width="3.5" height="${bh - 28}" rx="1.75" fill="${color}"/>
<text class="t" x="${x + 18}" y="${y + 27}" font-size="15" font-weight="700" fill="${C.text}">${esc(title)}</text>`;
    if (sub) s += `<text class="m" x="${x + bw - 16}" y="${y + 26}" text-anchor="end" font-size="10.5" fill="${C.muted}">${esc(sub)}</text>`;
    lines.forEach((l, i) => {
      s += `<text class="m" x="${x + 18}" y="${y + 50 + i * 18}" font-size="11.5" fill="${C.soft}">${esc(l)}</text>`;
    });
    return s + '</g>';
  };
  // VS Code frame
  body += `<rect x="44" y="118" width="776" height="488" rx="16" fill="#fff" fill-opacity="0.02" stroke="#fff" stroke-opacity="0.14"/>
<text class="m" x="64" y="142" font-size="11" letter-spacing="1.6" fill="${C.blue}">VS CODE</text>`;
  body += box(66, 160, 330, 160, 'Dilemma view', 'webview', ['one chat · the composer', 'model chips · / commands', 'files · invitees · settings', 'alignment cards in the chat'], C.you);
  body += box(468, 160, 330, 160, 'Extension host', 'session.ts', ['rounds · queue · @mentions', 'pause · stop · retry · conclude', 'prompts · alignment analyst', 'provider registry · sign-in'], C.blue);
  // messages between them
  body += `<path d="M400,214 L462,214" stroke="#c9d6ff" stroke-width="1.6" class="flow" marker-end="url(#m-call)"/>
<path d="M466,270 L404,270" stroke="#8ea2c9" stroke-width="1.6" class="flow" marker-end="url(#m-ret)"/>
<text class="m" x="432" y="204" text-anchor="middle" font-size="10" fill="${C.soft}">remarks</text>
<text class="m" x="432" y="290" text-anchor="middle" font-size="10" fill="${C.soft}">live text</text>`;
  body += box(66, 360, 230, 112, 'Meetings', 'JSON', ['globalStorage/meetings', 'minutes → Markdown'], C.amber);
  body += box(316, 360, 230, 112, 'Shared folders', 'read-only', ['added folders', 'or the workspace'], C.teal);
  body += box(566, 360, 232, 112, 'VS Code models', 'LM API', ['GitHub Copilot and more', 'read-only file tools'], C.copilot);
  body += `<path d="M633,324 L633,354" stroke="#a9b8e0" stroke-width="1.4" class="flow" marker-end="url(#m-flow)"/>
<path d="M560,320 C560,340 181,330 181,354" stroke="#a9b8e0" stroke-width="1.4" fill="none" class="flow" marker-end="url(#m-flow)"/>`;
  body += `<rect x="66" y="500" width="732" height="84" rx="12" fill="#fff" fill-opacity="0.03" stroke="#fff" stroke-opacity="0.1" stroke-dasharray="4 6"/>
<text class="m" x="86" y="526" font-size="11" letter-spacing="1.4" fill="${C.green}">EVERY TURN</text>
<text class="t" x="86" y="550" font-size="12.5" fill="#dbe4ff">is stateless: the invitee rereads the dilemma, the files and the transcript,</text>
<text class="t" x="86" y="569" font-size="12.5" fill="#dbe4ff">so everyone argues from the same record. Invitees talk; they never act.</text>`;

  // where turns run: agent CLIs, and Ollama on this computer
  const clis = [
    ['Claude Code', 'claude', ['no tools · or Read, Grep, Glob'], C.claude],
    ['Codex', 'codex exec', ['read-only sandbox · no session'], C.codex],
    ['Antigravity', 'agy', ['plan mode · edits denied'], C.agy],
    ['Open models', 'Ollama · local', ['Qwen, Llama, Gemma… on this computer'], C.ollama],
    ['Any CLI', 'command', ['copilot -p {prompt} …'], C.muted],
  ];
  body += `<text class="m" x="864" y="142" font-size="11" letter-spacing="1.6" fill="${C.claude}">WHERE TURNS RUN · HEADLESS</text>`;
  clis.forEach(([t, sub, lines, color], i) => {
    const y = 156 + i * 69;
    body += box(864, y, 372, 60, t, sub, lines, color);
    const path = `M800,240 L828,240 C846,240 840,${y + 30} 858,${y + 30}`;
    body += `<path d="${path}" stroke="${color}" stroke-opacity="0.75" stroke-width="1.5" fill="none" class="flow" marker-end="url(#m-flow)"/>`;
    body += packet(path, 7, (i * 1.4) / 7, (i * 1.4 + 1) / 7, color);
  });
  body += `<rect x="864" y="510" width="372" height="74" rx="12" fill="${C.green}" fill-opacity="0.06" stroke="${C.green}" stroke-opacity="0.4"/>
<text class="m" x="884" y="534" font-size="11" letter-spacing="1.4" fill="${C.green}">YOUR ACCOUNTS</text>
<text class="t" x="884" y="556" font-size="12.5" fill="#dbe4ff">Claude · ChatGPT · Google · GitHub</text>
<text class="t" x="884" y="574" font-size="12" fill="${C.muted}">your existing sign-in · no API keys</text>
<path d="M1050,500 L1050,506" stroke="${C.green}" stroke-width="1.5" class="flow" marker-end="url(#m-done)"/>`;

  return figure({
    w,
    h,
    id: 'arch',
    title: 'Where a meeting runs',
    desc: 'Inside VS Code, the Dilemma view (one chat with the composer and alignment cards) talks to the extension host, which runs the meeting engine, keeps meetings as JSON, gives invitees read-only access to shared folders and reaches VS Code language models such as Copilot. Turns run on agent CLIs in headless, read-only modes (Claude Code, Codex, Antigravity or any command-line tool, each with your existing sign-in), or on open models that Ollama runs on this computer.',
    body,
  });
}

// ============================================================ heading icons

const GLYPHS = {
  requirements: '<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.8L16.2 9"/>',
  install: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 20h14"/>',
  meeting: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.6 6.5-5.6s5.9 2 6.5 5.6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8"/><path d="M18.5 14.6c1.6.8 2.7 2.6 3 5.4"/>',
  commands: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7.5 9 3 3-3 3"/><path d="M13 15h4"/>',
  room: '<path d="M4 5h16v11H10l-6 4z"/><path d="M8 9.5h8M8 12.5h5"/>',
  alignment: '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>',
  architecture: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  settings: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="8.5" cy="17" r="2.3"/>',
  troubleshooting: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.8-3.8a6 6 0 0 1-7.9 7.9l-6.9 6.9a2.1 2.1 0 0 1-3-3l6.9-6.9a6 6 0 0 1 7.9-7.9z"/>',
  development: '<path d="m8 7-5 5 5 5"/><path d="m16 7 5 5-5 5"/><path d="m13.5 4-3 16"/>',
  providers: '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
  models: '<rect x="6" y="6" width="12" height="12" rx="2.5"/><path d="M10 2.5v3.5M14 2.5v3.5M10 18v3.5M14 18v3.5M2.5 10H6M2.5 14H6M18 10h3.5M18 14h3.5"/>',
};
const TILE = {
  requirements: ['#34d399', '#059669'],
  install: ['#60a5fa', '#2563eb'],
  meeting: ['#c4a5ff', '#7c3aed'],
  commands: ['#818cf8', '#4f46e5'],
  room: ['#60a5fa', '#2563eb'],
  alignment: ['#2dd4bf', '#0d9488'],
  architecture: ['#818cf8', '#4f46e5'],
  settings: ['#a78bfa', '#7c3aed'],
  troubleshooting: ['#fb7185', '#e11d48'],
  development: ['#fbbf24', '#d97706'],
  providers: ['#f0a37f', '#c2410c'],
  models: ['#fcd34d', '#d97706'],
};

function iconTile(name) {
  const [a, b] = TILE[name];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40" role="img" aria-label="${name}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>
    <linearGradient id="h" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="40" height="40" rx="11" fill="url(#g)"/>
  <rect width="40" height="40" rx="11" fill="url(#h)"/>
  <rect x=".5" y=".5" width="39" height="39" rx="10.5" fill="none" stroke="#fff" stroke-opacity=".22"/>
  <g transform="translate(8.96 8.96) scale(0.92)" fill="none" stroke="#fff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">${GLYPHS[name]}</g>
</svg>
`;
}

// ============================================================ write

mkdirSync('assets/icons', { recursive: true });
const out = {
  'assets/dilemma-hero.svg': hero(),
  'assets/meeting-flow.svg': meetingFlow(),
  'assets/turn.svg': turn(),
  'assets/alignment.svg': alignment(),
  'assets/architecture.svg': architecture(),
};
for (const name of Object.keys(GLYPHS)) out[`assets/icons/${name}.svg`] = iconTile(name);
for (const [file, svg] of Object.entries(out)) writeFileSync(file, svg);
console.log(`wrote ${Object.keys(out).length} files:`, Object.keys(out).join(', '));
