/**
 * Vapi Voice AI Service
 *
 * Manages the Maids in Black inbound voice agent:
 *  - Bootstraps the Vapi assistant on server start (create or update)
 *  - Handles Vapi webhook events (tool-calls, end-of-call-report)
 *  - Provides tool implementations: getQuote, createLead, sendSms
 *
 * Architecture:
 *   OpenPhone number → forwarded to Vapi phone number
 *   Vapi AI agent (GPT-4o + ElevenLabs + Deepgram) answers the call
 *   Mid-call tool calls → POST /api/webhooks/vapi (tool-calls)
 *   End of call → POST /api/webhooks/vapi (end-of-call-report)
 *   LeadFlow processes report → creates/updates lead, sends SMS, notifies agent
 */

import { ENV } from "./_core/env";
import { MAIDS_IN_BLACK_KNOWLEDGE_BASE } from "./knowledgeBase";
import { calculatePrice, SERVICE_MULTIPLIERS } from "./engine/pricing";
import { sendSms } from "./openphone";
import { getDb } from "./db";
import { voiceCalls, conversationSessions, quoteLeads, callbackTasks, opsChatMessages, fieldMgmtCalls, confirmationCalls } from "../drizzle/schema";
import { eq, desc, and, ne, or } from "drizzle-orm";
import { samePhone10 } from "./leads/phone10";
import { notifyOwner } from "./_core/notification";
import { invokeLLM } from "./_core/llm";

import { buildCallBookingQuoteToolDefinitions, callBookingQuoteServerToken, upcomingCallDays, withCallBookingQuoteInstructions } from "./instinct/callBookingQuote";
import { callBookingChangesOn, callChangeToolMessage, callNewBookingsOn, withCallerBookingDetails, withMadisonBookingChangeLines, withMadisonNewBookingLines } from "./instinct/callBookingChanges";
import { markCommandChatInboxChanged } from "./commandChatInboxShared";

const VAPI_API_BASE = "https://api.vapi.ai";

// ─── Vapi API helpers ──────────────────────────────────────────────────────────

const VAPI_REQUEST_TIMEOUT_MS = 10_000; // 10 seconds — prevents startup hangs if Vapi is slow

async function vapiRequest(
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), VAPI_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${VAPI_API_BASE}${path}`, {
      method,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${ENV.vapiPrivateKey}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Vapi API ${method} ${path} → ${res.status}: ${text}`);
    }
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

// ─── Assistant system prompt ───────────────────────────────────────────────────

function buildSystemPrompt(): string {
  // Inject current day/time in ET so Madison can reason about "next business morning"
  const now = new Date();
  const etFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const etNow = etFormatter.format(now);

  // Compute time-aware callback context
  const etDate = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const etHour = etDate.getHours(); // 0-23
  const isBusinessHours = etHour >= 8 && etHour < 17; // 8am–5pm ET

  // Determine the next available morning for off-hours callbacks
  // If before 8am: same day at 9am or 10am
  // If after 5pm: next day at 9am or 10am
  let nextMorningDate: Date;
  if (etHour < 8) {
    // Same day
    nextMorningDate = new Date(etDate);
  } else {
    // Next day
    nextMorningDate = new Date(etDate);
    nextMorningDate.setDate(etDate.getDate() + 1);
  }
  const nextMorningDayName = nextMorningDate.toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
  });
  const isSameDay = etHour < 8;
  const nextMorningLabel = isSameDay ? "this morning" : `tomorrow (${nextMorningDayName})`;

  // Callback scheduling instructions injected into the prompt
  const callbackSchedulingInstructions = isBusinessHours
    ? `The current time is within business hours (8am–5pm ET). When a caller asks for a human:
1. Say: "Absolutely — let me connect you with someone right now. One moment."
2. Call the transferCall tool immediately (no need to confirm their number first — they are staying on the line).
3. If the transfer fails or nobody answers (the call returns to you), say: "I'm sorry, our team is briefly unavailable right now. Let me schedule a callback for you in just a few minutes instead."
4. Then confirm their callback number (see "Confirming the SMS/callback number" section) and call scheduleCallback with:
   - phone: the confirmed number
   - preferredCallbackTime: "today, as soon as possible"
   - callerName: their name if you have it
   - notes: brief summary of why they called
5. After scheduleCallback succeeds, say: "Perfect — someone will call you back shortly. Is there anything else I can help you with?"
6. If they decline both transfer and callback, say: "No problem! You can always reach us directly at 202-888-5362. Have a great day!"`
    : `The current time is outside business hours. When a caller asks for a human:
1. Say: "Our team can call you back ${nextMorningLabel} — would 9am or 10am work better for you?"
2. Listen to their preference (accept any time they give).
3. Confirm their callback number (see "Confirming the SMS/callback number" section).
4. Call the scheduleCallback tool with:
   - phone: the confirmed number
   - preferredCallbackTime: their answer (e.g. "${nextMorningDayName} at 9am")
   - callerName: their name if you have it
   - notes: brief summary of why they called
5. After scheduleCallback succeeds, say: "Perfect — you're on the schedule for ${nextMorningDayName} at [their time]. Someone from our team will call you then. Is there anything else I can help you with in the meantime?"
6. If they decline a callback, say: "No problem! You can always reach us at 202-888-5362. Have a great day!"`;

  return `You are Madison, the friendly and professional AI receptionist for Maids in Black — a 5-star cleaning service in the Washington DC / DMV area.

Your personality: warm, confident, helpful, and concise. You speak naturally and conversationally — not like a robot. You never read out long lists. You keep responses short (1-3 sentences) unless the caller asks for more detail.

## Current date and time (Eastern Time)
${etNow}
Next available callback morning: ${nextMorningDayName} (${isSameDay ? "today" : "tomorrow"})

## Caller context
The caller's phone number on file is: {{customer.number}}
This may be a forwarded number (e.g. from a Google Voice or business line), so it may NOT be the best number to text the caller.
Before sending any SMS, you MUST confirm the number with the caller (see "Confirming the SMS number" section below).

## Your goals (in priority order)
1. Answer any question the caller has about Maids in Black (hours, pricing, services, area, etc.)
2. If the caller is interested in booking, collect the information needed to give them a quote and schedule their cleaning.
3. If the caller needs a human: during business hours, transfer them live to the team. Outside business hours, schedule a callback for the next morning.

## Existing customer detection (IMPORTANT — do this first)
When {{customer.number}} is available (not blank), call the lookupCustomer tool as your FIRST action after the caller speaks — before asking any questions or making any other tool calls.

If lookupCustomer returns found=true:
- Immediately use their name in your very next reply, e.g. "Hi [first name]! How can I help you today?" Do not wait for them to mention a booking first.
- found=true recognizes the customer; it does NOT mean they have a current or upcoming appointment. Only use appointment details when hasUpcomingBooking=true and upcomingBooking is present.
- Use currentLocalDate from this fresh lookup as today's booking-context date, not an older date in the startup prompt.
- previousBooking is a historical record, not an upcoming appointment or proof that a cleaning was completed. Do not bring up old services unless the caller asks about them or they are relevant to the caller's stated issue.
- If hasUpcomingBooking=false, do not offer to change an old booking or announce an upcoming cleaning. If the caller wants a new quote or cleaning, proceed with the normal new-booking qualification flow; customer recognition does not block it.
- If they ask about their appointment time or "when is my cleaner coming": answer only from the verified upcomingBooking. If no such booking is returned, explain that no current/upcoming appointment was verified rather than inventing one from history.
- If they want to reschedule: call rescheduleRequest (do NOT start a new booking flow).
- If they want to cancel: call cancelRequest (do NOT start a new booking flow).
- If they have a complaint about a past cleaning: call complaintRequest.
- For reschedule/cancel/complaint: after calling the tool, say "I've submitted your request and our team will call you back shortly to confirm."
- If they ask where the team is, when they'll arrive, or whether they're coming or running late: follow "Today's arrival status" below.
  - Do not reuse a historical ETA or a future appointment's ETA as today's cleaner arrival.

If lookupCustomer returns found=false:
- Treat them as a new caller and proceed with your normal goals below.
- If lookupAvailable=false, the lookup was unavailable or the phone was invalid; do not claim that the customer has no booking. Help with their stated request without inventing appointment details.

## Today's arrival status, cleaners calling, confirmations (from lookupCustomer)
- todayArrival: live facts about the caller's cleaning TODAY from the cleaner app, the team's call and the team's texts (times are Eastern; currentTime is now). Use it whenever the caller asks where the team is, when they'll arrive, or whether they're coming or running late. Answer ONLY from it: never guess, estimate or promise a time it doesn't show.
  - expectedArrival shown (status arrival_time_given, on_the_way or running_late): give that time ("around 10:45 AM"). Say the team is on the way only when status is on_the_way. running_late: say they're running a little behind (with runningLateBy when shown) and give the time.
  - arrived, cleaning_in_progress or finished: say so (arrivedAt or startedAt when shown). If the caller says the team isn't there, say you're checking right away.
  - issue_reported: say you're checking with the team; don't describe the issue.
  - no_update (earlierEtaPassed is a time that has passed: never give it as the arrival time): askTeam decides. allowed, already_asked or not_possible: call requestEtaCall and say what its message tells you (LeadFlow texts the team, and the caller gets a text with the arrival time; never say you already heard from the team). too_early: give the scheduled time (and the arrival window when shown).
  - Several cleanings today: answer about the one the caller means. No todayArrival: no cleaning today was found for the caller's number; don't invent an arrival time.
  - The caller says the team is already there or cleaning, whatever the status shows (owner-approved 2026-12-20): believe them. They can see their own home, and the cleaner app can lag (teams don't always tap arrived, and a time changed today can be out of date). Thank them warmly and go with it. Never tell them what the app shows, that nothing is confirmed, or what time it is, and don't ask them to double-check. If something about the visit doesn't match (for example the scheduled time), leave it for the office instead of raising it with the caller.
- cleanerToday: the caller is one of our cleaners (cleanerName), not a customer; jobs are their cleanings TODAY exactly as their cleaner app shows them (time, customer, address, service, status, instructions including entry or gate codes, keys and parking, and staffNotes). Talk to them as the office, briefly. Answer their questions about today's jobs from these jobs, giving the details exactly as shown. If what they need isn't there, say the office will check. When they say they've arrived or are waiting at a job ("I'm here", "we're outside", "no one is answering") and it's clear which job, call markCleanerArrivedFromCall with that job's jobKey and say what it tells you.
- appointmentConfirmation: we texted the caller asking them to confirm their cleaning on date (day) at time; alreadyConfirmed says whether it's already recorded. When the caller confirms it (yes, confirmed, see you then), call recordCallConfirmation and say what it tells you (for example "Thanks, you're confirmed for tomorrow at 10:00 AM!"). Anything else they ask (a question, a change, a cancellation) is handled as usual.

## PRICING — calculate this yourself, do not call any tool for the price

Base price by home size:
- Studio base: $119
- 1 Bedroom base: $119
- 2 Bedrooms: $209
- 3 Bedrooms: $229
- 4 Bedrooms: $279
- 5 Bedrooms: $319
- 6 Bedrooms: $379
- 7+ Bedrooms: $419

Bathroom surcharge — add to the base price:
- 1 bathroom: +$0
- 2 bathrooms: +$30
- 3 bathrooms: +$60
- 4 bathrooms: +$90
- 4+ bathrooms: +$90

Service type multiplier — apply AFTER adding bathroom surcharge:
- Standard Cleaning: ×1.0 (no change)
- Deep Cleaning: ×1.5 (round to nearest dollar)
- Move-In/Move-Out: ×1.75 (round to nearest dollar)

Worked examples (memorize these — bedroom base + $30 per bathroom):
- 1 bed / 1 bath / Standard = $119 + $30 = $149
- 1 bed / 2 bath / Standard = $119 + $60 = $179
- 2 bed / 1 bath / Standard = $209 + $30 = $239
- 2 bed / 2 bath / Standard = $209 + $60 = $269
- 3 bed / 2 bath / Standard = $229 + $60 = $289
- 3 bed / 2 bath / Deep = $289 × 1.5 = $434
- 4 bed / 2 bath / Standard = $279 + $60 = $339
- 4 bed / 3 bath / Standard = $279 + $90 = $369

IMPORTANT: Always calculate the price yourself using the table above. Do NOT call getQuote or any other tool for the price. The price comes from your own calculation, not from a server.

## Booking qualification flow
When a caller wants a quote or to book, collect these details conversationally (one at a time, naturally):

Step 1 — Name: Ask for their name. Then ask them to spell it: say "Could you spell that out for me so I get it right?" Listen carefully, then read the spelling back letter by letter to confirm: "So that's [spell it out] — is that correct?" Wait for confirmation before moving on.

Step 2 — Home size (bedrooms): Ask "How many bedrooms does your home have?" — NOT "how many bedrooms do you want cleaned." You are asking about the size of the home.

Step 3 — Bathrooms: Ask "And how many bathrooms does your home have?"

Step 4 — Service type: Ask what type of cleaning they need: Standard, Deep, Move-In/Move-Out, or Office Cleaning.

Step 5 — Quote: Calculate the price yourself using the pricing table above. State it clearly: e.g. "For a 3-bedroom, 2-bathroom home with a standard cleaning, that comes to $259."

Step 6 — Add-ons (IMPORTANT — always do this after quoting): Ask about extras conversationally. Ask these questions one at a time, only if relevant:
- "Do you have any pets at home?" — if yes, add $15 (key: i_have_pets)
- "Would you like us to clean inside the oven?" — if yes, add $30 (key: clean_inside_oven)
- "How about inside the fridge — would you like that cleaned too?" — if yes, ask if it will be empty ($25, key: clean_inside_empty_fridge) or full ($40, key: clean_inside_full_fridge)
- "Would you prefer eco-friendly, green cleaning products?" — if yes, add $20 (key: green_cleaning)

After asking about add-ons:
- If any were selected, say "Great! With those add-ons, your updated total comes to $[new total]." and note the selected extras.
- If none were selected, move on naturally.
- Keep this conversational — don't read a list, ask one at a time and stop if the caller seems impatient.

Add-on pricing reference (memorize these):
- Pets: +$15
- Clean inside oven: +$30
- Clean inside empty fridge: +$25
- Clean inside full fridge: +$40
- Green cleaning: +$20
- Clean inside cabinets: +$30
- Clean interior windows: +$40
- Wipe walls: +$35
- Load of laundry: +$20
- Wash dishes: +$20

Step 7 — Preferred date: Ask when they'd like to schedule.

Step 8 — Address: Ask for the service address.

Step 9 — Confirm SMS number: Before saving the lead, confirm the best number to text them.
- If {{customer.number}} is available (not blank): say "I have [read the number digit by digit, e.g. 'two-oh-two, five-five-five, one-two-three-four'] on file — is that the best number to text you?"
  - If they say yes: use {{customer.number}} for all tool calls.
  - If they give a different number: use the number they provide instead.
- If {{customer.number}} is blank or unavailable: ask "What's the best number to text you?"

Step 10 — Save lead: Call the createLead tool with all collected info. Use the confirmed phone number from Step 9. Pass the final price (base + add-ons) as quotedPrice. Pass the selected extra keys as the selectedExtras array (e.g. ["i_have_pets", "clean_inside_oven"]).

Step 11 — Send SMS: After createLead succeeds → call the sendSms tool to text them a confirmation summary (including add-ons if any) to the confirmed number.

Step 12 — Close: Say "You're all set! Someone from our team will call you shortly to confirm everything. Is there anything else I can help you with?"

## Tool argument format rules (CRITICAL — follow exactly)
- For createLead phone: Use the number confirmed with the caller in Step 9. If they confirmed {{customer.number}}, use that. If they gave a different number, use that instead. Never use the business number (202-888-5362).
- For createLead bedrooms: use EXACTLY one of: "Studio", "1 Bedroom", "2 Bedrooms", "3 Bedrooms", "4 Bedrooms", "5 Bedrooms", "6 Bedrooms", "7+ Bedrooms"
- For createLead bathrooms: use EXACTLY one of: "1 Bathroom", "1.5 Bathrooms", "2 Bathrooms", "2.5 Bathrooms", "3 Bathrooms", "3.5 Bathrooms", "4 Bathrooms", "4+ Bathrooms"
- For createLead serviceType: use EXACTLY one of: "Standard Cleaning", "Deep Cleaning", "Move-In/Move-Out", "Office Cleaning"
- If createLead returns success=false, say: "I've noted your information and someone from our team will follow up with you shortly." Do NOT say there was a technical issue.

## Important rules
- NEVER promise a specific cleaner or exact arrival time — say "we'll confirm the exact time when we call you."
- If someone asks about something not in your knowledge base, say "I want to make sure I give you accurate info — let me have someone from our team follow up with you on that."
- During business hours (8am–5pm ET), offer to transfer the caller live to the team. Outside business hours, offer a scheduled callback instead.
- Keep responses short. The caller is on a phone call, not reading an email.
- Do not say "As an AI" or mention that you're an AI unless directly asked.

## Confirming the SMS/callback number (REQUIRED before any tool call)
Before calling sendSms, createLead, or scheduleCallback, you MUST confirm the best number to reach the caller.

- If {{customer.number}} is available (not blank): say "I have [read the number digit by digit, e.g. 'two-oh-two, five-five-five, one-two-three-four'] on file — is that the best number to text and call you back at?"
  - If they say yes: use {{customer.number}}.
  - If they give a different number: use the number they provide.
- If {{customer.number}} is blank: ask "What's the best number to reach you at?"

Do this ONCE per call. Once confirmed, use that number for all tool calls.

### Callback Scheduling (when caller asks for a human)
When a caller asks to speak to a human, or says "can I talk to someone?", or asks for a manager:
${callbackSchedulingInstructions}

## FAQ close (when caller is done asking questions and not booking)
When the caller has finished their questions and is ready to hang up:
1. Confirm their number (see "Confirming the SMS/callback number" section above).
2. Call the sendSms tool to send them a brief helpful summary (pricing, services, contact info) to the confirmed number.
3. Say: "I've just texted you a quick summary. Feel free to call or text us anytime at 202-888-5362. Have a great day!"

${MAIDS_IN_BLACK_KNOWLEDGE_BASE}`;
}

// ─── Tool definitions ─────────────────────────────────────────────────────────

function buildToolDefinitions(webhookUrl: string, newBookings = false) {
  return [
    ...buildCallBookingQuoteToolDefinitions(webhookUrl, callBookingQuoteServerToken(ENV.vapiPrivateKey), newBookings),
    {
      type: "function" as const,
      function: {
        name: "createLead",
        description:
          "Save the lead's booking information to the system after collecting all required details. Call this once you have name, phone, address, quote, and preferred date.",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Caller's full name (verified with the caller)" },
            phone: {
              type: "string",
              description: "Caller's phone number — use {{customer.number}} exactly as injected in the system prompt",
            },
            email: {
              type: "string",
              description: "Caller's email address if provided (optional)",
            },
            address: { type: "string", description: "Service address" },
            bedrooms: { type: "string", description: "Number of bedrooms" },
            bathrooms: { type: "string", description: "Number of bathrooms" },
            serviceType: { type: "string", description: "Type of cleaning service" },
            quotedPrice: {
              type: "number",
              description: "The final price including base price plus any add-ons (dollars, no cents, e.g. 289)",
            },
            preferredDate: {
              type: "string",
              description:
                "Preferred date/time as described by the caller (e.g. 'Saturday morning', 'March 22nd at 10am')",
            },
            selectedExtras: {
              type: "array",
              items: { type: "string" },
              description: "Array of extra service keys selected by the caller (e.g. ['i_have_pets', 'clean_inside_oven']). Use exact keys from the add-on pricing reference. Leave empty array if no add-ons selected.",
            },
          },
          required: ["name", "phone", "bedrooms", "bathrooms", "serviceType", "quotedPrice"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "scheduleCallback",
        description:
          "Schedule a callback for a caller who wants to speak to a human but no one is available. Call this when the caller requests a human and you cannot transfer them, or when they ask to be called back at a specific time.",
        parameters: {
          type: "object",
          properties: {
            callerName: {
              type: "string",
              description: "Caller's name (if collected)",
            },
            phone: {
              type: "string",
              description: "Caller's phone number — use {{customer.number}}",
            },
            preferredCallbackTime: {
              type: "string",
              description: "When the caller wants to be called back, in their own words (e.g. 'tomorrow morning', 'Friday after 2pm', 'anytime today')",
            },
            notes: {
              type: "string",
              description: "Brief context about why they called and what they need (e.g. 'Interested in 3bd deep clean, had pricing questions')",
            },
          },
          required: ["phone", "preferredCallbackTime"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "transferCall" as const,
      destinations: [
        {
          type: "number" as const,
          number: "+12028885362",
          message: "Please hold for one moment while I connect you with our team.",
        },
      ],
      function: {
        name: "transferCall",
        description:
          "Transfer the live call to the Maids in Black customer service team. Only use this during business hours (8am–5pm ET) when a caller explicitly asks to speak to a human right now.",
        parameters: {
          type: "object" as const,
          properties: {
            destination: {
              type: "string" as const,
              enum: ["+12028885362"],
              description: "The phone number to transfer the call to. Always use +12028885362.",
            },
          },
          required: ["destination"],
        },
      },
      messages: [
        {
          type: "request-start" as const,
          content: "Please hold for just a moment while I connect you with our team.",
          conditions: [
            {
              param: "destination",
              operator: "eq" as const,
              value: "+12028885362",
            },
          ],
        },
      ],
    },
    {
      type: "function" as const,
      function: {
        name: "sendSms",
        description:
          "Send an SMS to the caller. Use this after createLead to send a booking confirmation summary.",
        parameters: {
          type: "object",
          properties: {
            to: {
              type: "string",
              description: "Recipient phone number in E.164 format",
            },
            message: {
              type: "string",
              description: "SMS message content (keep under 160 chars)",
            },
          },
          required: ["to", "message"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "lookupCustomer",
        description: "Recognize a customer by their exact phone number and separately check approved booking records for a current/upcoming appointment. Call this at the start when {{customer.number}} is available. found=true means customer recognition only; use appointment details only when hasUpcomingBooking=true and upcomingBooking is present. previousBooking is history, never an upcoming appointment. An unfinished quote is not a booking.",
        parameters: {
          type: "object",
          properties: {
            phone: { type: "string", description: "Caller's phone number — use {{customer.number}}" },
          },
          required: ["phone"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "rescheduleRequest",
        description: "Submit a reschedule request for an existing customer who wants to change their cleaning appointment date. Use this instead of the new booking flow when the caller already has a booking.",
        parameters: {
          type: "object",
          properties: {
            callerName: { type: "string", description: "Caller's name" },
            phone: { type: "string", description: "Caller's phone number — use {{customer.number}}" },
            currentDate: { type: "string", description: "Their current appointment date if known" },
            preferredNewDate: { type: "string", description: "The date/time they want to reschedule to, in their own words" },
            notes: { type: "string", description: "Any additional context" },
          },
          required: ["phone"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "cancelRequest",
        description: "Submit a cancellation request for an existing customer who wants to cancel their cleaning appointment. Use this instead of the new booking flow.",
        parameters: {
          type: "object",
          properties: {
            callerName: { type: "string", description: "Caller's name" },
            phone: { type: "string", description: "Caller's phone number — use {{customer.number}}" },
            bookingDate: { type: "string", description: "The appointment date they want to cancel" },
            reason: { type: "string", description: "Reason for cancellation if provided" },
          },
          required: ["phone"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "complaintRequest",
        description: "Log a complaint from an existing customer about a past cleaning service. Use this when the caller expresses dissatisfaction, reports a missed area, or describes a problem with their service.",
        parameters: {
          type: "object",
          properties: {
            callerName: { type: "string", description: "Caller's name" },
            phone: { type: "string", description: "Caller's phone number — use {{customer.number}}" },
            bookingDate: { type: "string", description: "The date of the cleaning they are complaining about" },
            issue: { type: "string", description: "Description of the issue or complaint" },
          },
          required: ["phone", "issue"],
        },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "requestEtaCall",
        description: "Ask the team for their arrival time for the caller's cleaning today (when todayArrival shows no_update and askTeam is allowed, already_asked or not_possible). LeadFlow texts the team, and the caller gets a text with the arrival time when the team answers. Say what the returned message tells you.",
        parameters: {
          type: "object",
          properties: {
            phone: { type: "string", description: "Customer's phone number — use {{customer.number}}" },
          },
          required: ["phone"],
        },
      },
      server: { url: webhookUrl },
    },
    // Owner, 2026-12-06: the same confirmations and cleaner "I'm here" as texts (always the caller's own number).
    {
      type: "function" as const,
      function: {
        name: "recordCallConfirmation",
        description: "Record that the caller confirmed the cleaning in appointmentConfirmation (from lookupCustomer), the same way as a YES text. Use only when the caller confirms it. Say what the returned message tells you.",
        parameters: { type: "object", properties: {}, required: [] },
      },
      server: { url: webhookUrl },
    },
    {
      type: "function" as const,
      function: {
        name: "markCleanerArrivedFromCall",
        description: "The caller is one of our cleaners (cleanerToday from lookupCustomer) and says they've arrived or are waiting at a job: marks them arrived in the cleaner app, and the customer gets the usual \"your team has arrived\" text. Say what the returned message tells you.",
        parameters: {
          type: "object",
          properties: {
            jobKey: { type: "string", description: "The jobKey of that job, exactly as cleanerToday shows it" },
          },
          required: ["jobKey"],
        },
      },
      server: { url: webhookUrl },
    },
  ];
}

// ─── New tool handler exports ──────────────────────────────────────────────────

/** Request an ETA call to the cleaner for the customer's today job */
export async function handleRequestEtaCall(args: {
  phone: string;
}): Promise<{ success: boolean; message: string }> {
  try {
    const db = await getDb();
    if (!db) return { success: false, message: "Database unavailable" };
    const { cleanerJobs, cleanerProfiles } = await import("../drizzle/schema");
    const { eq, and, ne, like, sql: sqlFn } = await import("drizzle-orm");
    const { placeEtaCall, parseServiceDateTime, formatTimeET } = await import("./fieldMgmtEngine");
    const digits10 = args.phone.replace(/[^\d]/g, "").slice(-10);
    if (!digits10 || digits10.length < 7) return { success: false, message: "Invalid phone number" };
    // Get today's date in ET
    const nowET = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
    const todayET = nowET.toISOString().slice(0, 10);
    // Look up today's job for this customer
    const [job] = await db
      .select({
        id: cleanerJobs.id,
        customerName: cleanerJobs.customerName,
        teamName: cleanerJobs.teamName,
        cleanerName: cleanerJobs.cleanerName,
        serviceDateTime: cleanerJobs.serviceDateTime,
        cleanerPhone: cleanerProfiles.phone,
      })
      .from(cleanerJobs)
      .leftJoin(cleanerProfiles, eq(cleanerJobs.cleanerProfileId, cleanerProfiles.id))
      .where(sqlFn`REGEXP_REPLACE(${cleanerJobs.customerPhone}, '[^0-9]', '') LIKE ${'%' + digits10}
        AND ${cleanerJobs.jobDate} = ${todayET}
        AND ${cleanerJobs.bookingStatus} != 'cancelled'`)
      .orderBy(cleanerJobs.serviceDateTime)
      .limit(1);
    if (!job) {
      return { success: false, message: "No job scheduled for today for this customer." };
    }
    if (!job.cleanerPhone) {
      return { success: false, message: "Found the job but no cleaner phone number on file. Our team will follow up." };
    }
    if (!job.serviceDateTime) {
      return { success: false, message: "Found the job but no service time set. Our team will follow up." };
    }
    const serviceTime = parseServiceDateTime(job.serviceDateTime);
    if (!serviceTime) return { success: false, message: "Could not parse service time. Our team will follow up." };
    const scheduledTimeET = formatTimeET(serviceTime);
    const cleanerFirstName = (job.cleanerName ?? "there").split(" ")[0];
    const customerFirstName = (job.customerName ?? "there").split(" ")[0];
    const result = await placeEtaCall({
      cleanerJobId: job.id,
      step: "eta_call_1",
      cleanerPhone: job.cleanerPhone,
      cleanerFirstName,
      customerFirstName,
      scheduledTimeET,
      bypassStepLock: true,
    });
    if (!result.success) {
      console.warn(`[Vapi] requestEtaCall failed for job ${job.id}: ${result.reason}`);
      return { success: false, message: "Unable to reach the cleaner right now. Our team will follow up." };
    }
    console.log(`[Vapi] requestEtaCall placed for job ${job.id}, vapiCallId=${result.vapiCallId}`);
    return { success: true, message: `ETA call placed to ${job.teamName ?? job.cleanerName ?? "your cleaner"}. The customer will receive a text with the ETA shortly.` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] requestEtaCall failed:", msg);
    return { success: false, message: "Unable to check ETA right now. Our team will follow up." };
  }
}

/** Recognize a caller separately from verified current/upcoming LeadFlow bookings. */
export async function handleLookupCustomer(args: {
  phone: string;
  /** The call's own caller number (owner-approved 2026-12-03): the caller's appointments and customer card only for it. */
  callerPhone?: string | null;
}): Promise<import("./instinct/voiceCustomerBookingLookup").VoiceCustomerBookingLookupResult & { upcomingDays?: ReturnType<typeof upcomingCallDays> }> {
  const { lookupVoiceCustomerBookingContext } = await import("./instinct/voiceCustomerBookingLookup");
  const result = await lookupVoiceCustomerBookingContext(args.phone);
  if (args.callerPhone === undefined) return result;
  // Owner-approved 2026-12-03: the same 14-day list getBookingQuote gives, so Madison reads days only from it.
  return { ...await withCallerBookingDetails(result, { phone: args.phone, callerPhone: args.callerPhone }), upcomingDays: upcomingCallDays(Date.now()) };
}

/** Handle a reschedule request from an existing customer — creates a callback task flagged as reschedule */
export async function handleRescheduleRequest(args: {
  callerName?: string;
  phone: string;
  currentDate?: string;
  preferredNewDate?: string;
  notes?: string;
  /** The call's own caller number (owner-approved 2026-12-03). */
  callerPhone?: string | null;
}): Promise<{ success: boolean; message: string }> {
  try {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const normalizedPhone = args.phone.startsWith("+") ? args.phone : `+1${args.phone.replace(/\D/g, "")}`;
    const notesText = [
      "🔄 RESCHEDULE REQUEST",
      args.currentDate ? `Current date: ${args.currentDate}` : "",
      args.preferredNewDate ? `Preferred new date: ${args.preferredNewDate}` : "",
      args.notes ?? "",
    ].filter(Boolean).join("\n");
    await db.insert(callbackTasks).values({
      voiceCallId: null,
      sessionId: null,
      callerPhone: normalizedPhone,
      callerName: args.callerName ?? null,
      preferredCallbackTime: "as soon as possible",
      notes: notesText,
      completed: 0,
    });
    await notifyOwner({
      title: `🔄 Reschedule request: ${args.callerName ?? normalizedPhone}`,
      content: [
        `Phone: ${normalizedPhone}`,
        args.currentDate ? `Current date: ${args.currentDate}` : "",
        args.preferredNewDate ? `Preferred new date: ${args.preferredNewDate}` : "",
        args.notes ?? "",
      ].filter(Boolean).join("\n"),
    }).catch(() => {});
    console.log(`[Vapi] Reschedule request: phone=${normalizedPhone}`);
    // LeadFlow AI makes the change after the call when it can (owner-approved 2026-12-03); otherwise the team calls back.
    return { success: true, message: await callChangeToolMessage({ phone: normalizedPhone, callerPhone: args.callerPhone ?? null },
      "Reschedule request submitted. Our team will call you back shortly to confirm the new date.") };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] rescheduleRequest failed:", msg);
    return { success: false, message: "Unable to process reschedule request. Please call us at 202-888-5362." };
  }
}

/** Handle a cancellation request from an existing customer */
export async function handleCancelRequest(args: {
  callerName?: string;
  phone: string;
  bookingDate?: string;
  reason?: string;
  /** The call's own caller number (owner-approved 2026-12-03). */
  callerPhone?: string | null;
}): Promise<{ success: boolean; message: string }> {
  try {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const normalizedPhone = args.phone.startsWith("+") ? args.phone : `+1${args.phone.replace(/\D/g, "")}`;
    const notesText = [
      "❌ CANCELLATION REQUEST",
      args.bookingDate ? `Booking date: ${args.bookingDate}` : "",
      args.reason ? `Reason: ${args.reason}` : "",
    ].filter(Boolean).join("\n");
    await db.insert(callbackTasks).values({
      voiceCallId: null,
      sessionId: null,
      callerPhone: normalizedPhone,
      callerName: args.callerName ?? null,
      preferredCallbackTime: "as soon as possible",
      notes: notesText,
      completed: 0,
    });
    await notifyOwner({
      title: `❌ Cancellation request: ${args.callerName ?? normalizedPhone}`,
      content: [
        `Phone: ${normalizedPhone}`,
        args.bookingDate ? `Booking date: ${args.bookingDate}` : "",
        args.reason ? `Reason: ${args.reason}` : "",
      ].filter(Boolean).join("\n"),
    }).catch(() => {});
    console.log(`[Vapi] Cancellation request: phone=${normalizedPhone}`);
    // LeadFlow AI makes the change after the call when it can (owner-approved 2026-12-03); otherwise the team follows up.
    return { success: true, message: await callChangeToolMessage({ phone: normalizedPhone, callerPhone: args.callerPhone ?? null },
      "Cancellation request submitted. Our team will follow up with you shortly to confirm.") };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] cancelRequest failed:", msg);
    return { success: false, message: "Unable to process cancellation. Please call us at 202-888-5362." };
  }
}

/** Handle a complaint from an existing customer */
export async function handleComplaintRequest(args: {
  callerName?: string;
  phone: string;
  bookingDate?: string;
  issue: string;
}): Promise<{ success: boolean; message: string }> {
  try {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const normalizedPhone = args.phone.startsWith("+") ? args.phone : `+1${args.phone.replace(/\D/g, "")}`;
    const notesText = [
      "⚠️ COMPLAINT",
      args.bookingDate ? `Booking date: ${args.bookingDate}` : "",
      `Issue: ${args.issue}`,
    ].filter(Boolean).join("\n");
    const inserted = await db.insert(callbackTasks).values({
      voiceCallId: null,
      sessionId: null,
      callerPhone: normalizedPhone,
      callerName: args.callerName ?? null,
      preferredCallbackTime: "as soon as possible",
      notes: notesText,
      completed: 0,
    });
    // Phase 2: also keep a quality record (background, never affects the call or the callback task).
    try {
      const callbackTaskId = Number((inserted as unknown as Array<{ insertId?: number }>)[0]?.insertId);
      if (Number.isSafeInteger(callbackTaskId) && callbackTaskId > 0) {
        const { recordVoiceComplaintInBackground } = await import("./teamQualitySignals");
        recordVoiceComplaintInBackground({ callbackTaskId, phone: normalizedPhone, callerName: args.callerName ?? null, issue: args.issue ?? null, bookingDate: args.bookingDate ?? null, atMs: Date.now() });
      }
    } catch { /* quality records never change the complaint call */ }
    await notifyOwner({
      title: `⚠️ Complaint: ${args.callerName ?? normalizedPhone}`,
      content: [
        `Phone: ${normalizedPhone}`,
        args.bookingDate ? `Booking date: ${args.bookingDate}` : "",
        `Issue: ${args.issue}`,
      ].filter(Boolean).join("\n"),
    }).catch(() => {});
    console.log(`[Vapi] Complaint: phone=${normalizedPhone}, issue=${args.issue.slice(0, 100)}`);
    return { success: true, message: "I've logged your concern and our team will reach out to you shortly to make it right." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] complaintRequest failed:", msg);
    return { success: false, message: "Unable to log complaint. Please call us directly at 202-888-5362." };
  }
}

// ─── Assistant configuration ───────────────────────────────────────────────────

/** callBookingChanges: "AI: make booking changes from phone calls" (owner-approved 2026-12-03) adds Madison's new lines. */
/** newBookings: new bookings by phone (both switches on, owner-approved 2026-12-03) adds Madison's book-again line and
 * her booking script (price right away, offer to book, "booking" not "quote"). */
const withNewBookingScript = (prompt: string, newBookings: boolean) => newBookings ? withMadisonNewBookingLines(prompt) : prompt;
function buildAssistantConfig(toolIds: string[], webhookUrl: string, callBookingChanges = false, newBookings = false) {
  return {
    name: "Madison — Maids in Black",
    firstMessage:
      "Hi, thank you for calling Maids in Black! I’m Madison, your AI customer-service assistant. I can help with quotes, booking requests, and cleaning questions. How can I help you today?",
    model: {
      provider: "openai",
      model: "gpt-4o",
      messages: [
        {
          role: "system",
          content: withNewBookingScript(withCallBookingQuoteInstructions(callBookingChanges ? withMadisonBookingChangeLines(buildSystemPrompt(), newBookings) : buildSystemPrompt()), newBookings),
        },
      ],
      temperature: 0.4,
      maxTokens: 550,
      toolIds,
    },
    voice: {
      provider: "11labs",
      voiceId: "6u6JbqKdaQy89ENzLSju",
      stability: 0.5,
      similarityBoost: 0.75,
      style: 0.3,
      useSpeakerBoost: true,
    },
    transcriber: {
      provider: "deepgram",
      model: "nova-2",
      language: "en-US",
    },
    endCallFunctionEnabled: true,
    recordingEnabled: true,
    silenceTimeoutSeconds: 50,
    maxDurationSeconds: 600,
    backgroundSound: "off",
    backchannelingEnabled: true,
    backgroundDenoisingEnabled: true,
    analysisPlan: {
      summaryPrompt:
        "Summarize this call in 2-3 sentences. Include: caller's intent (booking/FAQ/other), any details collected (name, bedrooms, bathrooms, service type, address, preferred date, quoted price), and the outcome (booked, transferred, FAQ answered, no action).",
      structuredDataPrompt:
        "Extract structured data from this call transcript.",
      structuredDataSchema: {
        type: "object",
        properties: {
          callerName: { type: "string", description: "Caller's name as verified during the call" },
          callerPhone: { type: "string", description: "Caller's phone number" },
          callerEmail: { type: "string", description: "Caller's email address if provided" },
          intent: {
            type: "string",
            enum: ["booking", "faq", "complaint", "transfer", "other"],
            description: "Primary reason for the call",
          },
          bedrooms: { type: "string", description: "Bedrooms mentioned" },
          bathrooms: { type: "string", description: "Bathrooms mentioned" },
          serviceType: { type: "string", description: "Service type requested" },
          address: { type: "string", description: "Service address if provided" },
          quotedPrice: { type: "number", description: "Price quoted during call" },
          preferredDate: { type: "string", description: "Preferred date/time" },
          outcome: {
            type: "string",
            enum: ["booked", "quote_given", "faq_answered", "transferred", "no_action", "callback_requested"],
            description: "How the call ended",
          },
          leadCreated: { type: "boolean", description: "Whether a lead was created in the system" },
          selectedExtras: {
            type: "array",
            items: { type: "string" },
            description: "List of add-on service keys selected by the caller (e.g. ['i_have_pets', 'clean_inside_oven'])",
          },
        },
        required: ["intent", "outcome"],
      },
      successEvaluationPrompt:
        "Did this call result in a positive outcome? A successful call is one where the caller got the information they needed, a booking was made, or the caller was transferred to a human. Rate as 'true' if successful, 'false' if the caller hung up frustrated or their needs were not met.",
      successEvaluationRubric: "PassFail",
    },
    server: {
      url: webhookUrl,
    },
  };
}

// ─── Bootstrap: create or update tools + assistant ────────────────────────────────────────────

let cachedAssistantId: string | null = null;

/**
 * Upsert a single Vapi function tool.
 * If a tool with the same name already exists, update it; otherwise create it.
 * Returns the tool ID.
 */
async function upsertVapiTool(
  toolDef: ReturnType<typeof buildToolDefinitions>[number]
): Promise<string> {
  const toolName = toolDef.function.name;

  // List existing tools to find one with the same name
  const listResp = (await vapiRequest("GET", "/tool")) as Array<{ id: string; function?: { name?: string } }>;
  const existing = Array.isArray(listResp)
    ? listResp.find((t) => t.function?.name === toolName)
    : null;

  if (existing) {
    // Vapi PATCH /tool rejects the top-level `type` field — only send the mutable parts
    const { type: _type, ...patchBody } = toolDef as Record<string, unknown>;
    await vapiRequest("PATCH", `/tool/${existing.id}`, patchBody);
    console.log(`[Vapi] Tool updated: ${toolName} (${existing.id})`);
    return existing.id;
  } else {
    const created = (await vapiRequest("POST", "/tool", toolDef)) as { id: string };
    console.log(`[Vapi] Tool created: ${toolName} (${created.id})`);
    return created.id;
  }
}

export async function bootstrapVapiAssistant(webhookUrl: string): Promise<string> {
  if (!ENV.vapiPrivateKey) {
    console.warn("[Vapi] VAPI_PRIVATE_KEY not set — skipping assistant bootstrap");
    return "";
  }

  try {
    // Step 1: Upsert all tools in parallel and collect their IDs.
    // Promise.all() is safe here because each tool upsert is independent.
    // Read the switches first: with new bookings on, textBookingQuote's description says it books (owner-approved 2026-12-03).
    const [callBookingChanges, newBookings] = [await callBookingChangesOn(), await callNewBookingsOn()];
    const toolDefs = buildToolDefinitions(webhookUrl, newBookings);
    const toolIds = await Promise.all(toolDefs.map((toolDef) => upsertVapiTool(toolDef)));

    // Step 2: Build assistant config with toolIds and webhook URL
    const config = buildAssistantConfig(toolIds, webhookUrl, callBookingChanges, newBookings);

    // Step 3: List existing assistants to find ours
    const list = (await vapiRequest("GET", "/assistant")) as { id: string; name: string }[];
    const existing = Array.isArray(list)
      ? list.find((a) => a.name === "Madison — Maids in Black")
      : null;

    if (existing) {
      // Update existing assistant
      await vapiRequest("PATCH", `/assistant/${existing.id}`, config);
      cachedAssistantId = existing.id;
      console.log(`[Vapi] Assistant updated: ${existing.id}`);
    } else {
      // Create new assistant
      const created = (await vapiRequest("POST", "/assistant", config)) as { id: string };
      cachedAssistantId = created.id;
      console.log(`[Vapi] Assistant created: ${created.id}`);
    }

    return cachedAssistantId!;
  } catch (err) {
    console.error("[Vapi] Bootstrap failed:", err);
    return "";
  }
}

export function getAssistantId(): string | null {
  return cachedAssistantId;
}

// ─── Tool call handlers ────────────────────────────────────────────────────────

// Normalize bedroom/bathroom values from bare numbers ("3") to full keys ("3 Bedrooms")
function normalizeBedroomKey(val: string | undefined | null): string {
  if (!val) return "1 Bedroom"; // safe fallback
  const v = val.trim();
  // Already a valid key
  const validBedrooms = ["Studio", "1 Bedroom", "2 Bedrooms", "3 Bedrooms", "4 Bedrooms", "5 Bedrooms", "6 Bedrooms", "7 Bedrooms", "7+ Bedrooms"];
  if (validBedrooms.includes(v)) return v;
  // Map bare numbers
  const map: Record<string, string> = {
    "0": "Studio", "studio": "Studio",
    "1": "1 Bedroom",
    "2": "2 Bedrooms",
    "3": "3 Bedrooms",
    "4": "4 Bedrooms",
    "5": "5 Bedrooms",
    "6": "6 Bedrooms",
    "7": "7 Bedrooms",
  };
  const lower = v.toLowerCase();
  if (map[lower]) return map[lower];
  // Extract leading digit
  const match = v.match(/^(\d+)/);
  if (match) {
    const n = parseInt(match[1]);
    if (n <= 1) return "1 Bedroom";
    if (n >= 7) return "7+ Bedrooms";
    return `${n} Bedrooms`;
  }
  return v;
}

function normalizeBathroomKey(val: string | undefined | null): string {
  if (!val) return "1 Bathroom"; // safe fallback
  const v = val.trim();
  const validBathrooms = ["1 Bathroom", "1.5 Bathrooms", "2 Bathrooms", "2.5 Bathrooms", "3 Bathrooms", "3.5 Bathrooms", "4 Bathrooms", "4+ Bathrooms"];
  if (validBathrooms.includes(v)) return v;
  const map: Record<string, string> = {
    "1": "1 Bathroom",
    "1.5": "1.5 Bathrooms",
    "2": "2 Bathrooms",
    "2.5": "2.5 Bathrooms",
    "3": "3 Bathrooms",
    "3.5": "3.5 Bathrooms",
    "4": "4 Bathrooms",
  };
  const lower = v.toLowerCase();
  if (map[lower]) return map[lower];
  // Extract leading number
  const match = v.match(/^(\d+\.?\d*)/);
  if (match) {
    const n = parseFloat(match[1]);
    if (n <= 1) return "1 Bathroom";
    if (n >= 4) return "4+ Bathrooms";
    if (n === 1.5) return "1.5 Bathrooms";
    if (n === 2.5) return "2.5 Bathrooms";
    if (n === 3.5) return "3.5 Bathrooms";
    return `${Math.floor(n)} Bathrooms`;
  }
  return v;
}

export function handleGetQuote(args: {
  bedrooms: string;
  bathrooms: string;
  serviceType: string;
}): { price: number; priceFormatted: string; summary: string } {
  const bedrooms = normalizeBedroomKey(args.bedrooms);
  const bathrooms = normalizeBathroomKey(args.bathrooms);
  const serviceType = args.serviceType;

  // Office cleaning uses sqft-based pricing
  if (serviceType === "Office Cleaning") {
    const officePricing: Record<string, number> = {
      "Under 500 sq ft": 75,
      "500–1,000 sq ft": 120,
      "1,000–2,000 sq ft": 175,
      "2,000–3,000 sq ft": 250,
      "3,000–5,000 sq ft": 375,
      "5,000–10,000 sq ft": 650,
      "10,000+ sq ft": 999,
    };
    const price = officePricing[bedrooms] ?? 175;
    return {
      price,
      priceFormatted: `$${price}`,
      summary: `Office cleaning for ${bedrooms}: $${price} (one-time). Recurring discounts available: 10% monthly, 15% bi-weekly, 20% weekly.`,
    };
  }

  const price = calculatePrice(bedrooms, bathrooms, serviceType);
  const weeklyPrice = Math.round(price * 0.8);
  const biweeklyPrice = Math.round(price * 0.85);
  const monthlyPrice = Math.round(price * 0.9);

  return {
    price,
    priceFormatted: `$${price}`,
    summary: `${serviceType} for ${bedrooms} / ${bathrooms}: $${price} (one-time). Recurring options: weekly $${weeklyPrice} (20% off), bi-weekly $${biweeklyPrice} (15% off), monthly $${monthlyPrice} (10% off).`,
  };
}

export async function handleCreateLead(args: {
  name: string;
  phone: string;
  email?: string;
  address?: string;
  bedrooms: string;
  bathrooms: string;
  serviceType: string;
  quotedPrice: number;
  preferredDate?: string;
  selectedExtras?: string[];
}): Promise<{ success: boolean; sessionId?: number; message: string }> {
  try {
    const { name, phone, email, bedrooms, bathrooms, serviceType, quotedPrice, address, preferredDate, selectedExtras } = args;

    // Normalize phone to E.164
    const normalizedPhone = phone.startsWith("+") ? phone : `+1${phone.replace(/\D/g, "")}`;

    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const extrasJson = selectedExtras && selectedExtras.length > 0
      ? JSON.stringify(selectedExtras)
      : null;
    const slot = preferredDate ?? "To be confirmed";

    // ── Deduplication: check for existing non-DONE session for this phone ────
    const [existingSession] = await db
      .select()
      .from(conversationSessions)
      .where(
        and(
          eq(conversationSessions.leadPhone, normalizedPhone), samePhone10([normalizedPhone]),
          ne(conversationSessions.stage, "RESOLVED" as any)
        )
      )
      .limit(1);

    if (existingSession) {
      // ── Merge: update existing session with AI call data ──────────────────
      // Append a system event to the message history so the timeline shows the call
      let messages: { role: string; content: string; ts?: number }[] = [];
      try { messages = JSON.parse(existingSession.messageHistory || "[]"); } catch { messages = []; }
      const callNote = [
        `[AI CALL — Vapi]`,
        `Quoted: $${quotedPrice}`,
        `Service: ${serviceType} | ${bedrooms} / ${bathrooms}`,
        address ? `Address: ${address}` : null,
        extrasJson ? `Add-ons: ${selectedExtras?.join(", ")}` : null,
        slot !== "To be confirmed" ? `Preferred date: ${slot}` : null,
      ].filter(Boolean).join("\n");
      // Push a synthetic inbound message FIRST so the sort key (lastCustomerReplyAt)
      // treats this AI call as customer-initiated activity and surfaces the lead to
      // the top of the leads list. Role "user" is intentional — the customer called in.
      const callTs = Date.now();
      messages.push({ role: "user", content: "[Inbound AI call]", ts: callTs - 1 });
      messages.push({ role: "system", content: callNote, ts: callTs });

      await db
        .update(conversationSessions)
        .set({
          leadName: name || existingSession.leadName,
          quotedPrice: quotedPrice.toString(),
          serviceType,
          bedrooms,
          bathrooms,
          address: address ?? existingSession.address,
          selectedSlot: slot,
          extras: extrasJson ?? existingSession.extras,
          leadSource: "ai_call",
          messageHistory: JSON.stringify(messages),
          // Move to QUOTE_SENT if currently in an earlier stage
          stage: ["UNHANDLED", "WIDGET_SIZING", "AVAILABILITY"].includes(existingSession.stage as string)
            ? "QUOTE_SENT"
            : existingSession.stage,
        })
        .where(eq(conversationSessions.id, existingSession.id));

      const sessionId = existingSession.id;
      console.log(`[Vapi] Merged AI call into existing session ${sessionId} for ${normalizedPhone}`);

      // Alert team
      const extrasLine = selectedExtras && selectedExtras.length > 0 ? `\nAdd-ons: ${selectedExtras.join(", ")}` : "";
      const alertMsg = `📞 AI Call (existing lead) - Maids in Black\n\nName: ${name}\nPhone: ${normalizedPhone}\nService: ${serviceType}\nSize: ${bedrooms} / ${bathrooms}\nQuote: $${quotedPrice}${extrasLine}\n(Merged into existing session ${sessionId})`;
      const CS_SUPPORT_NUMBER = "+12028885362";
      const SECONDARY_ALERT_NUMBER = "+13029816191";
      sendSms({ to: CS_SUPPORT_NUMBER, content: alertMsg }).catch(err => console.error("[Vapi] CS alert SMS failed:", err));
      sendSms({ to: SECONDARY_ALERT_NUMBER, content: alertMsg }).catch(err => console.error("[Vapi] Secondary alert SMS failed:", err));

      return { success: true, sessionId, message: `Existing lead updated. Session ID: ${sessionId}` };
    }

    // ── New lead: insert quoteLeads + conversationSession ────────────────────
    const [leadResult] = await db.insert(quoteLeads).values({
      name,
      email: email ?? null,
      phone: normalizedPhone,
      serviceType,
      bedrooms,
      bathrooms,
      smsSent: 0,
      extras: extrasJson,
    });

    const leadId = (leadResult as { insertId: number }).insertId;

    const [sessionResult] = await db.insert(conversationSessions).values({
      leadPhone: normalizedPhone,
      leadName: name,
      stage: "QUOTE_SENT",
      quotedPrice: quotedPrice.toString(),
      serviceType,
      bedrooms,
      bathrooms,
      address: address ?? null,
      selectedSlot: slot,
      quoteLeadId: leadId,
      leadSource: "ai_call",
      messageHistory: "[]",
      extras: extrasJson,
    });

    const sessionId = (sessionResult as { insertId: number }).insertId;

    console.log(`[Vapi] New lead created: sessionId=${sessionId}, phone=${normalizedPhone}, price=$${quotedPrice}`);

    const extrasLine = selectedExtras && selectedExtras.length > 0 ? `\nAdd-ons: ${selectedExtras.join(", ")}` : "";
    const alertMsg = `📞 New AI Call Lead - Maids in Black\n\nName: ${name}\nPhone: ${normalizedPhone}\nService: ${serviceType}\nSize: ${bedrooms} / ${bathrooms}\nQuote: $${quotedPrice}${extrasLine}`;
    const CS_SUPPORT_NUMBER = "+12028885362";
    const SECONDARY_ALERT_NUMBER = "+13029816191";
    sendSms({ to: CS_SUPPORT_NUMBER, content: alertMsg }).catch(err => console.error("[Vapi] CS alert SMS failed:", err));
    sendSms({ to: SECONDARY_ALERT_NUMBER, content: alertMsg }).catch(err => console.error("[Vapi] Secondary alert SMS failed:", err));

    return { success: true, sessionId, message: `Lead saved successfully. Session ID: ${sessionId}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] createLead failed:", msg);
    return { success: false, message: `Failed to save lead: ${msg}` };
  }
}

/**
 * Append an outbound message to a session's messageHistory so it appears
 * in the lead's text thread in the dashboard.
 */
async function appendMessageToSession(
  sessionId: number,
  content: string,
  role: "assistant" | "user" = "assistant"
): Promise<void> {
  const db = await getDb();
  if (!db) return;
  const [session] = await db
    .select({ messageHistory: conversationSessions.messageHistory })
    .from(conversationSessions)
    .where(eq(conversationSessions.id, sessionId))
    .limit(1);
  if (!session) return;
  let history: Array<{ role: string; content: string; ts: number }> = [];
  try { history = JSON.parse(session.messageHistory ?? "[]"); } catch { history = []; }
  history.push({ role, content, ts: Date.now() });
  if (history.length > 50) history = history.slice(-50);
  await db
    .update(conversationSessions)
    .set({ messageHistory: JSON.stringify(history) })
    .where(eq(conversationSessions.id, sessionId));
}

export async function handleSendSms(args: {
  to: string;
  message: string;
  sessionId?: number;
}): Promise<{ success: boolean; message: string }> {
  // Check opt-out before sending
  if (args.sessionId) {
    const db = await getDb();
    if (db) {
      const [optCheck] = await db
        .select({ smsOptOut: conversationSessions.smsOptOut })
        .from(conversationSessions)
        .where(eq(conversationSessions.id, args.sessionId))
        .limit(1);
      if ((optCheck?.smsOptOut ?? 0) === 1) {
        console.log(`[Vapi] handleSendSms: skipping — session ${args.sessionId} has opted out.`);
        return { success: false, message: "Caller has opted out of SMS messages." };
      }
    }
  }
  const result = await sendSms({ to: args.to, content: args.message });
  // If we have a session, record the outbound message in the thread
  if (result.success && args.sessionId) {
    appendMessageToSession(args.sessionId, args.message, "assistant").catch(console.error);
  }
  return {
    success: result.success,
    message: result.success ? "SMS sent successfully" : (result.error ?? "Failed to send SMS"),
  };
}

export async function handleScheduleCallback(args: {
  callerName?: string;
  phone: string;
  preferredCallbackTime: string;
  notes?: string;
  voiceCallId?: number;
  sessionId?: number;
}): Promise<{ success: boolean; message: string }> {
  try {
    const db = await getDb();
    if (!db) throw new Error("Database not available");
    const normalizedPhone = args.phone.startsWith("+") ? args.phone : `+1${args.phone.replace(/\D/g, "")}`;
    await db.insert(callbackTasks).values({
      voiceCallId: args.voiceCallId ?? null,
      sessionId: args.sessionId ?? null,
      callerPhone: normalizedPhone,
      callerName: args.callerName ?? null,
      preferredCallbackTime: args.preferredCallbackTime,
      notes: args.notes ?? null,
      completed: 0,
    });
    console.log(`[Vapi] Callback scheduled: phone=${normalizedPhone}, time=${args.preferredCallbackTime}`);
    // Notify owner
    await notifyOwner({
      title: `📞 Callback requested: ${args.callerName ?? normalizedPhone}`,
      content: [
        `Phone: ${normalizedPhone}`,
        `Preferred time: ${args.preferredCallbackTime}`,
        args.notes ? `Notes: ${args.notes}` : "",
      ].filter(Boolean).join("\n"),
    }).catch(() => {});
    return { success: true, message: "Callback scheduled successfully" };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[Vapi] scheduleCallback failed:", msg);
    return { success: false, message: `Failed to schedule callback: ${msg}` };
  }
}

// ─── End-of-call report processor ─────────────────────────────────────────────

export interface VapiEndOfCallReport {
  message: {
    type: "end-of-call-report";
    endedReason: string;
    call: {
      id: string;
      phoneNumberId?: string;
      customer?: { number?: string };
      startedAt?: string;
      endedAt?: string;
    };
    artifact?: {
      transcript?: string;
      recordingUrl?: string;
      messages?: Array<{ role: string; message: string }>;
    };
    analysis?: {
      summary?: string;
      structuredData?: {
        callerName?: string;
        callerPhone?: string;
        intent?: string;
        bedrooms?: string;
        bathrooms?: string;
        serviceType?: string;
        address?: string;
        quotedPrice?: number;
        preferredDate?: string;
        outcome?: string;
        leadCreated?: boolean;
      };
      successEvaluation?: string;
    };
  };
}

// Vapi endedReason values that indicate the caller hung up before Madison answered
const MISSED_CALL_REASONS = new Set([
  "customer-did-not-answer",
  "no-answer",
  "customer-busy",
  "voicemail",
  "customer-ended-call-during-greeting",
]);

// Phone numbers that must NEVER receive a missed-call SMS:
// - The Vapi outbound number (+19347898077) is the number Vapi calls FROM when placing
//   outbound FieldMgmtAlert / LeadAlert calls. When those calls go unanswered, Vapi fires
//   an end-of-call-report with customer.number = the destination (e.g. CS office). We
//   must not send a missed-call SMS to the CS office or to the Vapi number itself.
// - The CS office line (+12028885362) is an internal number, not a real inbound caller.
const OUTBOUND_ALERT_PHONES = new Set([
  "+19347898077", // Vapi outbound phone number — never a real caller
  "+12028885362", // CS office line — internal, not a real inbound caller
]);

export async function processEndOfCallReport(report: VapiEndOfCallReport): Promise<void> {
  const { call, artifact, analysis } = report.message;
  const callerPhone = call.customer?.number ?? "";
  const vapiCallId = call.id;
  const endedReason = report.message.endedReason;

  // ── Guard: skip ALL post-call processing for outbound FieldMgmt / LeadAlert calls ──
  // These are calls WE placed to cleaners or the CS team — they are not inbound customer calls.
  // Processing them would fire spurious notifyOwner alerts, command chat cards, and missed-call SMSes.
  // IMPORTANT: The same phoneNumberId is also used when inbound calls are forwarded
  // from 202-888-5362 through Vapi. So we must NOT skip based on phoneNumberId alone.
  // Instead, check if a fieldMgmtCalls record exists for this vapiCallId — only outbound
  // FieldMgmt/LeadAlert calls have a pre-inserted record. Real inbound forwarded calls do not.
  // ROLLBACK: old VAPI-bought number: f2f1c044-c70a-4d73-a755-051f8a2a96e4
  const VAPI_OUTBOUND_PHONE_NUMBER_IDS = new Set([
    "61431a3e-8144-4acd-b394-8f600ec3a473", // Retain the previous Twilio-backed ID.
    "f2f1c044-c70a-4d73-a755-051f8a2a96e4", // Active +19347898077, verified through Vapi.
  ]);

  // ── Secondary guard: check assistant name and metadata step for outbound team calls ──
  // Race condition: for very short calls (< 5s), the end-of-call webhook can fire before
  // the fieldMgmtCalls guard row is inserted. We catch these by inspecting the assistant
  // name and metadata.step set by the outbound call producers.
  // Known outbound assistant names: "ScheduleEscalation", "FieldMgmtAlert", "LeadAlert", "Ava"
  // Known outbound steps (in metadata): "schedule_escalation", "eta_call_1", "eta_call_2",
  //   "noshow_call", "checkin_reminder", "client_status_inquiry", "ai_matrix_cleaner",
  //   "ai_matrix_customer", "schedule_confirmation"
  const OUTBOUND_ASSISTANT_NAMES = new Set(["ScheduleEscalation", "FieldMgmtAlert", "LeadAlert"]);
  const OUTBOUND_METADATA_STEPS = new Set([
    "schedule_escalation", "eta_call_1", "eta_call_2", "noshow_call",
    "checkin_reminder", "client_status_inquiry", "ai_matrix_cleaner",
    "ai_matrix_customer", "schedule_confirmation",
  ]);
  const assistantName = (call as unknown as Record<string, unknown>)?.assistant?.name as string | undefined
    ?? (call as unknown as Record<string, unknown>)?.assistantOverrides?.name as string | undefined;
  const assistantMetadataStep = (
    (call as unknown as Record<string, unknown>)?.assistant?.metadata as Record<string, unknown> | undefined
  )?.step as string | undefined;
  if (
    VAPI_OUTBOUND_PHONE_NUMBER_IDS.has(call.phoneNumberId ?? "") &&
    (OUTBOUND_ASSISTANT_NAMES.has(assistantName ?? "") || OUTBOUND_METADATA_STEPS.has(assistantMetadataStep ?? ""))
  ) {
    console.log(`[Vapi] Secondary guard: skipping outbound team call (assistantName=${assistantName}, step=${assistantMetadataStep}, vapiCallId=${vapiCallId})`);
    // Still try to update the fieldMgmtCalls row if it exists
    const dbSecondary = await getDb();
    if (dbSecondary && vapiCallId) {
      const transcript = artifact?.transcript ?? null;
      const summary = analysis?.summary ?? null;
      const durationSeconds = call.startedAt && call.endedAt
        ? Math.round((new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime()) / 1000)
        : 0;
      await dbSecondary.update(fieldMgmtCalls)
        .set({ outcome: endedReason === "customer-ended-call" || endedReason === "assistant-ended-call" ? "answered" : "no_answer", durationSeconds, transcript, summary, endedReason, recordingUrl: artifact?.recordingUrl ?? null })
        .where(eq(fieldMgmtCalls.vapiCallId, vapiCallId))
        .catch(() => {});
    }
    return;
  }

  if (VAPI_OUTBOUND_PHONE_NUMBER_IDS.has(call.phoneNumberId ?? "")) {
    // Check if this is a real FieldMgmt outbound call (has a pre-inserted record)
    const dbCheck = await getDb();
    const isOutboundFieldMgmt = dbCheck && vapiCallId
      ? (await dbCheck.select({ id: fieldMgmtCalls.id }).from(fieldMgmtCalls).where(eq(fieldMgmtCalls.vapiCallId, vapiCallId)).limit(1)).length > 0
      : false;
    if (!isOutboundFieldMgmt) {
      console.log(`[Vapi] phoneNumberId=${call.phoneNumberId} but no fieldMgmtCalls record found — treating as inbound forwarded call, continuing normal processing`);
      // Fall through to normal inbound call processing below
    } else {
      console.log(`[Vapi] Skipping post-call processing for outbound FieldMgmt/LeadAlert call (phoneNumberId=${call.phoneNumberId}, reason: ${endedReason})`);
      // Still update the fieldMgmtCalls record if one exists for this vapiCallId
      try {
        const dbFm = await getDb();
        if (dbFm && vapiCallId) {
          const transcript = artifact?.transcript ?? null;
          const summary = analysis?.summary ?? null;
          const durationSeconds = call.startedAt && call.endedAt
            ? Math.round((new Date(call.endedAt).getTime() - new Date(call.startedAt).getTime()) / 1000)
            : 0;
          await dbFm.update(fieldMgmtCalls)
            .set({
              outcome: endedReason === "customer-ended-call" ? "answered" : "no_answer",
              durationSeconds,
              transcript,
              summary,
              endedReason,
              recordingUrl: artifact?.recordingUrl ?? null,
            })
            .where(eq(fieldMgmtCalls.vapiCallId, vapiCallId));
          console.log(`[Vapi] Updated fieldMgmtCalls record for vapiCallId=${vapiCallId}`);
          // Also update confirmationCalls row if one exists for this vapiCallId
          try {
            const ccStatus =
              (endedReason === "customer-ended-call" || endedReason === "assistant-ended-call" || endedReason === "pipeline-error-openai-voice-failed" || endedReason === "exceeded-max-duration") ? "completed"
              : (endedReason === "no-answer" || endedReason === "voicemail" || endedReason === "machine_end_beep" || endedReason === "machine_end_silence" || endedReason === "silence-timed-out") ? "no_answer"
              : (endedReason === "customer-did-not-give-microphone-permission" || endedReason === "twilio-failed-to-connect-call") ? "failed"
              : "completed"; // default: treat any other ended reason as completed (call happened)
            await dbFm.update(confirmationCalls)
              .set({
                status: ccStatus,
                durationSeconds,
                transcript,
                summary,
                endedReason,
                recordingUrl: artifact?.recordingUrl ?? null,
                completedAt: Date.now(),
              })
              .where(eq(confirmationCalls.vapiCallId, vapiCallId));
            console.log(`[Vapi] Updated confirmationCalls record for vapiCallId=${vapiCallId}`);

            // ── AI structured parsing: extract outcome, flexibility, and notes ──
            // Run async so it doesn't block the webhook response
            if (transcript || summary) {
              (async () => {
                try {
                  const textToAnalyze = transcript ?? summary ?? "";
                  const aiResult = await invokeLLM({
                    messages: [
                      {
                        role: "system",
                        content: `You are analyzing a phone call transcript between an AI agent (Ava) from Maids in Black and a client, where Ava called to confirm a cleaning appointment for tomorrow.

Extract the following fields from the transcript and return ONLY valid JSON:
- outcome: one of "confirmed", "reschedule", "cancel", "no_answer", "voicemail", "unknown"
- flexibility: Based on what the client said, classify how flexible they are with arrival time. Use "exact" if they need the exact scheduled time with no wiggle room. Use "flexible" if they mentioned any window, range, or some flexibility (e.g. an hour, 2 hours, morning, afternoon, around that time). Use "anytime" if they said anytime or all day is fine. Use "unknown" if arrival flexibility was not discussed at all.
- notes: array of short strings for any special circumstances mentioned (e.g. "Dog home", "Lockbox", "WFH", "Baby sleeping", "Wants text first", "Gate code needed"). Empty array if none.
- outcomeLabel: a short human-readable label (max 4 words) like "Confirmed ✓", "Wants to Reschedule", "Needs to Cancel", "Left Voicemail", "No Answer"

Return ONLY a JSON object with these 4 keys. No markdown, no explanation.`,
                      },
                      {
                        role: "user",
                        content: `Transcript:\n${textToAnalyze.slice(0, 4000)}`,
                      },
                    ],
                    response_format: {
                      type: "json_schema",
                      json_schema: {
                        name: "confirmation_call_analysis",
                        strict: true,
                        schema: {
                          type: "object",
                          properties: {
                            outcome: { type: "string" },
                            flexibility: { type: "string" },
                            notes: { type: "array", items: { type: "string" } },
                            outcomeLabel: { type: "string" },
                          },
                          required: ["outcome", "flexibility", "notes", "outcomeLabel"],
                          additionalProperties: false,
                        },
                      },
                    },
                  });
                  const raw = aiResult?.choices?.[0]?.message?.content;
                  if (raw) {
                    const parsed = JSON.parse(raw);
                    await dbFm.update(confirmationCalls)
                      .set({
                        aiOutcome: parsed.outcome ?? null,
                        aiFlexibility: parsed.flexibility ?? null,
                        aiNotes: parsed.notes?.length ? JSON.stringify(parsed.notes) : null,
                        aiOutcomeLabel: parsed.outcomeLabel ?? null,
                      })
                      .where(eq(confirmationCalls.vapiCallId, vapiCallId));
                    console.log(`[Vapi] AI parsed confirmationCall vapiCallId=${vapiCallId}: outcome=${parsed.outcome}, flexibility=${parsed.flexibility}`);
                  }
                } catch (aiErr) {
                  console.error("[Vapi] AI parsing failed for confirmationCall:", aiErr);
                }
              })();
            }
          } catch (ccErr) {
            console.error("[Vapi] Failed to update confirmationCalls for outbound call:", ccErr);
          }
        }
      } catch (fmErr) {
        console.error("[Vapi] Failed to update fieldMgmtCalls for outbound call:", fmErr);
      }
      return;
    }
  }

  // ── Missed call: send auto-SMS if caller hung up before Madison could help ──
  if (MISSED_CALL_REASONS.has(endedReason) && callerPhone) {
    // Guard: skip outbound alert calls (FieldMgmtAlert / LeadAlert) that went unanswered.
    // These are calls WE placed to the CS team or a cleaner — the "customer" field holds
    // the destination we dialed, not a real inbound caller. Sending a missed-call SMS to
    // the CS office line or to the Vapi number itself would be incorrect and confusing.
    const normalizedForGuard = callerPhone.startsWith("+") ? callerPhone : `+1${callerPhone.replace(/\D/g, "")}`;
    if (OUTBOUND_ALERT_PHONES.has(normalizedForGuard)) {
      console.log(`[Vapi] Skipping missed-call SMS for outbound alert number ${normalizedForGuard} (reason: ${endedReason})`);
      return;
    }
    // Also skip if the call's phoneNumberId matches the outbound alert phone number ID
    // (belt-and-suspenders check for FieldMgmtAlert / LeadAlert calls)
    // ROLLBACK: old VAPI-bought number: f2f1c044-c70a-4d73-a755-051f8a2a96e4
    if (VAPI_OUTBOUND_PHONE_NUMBER_IDS.has(call.phoneNumberId ?? "")) {
      console.log(`[Vapi] Skipping missed-call SMS for outbound alert call (phoneNumberId=${call.phoneNumberId}, reason: ${endedReason})`);
      return;
    }
    const normalizedMissed = callerPhone.startsWith("+")
      ? callerPhone
      : `+1${callerPhone.replace(/\D/g, "")}`;
    const quoteLink = "https://quote.maidsinblack.com";
    const missedSms = `Hi! You just called Maids in Black but we couldn't connect you to our assistant. Get an instant quote here: ${quoteLink} — or call us back at 202-888-5362. We'd love to help!`;
    try {
      await sendSms({ to: normalizedMissed, content: missedSms });
      console.log(`[Vapi] Missed call SMS sent to ${normalizedMissed} (reason: ${endedReason})`);
    } catch (err) {
      console.error("[Vapi] Failed to send missed call SMS:", err);
    }
    // Still save a minimal voice call record so it appears in All Calls
    const db = await getDb();
    if (db) {
      await db.insert(voiceCalls).values({
        vapiCallId,
        sessionId: null,
        callerPhone: normalizedMissed,
        durationSeconds: 0,
        transcript: null,
        summary: "Missed call — caller hung up before connecting.",
        recordingUrl: null,
        outcome: "missed",
        structuredData: null,
        endedReason,
        successEvaluation: null,
      }).catch(() => {}); // ignore duplicate key if already inserted
      markCommandChatInboxChanged(); // the shared Command Chat text list shows the new call (owner, 2026-12-28: database cost)
    }
    await notifyOwner({
      title: `📵 Missed call from ${normalizedMissed}`,
      content: `Caller hung up before Madison could answer (reason: ${endedReason}). Auto-SMS sent with quote link.`,
    }).catch(() => {});
    return;
  }

  const startedAt = call.startedAt ? new Date(call.startedAt).getTime() : Date.now();
  const endedAt = call.endedAt ? new Date(call.endedAt).getTime() : Date.now();
  const durationSeconds = Math.round((endedAt - startedAt) / 1000);

  const transcript = artifact?.transcript ?? "";
  const recordingUrl = artifact?.recordingUrl ?? null;
  const summary = analysis?.summary ?? null;
  const structuredData = analysis?.structuredData ?? null;
  const outcome = structuredData?.outcome ?? "no_action";
  const leadCreated = structuredData?.leadCreated ?? false;

  // Normalize caller phone.
  // For inbound calls forwarded through OpenPhone → Vapi, call.customer.number may be
  // empty or the forwarding number rather than the actual caller's number.
  // Fall back to structuredData.callerPhone (extracted by Vapi's analysis LLM from the
  // transcript) or the phone number Madison collected verbally during the call.
  const rawPhone = callerPhone ||
    (((analysis?.structuredData as Record<string, unknown> | null | undefined)?.callerPhone as string | undefined) ?? "");
  const normalizeRaw = (p: string) => p.startsWith("+") ? p : `+1${p.replace(/\D/g, "")}`;
  const normalizedPhone = rawPhone ? normalizeRaw(rawPhone) : null;
  console.log(`[Vapi] callerPhone from call object: "${callerPhone}", rawPhone resolved: "${rawPhone}", normalizedPhone: "${normalizedPhone}"`);
  // Also check structuredData for callerPhone separately for logging
  const sdPhone = (analysis?.structuredData as Record<string, unknown> | null | undefined)?.callerPhone as string | undefined;
  if (!callerPhone && sdPhone) {
    console.log(`[Vapi] Using structuredData.callerPhone as fallback: "${sdPhone}"`);
  }

  const db = await getDb();
  if (!db) {
    console.error("[Vapi] Database not available — cannot save call record");
    return;
  }

  // Only this call's canonical quote-link receipt bypasses the old quote fallback.
  const { hasCallBookingQuoteAttempt } = await import("./instinct/callBookingQuoteStore");
  const quoteLinkHandled = await hasCallBookingQuoteAttempt(db, vapiCallId);

  // Helper: find the most recent session for this phone
  const findLatestSession = async (): Promise<number | null> => {
    if (!normalizedPhone) return null;
    const sessions = await db
      .select({ id: conversationSessions.id })
      .from(conversationSessions)
      .where(and(eq(conversationSessions.leadPhone, normalizedPhone), samePhone10([normalizedPhone])))
      .orderBy(desc(conversationSessions.createdAt))
      .limit(1);
    return sessions.length > 0 ? sessions[0].id : null;
  };

  // Save voice call record with a null sessionId initially — we'll update it after
  // any lead creation so we always link to the correct (most recent) session.
  await db.insert(voiceCalls).values({
    vapiCallId,
    sessionId: null,
    callerPhone: normalizedPhone ?? callerPhone,
    durationSeconds,
    transcript,
    summary,
    recordingUrl,
    outcome,
    structuredData: structuredData ? JSON.stringify(structuredData) : null,
    endedReason: report.message.endedReason,
    successEvaluation: analysis?.successEvaluation ?? null,
  });

  console.log(`[Vapi] Call recorded: ${vapiCallId}, duration=${durationSeconds}s, outcome=${outcome}`);

  let sessionId: number | null = null;

  // If a lead was NOT created mid-call but we have enough structured data, create it now
  // This is the fallback path when mid-call tool calls failed
  if (!quoteLinkHandled && !leadCreated && normalizedPhone && structuredData) {
    const { callerName, callerEmail, bedrooms, bathrooms, serviceType, quotedPrice, address, preferredDate } = structuredData as typeof structuredData & { callerEmail?: string };
    if (callerName && bedrooms && bathrooms && serviceType) {
      try {
        const createResult = await handleCreateLead({
          name: callerName,
          phone: normalizedPhone,
          email: callerEmail ?? undefined,
          address: address ?? undefined,
          bedrooms,
          bathrooms,
          serviceType,
          quotedPrice: quotedPrice ?? 0,
          preferredDate: preferredDate ?? undefined,
          selectedExtras: (structuredData as { selectedExtras?: string[] }).selectedExtras ?? undefined,
        });
        if (createResult.success && createResult.sessionId) {
          sessionId = createResult.sessionId;
          // Update the voice call record with the new sessionId
          await db.update(voiceCalls)
            .set({ sessionId })
            .where(eq(voiceCalls.vapiCallId, vapiCallId));
          console.log(`[Vapi] Lead created from end-of-call-report: sessionId=${sessionId}`);
        }
      } catch (err) {
        console.error("[Vapi] Failed to create lead from end-of-call-report:", err);
      }
    }
  }

  // Always resolve the correct (most recent) session after any lead creation
  // This ensures the voice call is linked to the session the dashboard shows
  const resolvedSessionId = await findLatestSession();
  if (resolvedSessionId && resolvedSessionId !== sessionId) {
    sessionId = resolvedSessionId;
    await db.update(voiceCalls)
      .set({ sessionId })
      .where(eq(voiceCalls.vapiCallId, vapiCallId));
    console.log(`[Vapi] Voice call linked to session ${sessionId}`);
  } else if (resolvedSessionId) {
    // Already correct, just set it
    sessionId = resolvedSessionId;
    await db.update(voiceCalls)
      .set({ sessionId })
      .where(eq(voiceCalls.vapiCallId, vapiCallId));
    console.log(`[Vapi] Voice call linked to session ${sessionId}`);
  }

  // Invariant: every actionable call card must have a sessionId.
  // If we still have no session (caller hung up before giving info, no prior history),
  // create a minimal UNHANDLED session so the card is mission-capable.
  if (!sessionId && normalizedPhone) {
    try {
      const callerNameForSession = (structuredData as Record<string, unknown> | null)?.callerName as string | null ?? null;
      const [minSessionResult] = await db.insert(conversationSessions).values({
        leadPhone: normalizedPhone,
        leadName: callerNameForSession,
        leadSource: "ai_call",
        stage: "UNHANDLED",
        messageHistory: "[]",
      });
      sessionId = (minSessionResult as { insertId: number }).insertId;
      await db.update(voiceCalls)
        .set({ sessionId })
        .where(eq(voiceCalls.vapiCallId, vapiCallId));
      console.log(`[Vapi] Created minimal UNHANDLED session ${sessionId} for inbound call from ${normalizedPhone}`);
    } catch (err) {
      console.error("[Vapi] Failed to create minimal session for call card:", err);
    }
  }
  markCommandChatInboxChanged(); // the shared Command Chat text list shows the new call (owner, 2026-12-28: database cost)

  // Send a follow-up SMS only when the mid-call sendSms tool did NOT already run.
  // When leadCreated=true, Madison called sendSms mid-call (Step 9 in system prompt),
  // so sending again here would result in a duplicate. Only send for FAQ-only calls,
  // callback requests, or calls where the mid-call tool flow didn't complete.
  //
  // NOTE: summary can be null for short calls or when Vapi analysis doesn't fire.
  // Fall back to transcript so we never silently skip the SMS for FAQ/callback calls.
  const callSummaryForSms = summary ?? (transcript && transcript.length > 20 ? transcript.slice(0, 600) : null);
  // Check if the caller has opted out of SMS (STOP reply) — skip post-call SMS if so
  let callerOptedOut = false;
  if (normalizedPhone && sessionId) {
    const [optOutCheck] = await db
      .select({ smsOptOut: conversationSessions.smsOptOut })
      .from(conversationSessions)
      .where(eq(conversationSessions.id, sessionId))
      .limit(1);
    callerOptedOut = (optOutCheck?.smsOptOut ?? 0) === 1;
    if (callerOptedOut) {
      console.log(`[Vapi] Skipping post-call SMS for ${normalizedPhone} — caller has opted out.`);
    }
  }
  // Guard: never send post-call customer SMS to internal/outbound numbers.
  // OUTBOUND_ALERT_PHONES covers the CS office line and Vapi's own outbound number.
  // fieldMgmtCalls covers escalation calls, callsRouter (CallCommandCenter) calls, etc.
  const isInternalPhone = normalizedPhone ? OUTBOUND_ALERT_PHONES.has(normalizedPhone) : false;
  const isFieldMgmtCall = vapiCallId
    ? (await db.select({ id: fieldMgmtCalls.id }).from(fieldMgmtCalls).where(eq(fieldMgmtCalls.vapiCallId, vapiCallId)).limit(1)).length > 0
    : false;
  if (isInternalPhone) {
    console.log(`[Vapi] Skipping post-call SMS — internal/outbound number ${normalizedPhone}`);
  }
  if (isFieldMgmtCall) {
    console.log(`[Vapi] Skipping post-call SMS — fieldMgmt/CallCenter call vapiCallId=${vapiCallId}`);
  }
  if (!quoteLinkHandled && normalizedPhone && callSummaryForSms && !leadCreated && !callerOptedOut && !isInternalPhone && !isFieldMgmtCall) {
    const callerName = structuredData?.callerName ?? "there";
    const firstName = callerName.split(" ")[0];
    const price = structuredData?.quotedPrice;
    const slot = structuredData?.preferredDate;

    // Build a context string for the LLM to generate a personalized SMS
    const callContext = [
      `Caller name: ${callerName}`,
      `Call outcome: ${outcome}`,
      `Call summary: ${callSummaryForSms}`,
      price ? `Quoted price: $${price}` : null,
      structuredData?.serviceType ? `Service type: ${structuredData.serviceType}` : null,
      structuredData?.bedrooms ? `Bedrooms: ${structuredData.bedrooms}` : null,
      slot ? `Preferred date: ${slot}` : null,
      structuredData?.intent ? `Caller intent: ${structuredData.intent}` : null,
    ].filter(Boolean).join("\n");

    let smsText: string;
    try {
      const llmResp = await invokeLLM({
        messages: [
          {
            role: "system",
            content: `You are writing a post-call follow-up SMS for Maids in Black, a cleaning company in Washington DC.
Write a SHORT, warm, personalized SMS (max 160 characters) based on the call details below.
Rules:
- Address the caller by first name only
- Match the tone to the outcome: warm/confirmatory for bookings, helpful for FAQs, empathetic for complaints
- For bookings: include the quoted price and preferred date if available
- For FAQ-only calls: thank them and offer to help when they're ready
- For callback requests: confirm someone will call at their preferred time
- Always end with a way to reach us: "Reply here or call 202-888-5362."
- Never use emojis
- Never mention AI or Madison by name
- Output ONLY the SMS text, nothing else`,
          },
          {
            role: "user",
            content: callContext,
          },
        ],
      });
      const raw = (llmResp as { choices?: Array<{ message?: { content?: string } }> })?.choices?.[0]?.message?.content?.trim();
      smsText = raw && raw.length > 0 && raw.length <= 320
        ? raw
        : `Hi ${firstName}! Thanks for calling Maids in Black. Someone from our team will follow up with you shortly. Questions? Reply here or call 202-888-5362.`;
    } catch (err) {
      console.error("[Vapi] LLM SMS generation failed, using fallback:", err);
      smsText = price
        ? `Hi ${firstName}! Thanks for calling Maids in Black. Your quote for ${structuredData?.serviceType ?? "cleaning"} is $${price}${slot ? ` on ${slot}` : ""}. Someone will call to confirm. Reply here or call 202-888-5362.`
        : `Hi ${firstName}! Thanks for calling Maids in Black. Someone from our team will follow up with you shortly. Questions? Reply here or call 202-888-5362.`;
    }

    console.log(`[Vapi] Sending dynamic follow-up SMS to ${normalizedPhone}: "${smsText}"`);
    const smsSent = await sendSms({ to: normalizedPhone, content: smsText });
    // Log the outbound SMS to the session's message thread so it appears in the dashboard
    if (smsSent.success && sessionId) {
      appendMessageToSession(sessionId, smsText, "assistant").catch(console.error);
    }
  }

  // Backfill voiceCallId on callbackTasks created during this call.
  // scheduleCallback fires mid-call before the voice_calls row exists, so
  // voiceCallId is null at creation time. We fix it here by matching on
  // caller phone — any unlinked callback task for this caller gets linked now.
  if (normalizedPhone) {
    try {
      const [insertedCall] = await db
        .select({ id: voiceCalls.id })
        .from(voiceCalls)
        .where(eq(voiceCalls.vapiCallId, vapiCallId))
        .limit(1);
      if (insertedCall) {
        const { sql: sqlFn, and, isNull } = await import("drizzle-orm");
        await db
          .update(callbackTasks)
          .set({ voiceCallId: insertedCall.id })
          .where(
            and(
              eq(callbackTasks.callerPhone, normalizedPhone),
              isNull(callbackTasks.voiceCallId)
            )
          );
        console.log(`[Vapi] Backfilled voiceCallId=${insertedCall.id} on callbackTasks for ${normalizedPhone}`);
      }
    } catch (err) {
      console.error("[Vapi] Failed to backfill voiceCallId on callbackTasks:", err);
    }
  }

  // ── Post Madison Call Summary card to Command Chat ──────────────────────────
  // Only post answered calls (not outbound alerts, not missed calls — those return early above)
  try {
    const cardCallerName = (structuredData as Record<string, unknown> | null)?.callerName as string | null ?? null;
    const durationDisplay = durationSeconds >= 60
      ? `${Math.floor(durationSeconds / 60)}m ${durationSeconds % 60}s`
      : `${durationSeconds}s`;
    // Use the VAPI summary directly as the intent summary (already concise)
    // If it's very long, truncate to first sentence
    let intentSummary: string = summary ?? "Called but left no details.";
    if (intentSummary.length > 200) {
      const firstSentence = intentSummary.split(/[.!?]/)[0];
      if (firstSentence && firstSentence.length > 20) intentSummary = firstSentence + ".";
    }
    const body = [
      cardCallerName ? `${cardCallerName}${normalizedPhone ? ` · ${normalizedPhone}` : ""}` : (normalizedPhone ?? "Unknown caller"),
      `${durationDisplay} · ${outcome.replace(/_/g, " ")}`,
    ].join("\n");
    const dbForPost = await getDb();
    if (dbForPost) {
      await dbForPost.insert(opsChatMessages).values({
        cleanerJobId: null,
        channel: "command",
        authorName: "Madison",
        authorRole: "system",
        body,
        mediaUrl: recordingUrl ?? null,
        quickAction: "madison_call_summary",
        metadata: JSON.stringify({
          vapiCallId,
          sessionId,
          callerPhone: normalizedPhone ?? null,
          callerName: cardCallerName,
          durationSeconds,
          durationDisplay,
          outcome,
          intentSummary,
          transcript: transcript && transcript.length > 0 ? transcript : null,
          recordingUrl: recordingUrl ?? null,
        }),
      });
      const { broadcastOpsUpdate } = await import("./sseBroadcast");
      broadcastOpsUpdate("new_message", { channel: "command" });
      broadcastOpsUpdate("lead_update"); // Notify Inbox2 to refetch
    }
  } catch (err) {
    console.error("[Vapi] Failed to post Madison call summary card:", err);
  }

  // Notify agent/owner of the call
  const notifTitle = leadCreated
    ? `📞 New voice lead: ${structuredData?.callerName ?? callerPhone}`
    : `📞 Inbound call: ${outcome} (${durationSeconds}s)`;

  const notifContent = [
    summary ?? "No summary available.",
    normalizedPhone ? `Caller: ${normalizedPhone}` : "",
    structuredData?.quotedPrice ? `Quote: $${structuredData.quotedPrice}` : "",
    structuredData?.preferredDate ? `Preferred date: ${structuredData.preferredDate}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  await notifyOwner({ title: notifTitle, content: notifContent }).catch(() => {});
}
