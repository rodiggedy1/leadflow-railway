// AI teammates you can tag on a board (owner, 2026-12-19: "add maya's picture to the command chat top ... i want to be able
// to tag maya ... we can start with maya in command chat"). Owner-approved demo: Maya first in the header in the same tile
// as the team, no ring, a small spark where staff have their presence dot; in the tag list she has her own "AI team" group
// with her job on the right. Display only: tagging her puts "@Maya" in the message like any other tag.
import maya from "@/assets/baseboard-home/maya.jpg";

export type AiTeammate = { name: string; role: string; photo: string };

/** Who can be tagged on Command Chat. Other boards follow later, one agent at a time. */
/** The note LeadFlow posts when Maya's AI could not answer (same value as server/maya/chat.ts). */
export const MAYA_FAILED_ACTION = "maya_failed";
export const COMMAND_AI_TEAM: readonly AiTeammate[] = [{ name: "Maya", role: "Customer care", photo: maya }];

/** The tag list for what was typed after "@": AI teammates first, then the team (staff list unchanged). */
export function mentionOptions(query: string, team: readonly string[], ai: readonly AiTeammate[] = []): { ai: AiTeammate[]; team: string[]; all: string[] } {
  const q = query.toLowerCase();
  const aiMatches = ai.filter((member) => member.name.toLowerCase().startsWith(q));
  const aiNames = new Set(aiMatches.map((member) => member.name.toLowerCase()));
  const teamMatches = team.filter((name) => name.toLowerCase().startsWith(q) && !aiNames.has(name.toLowerCase()));
  return { ai: aiMatches, team: teamMatches, all: [...aiMatches.map((member) => member.name), ...teamMatches] };
}

/** The small four-point spark that marks an AI teammate (violet to teal). */
export function AiSpark({ className = "" }: { className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
    <defs><linearGradient id="bb-ai-spark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8b6cf0" /><stop offset="1" stopColor="#5fb3c9" /></linearGradient></defs>
    <path fill="url(#bb-ai-spark)" d="M12 1.5c.6 4.9 3.6 7.9 8.5 8.5-4.9.6-7.9 3.6-8.5 8.5-.6-4.9-3.6-7.9-8.5-8.5 4.9-.6 7.9-3.6 8.5-8.5z" />
  </svg>;
}
