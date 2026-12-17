// Baseboard Calls: shows a stored call transcript ("AI: …" / "User: …" lines) as speaker and words. Pure, no data.

/** Splits a stored transcript into speaker and words, without changing any text. */
export function transcriptLines(transcript: string) {
  const lines: Array<{ who: string; text: string }> = [];
  for (const raw of transcript.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = line.match(/^([A-Za-z][\w .'-]{0,30}):\s*(.*)$/);
    if (match) lines.push({ who: match[1], text: match[2] });
    else if (lines.length) lines[lines.length - 1].text += ` ${line}`;
    else lines.push({ who: "", text: line });
  }
  return lines;
}
