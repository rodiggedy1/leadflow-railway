# Recipient check (2027-01-01)

Branch: `claude/recipient-check`, from live main `2d2e5d7cc`.
Server code + tests only. No database schema change, no data change, no scheduled-job change, no model-routing change,
no change to message wording, no new AI call and no new approval step.

## Why
An AI teammate guessed a customer's phone number and tried to text it. The texting tool only checked that the number
looked like a US number. Calls, emails, booking changes and the other actions had the same gap.

## What it does
Before any AI teammate texts, calls or emails a person, or changes something on their booking, LeadFlow's own code
checks that the number or email belongs to the person meant. The check lives in the shared tools every teammate uses
(Maya and the board teammates; Haiku, Sonnet and Opus all run through the same tools), so no model can skip it.

A number or email is used only when it comes from one of:
1. **A LeadFlow record key** the AI gives (`booking:123`, `leadflow:job:456`, `lead:7`, `cleaner:8`, `applicant:9`,
   `conversation:10`). The number or email is read from that record; the AI's own number is not used. If the AI also
   gives a number and it differs from the record's, nothing is done.
2. **The card's own customer**, as LeadFlow saved it on the card.
3. **Something a person on the team wrote** in that chat or thread (never an AI teammate's message).
4. **A LeadFlow record holding that number or email under the person's name** (bookings, visits, conversations the
   person wrote in themselves, quote leads, cleaners, teams, applicants, past customers, email senders).

What never counts: anything an AI wrote, a conversation only our side wrote to (or that an AI teammate started), and a
number or email on record for someone else. A number with no name and no record key is refused with "say who it's for".
A number outside the US is used for calls only, and only when someone on the team wrote it in the chat.

When the check fails, the tool returns a clear error ("isn't on any LeadFlow record … Don't guess numbers. Look the
person up … and give the record key"), nothing runs, and the AI looks the person up and tries again by itself.

## Covered
- Texts (`text_customer`), emails (`email_customer`), calls (`call_person`), team texts by phone (`text_team`: the named
  cleaner must be the one on that number), group texts (each named customer when drafted, and every person again just
  before their text goes out).
- Booking changes (`change_booking`), preferred and don't-send teams, new bookings (`book_cleaning`), ETA requests
  (`get_eta`, which uses today's actual appointment and its assigned team, as before), task cards (`create_task`),
  invoice set-up (email and phone), payment links (the link goes to the booking's own phone; a booking that isn't the
  person named is refused).
- Customer details saved from a card (`update_customer_details`): only on the card's customer's booking, and a new email
  only when the customer sent it to us or someone on the team wrote it.
- Messages waiting on a card: checked when put on the card, and again when the button is clicked.
- Queued calls: checked again just before dialling; if it no longer checks out, nobody is dialled and the teammate says
  why in the chat.
- The check runs before a conversation is created, so a refused number leaves no new conversation behind.

## Tool changes the AI sees
- New optional `record` field on the actions above; the phone can be left out when a record key is given.
- Optional name fields (`customerName`, `cleanerName`) where there were none, so LeadFlow can check the number is theirs.
- No instruction (system prompt) changes.

## Not changed
- Historical records (the earlier conversation is investigated separately).
- Model routing and the cost work; Felix stays paused.
- Read-only lookups; replies in a card's own email or portal thread; texting a team by its team name (the phone comes
  from the team record); `send_payment_link` still texts the booking's own phone.

## Database load
Reads only. The conversation lookup uses the indexed 10-digit phone column; bookings and applicants use their phone
indexes; the rest are small tables. The check stops as soon as a record with the person's name is found, asks for a name
before reading anything, and reads each chat thread once per AI turn.

## Tests
- `server/recipientCheck.test.ts` (new, 34 tests, invented data): the 1:39 case replayed (invented number refused with no
  text sent and no conversation made; the record key then sends exactly one text, to the record's number), each covered
  action, queued-call and card-click and group-text re-checks, name mismatches, AI-written and outbound-only sources not
  counting, international numbers, emails, new contact details.
- Older tool tests (`mayaTools`, `groupTexts`, `agentCalls`, `agentLookupsA`): a team member now "gives" their invented
  numbers in the chat (`server/maya/recipientCheckTestStaff.ts`), so they run as before.

## Rollback
- **Code:** revert this commit on main and release again.
- **Database:** none needed. Nothing is written by this change.
