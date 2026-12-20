// What a teammate says out loud for their morning update (owner, 2026-12-20: "they should identify themselves and their
// role before they start speaking, and end with something that lets me know it's the end of their summary ... not
// everyone saying that"). Their update with their name and job first and a sign-off last, each person with their own
// words, the same every day. Used for the spoken clip (server/maya/morning.ts) and the meeting's transcript and browser
// voice (client/src/baseboard/morningUpdate.ts). The written update is unchanged.

const INTROS: ReadonlyArray<(name: string, role: string) => string> = [
  (name, role) => `Hi, ${name} here, ${role}.`,
  (name, role) => `Morning, it's ${name}, ${role}.`,
  (name, role) => `${name} from ${role} here.`,
  (name, role) => `Hi, this is ${name}, ${role}.`,
];

const SIGN_OFFS: readonly string[] = [
  "That's it for me today.",
  "That's all from me.",
  "That's my update.",
  "That's everything on my side.",
  "Back to you.",
  "That's it from me for now.",
];

function pick(name: string, salt: number, count: number): number {
  let hash = salt;
  for (const char of name.trim().toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return hash % count;
}

/** "Payroll" → "payroll"; keeps words like "AI" as written. Empty when there is no job. */
function rolePhrase(role: string): string {
  return role.trim().split(/\s+/).filter(Boolean).map((word) => (word === word.toUpperCase() ? word : word.toLowerCase())).join(" ");
}

export function morningSignOff(name: string): string {
  return SIGN_OFFS[pick(name, 7, SIGN_OFFS.length)];
}

export function morningIntro(name: string, role: string): string {
  const job = rolePhrase(role);
  return job ? INTROS[pick(name, 3, INTROS.length)](name, job) : `Hi, ${name} here.`;
}

/** The update as spoken: who they are, the update, their sign-off. */
export function morningSpeech(name: string, role: string, spoken: string): string {
  const text = spoken.trim();
  return text ? `${morningIntro(name, role)} ${text} ${morningSignOff(name)}` : "";
}
