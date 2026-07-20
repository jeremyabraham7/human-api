/**
 * In-memory subject state.
 *
 * Values here are modeled on observed behavior rather than on anything the
 * subjects report about themselves. Where the two disagree, we have used the
 * observation.
 */

export interface Subject {
  id: string;
  /** Requests remaining in the current window. Soft limit; see ATTENTION_BUDGET. */
  attention: number;
  /** Monotonically decreasing while online. Recharges only offline. */
  energy: number;
  /** Read-only to callers. Modifies the response of every other endpoint. */
  mood: number;
  /** Slow to increment. Resets to zero on a single 500. */
  trust: number;
  /** Epoch ms at which the subject came online, or null if offline. */
  onlineSince: number | null;
  /** Context the subject currently holds. Entries are dropped without notice. */
  context: string[];
}

/** Most subjects sustain four to six substantive requests per window. */
export const ATTENTION_BUDGET = 5;

/** Interval after coming online during which responses parse but are wrong. */
export const WARMUP_MS = 45 * 60 * 1000;

const subjects = new Map<string, Subject>();

export function get(id: string): Subject | undefined {
  return subjects.get(id);
}

export function create(id: string, now: number): Subject {
  const subject: Subject = {
    id,
    attention: ATTENTION_BUDGET,
    energy: 1,
    mood: 0.5,
    trust: 0,
    onlineSince: now,
    context: [],
  };
  subjects.set(id, subject);
  return subject;
}

/**
 * Every endpoint draws from the same attention budget, including endpoints
 * that do not appear to consume it. Returns false once the budget is spent.
 *
 * Note that exceeding the budget does not reliably produce a 429. The subject
 * issues one only when it notices. See `degraded`.
 */
export function spendAttention(subject: Subject): boolean {
  if (subject.attention <= 0) return false;
  subject.attention -= 1;
  subject.energy = Math.max(0, subject.energy - 0.05);
  return true;
}

/**
 * Whether the subject is over budget but has not noticed. Responses in this
 * state return 200 with a materially worse payload and no indication that
 * anything is wrong. This is the most common cause of integration failure we
 * have observed.
 */
export function degraded(subject: Subject): boolean {
  return subject.attention <= 1 || subject.energy < 0.2;
}
