// Pure, bounded transforms. Only expose host names, never fetch user links.
const preview = text => Array.from(text).slice(0, 100).join("");
const report = (summary, rows) => ({ summary, rows: rows.slice(0, 12), omitted: Math.max(0, rows.length - 12) });

export function outline(text) {
  let fence, previous = 0, gaps = 0;
  const rows = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = null;
      continue;
    }
    if (fence) continue;
    const match = /^ {0,3}(#{1,6})[ \t]+(.+)$/.exec(line);
    if (!match || !match[2].trim()) continue;
    const level = match[1].length;
    const gap = level > previous + 1;
    if (gap) gaps++;
    previous = level;
    rows.push("Line " + (i + 1) + " · H" + level + (gap ? " (skipped level)" : "") + " · " + preview(match[2].trim()));
  }
  return report("Headings: " + rows.length + " · Level gaps: " + gaps, rows);
}

export function sources(text) {
  const counts = new Map();
  let total = 0;
  for (const [raw] of text.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    try {
      let end = raw.length;
      while (end && ".,;:!?)}".includes(raw[end-1])) end--;
      const url = new URL(raw.slice(0,end));
      if (url.username || url.password) continue;
      const host = url.hostname;
      counts.set(host, (counts.get(host) || 0) + 1);
      total++;
    } catch { /* Ignore incomplete links. */ }
  }
  const rows = [...counts].sort((a,b) => b[1] - a[1]).map(([host,count]) => count + " × " + preview(host));
  return report("Links: " + total + " · Hosts: " + counts.size, rows);
}

export function duplicates(text) {
  const groups = new Map();
  let repeats = 0;
  for (const [i,line] of text.split(/\r?\n/).entries()) {
    const cleaned = line.trim().replace(/\s+/g, " ");
    if (!cleaned) continue;
    const key = cleaned.normalize("NFC").toLowerCase();
    if (!groups.has(key)) groups.set(key, { first:i+1, count:0, label:cleaned });
    if (++groups.get(key).count > 1) repeats++;
  }
  const rows = [...groups.values()].filter(g => g.count > 1).map(g => g.count + " × from line " + g.first + " · " + preview(g.label));
  return report("Repeated lines: " + repeats + " · Groups: " + rows.length, rows);
}

// Plain spreadsheet paste. Reject quoting rather than silently miscount multiline cells.
export function table(text) {
  const lines = text.split(/\r?\n/).filter(line => line.length);
  const start = lines.findIndex(line => line.includes("\t"));
  if (start < 0) return report("Paste a tab-separated header and rows.", []);
  const tableLines = lines.slice(start);
  if (tableLines.some(line => line.includes('"'))) return report("Quoted cells are unsupported. Paste plain tab-separated values.", []);
  const headers = tableLines.shift().split("\t");
  const empty = headers.map(() => 0);
  let invalid = 0;
  for (const line of tableLines) {
    const cells = line.split("\t");
    if (cells.length !== headers.length) { invalid++; continue; }
    cells.forEach((cell,i) => { if (!cell.trim()) empty[i]++; });
  }
  return report("Valid rows: " + (tableLines.length-invalid) + " · Wrong width: " + invalid + " · Columns: " + headers.length,
    headers.map((label,i) => (i+1) + ". " + (preview(label.trim()) || "(missing header)") + " · Blank cells: " + empty[i]));
}
