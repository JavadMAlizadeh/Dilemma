// Drives one benchmark meeting through MeetingSession on autopilot, with no human remarks.
import type { MeetingSession } from '../../src/meeting/session';

export interface DriveResult {
  /** The offer to skip the discussion (everyone gave the same blind answer, by the chair's map), if made. */
  skipOffer?: { position: string; count: number };
}

/**
 * Starts the meeting and resolves once it has stopped: concluded, or waiting for the human (which,
 * with no human, means it stopped on an error). With skipWhenAgreed on, the meeting offers to skip
 * the discussion when the blind answers agree; the harness takes the offer, as Dilemma 1.1.0's user
 * who accepts it would, and the chair writes the conclusion at once.
 */
export function driveMeeting(session: MeetingSession): Promise<DriveResult> {
  const result: DriveResult = {};
  return new Promise((resolve) => {
    const off = session.on('state', (s) => {
      if (s.skipOffer && !result.skipOffer) {
        result.skipOffer = { ...s.skipOffer };
        // Outside the state event: taking the offer restarts the engine, which emits state again.
        setImmediate(() => session.skipToConclusion());
        return;
      }
      if (!s.running && !s.analyzing.length && !s.skipOffer && (session.meeting.status === 'concluded' || s.awaitingUser)) {
        off();
        resolve(result);
      }
    });
    session.start();
  });
}
