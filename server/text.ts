// Plain-text helpers for mail and chat content. Output is plain text only and is escaped wherever it is shown.

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#039": "'" };

/** Decodes common HTML entities in a single pass, so "&amp;lt;" becomes "&lt;" and not "<". */
export function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#0?39);/gi, (_m, n: string) => ENTITIES[n.toLowerCase()] ?? _m);
}

/** Removes tags until none are left, so nested fragments like "<scr<script>ipt>" cannot survive. */
export function stripTags(text: string): string {
  let out = text, prev: string;
  do { prev = out; out = out.replace(/<[^<>]*>/g, ""); } while (out !== prev);
  return out.replace(/[<>]/g, "");
}

/** Turns an HTML email body into readable plain text. */
export function htmlToText(html: string): string {
  let t = html, prev: string;
  do { prev = t; t = t.replace(/<(style|script)\b[^<>]*>[^]*?<\/\1\s*>/gi, ""); } while (t !== prev);
  t = t.replace(/<br\s*\/?>|<\/(?:div|p|li)>/gi, "\n");
  return decodeEntities(stripTags(t));
}

/** Removes trailing slashes without a regular expression that can run slowly on long input. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

/** Remove one repeated character from the end, in linear time. */
export function trimEnd(s: string, ch: string): string {
  let n = s.length;
  while (n > 0 && s[n - 1] === ch) n--;
  return s.slice(0, n);
}
/** Remove one repeated character from both ends, in linear time. */
export function trimBoth(s: string, ch: string): string {
  let a = 0, b = s.length;
  while (a < b && s[a] === ch) a++;
  while (b > a && s[b - 1] === ch) b--;
  return s.slice(a, b);
}
/** Addresses that reach cloud metadata services. Never a valid target for a server-side request. */
export function isMetadataHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  return h.startsWith("169.254.") || h === "metadata.google.internal" || h === "fd00:ec2::254" || h === "0.0.0.0";
}
