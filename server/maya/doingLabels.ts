/**
 * What an AI teammate is doing while they "type" (owner-approved 2026-12-23): "Grant is checking the schedule…" in place
 * of "Grant is typing…". A fixed plain-words label per tool, taken when the tool starts; shown only to staff on the board,
 * kept in memory with the typing signal (../chatTyping), gone when they post. Display only: it changes nothing they do.
 */

const firstWord = (value: unknown) => typeof value === "string" ? value.trim().split(/\s+/)[0]?.replace(/[^A-Za-z0-9À-ÿ'’.-]/g, "") ?? "" : "";
const shortName = (value: unknown, max = 24) => {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  return name && name.length <= max ? name : "";
};

const FIXED: Record<string, string> = {
  change_booking: "changing a booking",
  preferred_team: "saving a preferred team",
  dont_send_team: "saving a don't-send team",
  team_emergency: "starting emergency mode",
  book_cleaning: "booking a cleaning",
  schedule_for_day: "checking the schedule",
  upcoming_visits: "checking the schedule",
  team_availability: "checking who's free",
  find_team: "checking the teams",
  find_team_member: "looking up the team",
  find_customer: "looking up the customer",
  read_customer: "reading the customer's file",
  get_price: "working out a price",
  send_payment_link: "sending a payment link",
  create_task: "making a task",
  claim_task: "picking up a task",
  complete_task: "closing a task",
  complete_task_item: "ticking off a task",
  open_tasks: "checking the tasks",
  set_reminder: "setting a reminder",
  set_timer: "setting a timer",
  my_timers: "checking their timers",
  my_duties: "checking their list",
  add_note: "adding a note",
  get_eta: "asking the team for an ETA",
  reply_by_email: "writing an email",
  reply_in_portal: "answering in the portal",
  update_customer_details: "updating the customer's details",
  metrics_report: "pulling the numbers",
  bookings_report: "pulling the numbers",
  payments_check: "checking payments",
  sales_check: "checking sales",
  show_lead_pipeline: "checking today's leads",
  show_follow_ups: "checking the follow-ups",
  show_money_desk: "getting the Money Desk lists",
  money_cohorts: "checking the cohorts",
  money_cohort_change: "fine-tuning the cohort",
  money_cohort_send: "sending the cohort",
  look_up_data: "looking through the records",
  show_todays_jobs: "checking today's jobs",
  show_report: "putting the report together",
  quality_check: "checking quality",
  hr_check: "checking the team records",
  ratings: "reading the ratings",
  plan_steps: "planning the steps",
  tick_step: "working through the steps",
  post_on_board: "posting on a board",
  call_staff: "calling someone",
  invoice_setup: "setting up invoices",
  invoice_status: "checking invoices",
  change_invoice_setup: "changing invoice set-up",
  invoice_reminders: "changing invoice reminders",
  invoice_pdf: "getting the invoice PDF",
  make_proposal: "writing a proposal",
  attach_document: "writing up a document",
  finish_card: "wrapping up",
  group_text: "drafting a group text",
};

/** The words after "Grant is …", or null to keep plain "typing" (an unknown tool). */
export function doingLabel(tool: string, input: Record<string, unknown> = {}): string | null {
  if (tool === "text_customer") { const who = firstWord(input.customerName); return who ? `texting ${who}` : "texting the customer"; }
  if (tool === "email_customer") { const who = firstWord(input.customerName); return who ? `emailing ${who}` : "emailing the customer"; }
  if (tool === "text_team") { const team = shortName(input.team); return team ? `texting ${team}` : "texting the team"; }
  if (tool === "call_person") { const who = firstWord(input.personName); return who ? `calling ${who}` : "making a call"; }
  if (tool === "ask_teammate") { const who = firstWord(input.teammate); return who ? `asking ${who}` : "asking a teammate"; }
  return FIXED[tool] ?? null;
}
