// JSON.parse messages do not reliably carry a position, so a broken settings
// file is scanned once more to name the line.

const TOKEN = /\s*(?:([{}[\]:,])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null))/y;

/** 1-based line of the first syntax error. */
export function errorLine(text: string): number {
  const stack: string[] = [];
  let expect: 'value' | 'key' | 'colon' | 'next' = 'value';
  let allowClose = false;
  let pos = 0;
  for (;;) {
    TOKEN.lastIndex = pos;
    const match = TOKEN.exec(text);
    if (!match) break;
    const [, punct, str, lit] = match;
    const top = stack[stack.length - 1];
    if (punct === '{' || punct === '[') {
      if (expect !== 'value') break;
      stack.push(punct);
      expect = punct === '{' ? 'key' : 'value';
      allowClose = true;
    } else if (punct === '}' || punct === ']') {
      if (top !== (punct === '}' ? '{' : '[') || (expect !== 'next' && !allowClose)) break;
      stack.pop();
      expect = 'next';
      allowClose = false;
    } else if (punct === ':') {
      if (expect !== 'colon') break;
      expect = 'value';
    } else if (punct === ',') {
      if (expect !== 'next' || !top) break;
      expect = top === '{' ? 'key' : 'value';
      allowClose = false;
    } else if (expect === 'key' && str !== undefined) {
      expect = 'colon';
      allowClose = false;
    } else if (expect === 'value' && (str ?? lit) !== undefined) {
      expect = 'next';
      allowClose = false;
    } else break;
    pos = TOKEN.lastIndex;
  }
  const rest = text.slice(pos);
  const offset = pos + (rest.length - rest.trimStart().length);
  return text.slice(0, offset).split('\n').length;
}
