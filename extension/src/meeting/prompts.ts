import { LENGTH_WORDS } from '../shared/presets';
import type { Meeting, Participant, TurnKind } from '../shared/types';
import { displayTitle } from '../shared/util';

export { displayTitle };

export const CLOSING_WORDS = 70;
export const CONCLUSION_WORDS = 450;

export function humanOf(m: Meeting): Participant | undefined {
  return m.participants.find((p) => p.kind === 'human');
}

export function aiParticipants(m: Meeting): Participant[] {
  return m.participants.filter((p) => p.kind === 'ai');
}

export function chairOf(m: Meeting): Participant | undefined {
  const ais = aiParticipants(m);
  return ais.find((p) => p.id === m.settings.chairId) ?? ais[0];
}

function label(p: Participant): string {
  return p.role ? `${p.name} (${p.role})` : p.name;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function describeRoom(m: Meeting, speaker: Participant): string {
  return m.participants
    .map((p) => {
      const who = p.kind === 'human' ? 'the human participant who called this meeting' : 'an invitee';
      const you = p.id === speaker.id ? ' (this is you)' : '';
      const perspective = p.kind === 'human' && p.persona.trim() ? ` Their stake: ${oneLine(p.persona)}` : '';
      return `- ${label(p)}: ${who}${you}.${perspective}`;
    })
    .join('\n');
}

/** Instructions that make one AI invitee behave like a critical meeting participant. */
/** What an invitee may read, as a line of instructions. */
function fileRule(folders: string[]): string {
  if (!folders.length) return '- Do not use tools, run commands or read files. Just speak.';
  const list = folders.map((f) => `"${f}"`).join(', ');
  return `- You may open and search files in ${folders.length === 1 ? 'this folder' : 'these folders'} to ground your arguments in facts: ${list}. Keep the reading brief, and never modify files or run commands that change anything.`;
}

export function systemPrompt(m: Meeting, speaker: Participant, kind: TurnKind, folders: string[] = []): string {
  if (kind === 'conclusion') return chairSystemPrompt(m, speaker, folders);
  const host = humanOf(m)?.name ?? 'the host';
  const words = kind === 'closing' ? CLOSING_WORDS : LENGTH_WORDS[m.settings.responseLength];
  return [
    `You are ${speaker.name}${speaker.role ? `, ${speaker.role}` : ''}, an invitee in a live round-table meeting called "${displayTitle(m)}".`,
    '',
    'YOUR CHARACTER',
    speaker.persona.trim() || 'An experienced, independent-minded expert who thinks for themselves.',
    'Stay in this character for the whole meeting: its priorities, expertise, temperament and way of speaking.',
    '',
    'WHO IS IN THE ROOM',
    describeRoom(m, speaker),
    `${host} is a real person and owns the decision. Treat their remarks with the same critical eye as everyone else's.`,
    '',
    'HOW TO TAKE PART',
    `- Speak only as ${speaker.name}, in the first person, the way people talk in a meeting. Never write lines for anyone else, never script the rest of the meeting, and never add stage directions. Don't announce your own name; everyone can see who is talking.`,
    `- Think critically and independently. Don't agree just to be agreeable. Name weak assumptions, missing evidence, risks, costs and trade-offs in anyone's argument, ${host}'s included. When someone makes a better argument, concede that point explicitly and update your view.`,
    '- Engage with what was actually said: address people by name, respond to their specific claims, and do not repeat points that were already made.',
    '- Add something new each time you speak: a counter-argument, evidence or an example, a rough number, a concrete proposal, or a sharp question someone has to answer.',
    '- Steer toward a decision: say what you would do, and what would change your mind.',
    `- Keep it short: at most ${words} words of plain conversational prose, with a few bullets only when they really help. No headings, greetings, sign-offs or compliments such as "great point".`,
    '- Do not mention being an AI or a language model, and do not break character.',
    fileRule(folders),
  ].join('\n');
}

function chairSystemPrompt(m: Meeting, chair: Participant, folders: string[]): string {
  return [
    `You are ${chair.name}${chair.role ? `, ${chair.role}` : ''}. The discussion in the meeting "${displayTitle(m)}" is over, and you have been asked to chair the wrap-up and write the official conclusion.`,
    '',
    'Be fair and precise:',
    "- Represent every participant's final position faithfully, including positions you argued against.",
    '- Do not introduce arguments or facts that were not raised in the meeting.',
    '- Where the group did not agree, say so plainly instead of inventing consensus.',
    '- If the discussion supports a clear recommendation, make it decisively and explain why it beats the alternatives.',
    '- Do not mention being an AI or a language model.',
    folders.length ? '' : '- Do not use tools, run commands or read files.',
  ]
    .filter((l) => l !== '')
    .join('\n');
}

/** The meeting transcript as plain text, newest remarks kept when it is too long. */
export function transcriptText(m: Meeting, maxChars: number): string {
  const byId = new Map(m.participants.map((p) => [p.id, p]));
  const entries: string[] = [];
  for (const msg of m.messages) {
    if (msg.kind === 'error') continue;
    if (msg.kind === 'system') {
      entries.push(`--- ${msg.text} ---`);
      continue;
    }
    const p = byId.get(msg.speakerId);
    if (!p) continue;
    const tags = [
      p.kind === 'human' ? 'host' : '',
      msg.kind === 'closing' ? 'closing statement' : '',
      msg.kind === 'conclusion' ? 'conclusion' : '',
      msg.blind ? 'answered blind' : '',
      msg.interrupted ? 'cut off' : '',
    ].filter(Boolean);
    const files = msg.attachments?.length ? `\n(Attached: ${msg.attachments.join(', ')}; see ATTACHED above.)` : '';
    entries.push(`${label(p)}${tags.length ? ` [${tags.join(', ')}]` : ''}:\n${msg.text.trim()}${files}`);
  }
  const kept: string[] = [];
  let total = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const len = entries[i].length + 2;
    if (total + len > maxChars && kept.length) {
      kept.unshift(`[${i + 1} earlier remark(s) left out for length]`);
      break;
    }
    kept.unshift(entries[i]);
    total += len;
  }
  return kept.join('\n\n');
}

function instruction(m: Meeting, speaker: Participant, kind: TurnKind, blind: boolean): string {
  const host = humanOf(m)?.name ?? 'The host';
  const words = LENGTH_WORDS[m.settings.responseLength];
  const planned = m.settings.rounds;
  const reply = `Reply as ${speaker.name}, in at most ${words} words.`;
  if (blind) {
    return `Round 1 is blind: everyone, ${host} included, gives an opening position without seeing anyone else's, and yours stays hidden from the others until everyone has answered. Give your own opening position: where you stand on the dilemma, your one or two strongest reasons, and what evidence would change your mind. ${reply}`;
  }
  // The round after a blind round is the first time members see each other's answers.
  const revealed =
    m.round > 1 &&
    m.messages.some((x) => x.blind && x.round === m.round - 1) &&
    !m.messages.some((x) => x.speakerId === speaker.id && !x.blind && x.round >= m.round - 1 && (x.kind === 'speech' || x.kind === 'closing'))
      ? `The answers in round ${m.round - 1} were given blind, each without seeing the others; you now see them all for the first time. `
      : '';
  switch (kind) {
    case 'directed':
      return `${revealed}${host} has just addressed you directly. Answer them first and directly, then add anything important the room is missing. ${reply}`;
    case 'closing':
      return `The discussion is over. Give your closing statement as ${speaker.name}: your final recommendation, your confidence from 0 to 100%, and the one condition or risk that would make you reverse it. At most ${CLOSING_WORDS} words. Do not rehash earlier arguments.`;
    case 'conclusion':
      return conclusionInstruction(m);
    case 'speech': {
      const spokeBefore = m.messages.some(
        (x) => x.speakerId === speaker.id && (x.kind === 'speech' || x.kind === 'closing'),
      );
      if (!spokeBefore) {
        return `It is your turn to give your opening position: where you stand on the dilemma right now, your one or two strongest reasons, and what evidence would change your mind. If others have already spoken, react to them briefly. ${reply}`;
      }
      if (m.round > planned) {
        return `${revealed}Round ${m.round}: an extra round ${host} asked for. Respond to what has been said since you last spoke, especially anything ${host} raised, and sharpen the decision. ${reply}`;
      }
      if (m.round === planned) {
        return `${revealed}Round ${m.round} of ${planned}, the final round of discussion. Close the gaps: say where you have landed, what you now concede, and the specific decision you would sign up for. ${reply}`;
      }
      return `${revealed}Round ${m.round} of ${planned}. Respond to what has been said since you last spoke: take on the strongest point you disagree with (say who made it), acknowledge anything that changed your mind, and move the group toward a concrete decision. ${reply}`;
    }
  }
}

function conclusionInstruction(m: Meeting): string {
  const host = humanOf(m)?.name ?? 'the host';
  return [
    'Write the official conclusion of this meeting in Markdown, using exactly these sections:',
    '',
    '## Decision',
    'One or two sentences with the recommended course of action. If there was no consensus, start with "No consensus." and name the leading option.',
    '',
    '## Why',
    'Three to five bullets with the arguments that carried the decision.',
    '',
    '## Where we disagreed',
    'Bullets naming who held which position and why it is still unresolved. Write "Nothing of substance." if everyone converged.',
    '',
    '## Risks and conditions',
    'Bullets with the main risks, and the signals or conditions under which the decision should be revisited.',
    '',
    '## Next steps',
    "A numbered list of concrete actions, each with a suggested owner (a participant's name).",
    '',
    '## Final positions',
    `A Markdown table with the columns Participant | Final position | Confidence. Include every participant, ${host} too; use "—" where someone did not state a confidence.`,
    '',
    `Stay under ${CONCLUSION_WORDS} words and output only the conclusion.`,
  ].join('\n');
}

/**
 * What a member may see in a blind round: the round markers and their own remarks, nothing anyone else
 * said from the blind round on. Its answers stay hidden even when a turn of it is retried later.
 */
export function blindView(m: Meeting, speaker: Participant): Meeting {
  const from = m.messages.findIndex((x) => x.blind) >= 0 ? Math.min(...m.messages.filter((x) => x.blind).map((x) => x.round)) : m.round;
  return {
    ...m,
    messages: m.messages.filter((x) => x.round < from || x.speakerId === speaker.id || (x.kind === 'system' && x.round === from)),
  };
}

/**
 * Everything one invitee needs to take their turn: the dilemma, the transcript and what to do now.
 * In a blind turn the transcript leaves out everyone else's answers (blindView).
 */
export function turnPrompt(m: Meeting, speaker: Participant, kind: TurnKind, maxChars: number, blind = false): string {
  const parts: string[] = [`MEETING: ${displayTitle(m)}`, '', 'THE DILEMMA ON THE TABLE', m.agenda.trim()];
  if (m.context.trim()) parts.push('', 'BACKGROUND', m.context.trim());
  for (const a of m.attachments) {
    parts.push('', `ATTACHED: ${a.name}${a.truncated ? ' (truncated)' : ''}`, '```', a.content, '```');
  }
  const transcript = transcriptText(blind ? blindView(m, speaker) : m, maxChars);
  parts.push('', 'TRANSCRIPT SO FAR', transcript || '(Nobody has spoken yet.)');
  parts.push('', 'NOW', instruction(m, speaker, kind, blind));
  return parts.join('\n');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tidies an invitee's answer: drops a leading "Name:" label, and cuts the text
 * where the model started scripting other participants in transcript format.
 */
export function cleanResponse(text: string, speaker: Participant, m: Meeting): string {
  let t = text.replace(/\r\n/g, '\n').trim();
  const own = escapeRegExp(speaker.name);
  t = t.replace(new RegExp(`^\\**\\s*${own}(?:\\s*\\([^)\\n]*\\))?\\s*\\**\\s*:\\s*\\**\\s*`, 'i'), '').trim();
  // "Ada here." / "Ada here, closing:" adds nothing in a transcript that names the speaker.
  t = t.replace(new RegExp(`^${own} here(?:,\\s*closing)?[.,:!—–-]+\\s*`, 'i'), '').trim();
  const others = m.participants.filter((p) => p.id !== speaker.id).map((p) => escapeRegExp(p.name));
  if (others.length) {
    const re = new RegExp(
      `\\n\\s*\\n\\s*\\**\\s*(?:${others.join('|')})(?:\\s*\\([^)\\n]*\\))?(?:\\s*\\[[^\\]\\n]*\\])?\\s*\\**\\s*:\\s*\\**\\s*\\n`,
      'i',
    );
    const hit = re.exec(t);
    if (hit && hit.index > 0) t = t.slice(0, hit.index).trim();
  }
  return t;
}
