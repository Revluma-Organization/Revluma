/**
 * "Ask Rev" about a highlighted passage (ChatGPT web: select text in an answer,
 * choose "Ask ChatGPT", the passage sits in a grey block above the message box
 * and travels with the follow-up in the same chat).
 *
 * The quote is carried in the question text itself as a Markdown blockquote,
 * so it is persisted, retried and shown in history with no schema change, and
 * the model reads exactly what the merchant saw:
 *
 *   > Refund rate rose to 4.2%
 *   > in the last 30 days.
 *
 *   Why did this happen?
 */

/** Longest passage kept from a selection (characters, after whitespace clean-up). */
export const MAX_QUOTE_LENGTH = 600;

/** Collapse a DOM selection into a tidy passage: trimmed, no blank-line runs. */
export function cleanQuote(raw: string, limit = MAX_QUOTE_LENGTH): string {
  const text = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(line => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > limit * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * The text sent for a quoted follow-up. The quote is shortened (never the
 * question) so the whole message stays within `maxLength`.
 */
export function composeQuotedQuestion(quote: string, question: string, maxLength: number): string {
  const ask = question.trim();
  const room = maxLength - ask.length - 4; // "> " prefix + blank line
  if (!quote.trim() || room < 16) return ask;
  const passage = cleanQuote(quote, Math.min(MAX_QUOTE_LENGTH, room - 8));
  const block = passage.split("\n").map(line => (line ? `> ${line}` : ">")).join("\n");
  const composed = `${block}\n\n${ask}`;
  return composed.length <= maxLength ? composed : ask;
}

/** Split a stored question back into its quoted passage and the question. */
export function parseQuotedQuestion(content: string): { quote: string | null; question: string } {
  if (!content.startsWith(">")) return { quote: null, question: content };
  const lines = content.split("\n");
  let index = 0;
  const quoted: string[] = [];
  while (index < lines.length && lines[index].startsWith(">")) {
    quoted.push(lines[index].replace(/^>\s?/, ""));
    index += 1;
  }
  const rest = lines.slice(index).join("\n").trim();
  if (!rest || index >= lines.length || lines[index].trim() !== "") return { quote: null, question: content };
  return { quote: quoted.join("\n").trim() || null, question: rest };
}

/** Single-line label for a question in the conversation outline. */
export function outlineLabel(text: string, limit = 80): string {
  const line = parseQuotedQuestion(text).question.replace(/\s+/g, " ").trim();
  return line.length > limit ? `${line.slice(0, limit - 1).trimEnd()}…` : line;
}
