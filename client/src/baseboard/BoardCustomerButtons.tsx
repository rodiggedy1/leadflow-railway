// Board cards staff can act on (owner, 2026-12-18: "have the card be a card that we can take action on").
// Display only: Text opens the conversation on the board, Call is a plain phone link (staff place the call
// themselves; nothing is dialled by LeadFlow), Customer profile opens the Baseboard customer page.
import { firstNameOf } from "./boardFeed";

/** The Baseboard customer page for a phone number. */
export function customerProfileHref(phone: string): string {
  return `/admin/customers?phone=${encodeURIComponent(phone)}`;
}

/** A tel: link value: "+12025550166" stays, "(202) 555-0166" becomes "+12025550166". */
export function telHref(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (phone.trim().startsWith("+")) return `tel:+${digits}`;
  return `tel:${digits.length === 10 ? `+1${digits}` : digits}`;
}

export function BoardCustomerButtons({ phone, name, onText }: {
  phone: string;
  name: string | null;
  /** Opens the text conversation on the board. */
  onText?: ((phone: string, name: string | null) => void) | null;
}) {
  const first = firstNameOf(name) && !/^(customer|unknown)/i.test(name ?? "") ? firstNameOf(name) : null;
  return <>
    {onText && <button type="button" className="bb-feed-button" onClick={() => onText(phone, name)}>Text {first ?? "customer"}</button>}
    <a className="bb-feed-button" href={telHref(phone)}>Call</a>
    <a className="bb-feed-button" href={customerProfileHref(phone)}>Customer profile</a>
  </>;
}
