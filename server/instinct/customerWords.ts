// Small text helpers for finding a customer's own words (./customerAsked, ./changeFlags). Pure functions only.
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Does this text name the date outright: "January 5", "Jan 5th", "5 January", "1/5"? */
export function explicitDate(text: string, date: string): boolean {
  const [, month, dayOfMonth] = date.split("-").map(Number), name = `${MONTHS[month - 1]}[a-z]*\\.?`, number = `0?${dayOfMonth}(?:st|nd|rd|th)?`;
  return new RegExp(`\\b(?:${name} ${number}|${number}(?: of)? ${name}|0?${month}/0?${dayOfMonth})(?![\\d])`, "i").test(text);
}
/** The words alone, to compare what was quoted with what was written: no tags, punctuation, capitals or line breaks. */
export const customerWords = (text: string): string => text.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&(?:#39|rsquo|apos);/gi, "'").replace(/&quot;/gi, " ").replace(/&amp;/gi, "&")
  .toLowerCase().replace(/[‘’]/g, "'").replace(/[^a-z0-9'/:&\u00c0-\u024f]+/g, " ").trim();
