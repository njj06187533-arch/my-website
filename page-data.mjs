// Parse JSON assignments as data. Page scripts are never executed.
export function pageData(html, marker) {
  const start = html.indexOf(marker);
  if (start < 0) return null;
  const assignment = html.slice(start + marker.length).match(/^\s*=\s*/);
  if (!assignment) return null;
  const offset = start + marker.length + assignment[0].length;
  if (html[offset] !== '{') return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  let normalized = '';
  for (let index = offset; index < html.length; index++) {
    const char = html[index];
    if (quoted) {
      normalized += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    if (char === '{' || char === '[') depth++;
    if (char === '}' || char === ']') depth--;
    if (html.startsWith('undefined', index)) {
      normalized += 'null';
      index += 8;
    } else normalized += char;
    if (depth === 0) {
      try { return JSON.parse(normalized); } catch { return null; }
    }
  }
  return null;
}
