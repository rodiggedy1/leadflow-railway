/**
 * What on a card is an outstanding money decision, and what counts as deciding it (owner-approved 2026-12-30: "Never
 * interpret a general \"I handled it\" as authorization to settle an outstanding financial decision."). Used by the server
 * (server/maya/cardDuty) and by the card's Send it buttons. Pure functions only.
 */
/** Ordinary work that only sounds like money. */
const NOT_A_DECISION = /\b(?:credit|debit|gift) cards?\b|\bpayment (?:link|page|method)s?\b|\bcard (?:link|on file)\b/gi;
const MONEY = /\b(?:refund|credit|discount|(?:over)?charg|waive|waiv|compensat|reimburs|invoic|payout|payroll)\w*|\b(?:fees?|payments?|pay|paid|unpaid|billed|billing|deposits?|tips?|damages?|comped|money back|price (?:change|match|adjustment))\b/i;
const AMOUNT = /\$\s?\d/;
/** Is this step an outstanding money decision? */
export const isMoneyStep = (title: string): boolean => { const text = title.replace(NOT_A_DECISION, " "); return MONEY.test(text) || AMOUNT.test(text); };
/** The same for a card without steps, by its text, where a price alone (a cleaning's) says nothing. */
export const isMoneyText = (text: string): boolean => /\b(?:refund|overcharg|waive|waiv|compensat|reimburs|damage)\w*|\bcharged (?:twice|wrong)|\b(?:late|cancellation) fee\b/i.test(text);

const NOT_YET = /\b(?:should|shall|will|might|maybe|if|need(?:s)? to|has to|have to|going to|gonna|later|tomorrow|pending|waiting|whether|look(?:ing)? into|not sure|ask(?:ing)?|check(?:ing)? (?:on|with|if))\b|\b\w+(?:'|’)ll\b/i;
const sentences = (text: string) => text.replace(/([.!?])\s+/g, "$1\n").split("\n").map((part) => part.trim()).filter(Boolean);
const DECIDED = new RegExp([
  "\\b(?:refunded|credited|waived?|comped|reimbursed|compensated|invoiced|discounted|paid)\\b",
  "\\b(?:no|without|not|never|(?:do|did|wo)(?:n['’]?t| not)) (?:an? |any |the )?(?:late |cancellation )?(?:fees?|charg\\w+|refund\\w*|credit\\w*|discount|compensation)\\b",
  "\\b(?:charged?|refund|credit|billed?|reimburse|waive|keep) (?:her|him|them|it|the|this|that|for|\\$)",
  "^(?:yes|yep|ok|okay|sure|please|go ahead|approved)?[,.! ]*(?:please |and )?(?:charge|refund|credit|waive|bill)\\b",
  "\\b(?:refund|credit|payment|invoice|fee|charge|discount|deposit|compensation|money) (?:is |was |has been |went |already |all )*(?:sent|issued|done|processed|applied|given|collected|received|through|removed|cancel+ed|approved|settled|fine|stands)\\b",
  "\\bnothing (?:is )?ow(?:ed|ing)\\b", "\\$\\s?\\d[\\d.,]* (?:refund|credit|back|off|sent|given|applied)\\b"].join("|"), "i");
/** What the customer wants or says, or what hasn't happened, is not a decision. */
const UNDECIDED = new RegExp("\\b(?:wants?|asked|asks|requested|requests|demands?|says?|said|claims?|complain\\w*|(?:has|have|is|was|had)(?:n['’]?t| not)|(?:was|were|got|been) (?:over)?charged|not (?:yet |been )*(?:refunded|credited|paid|waived|reimbursed|invoiced))\\b", "i");
/** Did this person say what was decided about the money? "I refunded her", "no fee this time", "charge her": yes. "I handled
 * it", "did you refund her?", "I'll refund her tomorrow", "she wants a refund": no. */
export const saysMoneyDecision = (text: string): boolean => sentences(text).some((part) => !part.endsWith("?") && !NOT_YET.test(part) && !UNDECIDED.test(part) && DECIDED.test(part));
/** A plain answer to a question about the money ("yes", "it's settled"), not another question or a plan. */
export const answersPlainly = (text: string): boolean => Boolean(text.trim()) && !/\?/.test(text) && !NOT_YET.test(text);
