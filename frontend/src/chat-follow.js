// Following the conversation (Batch 5, #16). The chat keeps the newest content in view only while the reader is following it, and the
// reader decides that by how they scroll, never by how far new content happens to push the end away:
// - Sending a message, or opening a conversation, starts following.
// - Scrolling up, by any distance, stops it. Scrolling back to within FOLLOW_SLACK_PX of the end starts it again.
// - While following, anything that grows the thread (streamed text, a Build project card, an image loading, the phone keyboard) keeps the
//   end in view at once, with no smooth-scroll animation to fight the next update.
// Before this, the chat re-guessed "following" after each update (within 220px of the end) and also smooth-scrolled to the end whenever a
// message was added or a reply finished. A large insertion broke following mid-reply, and a finished reply pulled a reader who had
// scrolled up back down.

export const FOLLOW_SLACK_PX = 80;

export const distanceFromEnd = ({ scrollTop, scrollHeight, clientHeight }) => scrollHeight - scrollTop - clientHeight;

/** The next "following" state after a scroll event. previousTop is the scrollTop at the last scroll event. */
export function nextFollowing({ following, previousTop, scrollTop, scrollHeight, clientHeight }) {
  if (distanceFromEnd({ scrollTop, scrollHeight, clientHeight }) <= FOLLOW_SLACK_PX) return true;
  if (scrollTop < previousTop - 1) return false;
  return following;
}
