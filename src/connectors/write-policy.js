// Eligibility for the existing per-account permission checks, never a grant.
// Only reviewed tool/provider pairs can propose or dispatch mutations.
const mapped = new Map([
  ["draft_email", "gmail"], ["gmail_send_email", "gmail"],
  ["google_drive_upload_file", "googledrive"],
  ["create_calendar_event", "googlecalendar"], ["google_calendar_create_event", "googlecalendar"],
  ["append_to_google_doc", "googledocs"], ["google_docs_create_document", "googledocs"],
  ["outlook_send_mail", "outlook"], ["onedrive_upload_file", "one_drive"],
  ["googleslides_create_presentation", "googleslides"], ["googletasks_insert_task", "googletasks"],
]);

export function mappedWrite(provider, name) {
  return mapped.has(name) && mapped.get(name) === provider;
}
