# AI cost roadmap

Goal (owner): $5 a day, reached as far as possible through better architecture, not less intelligence. The salesperson is
not touched. Every step is its own release with its own rollback. Steps 2 to 5 were approved together on 2026-12-29 and are
measured together once all are live (owner: "Do not wait 24 hours between releases").

Measured on production, 2026-12-29: about $59 a day at the pace of the measured window. Savings are estimates until measured.

| Step | What | Estimated saving a day | Status |
|---|---|---|---|
| 0 | Record each AI call (`ai_usage_steps`) | none | Live |
| 1 | One shared copy of the instructions for all AI teammates | about $10 | Live (2026-12-29) |
| 2 | Tool answers without repeated labels; nothing removed | about $8 | Built, ready to release |
| 3 | Never pay twice for the same unchanged content (below) | to be measured | Built, ready to release (new table `ai_saved_answers`) |
| 4 | Separate labels for each kind of AI work (below) | none; it shows where the money goes | Built, ready to release |
| 5 | Admin steps (claim, finish, bookkeeping) done in code | about $1.60 | Built, ready to release |
| 6 | Gmail notices without AI. Corrected 2026-12-29: every card where the AI can act stays with the AI | close to nothing | Built, ready to release (no switch, the owner's choice) |
| 7 | Better reuse of Instinct's instructions | about $3 | Built, ready to release |
| 8 | Cheaper models, per category | unknown | Only after step 4 has measured each category |

Steps 1, 2, 5 and 7 together: about $37 a day left (range $32 to $42). $5 a day is not proven by architecture alone.
Rule (owner, 2026-12-29): a saving never removes something the AI did. Code replaces the AI only where it does all of it.

## Step 3: never pay twice for the same content (owner, 2026-12-29)
"We should never pay twice to generate the same unchanged content." Save the finished answer with a fingerprint of the
exact text it was made from; make it again only when that text changes.

| Content | Before | Billed by |
|---|---|---|
| English line under Spanish texts (`server/smsTranslate.ts`) | Kept in memory only; lost at each restart, and only the newest 1,000 | Claude |
| Call summaries on the schedule (`server/schedulingRouter.ts`, `callsSummary`) | Never saved: written again for every job with a call transcript each time the schedule loads | OpenAI |
| Cleaners' checklist and job notes in Spanish or Portuguese (`server/cleanerRouter.ts`) | Never saved: translated again on every opening of the job | OpenAI |
| Card introductions (`server/boardAgentLines.ts`) | Already saved (`board_agent_lines`) | Claude |
| Call transcripts in English (`server/translationHelper.ts`) | Already saved | OpenAI |

The first three are now saved in `ai_saved_answers`. Every other AI call that runs when a page opens was checked too. These are
not saved, because the date or fresh numbers are part of the question or a person asks for a new answer: lead coaching tips,
closing advice, the urgent-conversation list, metrics alerts, campaign insights, the interview calendar and customer context.
They are on the OpenAI bill.

## Step 4: separate labels (owner, 2026-12-29)
Actual customer replies, translations, card introductions, call summaries and cleaner communications each get their own label.
Today translations, card introductions, call answers and others are all recorded as "customer_reply". Also record the AI calls
that are not recorded at all today (confirmation replies, board sorting, review replies, the weekly review). Numbers and
labels only; what the AI is asked and answers does not change.

| Label | What it is |
|---|---|
| `customer_reply` | Automatic replies to customer texts (only these now) |
| `translation` | English line under Spanish texts |
| `card_introduction` | The line an AI teammate writes above a card |
| `call_summary` | Instinct reading a finished customer or staff call |
| `email_reply` | Instinct answering customer emails |
| `first_reply` | First answer to a new lead (Thumbtack, or the office button) |
| `cleaner_notice` | Reading and answering cleaners' notices (already separate) |
| `complaint_check` | Weekly team report: looking for complaints |
| `follow_up`, `emergency`, `money_desk` | As before |
| `staff_draft`, `weekly_review`, `review_reply` | Saved-agent work; the last two were not recorded before |
| `confirmation_reply`, `board_sorting` | Small jobs on the cheap model; not recorded before |

Query: `docs/claude/ai-cost/cost-by-kind.sql`. Schedule call summaries are on the OpenAI bill and are not in this table.

## Step 8: cheaper models
No recommendation until each category has been measured on its own (owner, 2026-12-29).
