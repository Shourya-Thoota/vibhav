import { Fragment } from "react";
import { emailParts, SUPPORT_LABEL } from "../support-email.js";

// A sentence as text, with the support address in it shown as a mailto: link (support-email.js).
export function EmailText({ text }) {
  return emailParts(text).map((part, index) => (part.email
    ? <a key={index} href={`mailto:${part.email}`}>{SUPPORT_LABEL}</a>
    : <Fragment key={index}>{part.text}</Fragment>));
}
