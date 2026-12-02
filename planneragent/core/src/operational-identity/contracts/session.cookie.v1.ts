import { identifier, type SessionId } from "./identifiers.v1";

type SessionCookieV1 =
  | { readonly status: "ABSENT" }
  | { readonly status: "INVALID" }
  | { readonly status: "VALID"; readonly sessionId: SessionId };

const assignment = "planneragent_session=";
// A comma can indicate coalesced Cookie fields. An apparent session assignment
// after a comma is ambiguous and must not be interpreted as an absent cookie.
const sessionMention = /(?:^|,)\s*planneragent_session(?=[=,\s]|$)/u;

export function parseSessionCookieV1(cookie: string | null, maxEncodedLength = Infinity): SessionCookieV1 {
  let encoded: string | undefined;
  for (const part of (cookie ?? "").split(";")) {
    const field = part.trim();
    if (!sessionMention.test(field)) continue;
    if (encoded !== undefined || !field.startsWith(assignment)) return { status: "INVALID" };
    encoded = field.slice(assignment.length);
  }

  if (encoded === undefined) return { status: "ABSENT" };
  if (encoded.length > maxEncodedLength) return { status: "INVALID" };

  try {
    return { status: "VALID", sessionId: identifier("SessionId", decodeURIComponent(encoded)) };
  } catch {
    return { status: "INVALID" };
  }
}
