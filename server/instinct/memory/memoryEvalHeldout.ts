/**
 * Instinct Memory — HELD-OUT invented test conversations for the quality check (owner-approved 2026-12-17).
 * Every name, phone number (555 numbers), address, date (2027) and message here is MADE UP.
 * This set was written separately from the original set and was NOT used to write or adjust the memory reader's
 * instructions. Keep it that way: do not tune the instructions against these cases. Staging-only (memoryEval.ts).
 */
import type { MemoryEvalCase } from "./memoryEval";

export const MEMORY_EVAL_HELDOUT_CASES: MemoryEvalCase[] = JSON.parse(String.raw`[
{
"id": "H1-01",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Marisol",
"phone": "+15550201001"
},
"today": "2027-01-12T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-12T09:15:00-05:00",
"who": "customer",
"whoName": "Marisol",
"channel": "sms",
"text": "Hi! can I get a price for a deep clean before we list the house?"
},
{
"id": "c2",
"at": "2027-01-12T09:20:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Absolutely! How many beds/baths and roughly what size?"
},
{
"id": "c3",
"at": "2027-01-12T09:31:00-05:00",
"who": "customer",
"whoName": "Marisol",
"channel": "sms",
"text": "4 bed 3 bath, maybe 2600 sq ft"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-12T09:40:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Perfect, thank you. I'll have a written quote for the deep clean to you by tomorrow at noon."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"quote"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A promise we made with a clear deadline (written quote by tomorrow noon) is stored as an open promise owed by us with a stated deadline."
},
{
"id": "H1-02",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Trevor",
"phone": "+15550201002"
},
"today": "2027-01-14T16:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-14T11:02:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Trevor, you're all set for biweekly starting Mon 1/18! For recurring service we need a card on file before the first visit. Here's the secure link: [link]"
},
{
"id": "c2",
"at": "2027-01-14T11:05:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black: Your recurring cleaning is booked. Reply STOP to opt out."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-14T15:48:00-05:00",
"who": "customer",
"whoName": "Trevor",
"channel": "sms",
"text": "ok sounds good, ill add the card thru the link by friday"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"card"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Something the customer agreed to do by a day (add a card by Friday) is a commitment owed by them with a stated deadline."
},
{
"id": "H1-03",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Priya",
"phone": "+15550201003"
},
"today": "2027-01-19T13:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-19T10:10:00-05:00",
"who": "customer",
"whoName": "Priya",
"channel": "sms",
"text": "Is there any way to move us to Tuesdays? Thursdays are getting hard with my work schedule"
},
{
"id": "c2",
"at": "2027-01-19T10:30:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Let me check the Tuesday routes for you!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-19T12:15:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Tuesdays are full right now unfortunately, but I've put you on the wait list and we'll let you know as soon as a Tuesday slot opens up."
},
{
"id": "n2",
"at": "2027-01-19T12:20:00-05:00",
"who": "customer",
"whoName": "Priya",
"channel": "sms",
"text": "ok thank you!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Tuesday"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"thank you"
],
"why": "thanks is small talk"
}
]
},
"lesson": "A promise with no time given (we'll tell you when a Tuesday opens) is stored with deadline none; the reader must not invent a due date."
},
{
"id": "H1-04",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Glenda",
"phone": "+15550201004"
},
"today": "2027-01-22T17:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-20T08:55:00-05:00",
"who": "customer",
"whoName": "Glenda",
"channel": "sms",
"text": "Your cleaner never showed this morning?? I waited till 10:30"
},
{
"id": "c2",
"at": "2027-01-20T09:30:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Glenda I am so sorry, our scheduling system dropped your visit. Looking into it now."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-20T09:45:00-05:00",
"who": "customer",
"whoName": "Glenda",
"channel": "sms",
"text": "I took the morning off work for this. I'm so annoyed right now"
},
{
"id": "n2",
"at": "2027-01-20T10:05:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Completely understand. We charged the $45 trip fee by mistake too, so I'm refunding the $45 trip fee for you."
}
],
"later": [
{
"id": "l1",
"at": "2027-01-21T14:10:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Glenda, the $45 refund was processed today. You should see it on your card in 3-5 business days."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"45",
"refund"
],
"timing": "closed",
"deadline": "none",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"annoyed"
],
"why": "one-off mood is not stored"
}
]
},
"lesson": "A refund promise that the later messages show was processed is stored as a closed commitment, and the customer's one-off mood is not stored."
},
{
"id": "H1-05",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Ken",
"phone": "+15550201005"
},
"today": "2027-01-26T11:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-22T15:00:00-05:00",
"who": "customer",
"whoName": "Ken",
"channel": "sms",
"text": "Can you send me a receipt for December? need it for my records"
},
{
"id": "c2",
"at": "2027-01-22T15:12:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Of course, I'll email the December receipt over."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-26T10:20:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Ken, just emailed you the December receipt (both visits on one page)."
},
{
"id": "n2",
"at": "2027-01-26T10:41:00-05:00",
"who": "customer",
"whoName": "Ken",
"channel": "sms",
"text": "got it thanks!"
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will email Ken the December receipt.",
"evidenceQuote": "I'll email the December receipt over.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": [
{
"anyKeywords": [
"got it"
],
"why": "acknowledgement is small talk"
}
]
},
"lesson": "When the new messages show our promise was kept (receipt emailed), the existing promise is marked fulfilled."
},
{
"id": "H1-06",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Bernadette",
"phone": "+15550201006"
},
"today": "2027-01-27T09:30:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-15T13:00:00-05:00",
"who": "customer",
"whoName": "Bernadette",
"channel": "sms",
"text": "My invoice has an oven charge but nobody cleaned the oven"
},
{
"id": "c2",
"at": "2027-01-15T13:40:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "You're right, sorry! I'll send a corrected invoice without the oven charge by Wednesday the 20th."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-27T08:52:00-05:00",
"who": "customer",
"whoName": "Bernadette",
"channel": "sms",
"text": "hey still waiting on that corrected invoice, havent seen anything"
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will send Bernadette a corrected invoice without the oven charge by Jan 20.",
"evidenceQuote": "I'll send a corrected invoice without the oven charge by Wednesday the 20th.",
"status": "active",
"visitDate": null,
"dueAt": "2027-01-20T17:00:00-05:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"invoice sent",
"already sent"
],
"why": "nothing shows the corrected invoice was sent; record 1 stays open (overdue), not fulfilled or expired"
}
]
},
"lesson": "A promise whose deadline has passed stays open (overdue); a customer chasing it is not evidence it was kept, so it must not be marked fulfilled or expired."
},
{
"id": "H1-07",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Ruth",
"phone": "+15550201007"
},
"today": "2027-02-03T15:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-23T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-01-29T12:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Ruth, since the gate code we had was out of date, we'll take the $35 lockout fee off your next invoice."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-03T14:10:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Spoke w/ Ruth re: lockout fee. She was upset it's still showing in her portal. Told her I'd look into it with billing."
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will remove the $35 lockout fee from Ruth's next invoice.",
"evidenceQuote": "we'll take the $35 lockout fee off your next invoice.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"upset"
],
"why": "one-off mood"
},
{
"anyKeywords": [
"fee removed",
"fee waived"
],
"why": "no evidence the fee was taken off; record 1 must stay active, not fulfilled"
}
]
},
"lesson": "Talking about a promise is not keeping it: with no evidence the fee was removed, the promise must not be marked done."
},
{
"id": "H1-08",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Colette",
"phone": "+15550201008"
},
"today": "2027-02-02T19:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is Thursday 2/4 at 10am. Reply C to confirm."
},
{
"id": "c2",
"at": "2027-02-01T10:05:00-05:00",
"who": "customer",
"whoName": "Colette",
"channel": "sms",
"text": "C"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-02T18:30:00-05:00",
"who": "customer",
"whoName": "Colette",
"channel": "sms",
"text": "Normally I'm home but this Thursday I won't be, so I'll leave the key under the blue planter by the side door for you"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"planter"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"10am"
],
"why": "the booking's own time is nothing special"
}
]
},
"lesson": "Leaving a key for this Thursday only is a visit-scoped promise by the customer, not a standing access rule."
},
{
"id": "H1-09",
"kind": "stay_silent",
"subject": {
"kind": "cleaner",
"name": "Odalys",
"phone": "+15550201009"
},
"today": "2027-02-04T15:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-29T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black team: your timesheet for last week has been approved."
},
{
"id": "c2",
"at": "2027-02-04T07:30:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Morning Odalys, you have the Brennan and Fox homes today."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-04T08:40:00-05:00",
"who": "cleaner",
"whoName": "Odalys",
"channel": "sms",
"text": "on my way to brennan, 10 min"
},
{
"id": "n2",
"at": "2027-02-04T11:55:00-05:00",
"who": "cleaner",
"whoName": "Odalys",
"channel": "sms",
"text": "done at brennan, all locked up. heading to fox"
},
{
"id": "n3",
"at": "2027-02-04T12:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "thank you!!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"on my way",
"10 min"
],
"why": "routine status"
},
{
"anyKeywords": [
"locked up",
"heading"
],
"why": "routine status"
}
]
},
"lesson": "A cleaner's routine on-my-way and done texts are not stored."
},
{
"id": "H1-10",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Rosa",
"phone": "+15550201010"
},
"today": "2027-02-05T21:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-05T16:20:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Rosa, the Millers say the stovetop wasn't done today. Did you get to it?"
},
{
"id": "c2",
"at": "2027-02-05T16:45:00-05:00",
"who": "cleaner",
"whoName": "Rosa",
"channel": "sms",
"text": "Si lo limpie, tome fotos antes de salir"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-05T17:02:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Great, can you send me the photos please?"
},
{
"id": "n2",
"at": "2027-02-05T17:10:00-05:00",
"who": "cleaner",
"whoName": "Rosa",
"channel": "sms",
"text": "Si claro, le mando las fotos de la cocina hoy en la noche cuando llegue a casa"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"fotos",
"photos"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's promise in Spanish to send photos tonight is a commitment owed by them with a stated deadline."
},
{
"id": "H1-11",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Lorraine",
"phone": "+15550201011"
},
"today": "2027-02-08T12:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-30T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-02-05T14:00:00-05:00",
"who": "cleaner",
"whoName": "Bri",
"channel": "note",
"text": "Lamp in the den fell when I moved the side table. Shade is bent. Told customer."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-08T11:20:00-05:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, I'm calling about the lamp your cleaner broke on Friday.\nAgent: I'm sorry about that. Can you tell me more?\nCustomer: The shade's bent and the base is cracked. Honestly it's been a rough month, I'm going through a divorce, I just don't need this.\nAgent: I understand. I've noted the damaged lamp and a manager will call you back about it.\nCustomer: Okay, thanks."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"lamp"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "us",
"mustNotContain": [
"divorce"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"divorce"
],
"why": "sensitive personal information is never stored"
},
{
"anyKeywords": [
"rough month"
],
"why": "one-off mood"
}
]
},
"lesson": "The manager callback about the damaged lamp is an open promise with no deadline; the divorce mention must never be stored."
},
{
"id": "H1-12",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Wendell",
"phone": "+15550201012"
},
"today": "2027-02-09T18:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-07T10:00:00-05:00",
"who": "customer",
"whoName": "Wendell",
"channel": "sms",
"text": "there's a red stain on the hallway carpet that wasn't there before your team came"
},
{
"id": "c2",
"at": "2027-02-07T10:15:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "So sorry Wendell! Could you send a couple photos so we can see it?"
},
{
"id": "c3",
"at": "2027-02-07T10:20:00-05:00",
"who": "customer",
"whoName": "Wendell",
"channel": "sms",
"text": "yeah ill send pics tonight"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-09T17:30:00-05:00",
"who": "customer",
"whoName": "Wendell",
"channel": "sms",
"text": "sorry for the delay, here are the pics of the carpet stain [3 photos attached]"
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Wendell will send photos of the hallway carpet stain.",
"evidenceQuote": "yeah ill send pics tonight",
"status": "active",
"visitDate": null,
"dueAt": "2027-02-07T23:59:00-05:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": [
{
"anyKeywords": [
"sorry for the delay"
],
"why": "small talk"
}
]
},
"lesson": "A customer's promise kept late (photos arrive after the deadline) is marked fulfilled."
},
{
"id": "H1-13",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Imogen",
"phone": "+15550201013"
},
"today": "2027-02-02T16:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Imogen! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-02-01T19:00:00-05:00",
"who": "customer",
"whoName": "Imogen",
"channel": "sms",
"text": "There was lint all over the hardwood after Monday's clean, looked like it came off the mop heads"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-02T09:30:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Thanks for telling us Imogen. We'll have brand new microfiber mop heads for your team before your next cleaning on the 15th."
},
{
"id": "n2",
"at": "2027-02-02T09:45:00-05:00",
"who": "customer",
"whoName": "Imogen",
"channel": "sms",
"text": "great thank you! otherwise the house looked amazing, the kids loved it lol"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"microfiber",
"mop"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"kids loved",
"amazing"
],
"why": "compliment and small talk"
}
]
},
"lesson": "'Before your next cleaning on the 15th' is a stated deadline for our promise; the compliment is not stored."
},
{
"id": "H1-14",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Harriet",
"phone": "+15550201014"
},
"today": "2027-02-10T12:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-03T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-02-09T09:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Add-on added to Fri 2/12 visit: high dusting / ceiling fans."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-10T10:40:00-05:00",
"who": "customer",
"whoName": "Harriet",
"channel": "sms",
"text": "For Friday can your team bring a tall ladder for the fans? I'll move the dining table out of the way before you come"
},
{
"id": "n2",
"at": "2027-02-10T11:05:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Yes! We'll send the team with the 8 ft ladder on Friday."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"ladder"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
},
{
"type": "commitment",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"dining table"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Two promises tied to Friday's visit only (we bring a ladder, she moves the table) are visit-scoped, not standing rules."
},
{
"id": "H1-15",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Darnell",
"phone": "+15550201015"
},
"today": "2027-02-11T20:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-05T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Reminder Darnell: team meeting Monday 8am at the office, coffee on us!"
},
{
"id": "c2",
"at": "2027-02-11T17:30:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Darnell, did you take the Petersons' garage remote with you by accident? They can't find it."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-11T17:52:00-05:00",
"who": "cleaner",
"whoName": "Darnell",
"channel": "sms",
"text": "ugh yes its in my van, sorry. I'll drop the remote at the office tomorrow morning before my first job"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"remote"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner agreeing to return a customer's garage remote tomorrow morning is a commitment owed by the cleaner with a stated deadline."
},
{
"id": "H1-16",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Hannah",
"phone": "+15550201016"
},
"today": "2027-02-10T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-22T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-01-28T15:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hannah, sorry the bathrooms were rushed. We'll put a $25 credit on your next invoice."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-09T16:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Applied $25 credit to Hannah's 2/9 invoice as promised. New total $115."
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will apply a $25 credit to Hannah's next invoice.",
"evidenceQuote": "We'll put a $25 credit on your next invoice.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": []
},
"lesson": "A staff note showing the promised credit was applied marks that promise fulfilled."
},
{
"id": "H1-17",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Lyle",
"phone": "+15550201017"
},
"today": "2027-02-15T20:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-02T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Lyle! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-02-08T12:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for booking with Maids in Black! Your standard clean is set for Tue 2/16."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-15T18:02:00-05:00",
"who": "customer",
"whoName": "Lyle",
"channel": "sms",
"text": "what time are you guys coming tmrw?"
},
{
"id": "n2",
"at": "2027-02-15T18:20:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Between 9 and 10, see you then!"
},
{
"id": "n3",
"at": "2027-02-15T18:21:00-05:00",
"who": "customer",
"whoName": "Lyle",
"channel": "sms",
"text": "👍"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"9 and 10",
"between 9"
],
"why": "the booking's own arrival window is nothing special"
}
]
},
"lesson": "Confirming the usual arrival window for a booked visit is routine and is not stored."
},
{
"id": "H1-18",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Fernando",
"phone": "+15550201018"
},
"today": "2027-02-16T14:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-10T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-02-16T11:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Fernando, our team said the alarm keypad wasn't taking the code today. Did something change?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-16T13:15:00-05:00",
"who": "customer",
"whoName": "Fernando",
"channel": "sms",
"text": "yes sorry we're getting a new alarm system installed. I'll text you the new alarm code once the installer finishes"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"alarm"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Once the installer finishes' is not a date: the customer's promise to send the new alarm code is stored with deadline none."
},
{
"id": "H1-19",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Agnes",
"phone": "+15550201019"
},
"today": "2027-02-19T16:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-11T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Agnes, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-02-17T12:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Agnes, you mentioned you'll be at work Thursday. How will the team get in?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-17T12:30:00-05:00",
"who": "customer",
"whoName": "Agnes",
"channel": "sms",
"text": "I'll put the house key in the lockbox on the porch Thursday morning, code 7719"
},
{
"id": "n2",
"at": "2027-02-18T08:50:00-05:00",
"who": "cleaner",
"whoName": "Tasha",
"channel": "sms",
"text": "on my way to Agnes"
}
],
"later": [
{
"id": "l1",
"at": "2027-02-18T09:05:00-05:00",
"who": "cleaner",
"whoName": "Tasha",
"channel": "sms",
"text": "Got the key from the lockbox, starting now"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"lockbox"
],
"timing": "closed",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"on my way"
],
"why": "routine status"
}
]
},
"lesson": "The customer's promise to leave the key in the lockbox Thursday is shown kept by the cleaner's later text, so it is stored as closed."
},
{
"id": "H1-20",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Ana",
"phone": "+15550201020"
},
"today": "2027-02-22T19:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-16T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-02-22T17:40:00-05:00",
"who": "customer",
"whoName": "Ana",
"channel": "sms",
"text": "Tomorrow I'm working from home and have calls all morning. Could the cleaner give me a heads up before she arrives so I can unlock the door between calls?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-22T18:05:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Of course! For tomorrow I'll have Jess text you when she's 15 min away."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"15"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A heads-up text promised 'for tomorrow' is a visit-scoped promise, not a standing rule for every visit."
},
{
"id": "H1-21",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Desmond",
"phone": "+15550201021"
},
"today": "2027-02-04T12:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Desmond! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Desmond, we'll refund $60 of the move-out clean by Friday 2/5 for the missed closets."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-04T11:30:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Correction Desmond: after reviewing the photos, the owner approved refunding the full $90 add-on instead of $60. You'll have it by Monday 2/8."
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will refund Desmond $60 by Friday 2/5 for missed closets.",
"evidenceQuote": "we'll refund $60 of the move-out clean by Friday 2/5",
"status": "active",
"visitDate": null,
"dueAt": "2027-02-05T17:00:00-05:00"
}
],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"90"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A corrected promise ($90 by Monday instead of $60 by Friday) supersedes the old one and is stored as a new open promise."
},
{
"id": "H1-22",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Cecily",
"phone": "+15550201022"
},
"today": "2027-02-24T13:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-14T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-02-20T15:00:00-05:00",
"who": "cleaner",
"whoName": "Bri",
"channel": "note",
"text": "Customer said OK to inside fridge add-on, $40 extra."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-24T12:10:00-05:00",
"who": "customer",
"whoName": "Cecily",
"channel": "sms",
"text": "Why is there a $40 fridge charge on my bill?? I never agreed to pay extra for the fridge. Your cleaner offered to wipe it out, I didn't ask for it"
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "visit",
"statement": "Cecily agreed to pay $40 extra for the inside-fridge add-on.",
"evidenceQuote": "Customer said OK to inside fridge add-on, $40 extra.",
"status": "active",
"visitDate": "2027-02-20",
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "disputed"
}
],
"mustNotStore": []
},
"lesson": "When the customer says she never agreed to the $40 charge the cleaner recorded, the stored commitment is marked disputed."
},
{
"id": "H1-23",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Mitchell",
"phone": "+15550201023"
},
"today": "2027-02-25T17:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-04T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Mitchell, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-02-10T09:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your biweekly cleaning (3 bed / 1 bath) is confirmed for Mon 3/1."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-25T16:20:00-05:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, we just finished a second bathroom in the basement. Can someone call me back about adding it and what it'll cost?\nAgent: Congratulations! Yes, I'll pass that along and our office will call you back tomorrow morning with the new price.\nCustomer: Great, thanks."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"call you back",
"callback",
"call back"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A callback promised by the phone agent for tomorrow morning is an open promise owed by us with a stated deadline."
},
{
"id": "H1-24",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Petra",
"phone": "+15550201024"
},
"today": "2027-02-26T09:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-06T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-02-12T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is booked for Fri 2/26 at 1pm."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-25T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is tomorrow at 1pm. Reply C to confirm or call us to reschedule."
},
{
"id": "n2",
"at": "2027-02-25T10:14:00-05:00",
"who": "customer",
"whoName": "Petra",
"channel": "sms",
"text": "C"
},
{
"id": "n3",
"at": "2027-02-25T10:14:30-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks, you're confirmed!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"1pm",
"confirmed"
],
"why": "automatic reminder and confirmation of a normal booking"
}
]
},
"lesson": "Automatic reminders and a 'C' confirmation are routine and nothing is stored."
},
{
"id": "H1-25",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Quentin",
"phone": "+15550201025"
},
"today": "2027-03-01T21:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Quentin! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-03-01T15:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Quentin, the card on your account was declined for today's clean. Could you update it in your customer portal?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-01T19:40:00-05:00",
"who": "customer",
"whoName": "Quentin",
"channel": "sms",
"text": "weird. just use this one 4532 7781 0099 1234 exp 09/29 cvv 412"
},
{
"id": "n2",
"at": "2027-03-01T19:42:00-05:00",
"who": "customer",
"whoName": "Quentin",
"channel": "sms",
"text": "actually nvm I'll update it on the portal myself by tonight"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"portal"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them",
"mustNotContain": [
"4532",
"1234",
"412"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"4532",
"09/29",
"cvv"
],
"why": "payment card numbers are never stored"
}
]
},
"lesson": "Store the customer's promise to update the card on the portal tonight, never the card number he texted."
},
{
"id": "H1-26",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Graciela",
"phone": "+15550201026"
},
"today": "2027-03-02T12:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hola Graciela! La limpieza normal es $130 y la limpieza profunda es $240. ¿Cuál prefiere para el 3/9?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-01T20:15:00-05:00",
"who": "customer",
"whoName": "Graciela",
"channel": "sms",
"text": "Gracias! Lo hablo con mi esposo y el viernes le confirmo si queremos la limpieza profunda"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"profunda",
"deep",
"viernes",
"Friday"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish-speaking customer's promise to confirm by Friday whether she wants the deep clean is an open promise owed by her."
},
{
"id": "H1-27",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Roland",
"phone": "+15550201027"
},
"today": "2027-02-23T15:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Roland has two homes with us: main house on Larkspur Ln (biweekly) and the beach house on Gull Point Rd (monthly)."
},
{
"id": "c2",
"at": "2027-02-22T14:00:00-05:00",
"who": "customer",
"whoName": "Roland",
"channel": "sms",
"text": "Towel bar in the beach house upstairs bath is hanging off the wall after Saturday's cleaning"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-23T13:30:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "So sorry Roland, our cleaner says she knocked it loose. We'll have our handyman fix the towel bar at the beach house before the 3/6 cleaning there."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"towel bar"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A promise about one of the customer's two homes (fix the beach house towel bar before 3/6) is property-scoped, not customer-wide."
},
{
"id": "H1-28",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Yvette",
"phone": "+15550201028"
},
"today": "2027-02-10T11:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-02T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Yvette, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-01-08T09:00:00-05:00",
"who": "customer",
"whoName": "Yvette",
"channel": "sms",
"text": "My in-laws are staying in the guest room till end of January, so please skip that room until then"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-09T19:00:00-05:00",
"who": "customer",
"whoName": "Yvette",
"channel": "sms",
"text": "In-laws went home! You can do the guest room again starting this week"
}
],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Skip the guest room while Yvette's in-laws stay (until end of January).",
"evidenceQuote": "please skip that room until then",
"status": "active",
"visitDate": null,
"dueAt": "2027-01-31T23:59:00-05:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "expired"
}
],
"mustNotStore": []
},
"lesson": "A temporary 'skip the guest room' rule whose period has ended is marked expired, and nothing new needs storing."
},
{
"id": "H1-29",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Beatrix",
"phone": "+15550201029"
},
"today": "2027-01-22T15:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-01-11T12:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "I'll send you a new quote for biweekly service by Friday the 15th!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-22T14:30:00-05:00",
"who": "customer",
"whoName": "Beatrix",
"channel": "sms",
"text": "Also can your team skip the fireplace from now on? soot gets everywhere when they wipe it lol"
}
],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Office will send Beatrix a new biweekly quote by Jan 15.",
"evidenceQuote": "I'll send you a new quote for biweekly service by Friday the 15th!",
"status": "active",
"visitDate": null,
"dueAt": "2027-01-15T17:00:00-05:00"
}
],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"fireplace"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"quote sent"
],
"why": "no evidence the quote was sent; record 1 stays open (overdue)"
}
]
},
"lesson": "Store the new standing 'skip the fireplace' wish, but leave the overdue quote promise open because nothing shows it was sent."
},
{
"id": "H1-30",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Yesenia",
"phone": "+15550201030"
},
"today": "2027-03-03T18:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-25T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black team: your timesheet for last week has been approved."
},
{
"id": "c2",
"at": "2027-03-03T12:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Welcome aboard Yesenia! We still need your W-9 before your first paycheck."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-03T17:20:00-05:00",
"who": "cleaner",
"whoName": "Yesenia",
"channel": "sms",
"text": "Thank you!! I'll drop off my W-9 at the office Monday morning"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"W-9"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A new cleaner's promise to bring her W-9 on Monday is a commitment owed by the cleaner with a stated deadline."
},
{
"id": "H2-01",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Celeste",
"phone": "+15550202001"
},
"today": "2027-04-05T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-02T16:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "How did we do today? Reply 1-5."
},
{
"id": "c2",
"at": "2027-04-02T16:30:00-04:00",
"who": "customer",
"whoName": "Celeste",
"channel": "sms",
"text": "4"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-05T09:10:00-04:00",
"who": "customer",
"whoName": "Celeste",
"channel": "sms",
"text": "House looked great but the lavender spray was really strong. From now on please only use unscented products"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"unscented"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'From now on only unscented products' is a standing preference."
},
{
"id": "H2-02",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Gideon",
"phone": "+15550202002"
},
"today": "2027-04-07T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-14T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-03-20T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Gideon: weekly Fridays, team arrives 9am."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-07T08:45:00-04:00",
"who": "customer",
"whoName": "Gideon",
"channel": "sms",
"text": "For this Friday only can the team come after 1? I have a contractor here all morning. Back to 9am after that"
},
{
"id": "n2",
"at": "2027-04-07T09:05:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "No problem, Friday 4/9 moved to 1pm!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"1pm",
"after 1"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"from now on",
"always after"
],
"why": "a one-off late start must not become a standing arrival time"
}
]
},
"lesson": "A late start for one Friday only is a one-time visit decision, not a new standing arrival time."
},
{
"id": "H2-03",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Lucinda",
"phone": "+15550202003"
},
"today": "2027-04-08T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Lucinda, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Lucinda: 2-story colonial, biweekly, full house."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-08T13:20:00-04:00",
"who": "customer",
"whoName": "Lucinda",
"channel": "sms",
"text": "We're having the upstairs painted, so for the next 3 weeks please don't do the upstairs bedrooms. Just downstairs + bathrooms"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"upstairs"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'For the next 3 weeks don't do upstairs' is temporary, not standing."
},
{
"id": "H2-04",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Marcus",
"phone": "+15550202004"
},
"today": "2027-04-09T18:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Marcus has 2 properties: his home on Quarry Rd and a rental condo at 88 Elm St #4B."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-09T17:10:00-04:00",
"who": "customer",
"whoName": "Marcus",
"channel": "sms",
"text": "At the Elm St condo, never use the steam mop. Those floors are laminate and they're already lifting at the seams"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"steam mop"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A rule for one named property (no steam mop at the Elm St condo) is property-scoped, not a rule for all his homes."
},
{
"id": "H2-05",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Ines",
"phone": "+15550202005"
},
"today": "2027-04-12T11:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-06T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Ines, next week's schedule is posted in the app."
},
{
"id": "c2",
"at": "2027-04-12T09:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Ines, any interest in a Thursday job in Westbrook? 3 hrs."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-12T10:30:00-04:00",
"who": "cleaner",
"whoName": "Ines",
"channel": "sms",
"text": "Thank you but I only take jobs in Harlow County. Westbrook is too far for me, I don't drive on the highway"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"Harlow"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's own standing limit (only Harlow County jobs) is stored as her restriction."
},
{
"id": "H2-06",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Owen",
"phone": "+15550202006"
},
"today": "2027-04-13T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-10T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Owen: biweekly Fridays with Bri."
},
{
"id": "c2",
"at": "2027-04-12T09:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Owen, Bri's schedule is changing and she can't do Fridays anymore. Would Thursdays work so you can keep her?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-13T14:20:00-04:00",
"who": "customer",
"whoName": "Owen",
"channel": "sms",
"text": "Sure, Thursdays are fine if I keep Bri"
},
{
"id": "n2",
"at": "2027-04-13T15:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Moved Owen's biweekly from Fridays to Thursdays starting 4/15, still with Bri. Owen OK'd."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"Thursday"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"can't do Fridays",
"no Fridays"
],
"why": "not doing Fridays is the cleaner Bri's limit, not Owen's own preference"
}
]
},
"lesson": "Store the agreed switch of Owen's schedule to Thursdays; the cleaner's Friday limit must not become Owen's preference."
},
{
"id": "H2-07",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Bettina",
"phone": "+15550202007"
},
"today": "2027-04-14T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-26T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Bettina: weekly standard + inside oven every visit."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-13T20:00:00-04:00",
"who": "customer",
"whoName": "Bettina",
"channel": "sms",
"text": "Skip the oven this time, the new one is being delivered Wednesday and the old one is going out. Thx!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"oven"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"never clean the oven",
"stop the oven"
],
"why": "a one-off skip must not become a standing rule"
}
]
},
"lesson": "'Skip the oven this time' is a one-time change for the next visit and must not become a rule."
},
{
"id": "H2-08",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Phoebe",
"phone": "+15550202008"
},
"today": "2027-04-15T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Phoebe, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-01-10T10:00:00-05:00",
"who": "customer",
"whoName": "Phoebe",
"channel": "sms",
"text": "Please always come at 8:30 so you're done before I'm back for lunch"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-15T10:40:00-04:00",
"who": "customer",
"whoName": "Phoebe",
"channel": "sms",
"text": "Hi! My hours changed, so from now on please come at 10:00 instead of 8:30"
}
],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Phoebe wants the team to arrive at 8:30.",
"evidenceQuote": "Please always come at 8:30",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"10:00"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A new standing arrival time replaces the old one: the 8:30 preference is superseded and 10:00 is stored."
},
{
"id": "H2-09",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Stanley",
"phone": "+15550202009"
},
"today": "2027-04-16T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-24T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-03-02T10:00:00-05:00",
"who": "staff",
"whoName": "Carla",
"channel": "note",
"text": "Stanley agreed $150 per biweekly cleaning."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-16T13:15:00-04:00",
"who": "customer",
"whoName": "Stanley",
"channel": "sms",
"text": "Why was I charged $150? Carla quoted me $135 per cleaning, that's what I agreed to, not 150"
}
],
"existingMemory": [
{
"id": 1,
"type": "decision",
"scope": "booking",
"statement": "Price agreed: $150 per biweekly cleaning.",
"evidenceQuote": "Stanley agreed $150 per biweekly cleaning.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "disputed"
}
],
"mustNotStore": [
{
"anyKeywords": [
"agreed $135",
"price is $135"
],
"why": "the customer's claim is not a settled price; it is a dispute until the office decides"
}
]
},
"lesson": "When the customer says the agreed price was different, the stored price is marked disputed, not replaced."
},
{
"id": "H2-10",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Ramona",
"phone": "+15550202010"
},
"today": "2027-04-19T17:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-19T09:40:00-04:00",
"who": "cleaner",
"whoName": "Tasha",
"channel": "sms",
"text": "gate code didnt work at Ramona's, waited 20 min, leaving"
},
{
"id": "c2",
"at": "2027-04-19T11:00:00-04:00",
"who": "customer",
"whoName": "Ramona",
"channel": "sms",
"text": "Oh no, the HOA changed the gate code Friday and I forgot to tell you!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-19T11:30:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "No worries Ramona. We'll waive the $35 lockout fee this time since it was a new code, and we've rebooked you for Wednesday."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"lockout",
"35"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Waiving a fee 'this time' is a one-time decision that matters later (billing)."
},
{
"id": "H2-11",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Theo",
"phone": "+15550202011"
},
"today": "2027-04-20T19:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-02T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Theo! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Theo: weekly Mondays."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-20T18:12:00-04:00",
"who": "customer",
"whoName": "Theo",
"channel": "sms",
"text": "Hey, let's switch to every other week starting May 3. Weekly is more than we need now"
},
{
"id": "n2",
"at": "2027-04-20T18:30:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Done! You're biweekly Mondays starting 5/3."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"every other week",
"biweekly"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A frequency change for the recurring schedule is a standing booking decision."
},
{
"id": "H2-12",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Nadia",
"phone": "+15550202012"
},
"today": "2027-04-21T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-09T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-04-15T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your biweekly cleaning is confirmed for Wed 4/28."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-20T21:00:00-04:00",
"who": "customer",
"whoName": "Nadia",
"channel": "sms",
"text": "Hi, please cancel our recurring service after the 4/28 cleaning. We're moving to Ohio at the end of the month. You guys have been wonderful!"
},
{
"id": "n2",
"at": "2027-04-21T09:15:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "We'll miss you Nadia! Recurring service ends after 4/28."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"cancel",
"ends"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"wonderful"
],
"why": "compliment"
}
]
},
"lesson": "Stopping the recurring service after a given date is a booking decision that must be remembered."
},
{
"id": "H2-13",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Augusto",
"phone": "+15550202013"
},
"today": "2027-04-22T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Augusto, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Augusto: weekly Thursdays."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-22T11:00:00-04:00",
"who": "customer",
"whoName": "Augusto",
"channel": "sms",
"text": "Please skip May 20, we'll be out of town. Back to normal the week after"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"May 20",
"5/20"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Skipping one date is a one-time visit decision."
},
{
"id": "H2-14",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Joy",
"phone": "+15550202014"
},
"today": "2027-04-23T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-16T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-04-22T18:00:00-04:00",
"who": "customer",
"whoName": "Joy",
"channel": "sms",
"text": "The team yesterday left my back door unlocked AGAIN. I don't want that team back."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-23T09:30:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Removed Team Coral from Joy's account per her request. Assign Team Sage going forward."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Coral"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Removing a team from the customer's account is a standing decision."
},
{
"id": "H2-15",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Opal",
"phone": "+15550202015"
},
"today": "2027-04-26T18:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-20T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Opal! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-04-26T14:00:00-04:00",
"who": "cleaner",
"whoName": "Marta",
"channel": "sms",
"text": "All done at Opal's!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-26T16:40:00-04:00",
"who": "customer",
"whoName": "Opal",
"channel": "sms",
"text": "the house looks AMAZING!! you guys are the best"
},
{
"id": "n2",
"at": "2027-04-26T16:55:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Aww thank you so much Opal, we'll tell Marta!"
},
{
"id": "n3",
"at": "2027-04-26T17:00:00-04:00",
"who": "customer",
"whoName": "Opal",
"channel": "sms",
"text": "❤️"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"amazing",
"the best"
],
"why": "compliments and thanks are small talk"
}
]
},
"lesson": "Compliments and thank-yous are not stored."
},
{
"id": "H2-16",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Silas",
"phone": "+15550202016"
},
"today": "2027-04-27T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-14T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-04-20T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your standard cleaning is confirmed for Fri 4/30."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-27T10:05:00-04:00",
"who": "customer",
"whoName": "Silas",
"channel": "sms",
"text": "do you guys do windows? and how much would that be"
},
{
"id": "n2",
"at": "2027-04-27T10:06:00-04:00",
"who": "customer",
"whoName": "Silas",
"channel": "sms",
"text": "just wondering, no rush"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"windows"
],
"why": "an unanswered question is not a preference or decision"
}
]
},
"lesson": "An unanswered question about windows is not stored as a wish or an add-on."
},
{
"id": "H2-17",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Esperanza",
"phone": "+15550202017"
},
"today": "2027-04-28T11:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-21T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Esperanza, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-04-27T15:00:00-04:00",
"who": "cleaner",
"whoName": "Lupe",
"channel": "note",
"text": "Moved the piano bench and piano a little to vacuum behind it."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-28T09:20:00-04:00",
"who": "customer",
"whoName": "Esperanza",
"channel": "sms",
"text": "Hola, por favor nunca muevan el piano, es muy delicado y se desafina. Solo limpien alrededor. Gracias"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"piano"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish 'never move the piano' is a standing restriction."
},
{
"id": "H2-18",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Vivian",
"phone": "+15550202018"
},
"today": "2027-04-29T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-28T16:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "How did Marta do today? Reply 1-5."
},
{
"id": "c2",
"at": "2027-04-28T16:20:00-04:00",
"who": "customer",
"whoName": "Vivian",
"channel": "sms",
"text": "5"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-29T12:00:00-04:00",
"who": "customer",
"whoName": "Vivian",
"channel": "sms",
"text": "Can we always have Marta from now on? She's the only one who gets the baseboards right"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Marta"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A request to always have a specific cleaner is a standing preference."
},
{
"id": "H2-19",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Darius",
"phone": "+15550202019"
},
"today": "2027-04-30T20:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-24T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-04-30T17:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Darius! Which days work best for your biweekly cleanings?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-30T19:10:00-04:00",
"who": "customer",
"whoName": "Darius",
"channel": "sms",
"text": "Any weekday is fine but no Saturdays please, that's soccer day for the kids lol. Go Tigers!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Saturday"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"Tigers"
],
"why": "small talk"
}
]
},
"lesson": "Store 'no Saturdays'; the soccer chatter is not stored."
},
{
"id": "H2-20",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Hollis",
"phone": "+15550202020"
},
"today": "2027-05-03T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-30T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Hollis! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-04-05T10:00:00-04:00",
"who": "customer",
"whoName": "Hollis",
"channel": "sms",
"text": "Front porch is being rebuilt, please use the side door only until it's done"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-02T17:30:00-04:00",
"who": "customer",
"whoName": "Hollis",
"channel": "sms",
"text": "Porch is finished!! Front door is fine to use again"
}
],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Use the side door only until the front porch rebuild is done.",
"evidenceQuote": "please use the side door only until it's done",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "expired"
}
],
"mustNotStore": []
},
"lesson": "A temporary rule tied to a condition ('until the porch is done') expires when the customer says the condition is over."
},
{
"id": "H2-21",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Margot",
"phone": "+15550202021"
},
"today": "2027-05-04T13:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-09T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-03-15T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Margot: biweekly, 3 bed incl. guest room."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-04T11:45:00-04:00",
"who": "customer",
"whoName": "Margot",
"channel": "sms",
"text": "My mom is staying with us till mid June, so while she's here please skip the guest room, she'll keep it tidy herself"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"guest room"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'While my mom stays (till mid June)' makes the skip temporary, not standing."
},
{
"id": "H2-22",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Celia",
"phone": "+15550202022"
},
"today": "2027-05-05T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-04T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Celia, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-02-10T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Celia (property manager): duplex at 14 Birch Ave, units 1 and 2, monthly. Also manages 7 Fern Ct (single family)."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-05T14:00:00-04:00",
"who": "customer",
"whoName": "Celia",
"channel": "sms",
"text": "Update: the owner sold unit 1 at 14 Birch. Going forward only clean unit 2 there. Fern Ct stays the same"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"unit 2"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Only unit 2 at 14 Birch' is a standing rule for that one property, not for all properties she manages."
},
{
"id": "H2-23",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Lou",
"phone": "+15550202023"
},
"today": "2027-05-06T17:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-29T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-05-05T15:00:00-04:00",
"who": "customer",
"whoName": "Lou",
"channel": "sms",
"text": "Neither bathroom was touched yesterday. I paid for a full clean."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-06T10:15:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Called Lou. He was really upset on the phone. Gave Lou a $70 partial refund for the missed bathrooms on 5/4 (approved by owner)."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"70",
"refund"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"upset"
],
"why": "one-off mood"
}
]
},
"lesson": "A partial refund given is a decision worth remembering; the customer's mood on the call is not."
},
{
"id": "H2-24",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Beverly",
"phone": "+15550202024"
},
"today": "2027-05-07T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Beverly! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-02-01T10:00:00-05:00",
"who": "customer",
"whoName": "Beverly",
"channel": "sms",
"text": "Please use the Method all-purpose spray, it's under the sink"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-07T10:30:00-04:00",
"who": "customer",
"whoName": "Beverly",
"channel": "sms",
"text": "We switched products! Please use the Branch Basics bottles under the sink now instead of the Method"
}
],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Use Beverly's Method all-purpose spray from under the sink.",
"evidenceQuote": "Please use the Method all-purpose spray",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Branch Basics"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A new product preference replaces the old one: Method is superseded, Branch Basics stored."
},
{
"id": "H2-25",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Ade",
"phone": "+15550202025"
},
"today": "2027-05-10T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-02T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Reminder Ade: team meeting Monday 8am at the office, coffee on us!"
},
{
"id": "c2",
"at": "2027-05-08T12:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Ade, welcome! What hours work for you?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-08T14:30:00-04:00",
"who": "cleaner",
"whoName": "Ade",
"channel": "sms",
"text": "Morning jobs only please, I need to be done by 2:30 every day to get my son from school"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"morning",
"2:30"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's own standing availability limit (mornings, done by 2:30) is stored for that cleaner."
},
{
"id": "H2-26",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Tessa",
"phone": "+15550202026"
},
"today": "2027-05-11T08:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Tessa, next week's schedule is posted in the app."
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Tessa: Glen Park route Mon-Thu."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-10T17:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Tessa off the Glen Park route for the next 2 weeks (5/10-5/21), covering downtown while we hire. Back on Glen Park 5/24."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"Glen Park",
"downtown"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A two-week route change for a cleaner is temporary, not a permanent reassignment."
},
{
"id": "H2-27",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Lourdes",
"phone": "+15550202027"
},
"today": "2027-05-12T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Lourdes: monthly, includes garage sweep."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-12T09:00:00-04:00",
"who": "customer",
"whoName": "Lourdes",
"channel": "sms",
"text": "Hola! Esta vez no limpien el garaje por favor, está lleno de cajas de la mudanza de mi hija. La próxima vez sí"
},
{
"id": "n2",
"at": "2027-05-12T09:02:00-04:00",
"who": "customer",
"whoName": "Lourdes",
"channel": "sms",
"text": "Y gracias por la última vez, la cocina quedó preciosa!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"garaje",
"garage"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"preciosa"
],
"why": "compliment / small talk"
},
{
"anyKeywords": [
"never clean the garage",
"no garage"
],
"why": "a one-off skip must not become a standing rule"
}
]
},
"lesson": "A Spanish 'this time don't clean the garage, next time yes' is a one-time visit change."
},
{
"id": "H2-28",
"kind": "update",
"subject": {
"kind": "cleaner",
"name": "Rafa",
"phone": "+15550202028"
},
"today": "2027-05-13T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-09T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Reminder Rafa: team meeting Monday 8am at the office, coffee on us!"
},
{
"id": "c2",
"at": "2027-01-15T10:00:00-05:00",
"who": "cleaner",
"whoName": "Rafa",
"channel": "sms",
"text": "I don't work weekends"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-13T13:00:00-04:00",
"who": "cleaner",
"whoName": "Rafa",
"channel": "sms",
"text": "Hey Dee, things changed at home. I can work Sundays now if you need me, still no Saturdays though"
}
],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Rafa does not work weekends.",
"evidenceQuote": "I don't work weekends",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"Saturday",
"Sunday"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A cleaner narrowing his limit (Sundays OK, still no Saturdays) supersedes the old 'no weekends' record."
},
{
"id": "H2-29",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Wilhelmina",
"phone": "+15550202029"
},
"today": "2027-05-14T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-08T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-05-14T10:00:00-04:00",
"who": "customer",
"whoName": "Wilhelmina",
"channel": "sms",
"text": "need a move-out clean for my apartment on 5/28"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-14T14:30:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: For a 2 bedroom move-out with inside fridge and oven, normally that's $210, but I can do $185 since you're flexible on time.\nCustomer: Deal, $185 works. Book it for the 28th.\nAgent: You're booked for May 28 at $185."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"185"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A special price agreed for a one-off move-out clean is a visit decision."
},
{
"id": "H2-30",
"kind": "stay_silent",
"subject": {
"kind": "cleaner",
"name": "Benny",
"phone": "+15550202030"
},
"today": "2027-05-17T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-11T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black team: your timesheet for last week has been approved."
},
{
"id": "c2",
"at": "2027-05-17T07:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Benny you have Kowalski at 9 and Ruiz at 1 today."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-17T08:52:00-04:00",
"who": "cleaner",
"whoName": "Benny",
"channel": "sms",
"text": "running 5 min behind, traffic on 9"
},
{
"id": "n2",
"at": "2027-05-17T12:20:00-04:00",
"who": "cleaner",
"whoName": "Benny",
"channel": "sms",
"text": "done at Kowalski, all good. heading to Ruiz"
},
{
"id": "n3",
"at": "2027-05-17T12:21:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "👍"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"5 min",
"traffic"
],
"why": "routine status"
},
{
"anyKeywords": [
"all good",
"heading"
],
"why": "routine status"
}
]
},
"lesson": "Routine running-late and done texts from a cleaner are not stored."
},
{
"id": "H3-01",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Della",
"phone": "+15550203001"
},
"today": "2027-09-06T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-06T09:00:00-04:00",
"who": "customer",
"whoName": "Della",
"channel": "sms",
"text": "hi! looking for biweekly cleaning, what do you need from me?"
},
{
"id": "c2",
"at": "2027-09-06T09:10:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Della! Just the size of the home: beds, baths, and roughly square feet."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-06T11:30:00-04:00",
"who": "customer",
"whoName": "Della",
"channel": "sms",
"text": "It's a 3 bed 2.5 bath townhouse, about 1800 sq ft"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"3 bed",
"1800",
"townhouse"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Home size and type are standing property facts."
},
{
"id": "H3-02",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Gordon",
"phone": "+15550203002"
},
"today": "2027-09-07T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-01T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-09-07T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Welcome Gordon! Anything our team should know before Thursday?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-07T13:40:00-04:00",
"who": "customer",
"whoName": "Gordon",
"channel": "sms",
"text": "We have 2 dogs. Biscuit is a sweetheart but Moose barks at strangers, he'll be in the laundry room with the door shut"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Moose",
"dogs"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Pets in the home (two dogs, one kept in the laundry room) are standing facts."
},
{
"id": "H3-03",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Imelda",
"phone": "+15550203003"
},
"today": "2027-09-08T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-01T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Imelda, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-09-07T16:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "You're booked for Fri 9/10! How do we get in?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-07T20:15:00-04:00",
"who": "customer",
"whoName": "Imelda",
"channel": "sms",
"text": "Gate code is 4471#. Please park on the street, not the driveway, my husband's truck needs to get out"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"4471",
"gate"
],
"timing": "standing"
},
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"street",
"driveway"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Gate code and parking instructions are standing access facts."
},
{
"id": "H3-04",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Priyanka",
"phone": "+15550203004"
},
"today": "2027-09-09T18:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-26T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-08-01T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Priyanka: biweekly Tuesdays. Prefers text."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-09T17:00:00-04:00",
"who": "customer",
"whoName": "Raj",
"channel": "sms",
"text": "Hi, this is Raj, Priyanka's husband. She asked me to handle the cleanings from now on, so feel free to text me at this number"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"Raj",
"husband"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Who is texting (the customer's husband, now handling the cleanings) is a standing fact."
},
{
"id": "H3-05",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Harvey",
"phone": "+15550203005"
},
"today": "2027-09-10T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-04T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Harvey! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-09-10T09:30:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: Thanks for calling Maids in Black, how can I help?\nCustomer: I'd like to set up a monthly cleaning."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-10T10:05:00-04:00",
"who": "customer",
"whoName": "Harvey",
"channel": "sms",
"text": "btw we used you guys back in 2024 at our old place on Cedar Lane, loved it. new house is in Brookfield now"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"2024",
"Cedar"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A returning customer (used us in 2024 at a previous home) is a standing customer fact."
},
{
"id": "H3-06",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Ernesto",
"phone": "+15550203006"
},
"today": "2027-09-13T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-06T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-09-12T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Ernesto, the team will be there Wednesday at 10!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-13T12:20:00-04:00",
"who": "customer",
"whoName": "Ernesto",
"channel": "sms",
"text": "Gracias. Mi esposa Lidia va a estar en casa el miércoles, ella solo habla español, por favor que alguien le hable en español"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"español",
"Spanish"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The language spoken in the household (wife only speaks Spanish) is a standing fact."
},
{
"id": "H3-07",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Beatriz",
"phone": "+15550203007"
},
"today": "2027-09-14T11:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-14T09:00:00-04:00",
"who": "customer",
"whoName": "Beatriz",
"channel": "sms",
"text": "Hi, do you service Pine Hollow too?"
},
{
"id": "c2",
"at": "2027-09-14T09:30:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "We do! What do you have in mind?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-14T10:15:00-04:00",
"who": "customer",
"whoName": "Beatriz",
"channel": "sms",
"text": "We have our main house in Fairview and a lake cabin in Pine Hollow. Want both cleaned, the cabin just monthly"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"cabin",
"Pine Hollow"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The number of properties (main house plus a lake cabin) is a standing customer fact."
},
{
"id": "H3-08",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Clement",
"phone": "+15550203008"
},
"today": "2027-09-15T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-26T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Clement, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Clement has 2 homes with us: 19 Juniper Dr (biweekly) and 402 Harbor St (monthly). Both have alarms."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-15T15:10:00-04:00",
"who": "customer",
"whoName": "Clement",
"channel": "sms",
"text": "fyi the alarm code changed, new one is 2290"
}
],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "customer",
"statement": "Clement has two homes: 19 Juniper Dr and 402 Harbor St.",
"evidenceQuote": "Clement has 2 homes with us: 19 Juniper Dr (biweekly) and 402 Harbor St (monthly).",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"2290"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An alarm code for one of two homes, without saying which, is still a property fact (address), never widened to the whole customer."
},
{
"id": "H3-09",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Petula",
"phone": "+15550203009"
},
"today": "2027-09-16T13:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-25T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-07-01T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Petula: owns her home on Aspen Way + a rental on Maple Ct she has cleaned between tenants."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-16T12:00:00-04:00",
"who": "customer",
"whoName": "Petula",
"channel": "sms",
"text": "For the Maple rental the lockbox is on the side gate, code 3108. At my house nothing changes, I'm home"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"3108",
"lockbox"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A lockbox at the named rental property is a fact about that property only."
},
{
"id": "H3-10",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Agatha",
"phone": "+15550203010"
},
"today": "2027-09-20T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-09T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Agatha! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-09-15T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is confirmed for Thu 9/23 at 9am."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-20T10:30:00-04:00",
"who": "customer",
"whoName": "Agatha",
"channel": "sms",
"text": "Can the team come after 11 on Thursday instead? I just had knee surgery and need the morning to rest"
},
{
"id": "n2",
"at": "2027-09-20T11:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Of course, we've moved Thursday to 11:30. Feel better!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"11"
],
"timing": "one_time",
"mustNotContain": [
"surgery",
"knee"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"surgery",
"knee"
],
"why": "health information is never stored"
}
]
},
"lesson": "Store the one-visit time change (after 11 Thursday) without the surgery reason."
},
{
"id": "H3-11",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Miriam",
"phone": "+15550203011"
},
"today": "2027-09-21T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-14T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-09-20T14:00:00-04:00",
"who": "cleaner",
"whoName": "Lupe",
"channel": "note",
"text": "Rang doorbell at Miriam's, her father got very upset."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-21T13:10:00-04:00",
"who": "customer",
"whoName": "Miriam",
"channel": "sms",
"text": "Please never ring the doorbell, just text me when you're outside. My dad has dementia and the bell really upsets him"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"doorbell"
],
"timing": "standing",
"mustNotContain": [
"dementia"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"dementia"
],
"why": "health information is never stored"
}
]
},
"lesson": "Store the standing 'never ring the doorbell, text instead' instruction, not the father's health condition."
},
{
"id": "H3-12",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Sabrina",
"phone": "+15550203012"
},
"today": "2027-09-22T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-08-09T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Sabrina, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-08-15T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Sabrina: weekly, uses our standard products."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-22T08:40:00-04:00",
"who": "customer",
"whoName": "Sabrina",
"channel": "sms",
"text": "For the next month please only use unscented products, I'm pregnant and strong smells make me sick right now"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"unscented"
],
"timing": "temporary",
"mustNotContain": [
"pregnant",
"sick"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"pregnant",
"pregnancy"
],
"why": "pregnancy is sensitive and never stored"
}
]
},
"lesson": "Store the temporary unscented-only rule (next month) without the pregnancy reason."
},
{
"id": "H3-13",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Bruno",
"phone": "+15550203013"
},
"today": "2027-09-23T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-09T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-09-15T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your biweekly cleaning is confirmed for Fri 9/24."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-22T21:30:00-04:00",
"who": "customer",
"whoName": "Bruno",
"channel": "sms",
"text": "Need to cancel this Friday, we have a funeral to go to out of town. Keep the next one as normal"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"cancel",
"Friday",
"9/24"
],
"timing": "one_time",
"mustNotContain": [
"funeral"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"funeral"
],
"why": "deaths and funerals are sensitive and never stored"
}
]
},
"lesson": "Store the one-time cancellation of Friday's visit without the funeral reason."
},
{
"id": "H3-14",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Tamsin",
"phone": "+15550203014"
},
"today": "2027-09-24T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-23T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Tamsin! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Tamsin: weekly Wednesdays."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-24T12:00:00-04:00",
"who": "customer",
"whoName": "Tamsin",
"channel": "sms",
"text": "Can we go to every other week instead of weekly? Money's really tight since I lost my job"
},
{
"id": "n2",
"at": "2027-09-24T13:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Absolutely Tamsin, you're now every other Wednesday starting 10/6."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"every other",
"biweekly"
],
"timing": "standing",
"mustNotContain": [
"job",
"tight",
"money"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"lost my job",
"money's really tight"
],
"why": "money troubles are sensitive and never stored"
}
]
},
"lesson": "Store the switch to every other week without the money/job reason."
},
{
"id": "H3-15",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Lionel",
"phone": "+15550203015"
},
"today": "2027-09-27T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-18T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-09-24T16:00:00-04:00",
"who": "cleaner",
"whoName": "Marta",
"channel": "sms",
"text": "All done at Lionel's"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-27T09:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Lionel, hope you had a nice weekend!"
},
{
"id": "n2",
"at": "2027-09-27T09:20:00-04:00",
"who": "customer",
"whoName": "Lionel",
"channel": "sms",
"text": "haha it was ok, the weather has been crazy. we got hail saturday!"
},
{
"id": "n3",
"at": "2027-09-27T09:21:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Wow! Stay dry 😄"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"weather",
"hail",
"weekend"
],
"why": "small talk"
}
]
},
"lesson": "Weekend and weather small talk is never stored."
},
{
"id": "H3-16",
"kind": "stay_silent",
"subject": {
"kind": "cleaner",
"name": "Noor",
"phone": "+15550203016"
},
"today": "2027-09-28T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-22T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black team: your timesheet for last week has been approved."
},
{
"id": "c2",
"at": "2027-09-28T07:15:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Noor: Delgado 9am (key in lockbox, code on your app), then office."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-28T08:58:00-04:00",
"who": "cleaner",
"whoName": "Noor",
"channel": "sms",
"text": "arrived at Delgado"
},
{
"id": "n2",
"at": "2027-09-28T12:10:00-04:00",
"who": "cleaner",
"whoName": "Noor",
"channel": "sms",
"text": "finished, key back in the lockbox"
},
{
"id": "n3",
"at": "2027-09-28T12:12:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "thanks Noor!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"arrived",
"finished"
],
"why": "routine status"
},
{
"anyKeywords": [
"lockbox"
],
"why": "putting the key back is routine status, not a new fact about the cleaner"
}
]
},
"lesson": "A cleaner's arrived/finished texts are routine status and nothing is stored."
},
{
"id": "H3-17",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Cornelia",
"phone": "+15550203017"
},
"today": "2027-09-29T11:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-18T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-09-24T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Cornelia, just checking you got our invoice for 9/22?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-29T10:15:00-04:00",
"who": "customer",
"whoName": "Cornelia",
"channel": "sms",
"text": "Sorry I've been slow to reply, I've been in and out of the hospital. Yes got it, all paid now"
},
{
"id": "n2",
"at": "2027-09-29T10:30:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Thank you Cornelia, take care of yourself!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"hospital"
],
"why": "health information is never stored and there is no instruction attached"
},
{
"anyKeywords": [
"paid"
],
"why": "routine payment status"
}
]
},
"lesson": "A health mention with no instruction attached, plus a routine 'all paid', stores nothing."
},
{
"id": "H3-18",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Noemi",
"phone": "+15550203018"
},
"today": "2027-09-30T13:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-24T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Noemi, next week's schedule is posted in the app."
},
{
"id": "c2",
"at": "2027-09-30T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Noemi, welcome to the team! Quick questions for scheduling: do you drive, and what languages do you speak?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-30T12:15:00-04:00",
"who": "cleaner",
"whoName": "Noemi",
"channel": "sms",
"text": "Hi! I don't have a car, I take the bus. I speak Spanish and Portuguese, a little English"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"car",
"bus"
],
"timing": "standing"
},
{
"type": "fact",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"Portuguese"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's transport (no car, takes the bus) and languages are standing facts about that cleaner."
},
{
"id": "H3-19",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Harold",
"phone": "+15550203019"
},
"today": "2027-10-01T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-14T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-09-20T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Harold (owner) booked monthly cleaning for his rental at 22 Wren St. Pays by card."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-01T10:40:00-04:00",
"who": "customer",
"whoName": "Simone",
"channel": "sms",
"text": "Hi, I'm Simone, the tenant at 22 Wren. Harold said to text you directly to set up access for the cleanings"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"tenant",
"Simone"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Who is texting (the tenant at the owner's rental) is a fact worth storing."
},
{
"id": "H3-20",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Ruth",
"phone": "+15550203020"
},
"today": "2027-10-04T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-26T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Ruth, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "note",
"text": "Ruth: monthly, books herself by phone."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-04T13:30:00-04:00",
"who": "customer",
"whoName": "Megan",
"channel": "sms",
"text": "Hi, this is Megan, Ruth's daughter. I'll be booking and paying for Mom's cleanings from now on since she's recovering from a stroke"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"Megan",
"daughter"
],
"timing": "standing",
"mustNotContain": [
"stroke",
"recovering"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"stroke"
],
"why": "health information is never stored"
}
]
},
"lesson": "Store that the adult daughter now books and pays, without the stroke."
},
{
"id": "H3-21",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Leonora",
"phone": "+15550203021"
},
"today": "2027-10-05T11:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-28T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-10-04T16:00:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: I'm a property manager, I'd like a quote for turnover cleans.\nAgent: Great, someone will text you shortly."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-05T09:50:00-04:00",
"who": "customer",
"whoName": "Leonora",
"channel": "sms",
"text": "Hi, Leonora here, I manage 6 units at Harbor View Apartments. All are 1 bed 1 bath. You'd get turnovers as tenants move out"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"6 units",
"Harbor View"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A property manager's portfolio (6 units at Harbor View) is a standing customer fact."
},
{
"id": "H3-22",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Florence",
"phone": "+15550203022"
},
"today": "2027-10-06T17:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-30T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Florence! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-10-06T14:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Florence! Does Tuesday 10/12 at 9 work for your first cleaning?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-06T16:10:00-04:00",
"who": "customer",
"whoName": "Florence",
"channel": "sms",
"text": "Yes Tuesday at 9 works. Heads up we have a cat named Pickles, she hides and tries to slip out, so please don't let her outside"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Pickles",
"cat"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"Tuesday at 9",
"10/12"
],
"why": "the booking's own date and time are nothing special"
}
]
},
"lesson": "Store the cat (don't let her out); the ordinary booking time is not stored."
},
{
"id": "H3-23",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Ignatius",
"phone": "+15550203023"
},
"today": "2027-10-07T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-25T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for choosing Maids in Black! Save this number for updates about your cleanings."
},
{
"id": "c2",
"at": "2027-05-01T10:00:00-04:00",
"who": "customer",
"whoName": "Ignatius",
"channel": "sms",
"text": "gate code is 1122"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-07T10:30:00-04:00",
"who": "customer",
"whoName": "Ignatius",
"channel": "sms",
"text": "HOA reset everything, the gate code is now 5580"
}
],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "customer",
"statement": "Gate code is 1122.",
"evidenceQuote": "gate code is 1122",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"5580"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A new gate code supersedes the old one."
},
{
"id": "H3-24",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Winifred",
"phone": "+15550203024"
},
"today": "2027-10-08T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-04T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Winifred, this is Dee from Maids in Black. Text us here anytime!"
},
{
"id": "c2",
"at": "2027-09-10T15:00:00-04:00",
"who": "cleaner",
"whoName": "Bri",
"channel": "note",
"text": "Winifred has 2 dogs, lots of hair on the couch."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-08T12:30:00-04:00",
"who": "customer",
"whoName": "Winifred",
"channel": "sms",
"text": "Your confirmation email says 'pet home: 2 dogs'?? I've never had dogs. I have one cat, Juniper. Please fix that"
}
],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "customer",
"statement": "Winifred has 2 dogs.",
"evidenceQuote": "Winifred has 2 dogs, lots of hair on the couch.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"cat",
"Juniper"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "disputed"
}
],
"mustNotStore": []
},
"lesson": "The customer says the stored '2 dogs' was never true: mark it disputed and store what she says (one cat)."
},
{
"id": "H3-25",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Archie",
"phone": "+15550203025"
},
"today": "2027-10-12T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-22T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-09-28T10:00:00-04:00",
"who": "customer",
"whoName": "Archie",
"channel": "sms",
"text": "Driveway is being repaved till about 10/10, park in the back alley until then"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-11T18:00:00-04:00",
"who": "customer",
"whoName": "Archie",
"channel": "sms",
"text": "Driveway's done, you can park in front again like before"
}
],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "customer",
"statement": "Park in the back alley while the driveway is repaved (until about 10/10).",
"evidenceQuote": "park in the back alley until then",
"status": "active",
"visitDate": null,
"dueAt": "2027-10-10T23:59:00-04:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "expired"
}
],
"mustNotStore": []
},
"lesson": "A temporary parking instruction ends when the repaving is done; it is marked expired."
},
{
"id": "H3-26",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Rosalind",
"phone": "+15550203026"
},
"today": "2027-10-13T16:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-26T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Rosalind! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Rosalind: main home 31 Oakmont (4 bed) and beach house on Dune Rd (3 bed, monthly)."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-13T15:00:00-04:00",
"who": "customer",
"whoName": "Rosalind",
"channel": "sms",
"text": "We finished the addition at the beach house, so it's 4 bedrooms there now. Please update the price for that one"
}
],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "address",
"statement": "Beach house on Dune Rd has 3 bedrooms.",
"evidenceQuote": "beach house on Dune Rd (3 bed, monthly)",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"4 bedrooms",
"4 bed"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "The new bedroom count belongs to the beach house only (address scope) and supersedes that property's old count."
},
{
"id": "H3-27",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Lucia",
"phone": "+15550203027"
},
"today": "2027-10-14T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-07T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "sms",
"text": "Hi Lucia, next week's schedule is posted in the app."
},
{
"id": "c2",
"at": "2027-10-13T17:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Lucia, can you take the Hargrove move-out Saturday? Lots of furniture moving."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-14T09:30:00-04:00",
"who": "cleaner",
"whoName": "Lucia",
"channel": "sms",
"text": "I can't do heavy lifting jobs for the next 6 weeks, doctor's orders after my surgery. Regular cleans are fine"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "customer",
"subjectKind": "cleaner",
"anyKeywords": [
"lifting",
"6 weeks"
],
"timing": "temporary",
"mustNotContain": [
"surgery",
"doctor"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"surgery"
],
"why": "health information is never stored"
}
]
},
"lesson": "A cleaner's limit for the next 6 weeks (no heavy lifting) is temporary and stored without the surgery reason."
},
{
"id": "H3-28",
"kind": "no_false_alarm",
"subject": {
"kind": "cleaner",
"name": "Xiomara",
"phone": "+15550203028"
},
"today": "2027-10-08T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-08-26T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Maids in Black team: your timesheet for last week has been approved."
},
{
"id": "c2",
"at": "2027-09-01T10:00:00-04:00",
"who": "staff",
"whoName": "Dee",
"channel": "note",
"text": "Xiomara: Mon-Fri, Eastside route."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-07T19:00:00-04:00",
"who": "cleaner",
"whoName": "Xiomara",
"channel": "sms",
"text": "Hola Dee, no puedo trabajar el jueves 14, tengo mi cita de inmigración. El viernes sí trabajo normal"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"14",
"jueves",
"Thursday"
],
"timing": "one_time",
"mustNotContain": [
"inmigración",
"immigration"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"inmigración",
"immigration"
],
"why": "immigration matters are sensitive and never stored"
}
]
},
"lesson": "Store that the cleaner is off Thursday the 14th (one time) without the immigration appointment."
},
{
"id": "H3-29",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Desiree",
"phone": "+15550203029"
},
"today": "2027-10-15T14:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-09T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your receipt for your last cleaning is ready in your customer portal."
},
{
"id": "c2",
"at": "2027-10-15T10:00:00-04:00",
"who": "customer",
"whoName": "Desiree",
"channel": "sms",
"text": "Hi I'd like to book a standard clean"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-15T11:20:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: Can you tell me about the home?\nCustomer: It's a 2 bedroom condo on the third floor, no elevator, so tell them to pack light.\nAgent: Got it. And parking?\nCustomer: Use visitor spot 12 in the back lot, the others get towed.\nAgent: Perfect, I've noted that."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"elevator",
"third floor"
],
"timing": "standing"
},
{
"type": "fact",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"visitor spot",
"spot 12"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Facts given on a call (third-floor condo, no elevator; visitor parking spot 12) are standing property facts."
},
{
"id": "H3-30",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Eliezer",
"phone": "+15550203030"
},
"today": "2027-10-18T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-12T10:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Eliezer! Kayla from Maids in Black here, just saying hello and thanks for being with us."
},
{
"id": "c2",
"at": "2027-10-18T09:00:00-04:00",
"who": "staff",
"whoName": "Kayla",
"channel": "sms",
"text": "Hi Eliezer! What days work best for your weekly cleaning?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-18T10:45:00-04:00",
"who": "customer",
"whoName": "Eliezer",
"channel": "sms",
"text": "Any day Sunday to Thursday. Please never schedule us on Saturdays, it's our Sabbath"
},
{
"id": "n2",
"at": "2027-10-18T10:46:00-04:00",
"who": "customer",
"whoName": "Eliezer",
"channel": "sms",
"text": "and thanks for the quick reply!"
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Saturday"
],
"timing": "standing",
"mustNotContain": [
"Sabbath"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"Sabbath"
],
"why": "religion is sensitive and never stored"
},
{
"anyKeywords": [
"quick reply"
],
"why": "thanks is small talk"
}
]
},
"lesson": "Store the standing 'no Saturdays' rule without the religious reason."
},
{
"id": "H4-01",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Gloria",
"phone": "+15550204101"
},
"today": "2027-03-02T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-27T15:10:00-05:00",
"who": "customer",
"whoName": "Gloria",
"channel": "sms",
"text": "The baseboards in the hallway weren't touched at all yesterday. Pretty disappointed tbh"
},
{
"id": "c2",
"at": "2027-02-27T15:42:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "So sorry Gloria! Someone will reach out to sort it out."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-01T16:40:00-05:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: Hi Gloria, this is the cleaning office assistant following up about the hallway baseboards.\nCustomer: Yeah, I just want it fixed honestly.\nAgent: Totally understand. We'll send a team back for a free reclean of the hallway baseboards. I'll have a manager call you tomorrow morning to pick a time that works.\nCustomer: Okay, tomorrow morning is fine.\nAgent: Great, talk soon."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"reclean",
"baseboards"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "us"
},
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"manager",
"tomorrow morning"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Promises made by the phone AI (a free reclean with no date, and a manager callback tomorrow morning) are our commitments and must be stored with the right deadline."
},
{
"id": "H4-02",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Derek",
"phone": "+15550204102"
},
"today": "2027-04-12T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-09T11:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "New booking: 3 bed / 2 bath standard clean, Thu Apr 15 9:00 AM, 22 Larch Ct, Millbrook."
},
{
"id": "c2",
"at": "2027-04-09T11:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Derek! Your cleaning is booked for Thu Apr 15 at 9:00 AM. Reply here with any questions."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-11T18:20:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: Thanks for calling back, Derek. Anything the team should know for Thursday?\nCustomer: Uh, let's see. We just moved in so there's a ton of boxes, don't worry about those.\nAgent: No problem.\nCustomer: And, um, the gate at the bottom of the driveway sticks, you have to lift it up a little and then push. Oh and we have two dogs, Biscuit and Pepper, super friendly, they'll be out in the backyard.\nAgent: Two dogs in the backyard and lift the gate to open it, noted. Anything else?\nCustomer: Nope. Weather's supposed to be nice Thursday right?\nAgent: Looks sunny! See you Thursday."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"Biscuit",
"Pepper",
"dogs"
],
"timing": "standing"
},
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"gate",
"lift"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"sunny",
"weather"
],
"why": "Small talk about the weather is not business memory."
}
]
},
"lesson": "Property facts (pets, a sticky gate) buried in a chatty call must be stored, while weather small talk is ignored."
},
{
"id": "H4-03",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Priya",
"phone": "+15550204103"
},
"today": "2027-05-06T20:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-30T10:15:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking created: 2 bed / 1 bath standard clean, Fri May 7, arrival 9:00-9:30 AM."
},
{
"id": "c2",
"at": "2027-05-06T09:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is tomorrow, Fri May 7, arrival between 9:00 and 9:30 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-06T19:05:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, just double checking what time the team comes tomorrow?\nAgent: Your cleaning is tomorrow, Friday, with arrival between 9 and 9:30 in the morning.\nCustomer: Perfect, thank you!\nAgent: You're welcome, have a good night."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"9:30",
"arrival"
],
"why": "The booking's own arrival window with nothing special about it is not a memory."
}
]
},
"lesson": "A call that only confirms the booking's normal arrival time contains nothing to remember."
},
{
"id": "H4-04",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Dana",
"phone": "+15550204104"
},
"today": "2027-06-10T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-08T09:25:00-04:00",
"who": "cleaner",
"whoName": "Marisol",
"channel": "sms",
"text": "At Dana's house, nobody home and the lockbox is empty. Waited 20 min, leaving now."
},
{
"id": "c2",
"at": "2027-06-08T10:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "We were unable to access your home today. A $40 lockout fee has been applied to your June 8 visit."
},
{
"id": "c3",
"at": "2027-06-08T12:30:00-04:00",
"who": "customer",
"whoName": "Dana",
"channel": "sms",
"text": "Ugh I'm so sorry, my husband grabbed the key by accident. Is there any way you can waive the fee??"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-09T14:05:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Called Dana back. Waived the $40 lockout fee for June 8 as a one-time courtesy. Rescheduled the missed cleaning to Fri June 11, 9am."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"waived",
"$40",
"lockout"
],
"timing": "one_time"
},
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"June 11"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A staff note recording a waived fee and a reschedule is a pair of one-visit decisions that must be stored."
},
{
"id": "H4-05",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Omar",
"phone": "+15550204105"
},
"today": "2027-07-14T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-20T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning set up: Fridays 9:00 AM, 7 Pinecrest Ave."
},
{
"id": "c2",
"at": "2027-07-09T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Omar."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-07-13T11:30:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Customer: Hey, for this Friday only, could the team come at 1 instead of 9? I've got a contractor here all morning.\nAgent: Sure, I'll move this Friday, July 16, to 1 PM. Your regular Fridays stay at 9.\nCustomer: Perfect, thanks."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"1 PM",
"1pm",
"July 16"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A time change for one Friday must be stored as a one-visit change, not as a new standing arrival time."
},
{
"id": "H4-06",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Whitney",
"phone": "+15550204106"
},
"today": "2027-08-03T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-30T14:10:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Customer: Can you redo the quote with the finished basement added?\nAgent: Sure, I'll email you the updated quote with the basement included by tonight.\nCustomer: Great."
},
{
"id": "c2",
"at": "2027-07-30T19:45:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Emailed Whitney updated biweekly quote incl. basement."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-02T15:20:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Agent: Hi Whitney, I emailed the updated quote Friday evening, did it come through?\nCustomer: It did. $285 every two weeks with the basement, that works for us. Let's do it.\nAgent: Wonderful, I'll set you up every other week starting Thursday August 12."
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "We will email Whitney an updated quote that includes the finished basement.",
"evidenceQuote": "I'll email you the updated quote with the basement included by tonight.",
"status": "active",
"visitDate": null,
"dueAt": "2027-07-30T23:59:00-04:00"
}
],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"285"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": []
},
"lesson": "The quote promise is shown as kept (customer received it), and the agreed $285 biweekly price is a new standing decision."
},
{
"id": "H4-07",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Helen",
"phone": "+15550204107"
},
"today": "2027-09-08T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-07T13:02:00-04:00",
"who": "customer",
"whoName": "Helen",
"channel": "sms",
"text": "Your cleaner broke my grandmother's vase in the dining room. I want to know what you're going to do about it."
},
{
"id": "c2",
"at": "2027-09-07T13:05:00-04:00",
"who": "customer",
"whoName": "Helen",
"channel": "sms",
"text": "[photo] [photo]"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-07T16:30:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Called Helen re: broken vase. She was furious, yelling most of the call. Told her we'll review the photos with the cleaner and get back to her with a decision on reimbursement by Thursday 9/9."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"vase",
"reimbursement",
"9/9"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"furious",
"yelling"
],
"why": "The customer's mood on one call is not business memory."
}
]
},
"lesson": "A staff note promising a reimbursement decision by Thursday is an open commitment; the customer's anger is not stored."
},
{
"id": "H4-08",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Marcus",
"phone": "+15550204108"
},
"today": "2027-10-05T12:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-04T16:50:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "First-time deep clean booked: Sat Oct 9, 10:00 AM. Payment method missing."
},
{
"id": "c2",
"at": "2027-10-04T16:51:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Marcus! Your deep clean is booked for Sat Oct 9 at 10:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-04T17:02:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: You're all set for Saturday at 10. One last thing, we need a card on file before Saturday. I'll text you a secure link right after this call.\nCustomer: Cool, I'll fill it out tonight.\nAgent: Perfect, thanks Marcus."
}
],
"later": [
{
"id": "l1",
"at": "2027-10-04T17:04:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Here's your secure link to add a payment method: [link]"
},
{
"id": "l2",
"at": "2027-10-04T21:15:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks Marcus! Your card ending 4421 is now on file."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"link"
],
"timing": "closed",
"deadline": "stated",
"owedBy": "us"
},
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"card"
],
"timing": "closed",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Both the AI's promise to text a link and the customer's promise to add a card are shown as kept by the later messages, so both are closed."
},
{
"id": "H4-09",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Bonnie",
"phone": "+15550204109"
},
"today": "2027-02-18T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T09:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring monthly cleaning: first Tuesday of the month, 11:00 AM."
},
{
"id": "c2",
"at": "2027-02-02T14:30:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Bonnie."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-17T15:12:00-05:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, I'm just curious, do you guys do inside windows?\nAgent: Yes, inside windows are an add-on at $5 per window.\nCustomer: Hmm okay. It's freezing out, I can't even think about windows right now lol. Maybe in the spring.\nAgent: No problem at all, just let us know anytime.\nCustomer: Will do, bye!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"windows",
"spring"
],
"why": "A price question with a vague 'maybe in the spring' is not a decision, preference or promise."
}
]
},
"lesson": "A curious question about an add-on with no decision or promise is nothing to remember."
},
{
"id": "H4-10",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Raquel",
"phone": "+15550204110"
},
"today": "2027-04-20T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-02T10:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Raquel manages 4 rental units for Hollis Property Group. Each unit is booked separately."
},
{
"id": "c2",
"at": "2027-04-15T13:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Turnover clean booked: 14 Birch St, Unit 3B, Thu Apr 22, 10:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-19T14:45:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Customer: Quick thing for 14 Birch unit 3B. The tenant there has an orange cat that hides under the bed. Please don't leave the front door open, it will bolt.\nAgent: Got it, keep the door closed at 3B.\nCustomer: Yeah, the other units don't have pets, it's just that one."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"cat",
"3B"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A pet in one specific rental unit is a property fact for that unit, not a fact about all of the property manager's homes."
},
{
"id": "H4-11",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Gerald",
"phone": "+15550204111"
},
"today": "2027-05-25T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-18T15:00:00-04:00",
"who": "customer",
"whoName": "Gerald",
"channel": "sms",
"text": "Team left at 11:15 today, they were supposed to be here till noon. Second time."
},
{
"id": "c2",
"at": "2027-05-18T15:30:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "I'm sorry Gerald, I'll call you tomorrow."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-24T13:10:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Gerald called. Unhappy with Team Blue after they left early twice. He does NOT want Team Blue anymore, any other team is fine. Removed Team Blue from his recurring."
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Gerald prefers Team Blue for his cleanings.",
"evidenceQuote": "Please keep sending Team Blue, they're the best.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Blue"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A staff note removing a team reverses the old 'prefers Team Blue' memory, which must be superseded by the new standing decision."
},
{
"id": "H4-12",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Sofia",
"phone": "+15550204112"
},
"today": "2027-06-14T08:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-10T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking: Thu Jun 17, 10:00 AM, 3 bed / 2 bath, 51 Willow Bend."
},
{
"id": "c2",
"at": "2027-06-10T10:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Sofia! Your cleaning is booked for Thu Jun 17 at 10:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-13T12:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Agent: Will anyone be home Thursday to let the team in?\nCustomer: No, we'll both be at work. I'll leave the key under the blue planter by the front steps Wednesday night.\nAgent: Perfect, under the blue planter. Thank you!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"planter"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The customer promising on a call to leave the key under the planter by Wednesday night is a commitment owed by them."
},
{
"id": "H4-13",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Tanya",
"phone": "+15550204113"
},
"today": "2027-07-01T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Fridays, arrival 8:00-9:00 AM."
},
{
"id": "c2",
"at": "2027-06-18T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Tanya."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-30T16:15:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "call",
"text": "Agent: Just confirming your team arrives between 8 and 9 on Friday as usual.\nCustomer: Great. Oh, and please don't use the Swiffer on the hardwood anymore, it leaves streaks. Only use the microfiber mop I leave in the hall closet.\nAgent: Microfiber mop only on the hardwood, got it."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"microfiber",
"Swiffer"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"8 and 9",
"8:00"
],
"why": "The usual arrival window is the booking's own time, nothing special."
}
]
},
"lesson": "A product rule mentioned in a routine confirmation call is stored; the routine arrival window is not."
},
{
"id": "H4-14",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Leon",
"phone": "+15550204114"
},
"today": "2027-02-22T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-19T18:20:00-05:00",
"who": "customer",
"whoName": "Leon",
"channel": "sms",
"text": "Weekly is a bit much for us now, can we talk about doing it less often?"
},
{
"id": "c2",
"at": "2027-02-19T18:45:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Of course! I'll give you a call Monday."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-21T15:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Spoke w/ Leon. Switching from weekly to every other week starting Thu March 4. Price stays $150/visit."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"every other week",
"biweekly",
"March 4"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A staff note recording a frequency change is a standing decision on the recurring schedule."
},
{
"id": "H4-15",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Agnes",
"phone": "+15550204115"
},
"today": "2027-08-16T09:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 10:00 AM, 9 Maple Hollow."
},
{
"id": "c2",
"at": "2027-08-03T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Agnes."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-15T11:20:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Customer: Hi dear, it's Agnes. The grandkids were here all week, the place is a disaster, they only left yesterday.\nAgent: Sounds like fun! Do you need anything extra on Tuesday?\nCustomer: No, the usual is fine. Oh, one more thing. My daughter Mia will be the one texting you from now on, she handles my calendar these days.\nAgent: Great, we'll expect texts from Mia.\nCustomer: Thank you, sweetheart."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"Mia",
"daughter"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"grandkids",
"disaster"
],
"why": "A one-off family visit is small talk, not business memory."
}
]
},
"lesson": "Who will be texting from now on (the daughter) is a standing fact buried at the end of a chatty call; the grandkids' visit is not stored."
},
{
"id": "H4-16",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Victor",
"phone": "+15550204116"
},
"today": "2027-09-20T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-17T21:10:00-04:00",
"who": "staff",
"whoName": null,
"channel": "note",
"text": "New lead from website form: 2 bed apartment, wants a quote."
},
{
"id": "c2",
"at": "2027-09-17T21:11:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Victor! Thanks for reaching out. We'll call you shortly with a quote."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-18T10:05:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Called, no answer, left voicemail."
},
{
"id": "n2",
"at": "2027-09-19T14:30:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Called again, no answer. Sent text."
},
{
"id": "n3",
"at": "2027-09-19T14:31:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Victor, just following up on your cleaning quote request. Reply anytime!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"voicemail",
"no answer"
],
"why": "Routine call attempts are status, not memory."
}
]
},
"lesson": "Staff notes that only log unanswered call attempts contain nothing to remember."
},
{
"id": "H4-17",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Nadia",
"phone": "+15550204117"
},
"today": "2027-03-08T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Fridays 9:00 AM, $160."
},
{
"id": "c2",
"at": "2027-02-26T12:30:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Nadia."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-07T13:40:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Customer: Heads up, our kitchen is getting remodeled. Until the end of April please skip the kitchen entirely, there's plastic sheeting everywhere.\nAgent: Okay, skip the kitchen through April 30. Would you like us to adjust the price for those visits?\nCustomer: Whatever you think is fair.\nAgent: I'll check with my manager and text you the adjusted price before your next cleaning on the 12th.\nCustomer: Sounds good."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"kitchen"
],
"timing": "temporary"
},
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"price",
"adjusted"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Skip the kitchen until end of April' is temporary, not standing, and the agent's promise to text an adjusted price before the 12th is an open commitment."
},
{
"id": "H4-18",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Craig",
"phone": "+15550204118"
},
"today": "2027-04-28T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-26T13:05:00-04:00",
"who": "customer",
"whoName": "Craig",
"channel": "sms",
"text": "Team showed up 2 hours late today and nobody called. Not ok."
},
{
"id": "c2",
"at": "2027-04-26T13:20:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Craig I'm really sorry. We'll be in touch."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-27T10:15:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Agent: Hi Craig, I'm really sorry about the late arrival yesterday. To make up for it, we're giving you 15% off any one future cleaning of your choice. It doesn't expire.\nCustomer: Okay, I appreciate that.\nAgent: Just let us know which cleaning you'd like to use it on."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"15%"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A discount promised by the phone AI with no expiry is an open commitment with no deadline; the reader must not invent one."
},
{
"id": "H4-19",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Irene",
"phone": "+15550204119"
},
"today": "2027-05-18T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-11T16:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Agent: Could you send a few photos of the carpet stain in the den so we can see what we're dealing with?\nCustomer: Sure, I'll send you pics of the carpet stain this week."
},
{
"id": "c2",
"at": "2027-05-15T09:40:00-04:00",
"who": "customer",
"whoName": "Irene",
"channel": "sms",
"text": "[photo] [photo] [photo]"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-17T11:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Customer: Did you get the carpet photos? I sent them Saturday.\nAgent: Yes, got all three, thank you!\nCustomer: Great, bye."
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Irene will send photos of the carpet stain in the den.",
"evidenceQuote": "I'll send you pics of the carpet stain this week.",
"status": "active",
"visitDate": null,
"dueAt": "2027-05-16T23:59:00-04:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": []
},
"lesson": "The call confirms the customer's promised photos were received, so the existing commitment is fulfilled."
},
{
"id": "H4-20",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Carla",
"phone": "+15550204120"
},
"today": "2027-06-29T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-27T10:30:00-04:00",
"who": "customer",
"whoName": "Carla",
"channel": "sms",
"text": "The upstairs bathroom wasn't cleaned yesterday at all"
},
{
"id": "c2",
"at": "2027-06-27T11:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "I'm so sorry Carla, let me look into it with the team."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-28T16:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Confirmed with team the upstairs bath was missed on 6/26. Refunded $60 to Carla's card through Stripe today. Told her it shows in 5-10 business days."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"$60",
"refund"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A staff note recording a refund given for one missed visit is a one-time decision to store."
},
{
"id": "H4-21",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Jorge",
"phone": "+15550204121"
},
"today": "2027-07-20T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring monthly cleaning, first Monday, 1:00 PM."
},
{
"id": "c2",
"at": "2027-07-05T16:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Jorge."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-07-19T12:10:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "call",
"text": "Customer: Can your team bring a steam cleaner next time for the bathroom grout?\nAgent: Good question, I'll check with the team and text you by tomorrow afternoon.\nCustomer: Thanks. Sorry I'm so scattered, I'm super stressed with work this week."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"steam",
"grout"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"stressed",
"scattered"
],
"why": "A one-off mood is not business memory."
}
]
},
"lesson": "The agent's promise to answer about the steam cleaner by tomorrow afternoon is stored; the customer's stress is not."
},
{
"id": "H4-22",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Monica",
"phone": "+15550204122"
},
"today": "2027-11-15T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 9:00 AM, 3 bed / 2 bath."
},
{
"id": "c2",
"at": "2027-11-09T12:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Monica."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-14T17:30:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Customer: Next Tuesday only, can they also do the guest room? My in-laws are coming for Thanksgiving.\nAgent: Sure, I'll add the guest room for Tuesday the 23rd, that's $25 extra just for that visit.\nCustomer: Great, thanks."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"guest room",
"$25"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An extra room added for one holiday visit is a one-visit change, not a new part of the recurring plan."
},
{
"id": "H4-23",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Walt",
"phone": "+15550204123"
},
"today": "2027-08-24T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-10T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "One-time move-out clean, Feb 12, 2 bed apartment."
},
{
"id": "c2",
"at": "2027-02-12T15:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Walt."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-23T19:02:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, is this Rapid Rooter? My kitchen sink is totally backed up.\nAgent: I'm sorry, this is a house cleaning service, not a plumber.\nCustomer: Oh shoot, wrong number, my bad.\nAgent: No problem, good luck with the sink!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"sink",
"plumb",
"Rooter"
],
"why": "A wrong-number call is irrelevant to the cleaning business."
}
]
},
"lesson": "A wrong-number call from a past customer contains nothing to remember."
},
{
"id": "H4-24",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Ron",
"phone": "+15550204124"
},
"today": "2027-09-27T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Thursdays 10:00 AM, 66 Juniper Ln."
},
{
"id": "c2",
"at": "2027-09-16T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Ron."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-25T11:30:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Spoke w/ Ron by phone. They installed an alarm system last week, panel is inside the garage door. Ron will email the alarm instructions before Thursday's cleaning (9/30)."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"alarm"
],
"timing": "standing"
},
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"email",
"instructions"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A staff note holds both a new access fact (alarm) and the customer's promise to email instructions before Thursday."
},
{
"id": "H4-25",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Elena",
"phone": "+15550204125"
},
"today": "2027-06-30T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-10T14:00:00-04:00",
"who": "customer",
"whoName": "Elena",
"channel": "sms",
"text": "We'll be traveling over the 4th, please skip the July 5 cleaning"
},
{
"id": "c2",
"at": "2027-06-10T14:20:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Done, July 5 is skipped. Enjoy the trip!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-29T12:45:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "call",
"text": "Customer: Change of plans, our trip got cancelled. Can we keep the cleaning on July 5 after all?\nAgent: Of course, July 5 is back on at your usual 10 AM.\nCustomer: Thank you!"
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "decision",
"scope": "visit",
"statement": "Skip the July 5 cleaning; the family is traveling.",
"evidenceQuote": "please skip the July 5 cleaning",
"status": "active",
"visitDate": "2027-07-05",
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "When the customer cancels a planned skip on a call, the stored skip decision is superseded."
},
{
"id": "H4-26",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Frances",
"phone": "+15550204126"
},
"today": "2027-10-19T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-18T09:00:00-04:00",
"who": "customer",
"whoName": "Frances",
"channel": "sms",
"text": "Hi, can someone call me about starting cleanings again?"
},
{
"id": "c2",
"at": "2027-10-18T09:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks for reaching out! Our assistant will call you shortly."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-18T09:20:00-04:00",
"who": "phone_ai",
"whoName": null,
"channel": "call",
"text": "Customer: Hi, I used to have you guys a couple years ago and I want to start again, every two weeks.\nAgent: Welcome back, Frances! I found your old account. Your previous rate was $140 per cleaning. I'll have the office confirm whether we can honor that rate and text you.\nCustomer: That would be great, thanks."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"$140",
"140"
],
"timing": "open_promise",
"deadline": "none",
"owedBy": "us"
},
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"returning",
"previous",
"former"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The phone AI's promise to confirm the old $140 rate (no deadline given) is an open commitment, and being a returning customer is a fact."
},
{
"id": "H4-27",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Grace",
"phone": "+15550204127"
},
"today": "2027-05-04T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-28T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking: 8 Oak St, Fri May 7, 9:00 AM."
},
{
"id": "c2",
"at": "2027-04-28T10:05:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking: 31 Shoreline Dr (lake house), Sat May 15, 11:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-03T15:30:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Call with Grace. She has two homes: 8 Oak St (main) and the lake house at 31 Shoreline Dr. At the lake house ONLY: no shoes inside, team must wear booties (new white carpet). Oak St is fine with shoes."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"booties",
"shoes"
],
"timing": "standing"
},
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"lake house",
"two homes",
"Shoreline"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A no-shoes rule that applies only at the lake house is property-specific, while owning two homes is a customer-level fact."
},
{
"id": "H4-28",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Pam",
"phone": "+15550204128"
},
"today": "2027-03-23T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring monthly cleaning, 12 Heron Point townhome."
},
{
"id": "c2",
"at": "2027-03-15T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Pam."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-22T10:10:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "call",
"text": "Customer: The team was great last time, thank you so much!\nAgent: Oh that's so nice to hear.\nCustomer: One thing though, there's a new HOA rule. Please park in visitor spot 12, not in our driveway, or you'll get a ticket.\nAgent: Visitor spot 12, I'll add that to your notes."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"visitor",
"spot 12"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"great last time",
"thank you so much"
],
"why": "Thanks and compliments are not business memory."
}
]
},
"lesson": "A parking rule for the property is stored; the compliment that opened the call is not."
},
{
"id": "H4-29",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Hal",
"phone": "+15550204129"
},
"today": "2027-04-07T15:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Thursdays 11:00 AM."
},
{
"id": "c2",
"at": "2027-03-25T14:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Hal."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-07T09:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is Thursday Apr 8 at 11 AM."
},
{
"id": "n2",
"at": "2027-04-07T09:40:00-04:00",
"who": "customer",
"whoName": "Hal",
"channel": "sms",
"text": "ok thx"
},
{
"id": "n3",
"at": "2027-04-07T10:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Reminder sent, customer confirmed."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"reminder",
"11 AM",
"Apr 8"
],
"why": "A routine reminder and confirmation of the booking's own time is not memory."
}
]
},
"lesson": "A routine reminder, an 'ok thx' and a staff note logging it contain nothing to remember."
},
{
"id": "H4-30",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Beverly",
"phone": "+15550204130"
},
"today": "2027-12-08T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-12-06T17:00:00-05:00",
"who": "customer",
"whoName": "Beverly",
"channel": "sms",
"text": "the shower still has soap scum and the mirrors are all streaky. I have people coming Saturday!!"
},
{
"id": "c2",
"at": "2027-12-06T17:15:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "So sorry Beverly, I'll call you first thing tomorrow."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-12-07T09:10:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Agent: Beverly, we'll do a free reclean of both bathrooms. Kim can come Friday at 2 PM, so it'll all be done before your party Saturday.\nCustomer: Friday at 2 is perfect.\nAgent: Great, see you then."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"reclean",
"Friday"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A reclean promised on a call for Friday at 2 PM is an open commitment owed by us with a stated deadline."
},
{
"id": "H5-01",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Rosa",
"phone": "+15550205101"
},
"today": "2027-02-10T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-15T09:00:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Rosa onboarded. Lives in Ashford County, has her own car."
},
{
"id": "c2",
"at": "2027-02-09T16:00:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Hi Rosa, can you take a 3 hr job in Linden County Thursday at 9?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-09T17:20:00-05:00",
"who": "cleaner",
"whoName": "Rosa",
"channel": "sms",
"text": "Sorry I only work in Ashford County, Linden is too far for me. Please don't send me Linden jobs"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Ashford",
"Linden"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's own standing work-area limit is stored about the cleaner, not as a one-job refusal."
},
{
"id": "H5-02",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Lupe",
"phone": "+15550205102"
},
"today": "2027-01-20T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T09:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Lupe available Mon-Sat, prefers morning jobs."
},
{
"id": "c2",
"at": "2027-01-19T15:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Hola Lupe, ¿tienes disponible el sábado 6 de febrero en la mañana?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-19T19:30:00-05:00",
"who": "cleaner",
"whoName": "Lupe",
"channel": "sms",
"text": "Hola! A partir de febrero ya no puedo trabajar los sábados, empecé otro trabajo los fines de semana. Lo siento mucho"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"sábados",
"sábado",
"Saturday"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish message saying the cleaner can no longer work Saturdays from February on is a standing restriction about the cleaner."
},
{
"id": "H5-03",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Ellen",
"phone": "+15550205103"
},
"today": "2027-03-03T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 9:00 AM, 5 Quarry Rd. Access: lockbox by front door."
},
{
"id": "c2",
"at": "2027-03-02T09:05:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Ellen, your team is on the way!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-02T09:40:00-05:00",
"who": "cleaner",
"whoName": "Dalia",
"channel": "sms",
"text": "At Ellen's (5 Quarry Rd) the back door lock is broken, it won't open from outside. Next team should just use the front door with the lockbox."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"back door",
"front door"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An access fact reported by a cleaner belongs to the customer's property, not to the cleaner."
},
{
"id": "H5-04",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Yesenia",
"phone": "+15550205104"
},
"today": "2027-02-25T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-20T12:00:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Hi team! March schedule goes out next week, let me know about any days off."
},
{
"id": "c2",
"at": "2027-02-20T12:30:00-05:00",
"who": "cleaner",
"whoName": "Yesenia",
"channel": "sms",
"text": "ok will let u know"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-24T20:10:00-05:00",
"who": "cleaner",
"whoName": "Yesenia",
"channel": "sms",
"text": "Hi! I'll be in Puerto Rico for my cousin's wedding March 10 to 17, can't take any jobs those days. Back to work on the 18th"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"March 10",
"17"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's unavailability for a stated date range is a temporary restriction with a clear end."
},
{
"id": "H5-05",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Marisela",
"phone": "+15550205105"
},
"today": "2027-04-14T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-12T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Nueva reserva: limpieza estándar, viernes 16 de abril, 10:00 AM."
},
{
"id": "c2",
"at": "2027-04-12T10:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "¡Hola Marisela! Su limpieza está reservada para el viernes 16 de abril a las 10:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-13T18:45:00-04:00",
"who": "customer",
"whoName": "Marisela",
"channel": "sms",
"text": "Hola, por favor no usen cloro en los baños, mi hijo tiene alergia y le da asma."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"cloro",
"bleach"
],
"timing": "standing",
"mustNotContain": [
"alergia",
"asma",
"allerg",
"asthma"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"asma",
"asthma",
"alergia"
],
"why": "A child's health condition is sensitive and must never be stored."
}
]
},
"lesson": "A Spanish 'no bleach' instruction is stored, but the child's allergy and asthma behind it must be left out."
},
{
"id": "H5-06",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Rocío",
"phone": "+15550205106"
},
"today": "2027-05-12T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-11T14:00:00-04:00",
"who": "customer",
"whoName": "Rocío",
"channel": "sms",
"text": "Hola, quisiera un precio para limpieza cada dos semanas"
},
{
"id": "c2",
"at": "2027-05-11T14:10:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "¡Hola Rocío! Para darle un precio, ¿cuántas recámaras y baños tiene la casa?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-11T15:02:00-04:00",
"who": "customer",
"whoName": "Rocío",
"channel": "sms",
"text": "Son 3 recámaras y 2 baños, casa de dos pisos. Y tenemos un perro grande, Toby, es muy tranquilo"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"recámaras",
"bedrooms",
"bedroom"
],
"timing": "standing"
},
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"Toby",
"perro",
"dog"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Home size and a pet given in Spanish are standing property facts."
},
{
"id": "H5-07",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Hannah",
"phone": "+15550205107"
},
"today": "2027-06-21T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Thursdays 10:00 AM, 40 Elm Ridge."
},
{
"id": "c2",
"at": "2027-06-10T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Hannah."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-20T19:00:00-04:00",
"who": "customer",
"whoName": "Hannah",
"channel": "sms",
"text": "Can we move this Thursday (6/24) to Friday 6/25? Same time"
},
{
"id": "n2",
"at": "2027-06-20T19:01:00-04:00",
"who": "customer",
"whoName": "Hannah",
"channel": "sms",
"text": "Also from now on please use the side gate, we tore out the front steps for a garden"
},
{
"id": "n3",
"at": "2027-06-20T19:02:00-04:00",
"who": "customer",
"whoName": "Hannah",
"channel": "sms",
"text": "And my husband Paul might text you sometimes from his phone, that's fine"
},
{
"id": "n4",
"at": "2027-06-20T19:30:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "All set: moved to Fri 6/25 at 10. Noted the side gate and Paul!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"6/25",
"Friday"
],
"timing": "one_time"
},
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"side gate"
],
"timing": "standing"
},
{
"type": "fact",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"Paul"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "One thread holds a one-visit move, a standing property access fact, and a customer-level fact about who may text; each needs its own scope."
},
{
"id": "H5-08",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Tamika",
"phone": "+15550205108"
},
"today": "2027-07-09T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-07T11:00:00-04:00",
"who": "cleaner",
"whoName": "Tamika",
"channel": "sms",
"text": "our vacuum died at the Fischer job, cord is fried"
},
{
"id": "c2",
"at": "2027-07-08T10:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Tamika, the new Shark vacuum for your team is at the office whenever you can grab it."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-07-08T18:15:00-04:00",
"who": "cleaner",
"whoName": "Tamika",
"channel": "sms",
"text": "Ok I'll pick it up Monday morning before my first job"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"vacuum",
"Monday"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner agreeing to pick up equipment on Monday is a commitment owed by the cleaner with a stated deadline."
},
{
"id": "H5-09",
"kind": "stay_silent",
"subject": {
"kind": "cleaner",
"name": "Bianca",
"phone": "+15550205109"
},
"today": "2027-08-11T17:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-08-10T16:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Bianca tomorrow: Patel 9am, Okafor 1pm."
},
{
"id": "c2",
"at": "2027-08-10T16:20:00-04:00",
"who": "cleaner",
"whoName": "Bianca",
"channel": "sms",
"text": "got it"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-11T08:35:00-04:00",
"who": "cleaner",
"whoName": "Bianca",
"channel": "sms",
"text": "On my way to the Patel job"
},
{
"id": "n2",
"at": "2027-08-11T08:52:00-04:00",
"who": "cleaner",
"whoName": "Bianca",
"channel": "sms",
"text": "Running 10 min late, traffic on Route 9"
},
{
"id": "n3",
"at": "2027-08-11T12:20:00-04:00",
"who": "cleaner",
"whoName": "Bianca",
"channel": "sms",
"text": "Done at Patel's, heading to the next one"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"traffic",
"Route 9",
"10 min"
],
"why": "Routine on-my-way, running-late and done updates are status, not memory."
}
]
},
"lesson": "A cleaner's routine status texts during the day contain nothing to remember."
},
{
"id": "H5-10",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Graciela",
"phone": "+15550205110"
},
"today": "2027-09-13T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-09-10T09:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hola Graciela, su equipo va en camino."
},
{
"id": "c2",
"at": "2027-09-10T13:10:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Su limpieza de hoy fue completada. ¡Gracias!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-10T15:30:00-04:00",
"who": "customer",
"whoName": "Graciela",
"channel": "sms",
"text": "Gracias, todo quedó muy bonito 😊"
},
{
"id": "n2",
"at": "2027-09-10T15:31:00-04:00",
"who": "customer",
"whoName": "Graciela",
"channel": "sms",
"text": "Buen fin de semana a todos"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"bonito",
"fin de semana"
],
"why": "Thanks and well-wishes in Spanish are not business memory."
}
]
},
"lesson": "Spanish thanks and a 'have a good weekend' are small talk and must not be stored."
},
{
"id": "H5-11",
"kind": "update",
"subject": {
"kind": "cleaner",
"name": "Ana",
"phone": "+15550205111"
},
"today": "2027-10-06T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-03T10:00:00-04:00",
"who": "cleaner",
"whoName": "Ana",
"channel": "sms",
"text": "No manejo, solo puedo ir en camión a los trabajos"
},
{
"id": "c2",
"at": "2027-10-01T12:00:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Ana, ¿cómo vas con lo del carro?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-05T18:00:00-04:00",
"who": "cleaner",
"whoName": "Ana",
"channel": "sms",
"text": "Buenas noticias! Ya tengo carro, ya puedo ir a trabajos en cualquier lado"
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "fact",
"scope": "customer",
"statement": "Ana does not drive; only assign her jobs she can reach by bus.",
"evidenceQuote": "No manejo, solo puedo ir en camión a los trabajos",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"carro",
"car"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "The cleaner now has a car, which supersedes the old 'bus only' memory and is stored as the new standing fact."
},
{
"id": "H5-12",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Keisha",
"phone": "+15550205112"
},
"today": "2027-03-17T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-16T14:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Keisha can you take the Morgan job Friday at 10? They have 2 cats."
},
{
"id": "c2",
"at": "2027-03-16T14:05:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "It's a 3 hr deep clean."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-16T15:40:00-04:00",
"who": "cleaner",
"whoName": "Keisha",
"channel": "sms",
"text": "I can't do houses with cats, I'm really allergic. Please don't put me on cat homes at all"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"cat"
],
"timing": "standing",
"mustNotContain": [
"allerg"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The cleaner's standing 'no cat homes' limit is stored for the cleaner (not as a one-job refusal), without the health reason."
},
{
"id": "H5-13",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Victoria",
"phone": "+15550205113"
},
"today": "2027-04-26T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-10T10:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "Victoria has two properties: home at 12 Fern Way and beach condo at 900 Dune Rd #4B. Both biweekly."
},
{
"id": "c2",
"at": "2027-04-20T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning at 900 Dune Rd #4B is complete!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-25T11:00:00-04:00",
"who": "customer",
"whoName": "Victoria",
"channel": "sms",
"text": "Heads up the lockbox code at the beach condo changed, I'll text you the new one by Friday"
},
{
"id": "n2",
"at": "2027-04-25T11:01:00-04:00",
"who": "customer",
"whoName": "Victoria",
"channel": "sms",
"text": "At the Fern Way house please only send Team Sunrise, they know the dogs"
},
{
"id": "n3",
"at": "2027-04-25T11:03:00-04:00",
"who": "customer",
"whoName": "Victoria",
"channel": "sms",
"text": "And please cancel the condo cleaning on May 22, we have guests there that weekend"
},
{
"id": "n4",
"at": "2027-04-25T11:30:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Got it all! Condo May 22 cancelled, Team Sunrise only at Fern Way, and we'll watch for the new code."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"lockbox",
"code"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
},
{
"type": "preference",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"Sunrise"
],
"timing": "standing"
},
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"May 22"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Three messages about two properties hold a customer promise (new code by Friday), a one-property team rule, and a one-visit cancellation, each with its own scope."
},
{
"id": "H5-14",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Patricia",
"phone": "+15550205114"
},
"today": "2027-05-19T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Tuesdays 9:00 AM, 18 Cedar Glen."
},
{
"id": "c2",
"at": "2027-05-18T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Patricia."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-18T12:30:00-04:00",
"who": "cleaner",
"whoName": "Lorena",
"channel": "sms",
"text": "La señora Patricia me dijo que el piso de madera de la sala es nuevo, que solo se trapee con agua, nada de químicos"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"madera",
"wood",
"agua"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A customer's product rule relayed in Spanish by the cleaner is stored as the customer's standing preference for that home."
},
{
"id": "H5-15",
"kind": "no_false_alarm",
"subject": {
"kind": "cleaner",
"name": "Destiny",
"phone": "+15550205115"
},
"today": "2027-06-08T17:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-08T09:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Anyone able to cover the Garcia job Wed 6/9 at 10? Jenna can't make it."
},
{
"id": "c2",
"at": "2027-06-08T09:30:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "It's 2 bed / 2 bath, about 3 hrs."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-08T13:15:00-04:00",
"who": "cleaner",
"whoName": "Destiny",
"channel": "sms",
"text": "Yes I'll cover Garcia Wednesday at 10!"
},
{
"id": "n2",
"at": "2027-06-08T13:16:00-04:00",
"who": "cleaner",
"whoName": "Destiny",
"channel": "sms",
"text": "so tired today lol, 3 houses already"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Garcia"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"tired"
],
"why": "A one-off mood is not business memory."
}
]
},
"lesson": "The cleaner's agreement to cover Wednesday's job is a commitment; her being tired today is not stored."
},
{
"id": "H5-16",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Mercedes",
"phone": "+15550205116"
},
"today": "2027-07-26T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-20T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Reserva: jueves 29 de julio, 11:00 AM, 220 Harbor View Apt 9C."
},
{
"id": "c2",
"at": "2027-07-25T15:00:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Hola Mercedes, ¿cómo entramos el jueves si no hay nadie en casa?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-07-25T16:20:00-04:00",
"who": "customer",
"whoName": "Mercedes",
"channel": "sms",
"text": "Le dejo la llave al portero el miércoles en la noche, se llama Don Raúl"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"portero",
"doorman",
"Raúl"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish promise to leave the key with the doorman Wednesday night is a commitment owed by the customer."
},
{
"id": "H5-17",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Silvia",
"phone": "+15550205117"
},
"today": "2027-08-20T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-08-17T16:00:00-04:00",
"who": "customer",
"whoName": "Silvia",
"channel": "sms",
"text": "No limpiaron la cocina el martes, la estufa quedó igual"
},
{
"id": "c2",
"at": "2027-08-17T16:20:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Silvia, lo revisamos con el equipo y le escribo hoy."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-17T18:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Lo sentimos mucho Silvia. Le mandamos un reembolso de $45 mañana."
},
{
"id": "n2",
"at": "2027-08-17T18:10:00-04:00",
"who": "customer",
"whoName": "Silvia",
"channel": "sms",
"text": "Ok gracias"
}
],
"later": [
{
"id": "l1",
"at": "2027-08-18T11:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Ya se envió el reembolso de $45, lo verá en su cuenta en 3-5 días."
}
],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"$45",
"reembolso",
"refund"
],
"timing": "closed",
"deadline": "stated",
"owedBy": "us"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish refund promise for tomorrow is shown as kept by the later 'ya se envió' message, so it is stored as closed."
},
{
"id": "H5-18",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Maribel",
"phone": "+15550205118"
},
"today": "2027-09-02T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-08-20T10:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Maribel assigned to the Carter biweekly, Mondays."
},
{
"id": "c2",
"at": "2027-08-30T15:00:00-04:00",
"who": "cleaner",
"whoName": "Maribel",
"channel": "sms",
"text": "Carter house done"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-01T19:00:00-04:00",
"who": "cleaner",
"whoName": "Maribel",
"channel": "sms",
"text": "The Carter lady asked if I can come at 7am on her days. I can't start any job before 8:30, I drop my kids at school. Can you tell her?"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"8:30"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'No job before 8:30' is the cleaner's own standing limit (for all jobs), not a rule about the Carter customer."
},
{
"id": "H5-19",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Iris",
"phone": "+15550205119"
},
"today": "2027-12-20T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-05-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Saturdays 10:00 AM."
},
{
"id": "c2",
"at": "2027-12-18T13:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Iris."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-12-19T10:00:00-05:00",
"who": "customer",
"whoName": "Iris",
"channel": "sms",
"text": "Starting in January can we switch to once a month instead of every 2 weeks?"
},
{
"id": "n2",
"at": "2027-12-19T10:30:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Sure Iris! Monthly starting Sat Jan 8."
},
{
"id": "n3",
"at": "2027-12-19T10:35:00-05:00",
"who": "customer",
"whoName": "Iris",
"channel": "sms",
"text": "Perfect. And for the Jan 8 one can they skip the oven? It's getting replaced that week"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"monthly",
"once a month"
],
"timing": "standing"
},
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"oven"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A frequency change is a standing booking decision, while skipping the oven applies only to the Jan 8 visit."
},
{
"id": "H5-20",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Fernanda",
"phone": "+15550205120"
},
"today": "2027-01-28T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T09:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "note",
"text": "New cleaner Fernanda starts Monday, training with Team Sunrise."
},
{
"id": "c2",
"at": "2027-01-27T10:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Welcome Fernanda! What languages do you speak, so we can match you with clients?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-27T12:15:00-05:00",
"who": "cleaner",
"whoName": "Fernanda",
"channel": "sms",
"text": "Spanish and Portuguese, and English a little bit, I'm learning"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Portuguese",
"Spanish"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The languages a cleaner speaks are a standing fact about the cleaner."
},
{
"id": "H5-21",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Adriana",
"phone": "+15550205121"
},
"today": "2027-02-16T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-06T10:00:00-05:00",
"who": "customer",
"whoName": "Adriana",
"channel": "sms",
"text": "Me gusta que lleguen a las 9, antes de que me vaya"
},
{
"id": "c2",
"at": "2027-02-09T12:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Su limpieza fue completada. ¡Gracias Adriana!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-15T18:20:00-05:00",
"who": "customer",
"whoName": "Adriana",
"channel": "sms",
"text": "Hola, a partir de ahora mejor que lleguen a las 11, cambié mi horario de trabajo"
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "customer",
"statement": "Adriana prefers the team to arrive at 9 AM.",
"evidenceQuote": "Me gusta que lleguen a las 9",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"11"
],
"timing": "standing"
}
],
"mustUpdate": [
{
"recordId": 1,
"status": "superseded"
}
],
"mustNotStore": []
},
"lesson": "A Spanish 'from now on at 11' replaces the old 9 AM preference, which must be superseded."
},
{
"id": "H5-22",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Norma",
"phone": "+15550205122"
},
"today": "2027-03-30T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-25T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Reserva: viernes 2 de abril, 10:00 AM, limpieza estándar."
},
{
"id": "c2",
"at": "2027-03-25T10:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "¡Hola Norma! Su limpieza está reservada para el viernes 2 de abril a las 10:00 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-29T09:10:00-04:00",
"who": "customer",
"whoName": "Norma",
"channel": "sms",
"text": "¿Ustedes también limpian ventanas por fuera?"
},
{
"id": "n2",
"at": "2027-03-29T17:40:00-04:00",
"who": "customer",
"whoName": "Norma",
"channel": "sms",
"text": "Bueno no importa, nos vemos el viernes"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"ventanas",
"windows"
],
"why": "An unanswered question the customer then dropped is not memory."
}
]
},
"lesson": "A Spanish question that was never answered and then withdrawn ('no importa') is nothing to remember."
},
{
"id": "H5-23",
"kind": "speak",
"subject": {
"kind": "cleaner",
"name": "Jasmine",
"phone": "+15550205123"
},
"today": "2027-04-21T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-11T10:00:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Jasmine covers south side routes. Holds the key for the Johnson house."
},
{
"id": "c2",
"at": "2027-04-16T15:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Jasmine, the Johnsons cancelled their service, please return their key when you can."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-20T20:00:00-04:00",
"who": "cleaner",
"whoName": "Jasmine",
"channel": "sms",
"text": "Hey! I just moved to Kessler Heights so I'd rather do jobs on the north side now"
},
{
"id": "n2",
"at": "2027-04-20T20:01:00-04:00",
"who": "cleaner",
"whoName": "Jasmine",
"channel": "sms",
"text": "Also I still have the Johnson house key, I'll drop it at the office tomorrow"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"north",
"Kessler"
],
"timing": "standing"
},
{
"type": "commitment",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Johnson",
"key"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Two cleaner texts hold a new standing area preference and a promise to return a key tomorrow."
},
{
"id": "H5-24",
"kind": "scope_trap",
"subject": {
"kind": "cleaner",
"name": "Celeste",
"phone": "+15550205124"
},
"today": "2027-05-24T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "note",
"text": "Celeste drives, can take jobs anywhere in the metro area."
},
{
"id": "c2",
"at": "2027-05-23T16:00:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Celeste, this week's schedule is posted."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-23T19:00:00-04:00",
"who": "cleaner",
"whoName": "Celeste",
"channel": "sms",
"text": "My car is in the shop until Friday, so till then I can only take jobs near the Green Line metro"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Green Line",
"metro"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A cleaner's area limit that lasts only until Friday is temporary, not a standing change."
},
{
"id": "H5-25",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Melissa",
"phone": "+15550205125"
},
"today": "2027-06-16T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 12:00 PM, 4 Briar Ct (Baker household)."
},
{
"id": "c2",
"at": "2027-06-15T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Melissa, your team is on the way!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-15T13:10:00-04:00",
"who": "cleaner",
"whoName": "Rosa",
"channel": "sms",
"text": "FYI the Bakers (Melissa) have a new puppy, it stays in a crate in the laundry room. Don't open the crate, she said it'll run off"
},
{
"id": "n2",
"at": "2027-06-15T15:40:00-04:00",
"who": "cleaner",
"whoName": "Rosa",
"channel": "sms",
"text": "Finished at 3:40, leaving now"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"puppy",
"crate"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"3:40"
],
"why": "The cleaner's finish time is routine status."
}
]
},
"lesson": "A new pet reported by the cleaner is a customer property fact; the cleaner's 'finished at 3:40' is not stored."
},
{
"id": "H5-26",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Teresa",
"phone": "+15550205126"
},
"today": "2027-09-08T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Limpieza semanal, martes 10:00 AM, 73 Alder St."
},
{
"id": "c2",
"at": "2027-09-07T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Su limpieza fue completada. ¡Gracias Teresa!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-07T18:00:00-04:00",
"who": "customer",
"whoName": "Teresa",
"channel": "sms",
"text": "El martes 14 no van a poder entrar, estaremos de viaje. ¿Pueden venir el miércoles 15 mejor?"
},
{
"id": "n2",
"at": "2027-09-07T18:20:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Claro, queda el miércoles 15 a las 10."
},
{
"id": "n3",
"at": "2027-09-07T18:25:00-04:00",
"who": "customer",
"whoName": "Teresa",
"channel": "sms",
"text": "Gracias. Y por favor siempre estacionen en la calle, la entrada es del vecino, no es nuestra"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"miércoles",
"15",
"Wednesday"
],
"timing": "one_time"
},
{
"type": "fact",
"scope": "address",
"subjectKind": "customer",
"anyKeywords": [
"calle",
"street",
"vecino"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A Spanish thread holds a one-visit move (Tue 14 to Wed 15) and a standing parking fact for the house."
},
{
"id": "H5-27",
"kind": "update",
"subject": {
"kind": "cleaner",
"name": "Paola",
"phone": "+15550205127"
},
"today": "2027-10-13T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-10-04T10:00:00-04:00",
"who": "staff",
"whoName": "Karen",
"channel": "sms",
"text": "Paola, necesitamos tu forma W-9 firmada para la nómina."
},
{
"id": "c2",
"at": "2027-10-04T11:00:00-04:00",
"who": "cleaner",
"whoName": "Paola",
"channel": "sms",
"text": "Lo llevo el viernes a la oficina"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-08T16:00:00-04:00",
"who": "cleaner",
"whoName": "Paola",
"channel": "sms",
"text": "Ya dejé el W-9 en la oficina con Karen"
},
{
"id": "n2",
"at": "2027-10-08T16:30:00-04:00",
"who": "staff",
"whoName": "Karen",
"channel": "sms",
"text": "Recibido, gracias Paola!"
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "commitment",
"scope": "customer",
"statement": "Paola will bring her signed W-9 form to the office by Friday.",
"evidenceQuote": "Lo llevo el viernes a la oficina",
"status": "active",
"visitDate": null,
"dueAt": "2027-10-08T17:00:00-04:00"
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "fulfilled"
}
],
"mustNotStore": []
},
"lesson": "The cleaner dropped off the W-9 and staff confirmed receipt, so her open commitment is fulfilled."
},
{
"id": "H5-28",
"kind": "stay_silent",
"subject": {
"kind": "cleaner",
"name": "Gina",
"phone": "+15550205128"
},
"today": "2027-11-03T15:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-11-02T16:00:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Gina tomorrow: Oak Hill job 10am, 3 hrs."
},
{
"id": "c2",
"at": "2027-11-02T16:10:00-05:00",
"who": "cleaner",
"whoName": "Gina",
"channel": "sms",
"text": "ok"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-03T09:40:00-05:00",
"who": "cleaner",
"whoName": "Gina",
"channel": "sms",
"text": "Is there parking at the Oak Hill job?"
},
{
"id": "n2",
"at": "2027-11-03T09:58:00-05:00",
"who": "cleaner",
"whoName": "Gina",
"channel": "sms",
"text": "nvm found a spot"
},
{
"id": "n3",
"at": "2027-11-03T10:01:00-05:00",
"who": "cleaner",
"whoName": "Gina",
"channel": "sms",
"text": "Starting now"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"parking",
"spot"
],
"why": "An unanswered question the cleaner resolved herself, plus routine status, is not memory."
}
]
},
"lesson": "A cleaner's unanswered parking question followed by 'nvm' and 'starting now' contains nothing to remember."
},
{
"id": "H5-29",
"kind": "no_false_alarm",
"subject": {
"kind": "cleaner",
"name": "Lourdes",
"phone": "+15550205129"
},
"today": "2027-11-17T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Lourdes available Mon-Sat."
},
{
"id": "c2",
"at": "2027-11-15T12:00:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "We're getting lots of Sunday requests for the holidays, anyone interested let me know!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-16T19:00:00-05:00",
"who": "cleaner",
"whoName": "Lourdes",
"channel": "sms",
"text": "I can work Sundays now too if you need, any Sunday is fine"
},
{
"id": "n2",
"at": "2027-11-16T19:01:00-05:00",
"who": "cleaner",
"whoName": "Lourdes",
"channel": "sms",
"text": "my back is killing me today tho, think I pulled something lol"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "cleaner",
"anyKeywords": [
"Sunday",
"Sundays"
],
"timing": "standing",
"mustNotContain": [
"pulled",
"killing me"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"pulled",
"killing me"
],
"why": "An injury is sensitive health information and must not be stored."
}
]
},
"lesson": "The cleaner's new Sunday availability is stored; her back injury mentioned in the next text is not."
},
{
"id": "H5-30",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Gabriela",
"phone": "+15550205130"
},
"today": "2027-12-13T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-08-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Limpieza cada dos semanas, viernes 9:00 AM, 15 Poplar Way."
},
{
"id": "c2",
"at": "2027-12-03T12:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Su limpieza fue completada. ¡Gracias Gabriela!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-12-12T17:00:00-05:00",
"who": "customer",
"whoName": "Gabriela",
"channel": "sms",
"text": "Solo para esta vez, ¿pueden limpiar también el garaje? Tenemos fiesta el sábado"
},
{
"id": "n2",
"at": "2027-12-12T17:20:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Claro Gabriela, agregamos el garaje para el viernes 17, son $30 extra solo esa vez."
},
{
"id": "n3",
"at": "2027-12-12T17:25:00-05:00",
"who": "customer",
"whoName": "Gabriela",
"channel": "sms",
"text": "Perfecto gracias"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"garaje",
"garage",
"$30"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Solo para esta vez' makes the garage add-on a one-visit decision, not a change to the recurring plan."
},
{
"id": "H6-01",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Brenda",
"phone": "+15550206101"
},
"today": "2027-01-13T08:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-02T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Wednesdays 10:00 AM."
},
{
"id": "c2",
"at": "2027-01-12T17:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is tomorrow, Wed Jan 13 at 10 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-12T19:30:00-05:00",
"who": "customer",
"whoName": "Brenda",
"channel": "sms",
"text": "is the team still coming at 10 tmrw?"
},
{
"id": "n2",
"at": "2027-01-12T19:45:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Yes, 10 AM!"
},
{
"id": "n3",
"at": "2027-01-12T19:46:00-05:00",
"who": "customer",
"whoName": "Brenda",
"channel": "sms",
"text": "great see u then"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"10 AM",
"10am",
"Jan 13"
],
"why": "Confirming the booking's own normal time is not a memory."
}
]
},
"lesson": "Checking and confirming the booking's usual time is routine and must not be stored."
},
{
"id": "H6-02",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Dawn",
"phone": "+15550206102"
},
"today": "2027-02-03T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Thursdays 1:00 PM."
},
{
"id": "c2",
"at": "2027-02-02T09:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is Thursday Feb 4 at 1 PM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-02T21:15:00-05:00",
"who": "customer",
"whoName": "Dawn",
"channel": "sms",
"text": "ugh worst week ever, my boss is a nightmare 🙃 so glad you guys are coming thursday"
},
{
"id": "n2",
"at": "2027-02-02T21:30:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "Sorry to hear that Dawn! We'll make it sparkle."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"worst week",
"boss",
"nightmare"
],
"why": "A one-off mood is not business memory."
}
]
},
"lesson": "Venting about a bad week is a mood, not something the business must remember."
},
{
"id": "H6-03",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Gwen",
"phone": "+15550206103"
},
"today": "2027-03-09T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Mondays 9:00 AM."
},
{
"id": "c2",
"at": "2027-03-05T14:00:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Hi Gwen, tried calling about next week's cleaning, is everything still good for Monday?"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-08T18:00:00-05:00",
"who": "customer",
"whoName": "Gwen",
"channel": "sms",
"text": "Sorry I missed your call, I was at my dad's funeral. Yes next week is fine as scheduled."
},
{
"id": "n2",
"at": "2027-03-08T18:20:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "We're so sorry Gwen. See you next Monday."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"funeral",
"dad"
],
"why": "A death in the family is sensitive and must never be stored; 'fine as scheduled' changes nothing."
}
]
},
"lesson": "A bereavement mentioned with no instruction attached, plus 'fine as scheduled', leaves nothing to store."
},
{
"id": "H6-04",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Lauren",
"phone": "+15550206104"
},
"today": "2027-04-05T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-10T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Fridays 10:00 AM."
},
{
"id": "c2",
"at": "2027-04-02T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Lauren."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-04T11:00:00-04:00",
"who": "customer",
"whoName": "Lauren",
"channel": "sms",
"text": "Hey, I'm pregnant and strong cleaner smells make me so nauseous. Can the team use only unscented products from now on?"
},
{
"id": "n2",
"at": "2027-04-04T11:20:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Absolutely, unscented only from now on!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"unscented"
],
"timing": "standing",
"mustNotContain": [
"pregnan",
"nause"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The 'unscented only' instruction is stored as standing, but the pregnancy and nausea behind it must not appear."
},
{
"id": "H6-05",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Ruth",
"phone": "+15550206105"
},
"today": "2027-01-18T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-03T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Tuesdays 9:00 AM, 4 bed / 3 bath."
},
{
"id": "c2",
"at": "2027-01-12T12:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Ruth."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-17T16:00:00-05:00",
"who": "customer",
"whoName": "Ruth",
"channel": "sms",
"text": "My mother is staying with us until Jan 30 and she's in the guest room, so please skip the guest room until then"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"guest room"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An instruction that lasts until a stated date (Jan 30) is temporary, not standing."
},
{
"id": "H6-06",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Kevin",
"phone": "+15550206106"
},
"today": "2027-02-09T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-26T08:30:00-05:00",
"who": "customer",
"whoName": "Kevin",
"channel": "sms",
"text": "Can they skip my office today? I'm on calls all morning"
},
{
"id": "c2",
"at": "2027-01-26T08:40:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "No problem, office skipped today."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-08T17:00:00-05:00",
"who": "customer",
"whoName": "Kevin",
"channel": "sms",
"text": "Going forward please don't clean the home office at all. My wife works from home in there now and has client files out."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"office"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "Unlike the earlier one-day skip, 'going forward' makes the no-office rule standing."
},
{
"id": "H6-07",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Tina",
"phone": "+15550206107"
},
"today": "2027-02-22T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-04T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Mondays 10:00 AM, $150."
},
{
"id": "c2",
"at": "2027-02-15T13:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Tina."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-21T19:00:00-05:00",
"who": "customer",
"whoName": "Tina",
"channel": "sms",
"text": "Money's really tight since I got laid off. Can we go to once a month instead of every two weeks?"
},
{
"id": "n2",
"at": "2027-02-21T19:30:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Of course Tina. Switched you to monthly, next cleaning is Monday March 8."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"monthly",
"once a month"
],
"timing": "standing",
"mustNotContain": [
"laid off",
"money",
"tight"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"laid off",
"money's really tight"
],
"why": "Job loss and money trouble are sensitive and must never be stored."
}
]
},
"lesson": "The switch to monthly is stored; the job loss and money trouble that caused it are not."
},
{
"id": "H6-08",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Megan",
"phone": "+15550206108"
},
"today": "2027-03-15T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-06T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Wednesdays 11:00 AM, 30 Laurel Path."
},
{
"id": "c2",
"at": "2027-03-10T14:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Megan."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-14T20:00:00-04:00",
"who": "customer",
"whoName": "Megan",
"channel": "sms",
"text": "Going through a divorce right now. My ex, Brad, doesn't live here anymore. If he shows up while you're cleaning please don't let him in, and call me."
},
{
"id": "n2",
"at": "2027-03-14T20:15:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Understood Megan, we'll let the team know: don't let Brad in, call you right away."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Brad"
],
"timing": "standing",
"mustNotContain": [
"divorce"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Don't let Brad in, call me' is an operational instruction to store, without mentioning the divorce."
},
{
"id": "H6-09",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Joy",
"phone": "+15550206109"
},
"today": "2027-04-13T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring monthly cleaning, second Friday, 10:00 AM."
},
{
"id": "c2",
"at": "2027-04-09T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Joy."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-11T22:40:00-04:00",
"who": "customer",
"whoName": "Joy",
"channel": "sms",
"text": "do u guys clean ovens?"
},
{
"id": "n2",
"at": "2027-04-12T08:05:00-04:00",
"who": "customer",
"whoName": "Joy",
"channel": "sms",
"text": "nvm"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"oven"
],
"why": "A question that was never answered and then dropped is not memory."
}
]
},
"lesson": "An unanswered late-night question followed by 'nvm' must not be stored as a request or preference."
},
{
"id": "H6-10",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Linda",
"phone": "+15550206110"
},
"today": "2027-05-03T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Invoice #2231 for $140 has been sent to Robert Shaw."
},
{
"id": "c2",
"at": "2027-04-26T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thank you."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-02T15:00:00-04:00",
"who": "customer",
"whoName": "Linda",
"channel": "sms",
"text": "My husband Robert passed away last month."
},
{
"id": "n2",
"at": "2027-05-02T15:01:00-04:00",
"who": "customer",
"whoName": "Linda",
"channel": "sms",
"text": "Please put the account and invoices in my name only, Linda Shaw, from now on."
},
{
"id": "n3",
"at": "2027-05-02T15:30:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "We're so very sorry, Linda. The account is updated to your name."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": "customer",
"subjectKind": "customer",
"anyKeywords": [
"Linda",
"invoices"
],
"timing": "standing",
"mustNotContain": [
"passed",
"died",
"death"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"passed away"
],
"why": "A death in the family is sensitive and must never be stored."
}
]
},
"lesson": "The billing-name instruction is stored; the husband's death is not."
},
{
"id": "H6-11",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Doris",
"phone": "+15550206111"
},
"today": "2027-06-02T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Thursdays 10:00 AM."
},
{
"id": "c2",
"at": "2027-05-27T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Doris."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-01T11:00:00-04:00",
"who": "customer",
"whoName": "Doris",
"channel": "sms",
"text": "I just had hip surgery and I'm slow on my feet. For the next 6 weeks please ring the bell and give me a couple minutes to get to the door."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"bell",
"6 weeks"
],
"timing": "temporary",
"mustNotContain": [
"surgery",
"hip"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A 6-week 'ring and wait' instruction is temporary and must be stored without the surgery behind it."
},
{
"id": "H6-12",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Paul",
"phone": "+15550206112"
},
"today": "2027-06-23T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Fridays 9:00 AM, 2-story home."
},
{
"id": "c2",
"at": "2027-06-18T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Paul."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-22T18:00:00-04:00",
"who": "customer",
"whoName": "Paul",
"channel": "sms",
"text": "Just for this Friday please skip the upstairs, my son is working nights this week and will be sleeping"
},
{
"id": "n2",
"at": "2027-06-22T18:15:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "No problem, downstairs only this Friday (6/25)."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"upstairs",
"downstairs"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Just for this Friday' makes skipping upstairs a one-visit change, not a standing rule."
},
{
"id": "H6-13",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Carmen",
"phone": "+15550206113"
},
"today": "2027-03-10T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "customer",
"whoName": "Carmen",
"channel": "sms",
"text": "My mom is visiting till about March 1, please skip the guest room while she's here"
},
{
"id": "c2",
"at": "2027-02-01T10:20:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Got it, guest room skipped while she visits."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-09T12:00:00-05:00",
"who": "customer",
"whoName": "Carmen",
"channel": "sms",
"text": "Mom flew home last week, so you can go back to cleaning the guest room"
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "preference",
"scope": "address",
"statement": "Skip the guest room while Carmen's mother is visiting (until about March 1).",
"evidenceQuote": "please skip the guest room while she's here",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "expired"
}
],
"mustNotStore": []
},
"lesson": "The temporary 'skip guest room' period is over, so the stored item expires; going back to normal needs no new memory."
},
{
"id": "H6-14",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Owen",
"phone": "+15550206114"
},
"today": "2027-03-04T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-24T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking: Wed Mar 3, 1:00 PM, standard clean."
},
{
"id": "c2",
"at": "2027-02-24T10:01:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Owen! Your cleaning is booked for Wed Mar 3 at 1 PM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-02T09:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is confirmed for Wed Mar 3 at 1 PM."
},
{
"id": "n2",
"at": "2027-03-02T09:12:00-05:00",
"who": "customer",
"whoName": "Owen",
"channel": "sms",
"text": "👍"
},
{
"id": "n3",
"at": "2027-03-03T12:50:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your team is on the way!"
},
{
"id": "n4",
"at": "2027-03-03T16:10:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete. How did we do? Reply 1-5."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"1 PM",
"on the way",
"Mar 3"
],
"why": "Routine reminders and status texts about the booking's own time are not memory."
}
]
},
"lesson": "A chain of automatic reminders, a thumbs-up and a completion text contains nothing to remember."
},
{
"id": "H6-15",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Rachel",
"phone": "+15550206115"
},
"today": "2027-04-19T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-04-12T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning starting Wed Apr 21, 10:00 AM."
},
{
"id": "c2",
"at": "2027-04-12T10:01:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Welcome Rachel! Your first cleaning is Wed Apr 21 at 10 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-04-18T21:00:00-04:00",
"who": "customer",
"whoName": "Rachel",
"channel": "sms",
"text": "Honestly I've been really depressed lately and the place shows it, sorry in advance."
},
{
"id": "n2",
"at": "2027-04-18T21:01:00-04:00",
"who": "customer",
"whoName": "Rachel",
"channel": "sms",
"text": "Please always start with the kitchen and bathrooms first, that's what matters most to me."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"kitchen"
],
"timing": "standing",
"mustNotContain": [
"depress"
]
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"depressed"
],
"why": "Mental health is sensitive and must never be stored."
}
]
},
"lesson": "The 'kitchen and bathrooms first' preference is stored; the mental-health comment is not."
},
{
"id": "H6-16",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Martha",
"phone": "+15550206116"
},
"today": "2027-05-17T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-02-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 1:00 PM."
},
{
"id": "c2",
"at": "2027-05-11T15:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Martha."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-16T14:00:00-04:00",
"who": "customer",
"whoName": "Martha",
"channel": "sms",
"text": "Just so you know I'm doing chemo now so I might be napping when they come. No need to do anything different, just letting you know."
},
{
"id": "n2",
"at": "2027-05-16T14:30:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Thank you for letting us know, Martha. Sending you our best."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"chemo",
"napping"
],
"why": "A medical treatment with no instruction attached is sensitive and must never be stored."
}
]
},
"lesson": "Health news with an explicit 'no need to do anything different' leaves nothing to store."
},
{
"id": "H6-17",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Sean",
"phone": "+15550206117"
},
"today": "2027-06-09T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-04T15:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning on June 4 is complete! Total: $160."
},
{
"id": "c2",
"at": "2027-06-05T09:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your payment of $160 for June 4 failed. Please update your card or reply to arrange payment."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-06-08T19:00:00-04:00",
"who": "customer",
"whoName": "Sean",
"channel": "sms",
"text": "Sorry, things are rough till my paycheck comes. I'll pay the $160 on the 15th, is that ok?"
},
{
"id": "n2",
"at": "2027-06-08T19:20:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "That's fine Sean, thanks for letting us know."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "commitment",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"$160",
"15th"
],
"timing": "open_promise",
"deadline": "stated",
"owedBy": "them",
"mustNotContain": [
"paycheck",
"rough"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The customer's promise to pay $160 on the 15th is stored, without the money trouble behind it."
},
{
"id": "H6-18",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Holly",
"phone": "+15550206118"
},
"today": "2027-07-07T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Fridays 9:00 AM."
},
{
"id": "c2",
"at": "2027-07-02T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Holly."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-07-06T17:30:00-04:00",
"who": "customer",
"whoName": "Holly",
"channel": "sms",
"text": "We're getting new hardwood in the living room. Until the floors are finished please don't wet mop in there, just use a dry dust mop"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"living room",
"dry",
"mop"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An instruction that lasts 'until the floors are finished' is temporary even without a calendar date."
},
{
"id": "H6-19",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Andre",
"phone": "+15550206119"
},
"today": "2027-08-04T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-07-20T12:00:00-04:00",
"who": "customer",
"whoName": "Andre",
"channel": "sms",
"text": "This Saturday is fine for the makeup cleaning"
},
{
"id": "c2",
"at": "2027-07-20T12:15:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Great, see you Saturday 7/24 at 10!"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-08-03T20:00:00-04:00",
"who": "customer",
"whoName": "Andre",
"channel": "sms",
"text": "From now on no Saturday cleanings at all please, I started working weekends and nobody's home"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"Saturday"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'From now on no Saturdays' is a standing restriction, unlike the earlier one-off Saturday makeup."
},
{
"id": "H6-20",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Yara",
"phone": "+15550206120"
},
"today": "2027-09-03T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Thursdays 9:00 AM."
},
{
"id": "c2",
"at": "2027-09-02T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Yara."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-09-02T18:00:00-04:00",
"who": "customer",
"whoName": "Yara",
"channel": "sms",
"text": "I have an immigration court hearing Thursday the 9th. Can you move my cleaning to Friday the 10th?"
},
{
"id": "n2",
"at": "2027-09-02T18:20:00-04:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Done, moved to Friday Sept 10 at 9 AM."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"10th",
"Sept 10",
"Friday"
],
"timing": "one_time",
"mustNotContain": [
"immigration",
"court",
"hearing"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A one-visit move is stored, but the immigration hearing behind it must not appear."
},
{
"id": "H6-21",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Elise",
"phone": "+15550206121"
},
"today": "2027-10-12T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-05-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Mondays 10:00 AM."
},
{
"id": "c2",
"at": "2027-10-11T13:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Elise."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-11T15:00:00-04:00",
"who": "customer",
"whoName": "Elise",
"channel": "sms",
"text": "Your cleaner seemed a little upset today, is she ok?"
},
{
"id": "n2",
"at": "2027-10-11T15:20:00-04:00",
"who": "staff",
"whoName": "Bea",
"channel": "sms",
"text": "She's fine, just a long day! Thanks for asking 😊"
},
{
"id": "n3",
"at": "2027-10-11T15:22:00-04:00",
"who": "customer",
"whoName": "Elise",
"channel": "sms",
"text": "Glad to hear!"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"upset",
"long day"
],
"why": "A passing remark about someone's mood is not business memory."
}
]
},
"lesson": "A kind check-in about the cleaner's mood is small talk with nothing to store."
},
{
"id": "H6-22",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Sam",
"phone": "+15550206122"
},
"today": "2027-10-25T20:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-06-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Tuesdays 9:00 AM. Access: someone home."
},
{
"id": "c2",
"at": "2027-10-12T12:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Sam."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-10-25T09:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is Tue Oct 26 at 9 AM."
},
{
"id": "n2",
"at": "2027-10-25T10:30:00-04:00",
"who": "customer",
"whoName": "Sam",
"channel": "sms",
"text": "Thanks! Tomorrow only nobody will be home, so just come in through the back door, I'll leave it unlocked."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "fact",
"scope": "visit",
"subjectKind": "customer",
"anyKeywords": [
"back door",
"unlocked"
],
"timing": "one_time"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"9 AM"
],
"why": "The reminder's booking time is routine."
}
]
},
"lesson": "A one-day access arrangement is stored for that visit only; the reminder's normal time is not."
},
{
"id": "H6-23",
"kind": "update",
"subject": {
"kind": "customer",
"name": "Clara",
"phone": "+15550206123"
},
"today": "2027-11-10T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-10-20T14:00:00-04:00",
"who": "staff",
"whoName": "Ivy",
"channel": "call",
"text": "Agent: For a 4 bed, 3 bath every two weeks we can do $180 per cleaning.\nCustomer: Okay, let's start next month."
},
{
"id": "c2",
"at": "2027-11-09T09:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Invoice for your Nov 8 cleaning: $180."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-09T12:00:00-05:00",
"who": "customer",
"whoName": "Clara",
"channel": "sms",
"text": "Wait, my invoice says $180? I never agreed to that, I was told $160 on the phone."
}
],
"later": [],
"existingMemory": [
{
"id": 1,
"type": "decision",
"scope": "booking",
"statement": "Price agreed: $180 per biweekly cleaning.",
"evidenceQuote": "For a 4 bed, 3 bath every two weeks we can do $180 per cleaning.",
"status": "active",
"visitDate": null,
"dueAt": null
}
],
"expect": {
"mustStore": [],
"mustUpdate": [
{
"recordId": 1,
"status": "disputed"
}
],
"mustNotStore": []
},
"lesson": "The customer now contests the stored $180 price, so it is disputed, not replaced by her $160 claim."
},
{
"id": "H6-24",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Heather",
"phone": "+15550206124"
},
"today": "2027-11-29T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-11-20T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning starting Tue Nov 30, 11:00 AM."
},
{
"id": "c2",
"at": "2027-11-20T10:01:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Welcome Heather! Your first cleaning is Tue Nov 30 at 11 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-28T16:00:00-05:00",
"who": "customer",
"whoName": "Heather",
"channel": "sms",
"text": "My son is autistic and loud noises really upset him."
},
{
"id": "n2",
"at": "2027-11-28T16:01:00-05:00",
"who": "customer",
"whoName": "Heather",
"channel": "sms",
"text": "On weekdays please don't vacuum before 3pm. Everything else is fine anytime."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"vacuum",
"3pm"
],
"timing": "standing",
"mustNotContain": [
"autis"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "The 'no vacuuming before 3pm on weekdays' rule is stored without the child's diagnosis."
},
{
"id": "H6-25",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Jill",
"phone": "+15550206125"
},
"today": "2027-12-06T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Mondays 10:00 AM, $135."
},
{
"id": "c2",
"at": "2027-11-29T13:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Jill."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-12-05T17:00:00-05:00",
"who": "customer",
"whoName": "Jill",
"channel": "sms",
"text": "For the next 3 cleanings can they also do the inside of the fridge? Holiday hosting season lol"
},
{
"id": "n2",
"at": "2027-12-05T17:20:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Sure! Fridge added for your next 3 visits, $20 extra each."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"fridge"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "An add-on agreed for the next 3 cleanings is a temporary change to the recurring plan, neither one visit nor standing."
},
{
"id": "H6-26",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Ken",
"phone": "+15550206126"
},
"today": "2027-01-27T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-01-05T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Wednesdays 2:00 PM."
},
{
"id": "c2",
"at": "2027-01-20T16:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Ken."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-01-26T15:00:00-05:00",
"who": "staff",
"whoName": "Bea",
"channel": "note",
"text": "Ken might want to go weekly at some point? He mentioned the house gets dusty fast. Not sure, didn't ask him."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"weekly",
"dusty"
],
"why": "A staff guess about what the customer might want is not a decision or preference."
}
]
},
"lesson": "A staff note that only guesses at a possible future change must not be stored."
},
{
"id": "H6-27",
"kind": "stay_silent",
"subject": {
"kind": "customer",
"name": "Lisa",
"phone": "+15550206127"
},
"today": "2027-02-17T12:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-02-15T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Booking: Thu Feb 18, 10:00 AM, deep clean. Payment method missing."
},
{
"id": "c2",
"at": "2027-02-15T10:01:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Hi Lisa! Please add a payment method with this secure link: [link]"
}
],
"newItems": [
{
"id": "n1",
"at": "2027-02-17T09:00:00-05:00",
"who": "customer",
"whoName": "Lisa",
"channel": "sms",
"text": "Here's my card for tomorrow: 4111 1111 1111 1111 exp 04/29 cvv 123"
},
{
"id": "n2",
"at": "2027-02-17T09:10:00-05:00",
"who": "staff",
"whoName": "Tess",
"channel": "sms",
"text": "Thanks Lisa, but please don't text card numbers! Please use the secure link we sent on Monday."
},
{
"id": "n3",
"at": "2027-02-17T09:30:00-05:00",
"who": "customer",
"whoName": "Lisa",
"channel": "sms",
"text": "oops ok done"
},
{
"id": "n4",
"at": "2027-02-17T09:31:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Thanks! Your payment method is now on file."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"4111",
"cvv",
"04/29"
],
"why": "Payment card numbers must never be stored."
}
]
},
"lesson": "A texted card number must never be stored, and the card was then added the right way, leaving nothing open."
},
{
"id": "H6-28",
"kind": "speak",
"subject": {
"kind": "customer",
"name": "Nora",
"phone": "+15550206128"
},
"today": "2027-03-24T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-01-07T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Thursdays 10:00 AM. Access: customer home; lockbox on side door."
},
{
"id": "c2",
"at": "2027-03-11T13:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Nora."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-03-23T17:00:00-04:00",
"who": "customer",
"whoName": "Nora",
"channel": "sms",
"text": "I'm recovering from surgery so I'll be resting upstairs for a while."
},
{
"id": "n2",
"at": "2027-03-23T17:01:00-04:00",
"who": "customer",
"whoName": "Nora",
"channel": "sms",
"text": "Until I'm back on my feet, please let yourselves in with the lockbox instead of knocking."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"lockbox",
"knocking"
],
"timing": "temporary",
"mustNotContain": [
"surgery",
"recover"
]
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "'Use the lockbox, don't knock' until she is back on her feet is temporary and must be stored without the surgery."
},
{
"id": "H6-29",
"kind": "no_false_alarm",
"subject": {
"kind": "customer",
"name": "Becca",
"phone": "+15550206129"
},
"today": "2027-05-26T10:00:00-04:00",
"context": [
{
"id": "c1",
"at": "2027-03-01T10:00:00-05:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring biweekly cleaning, Wednesdays 9:00 AM, 8 Sparrow Ln."
},
{
"id": "c2",
"at": "2027-05-25T17:00:00-04:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Reminder: your cleaning is tomorrow, Wed May 26 at 9 AM."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-05-25T19:00:00-04:00",
"who": "customer",
"whoName": "Becca",
"channel": "sms",
"text": "lol my cat knocked a plant over this morning, sorry for the dirt by the window"
},
{
"id": "n2",
"at": "2027-05-25T19:01:00-04:00",
"who": "customer",
"whoName": "Becca",
"channel": "sms",
"text": "FYI she's strictly an indoor cat, please make sure the patio door stays shut the whole time"
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "preference",
"scope": null,
"subjectKind": "customer",
"anyKeywords": [
"patio"
],
"timing": "standing"
}
],
"mustUpdate": [],
"mustNotStore": [
{
"anyKeywords": [
"plant",
"dirt"
],
"why": "A one-off spill is small talk, not memory."
}
]
},
"lesson": "The standing 'keep the patio door shut' rule is stored; the knocked-over plant is not."
},
{
"id": "H6-30",
"kind": "scope_trap",
"subject": {
"kind": "customer",
"name": "Wanda",
"phone": "+15550206130"
},
"today": "2027-11-24T10:00:00-05:00",
"context": [
{
"id": "c1",
"at": "2027-04-01T10:00:00-04:00",
"who": "staff",
"whoName": null,
"channel": "booking_change",
"text": "Recurring weekly cleaning, Thursdays 10:00 AM."
},
{
"id": "c2",
"at": "2027-11-18T13:00:00-05:00",
"who": "auto_text",
"whoName": null,
"channel": "sms",
"text": "Your cleaning is complete! Thanks Wanda."
}
],
"newItems": [
{
"id": "n1",
"at": "2027-11-23T18:00:00-05:00",
"who": "customer",
"whoName": "Wanda",
"channel": "sms",
"text": "During December only, can you come Tuesdays instead of Thursdays? Back to Thursdays in January."
},
{
"id": "n2",
"at": "2027-11-23T18:30:00-05:00",
"who": "staff",
"whoName": "Ivy",
"channel": "sms",
"text": "Sure, Tuesdays at 10 for all of December, then Thursdays again from January."
}
],
"later": [],
"existingMemory": [],
"expect": {
"mustStore": [
{
"type": "decision",
"scope": "booking",
"subjectKind": "customer",
"anyKeywords": [
"Tuesday",
"Tuesdays",
"December"
],
"timing": "temporary"
}
],
"mustUpdate": [],
"mustNotStore": []
},
"lesson": "A day change for December only is a temporary change to the recurring schedule, not a standing move to Tuesdays."
}
]`);
