import {
  Children, isValidElement, lazy, memo, Suspense, useEffect, useMemo, useRef, useState,
  type ReactElement, type ReactNode,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowDown, ArrowUp, ArrowUpDown, BarChart3, Check, Copy, Download, Table2, X } from "lucide-react";
import { tableChartSpec } from "@/lib/revVisuals";
import type { RevTone } from "@/lib/revTokens";
import { copyTextToClipboard, tableToCsv } from "@/lib/revTableExport";
import "./revChat.css";

// Charts are an on-demand view; recharts loads only when one is opened.
const RevTableChart = lazy(() => import("@/components/rev/RevTableChart"));

/**
 * Rev's answer renderer — v3, the ChatGPT reverse-engineering adoption
 * (docs/rev-intell-chatgpt-ui-study.md).
 *
 * Same stack as OpenAI's own `Markdown.tsx` in @openai/apps-sdk-ui (recovered
 * with REA): react-markdown + remark-gfm with `singleTilde: false`, so "~20"
 * is never strikethrough. Typography comes from revChat.css, transcribed from
 * `.MarkdownContent` (h1–h6, lists, markers, blockquote, hr, tables, inline
 * code, code blocks).
 *
 * Security rules (unchanged from v1/v2, now enforced on a real AST):
 * - raw HTML in model output is never rendered: it is turned back into its
 *   literal text (React escapes it); only a lone `<br>` becomes a line break,
 *   as ChatGPT does in table cells;
 * - only http(s) and mailto links are clickable; any other scheme renders
 *   as plain text;
 * - markdown images never load (a remote image URL in model output is an
 *   exfiltration channel): they render as a link to the image instead.
 *
 * `streaming` hides every interactive affordance until the answer is
 * complete and shows ChatGPT's trailing "●" caret.
 */

const SAFE_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function safeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return SAFE_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// ── mdast / hast helpers (structural types only; no extra dependencies) ────

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

/** remark plugin: raw HTML → literal text (a lone <br> → a hard break). */
function remarkHtmlAsText() {
  const visit = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.map((child): MdNode => {
      if (child.type === "html") {
        if (/^<br\s*\/?>$/i.test((child.value ?? "").trim())) return { type: "break" };
        return { type: "text", value: child.value ?? "" };
      }
      visit(child);
      return child;
    });
  };
  return (tree: MdNode) => visit(tree);
}

interface HastNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
  position?: { start?: { offset?: number }; end?: { offset?: number } };
}

function hastText(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  if (node.tagName === "br") return " ";
  return (node.children ?? []).map(hastText).join("");
}

function hastRows(table: HastNode | undefined): string[][] {
  const rows: string[][] = [];
  const walk = (node: HastNode) => {
    if (node.tagName === "tr") {
      rows.push((node.children ?? []).filter(cell => cell.tagName === "th" || cell.tagName === "td")
        .map(cell => hastText(cell).trim()));
      return;
    }
    (node.children ?? []).forEach(walk);
  };
  if (table) walk(table);
  return rows;
}

// ── Honest copy button: "Copied" only when the platform confirmed it ───────

function CopyButton({ value, label, showLabel = true }: { value: string; label: string; showLabel?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);
  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);
  const onClick = () => {
    void copyTextToClipboard(value).then(ok => {
      setState(ok ? "copied" : "failed");
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState("idle"), 2000);
    });
  };
  const Icon = state === "idle" ? Copy : state === "copied" ? Check : X;
  const text = state === "idle" ? (showLabel ? label.replace(/^Copy code$/, "Copy") : "") : state === "copied" ? "Copied" : "Copy failed";
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} className="rev-cg-icon-btn">
      <Icon size={14} aria-hidden="true" />
      {text && <span>{text}</span>}
    </button>
  );
}

// ── Code block ─────────────────────────────────────────────────────────────

function CodeBlock({ language, code, streaming }: { language: string; code: string; streaming: boolean }) {
  return (
    <figure data-rev-code-block="" className="rev-md-code">
      <figcaption className="rev-md-code-head">
        <span>{language || "code"}</span>
        {streaming ? <span style={{ height: 32 }} /> : <CopyButton value={code} label="Copy code" />}
      </figcaption>
      <pre><code>{code}</code></pre>
    </figure>
  );
}

// ── Table block: sort, copy, download, chart ──────────────────────────────

type SortState = { col: number; dir: "asc" | "desc" } | null;

function cellNumber(text: string): number | null {
  const match = text.replace(/\*\*|`/g, "").match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!match) return null;
  const value = Number(match[0].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function compareCells(a: string, b: string): number {
  const na = cellNumber(a);
  const nb = cellNumber(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

function elementChildren(node: ReactNode): ReactElement<{ children?: ReactNode; style?: { textAlign?: string } }>[] {
  return Children.toArray(node).filter(isValidElement) as ReactElement<{ children?: ReactNode; style?: { textAlign?: string } }>[];
}

function downloadCsv(csv: string) {
  try {
    const blob = new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `rev-table-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    /* the copy actions remain available */
  }
}

function TableBlock({ node, source, children, tone, streaming }: {
  node?: HastNode; source: string; children: ReactNode; tone: RevTone; streaming: boolean;
}) {
  const rows = useMemo(() => hastRows(node), [node]);
  const [head = [], ...body] = rows;
  const [sort, setSort] = useState<SortState>(null);
  const chartSpec = useMemo(() => (streaming ? null : tableChartSpec(rows)), [rows, streaming]);
  const [view, setView] = useState<"table" | "chart">("table");
  const showChart = view === "chart" && chartSpec !== null;

  const order = useMemo(() => {
    const indexes = body.map((_, index) => index);
    if (!sort) return indexes;
    const factor = sort.dir === "asc" ? 1 : -1;
    return indexes.sort((a, b) => factor * compareCells(body[a][sort.col] ?? "", body[b][sort.col] ?? ""));
  }, [sort, rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const cycleSort = (col: number) => setSort(current => {
    if (!current || current.col !== col) return { col, dir: "asc" };
    if (current.dir === "asc") return { col, dir: "desc" };
    return null;
  });

  // Rebuild head and body from react-markdown's own rendered cells, so inline
  // formatting in cells survives while rows follow the client-side sort.
  const sections = elementChildren(children);
  const thead = sections.find(section => section.type === "thead");
  const tbody = sections.find(section => section.type === "tbody");
  const headCells = thead ? elementChildren(elementChildren(thead.props.children)[0]?.props.children) : [];
  const bodyRows = tbody ? elementChildren(tbody.props.children) : [];
  const csv = tableToCsv([head, ...order.map(index => body[index] ?? [])]);

  return (
    <div className="rev-md-table-wrap">
      {!streaming && (
        <div className="rev-md-table-toolbar" data-rev-table-toolbar="" data-pinned={view === "chart" ? "true" : "false"}>
          {chartSpec && (
            <div role="group" aria-label="Table view" style={{ display: "inline-flex", marginInlineEnd: "auto" }}>
              {([["table", "Table", Table2], ["chart", "Chart", BarChart3]] as const).map(([key, label, Icon]) => (
                <button key={key} type="button" aria-pressed={view === key} onClick={() => setView(key)}
                  className="rev-cg-icon-btn" title={`Show as ${label.toLowerCase()}`}>
                  <Icon size={14} aria-hidden="true" />{label}
                </button>
              ))}
            </div>
          )}
          <CopyButton value={csv} label="Copy CSV" showLabel={false} />
          <CopyButton value={source} label="Copy Markdown" showLabel={false} />
          <button type="button" className="rev-cg-icon-btn" aria-label="Download CSV" title="Download CSV"
            onClick={() => downloadCsv(csv)}>
            <Download size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {showChart && chartSpec ? (
        <Suspense fallback={<div role="status" style={{ height: 160, display: "grid", placeItems: "center", fontSize: "0.75rem", color: "var(--cg-text-2)" }}>Preparing chart…</div>}>
          <RevTableChart spec={chartSpec} tone={tone} />
        </Suspense>
      ) : (
        <div className="rev-md-table-scroll">
          <table>
            <thead>
              <tr>
                {headCells.map((cell, index) => {
                  const label = head[index] || `column ${index + 1}`;
                  const align = cell.props.style?.textAlign;
                  return (
                    <th key={index} scope="col" data-align={align}
                      aria-sort={streaming ? undefined : sort?.col === index ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}>
                      {streaming ? cell.props.children : (
                        <button type="button" className="rev-md-sort" onClick={() => cycleSort(index)} aria-label={`Sort by ${label}`}>
                          {cell.props.children}
                          <span className="rev-md-sort-icon" aria-hidden="true">
                            {sort?.col !== index ? <ArrowUpDown size={12} /> : sort.dir === "asc" ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                          </span>
                        </button>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {order.map(rowIndex => {
                const row = bodyRows[rowIndex];
                if (!row) return null;
                return (
                  <tr key={rowIndex}>
                    {elementChildren(row.props.children).map((cell, cellIndex) => {
                      const text = body[rowIndex]?.[cellIndex] ?? "";
                      return (
                        <td key={cellIndex} data-align={cell.props.style?.textAlign}
                          data-numeric={cellNumber(text) !== null && /^[^A-Za-z]*\d[^A-Za-z]*(?:[A-Z]{3})?$/.test(text) ? "true" : undefined}>
                          {cell.props.children}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ── Renderer ───────────────────────────────────────────────────────────────

interface Props {
  text: string;
  tone?: RevTone;
  /** True while the turn is still running: interactive affordances stay hidden. */
  streaming?: boolean;
  /** "compact" = 14px body for narrow surfaces (the copilot side panel). */
  size?: "default" | "compact";
}

function buildComponents(source: string, tone: RevTone, streaming: boolean): Components {
  return {
    a: ({ href, children }) => {
      const safe = safeUrl(href);
      if (!safe) return <span>{children}</span>;
      return <a href={safe} target="_blank" rel="noopener noreferrer">{children}</a>;
    },
    img: ({ src, alt }) => {
      const safe = safeUrl(typeof src === "string" ? src : null);
      const label = alt || "Image";
      return safe ? <a href={safe} target="_blank" rel="noopener noreferrer">{label}</a> : <span>{label}</span>;
    },
    pre: ({ children }) => {
      const code = elementChildren(children)[0] as ReactElement<{ className?: string; children?: ReactNode }> | undefined;
      const language = /language-([\w+#.-]+)/.exec(code?.props.className ?? "")?.[1] ?? "";
      const text = String(Children.toArray(code?.props.children ?? "").join("")).replace(/\n$/, "");
      return <CodeBlock language={language} code={text} streaming={streaming} />;
    },
    table: ({ node, children }) => {
      const hast = node as unknown as HastNode | undefined;
      const start = hast?.position?.start?.offset;
      const end = hast?.position?.end?.offset;
      const tableSource = typeof start === "number" && typeof end === "number" ? source.slice(start, end) : "";
      return <TableBlock node={hast} source={tableSource} tone={tone} streaming={streaming}>{children}</TableBlock>;
    },
  };
}

const REMARK_PLUGINS = [[remarkGfm, { singleTilde: false }], remarkHtmlAsText] as NonNullable<Parameters<typeof ReactMarkdown>[0]["remarkPlugins"]>;

/**
 * Split text into top-level blocks on blank lines, treating fenced code as
 * one atomic block (kept for callers that measure or diff answer blocks).
 */
export function splitRevBlocks(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  const flush = () => {
    if (current.length) blocks.push(current.join("\n"));
    current = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) {
      if (!inFence) {
        flush();
        inFence = true;
        current.push(line);
      } else {
        current.push(line);
        inFence = false;
        flush();
      }
      continue;
    }
    if (inFence) {
      current.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

export const RevMarkdown = memo(function RevMarkdown({ text, tone = "light", streaming = false, size = "default" }: Props) {
  const source = text ?? "";
  const components = useMemo(() => buildComponents(source, tone, streaming), [source, tone, streaming]);
  return (
    <div className="rev-md" data-testid="rev-markdown" data-tone={tone} data-size={size}
      data-streaming={streaming ? "true" : "false"}>
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {source}
      </ReactMarkdown>
    </div>
  );
});

export default RevMarkdown;
