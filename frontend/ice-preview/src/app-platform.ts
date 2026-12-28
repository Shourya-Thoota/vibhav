// Which system the visitor is on, for the download button under the sign-in card. Plain string checks, so a test can call it.
export type AppPlatform = "windows" | "android" | "mac" | "other";

export function appPlatform(userAgent: string, maxTouchPoints = 0): AppPlatform {
  if (/Android/i.test(userAgent)) return "android";
  // An iPad asks for desktop pages and calls itself a Mac; a real Mac has no touch screen.
  if (/iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1)) return "other";
  if (/Windows/.test(userAgent)) return "windows";
  if (/Macintosh/.test(userAgent)) return "mac";
  return "other";
}
