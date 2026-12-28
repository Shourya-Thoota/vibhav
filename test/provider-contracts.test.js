import { test } from "node:test";
import assert from "node:assert/strict";
import { providerArguments, TOOL_SLUG_MAP } from "../src/connectors/composio-adapter.js";

test("published operations use their provider fields without stray routing or write options", () => {
  const send = (name, args) => providerArguments(name, { ...args, prompt:"private", connectedAccountId:"alternate" });
  assert.equal(TOOL_SLUG_MAP.google_calendar_list_events,"GOOGLECALENDAR_EVENTS_LIST");
  assert.equal(TOOL_SLUG_MAP.notion_get_page,"NOTION_GET_PAGE_MARKDOWN");
  assert.equal(TOOL_SLUG_MAP.notion_query_database,"NOTION_QUERY_DATABASE");
  assert.deepEqual(send("gmail_list_messages",{query:"from:me"}),{q:"from:me",max_results:25});
  assert.deepEqual(send("google_calendar_list_events",{timeMin:"start"}),{timeMin:"start",calendarId:"primary",singleEvents:true,maxResults:50});
  assert.deepEqual(send("create_calendar_event",{title:"Demo",startTime:"a",endTime:"b",attendees:["unexpected"]}),
    {summary:"Demo",start_datetime:"a",end_datetime:"b",create_meeting_room:false});
  assert.deepEqual(send("append_to_google_doc",{documentId:"d",text:"More",end_index:3}),{document_id:"d",markdown_text:"More"});
  assert.deepEqual(send("google_docs_create_document",{title:"Doc",content:"Body"}),{title:"Doc",markdown_text:"Body"});
  assert.deepEqual(send("slack_post_message",{channel:"C",text:"Hi"}),{channel:"C",markdown_text:"Hi",unfurl_media:false,unfurl_links:false});
  assert.deepEqual(send("trello_get_card",{card_id:"c"}),{idCard:"c"});
  assert.deepEqual(send("airtable_get_record",{base_id:"b",table_id_or_name:"t",record_id:"r"}),{baseId:"b",tableIdOrName:"t",recordId:"r"});
  assert.deepEqual(send("gitlab_get_issue",{project_id:"p",issue_iid:"12"}),{id:"p",issue_iid:"12"});
  assert.deepEqual(send("onedrive_read_file",{file_id:"f",fileName:"x.txt"}),{item_id:"f",file_name:"x.txt"});
});
