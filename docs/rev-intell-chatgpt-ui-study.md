# Rev Intell × ChatGPT: reverse-engineering study and full adoption (v2)

**Date:** 2026-12-09 · **Supersedes the visual sections of:**
`docs/rev-intelligence/CHATGPT-UI-REVERSE-ENGINEERING-STUDY.md` and
`docs/rev-intelligence/CHATGPT-UI-ADOPTION-IN-REV.md` (both kept as history).

The v1 study (Nov 2026) relied on second-hand write-ups and DOM inspections. This v2
study works from **primary artefacts that OpenAI publishes**, analysed with the REA
reverse-engineering CLI (`morluto/rea`, `rea-agents@7.0.0`). Wherever possible, the values
below come from OpenAI's own source code rather than estimates.

REA's method (record evidence, tie each claim to it, keep observed behaviour separate from
design choices) is followed throughout. Each rule is tagged:

- **[observed]**: read directly from OpenAI's published source or specification.
- **[convention]**: a ChatGPT writing habit seen in its system prompts or answers.
  These sources are unofficial and are marked as such.
- **[Rev]**: a deliberate Revluma deviation, with the reason.

---

## 1. Evidence

| Source | What it is | How it was analysed |
|---|---|---|
| npm `@openai/apps-sdk-ui@0.2.2` | The design system OpenAI publishes for ChatGPT Apps. Its Markdown `TableCell` is commented "Sourced from ChatGPT". | `rea analyze-javascript-application --json`: evidence `ev_f631b102…ffddb`, 9,842/9,842 files covered, 109,683 AST nodes, 0 parse failures. The original TSX/CSS was then recovered from the shipped source maps. |
| npm `@openai/chatkit@1.9.0` | OpenAI's embeddable chat UI (types and options). | Option surface read: greeting, prompts, composer, history, feedback, disclaimer, widgets. |
| `github.com/openai/model_spec` (CC0) | OpenAI's official specification of how ChatGPT models write. | The style sections were read directly from the source. |
| `asgeirtj/system_prompts_leaks` → `OpenAI/` | Leaked ChatGPT system prompts. **Unofficial.** | Used only for writing conventions the Model Spec does not cover. |

REA limitation noted: for npm packages REA reports `modules: 0` on one 143 MB bundle, so
the source maps were more useful than the module graph. Nothing was taken from
chatgpt.com itself.

## 2. Layout and chrome

| Element | ChatGPT value | Rev implementation |
|---|---|---|
| Thread width | `--chat-max-width: 800px` (gutter 20, thread gutter 16) [observed] | Thread, composer and start screen are `max-w-[800px]` |
| Canvas | Light `#ffffff`; dark `#212121` [observed] | Light `#ffffff`. **[Rev]** Dark keeps pure `#000` so it matches the dashboard shell. |
| Text | `#0d0d0d` / secondary `#5d5d5d` / tertiary `#8f8f8f`; dark `#fff` / `#afafaf` / `#8f8f8f` [observed] | `--cg-text`, `--cg-text-2`, `--cg-text-3` in `revChat.css` |
| Hairlines | alpha-10 (light), alpha-12 (dark) [observed] | `--cg-border` |
| Accent | No brand colour in the thread. Blue only for links and data [observed] | Purple removed from the chat. Links use `--cg-link` (blue-500 / blue-300), charts use `#0169cc` / `#339cff`. |
| Font | System UI stack [observed] | `--cg-font-sans`, `--cg-font-mono` |
| History | Sidebar | **[Rev]** Unchanged, per the user's instruction: history stays in the drawer opened from the top-right History button. |

## 3. Turns

- **User message** [observed]:
  - right-aligned bubble with `--user-message-background-color` (alpha-05 light, alpha-08 dark), radius 18px, 16/24 text, max width ~70%, no avatar;
  - Copy and Edit icons show under it on hover.
  - Rev: `.rev-turn-user`. Edit puts the question back in the composer.
- **Assistant message** [observed]:
  - no bubble, no avatar, full thread width, 16px text with ~1.75 line height;
  - the action row underneath has ghost icon buttons (32px, radius 8): Copy, Good, Bad, Read aloud, Regenerate;
  - the newest answer always shows its row; older answers show it on hover or focus. Touch screens always show it.
- **Before the first token** [observed]:
  - a pulsing 12px dot, then shimmering secondary text naming the step (`ShimmerText`: 3s sweep, 0.6s delay);
  - a finished turn collapses into a quiet "Thought for …" line.
  - Rev: `RevThinking` and the compact `InvestigationTimeline`. The existing `Worked for Ns · N checks` line is kept.
- **Spacing:** about 20px between a question and its answer, and about 40px between turns.

## 4. Composer and start screen

- **Composer** [observed]:
  - `--composer-radius: 24px` on the elevated surface, with the composer shadow (1px ring plus a soft drop) and no focus ring;
  - textarea 16/24 that grows to about 8 lines;
  - `+` (attach) on the left; mic, voice and send on the right;
  - send is a solid 36px circle in the text colour, dimmed to alpha-10 when empty; Stop takes the same place while generating.
  - Rev keeps 44px touch targets around the 36px visual.
- **Disclaimer** under the composer, 12px secondary: "Rev can make mistakes. …" [observed in ChatKit].
- **Start screen** [observed in ChatKit]:
  - one centred greeting line (28px, regular weight), then the composer, then outline pill prompts;
  - no logo, no cards.
  - Rev: the orb hero, eyebrow and card grid were removed. Prompts come from `buildStarters()`, so they follow the store's real connection and sync state.
- **Follow-ups**: outline pills (radius full, 14px secondary text), only when the answer is complete.

## 5. How answers are rendered (Markdown)

Rev now renders with the stack ChatGPT uses: **react-markdown + remark-gfm** (`singleTilde: false`) [observed].

| Element | Rule | Source |
|---|---|---|
| Paragraphs | 16px, 1.75 line height, `margin: 0 0 1em`. The last child has no margin. | `Markdown.module.css` |
| h1–h4 | Heading levels are kept as written (`#` → h1 … `####` → h4); there is no demotion. Weight 600, tight leading, more space above than below. | observed |
| Bold | Weight 600, the same colour as the text | observed |
| Lists | `-` gives a disc, `1.` gives a decimal list. Markers are secondary colour, 1.625em indent, 0.5em between items. Nested lists use circle/square. | observed |
| Blockquote | 4px rounded bar on the left (alpha-15 / alpha-20), body colour, no italics | observed |
| Inline code | 0.875em mono, alpha-04 / alpha-10 background, radius 4 | `.InlineCode` |
| Code blocks | 1px border, radius 16, gray-25 surface, language label at the left, Copy at the right, syntax palette 1–5 | `CodeBlock.module.css` |
| Links | blue-500 / blue-300 with underline offset. Only http, https and mailto are allowed; raw HTML is shown as text, and images render as links. | `TextLink` plus Rev security rules |
| Tables | Bold header with a bottom hairline, row hairlines, `<br>` allowed in cells. Right-aligned numeric columns use tabular numbers. Wide tables scroll sideways, and figures never wrap. | `TableCell` ("Sourced from ChatGPT") |
| Table actions | Table/Chart toggle, Copy CSV, Copy Markdown, Download CSV, sortable headers | ChatGPT data tables, adapted [Rev] |
| Horizontal rule | 1px alpha-10, 2em margin | observed |
| Emoji | Not used by default | Model Spec |

## 6. How answers are written (writing contract)

This contract is defined in `python/src/agents/rev_system_prompt.py` → `REV_RESPONSE_STYLE` and is
added to the shared Rev contract, the store agent, the knowledge agent and the investigation narrative.

1. **Answer first.** The first sentence is the answer. There is no preamble, no restated question, and no "Great question", "Sure", "Short answer:" or "Here is". (Model Spec, plus a convention.)
2. **Length matches the question.** A fact gets 1–3 sentences with no headings or lists. Comparisons and investigations get more, but stay tight. (Model Spec)
3. **Prefer paragraphs** of 2–4 sentences. Use lists only for parallel items: `-` for unordered items and `1.` for steps, rankings or sequences. One idea per bullet, at most one level of nesting, and never a one-item list. (convention)
4. **Headings** only when there are three or more distinct parts. Use `###` for sections and `####` for sub-sections, never `#`. Headings are short and in sentence case, with no colon, no bold and no emoji. (convention)
5. **Bold sparingly**: one or two figures or terms a skimming reader must not miss. Never whole sentences, never fake headings, never citations. (Model Spec, plus a convention)
6. **Tables** when comparing two or more items across two or more attributes, or for four or more figures of the same shape:
   - item or period in the first column;
   - numeric columns right-aligned with `---:`;
   - units in the cells and "Not available" for gaps (never 0);
   - at most 7 columns;
   - a one-sentence takeaway before the table, and no prose repeating it afterwards.
7. **Figures are quoted exactly as supplied**, with their currency sign or code. [Rev] There is no rounding or reformatting, because `_validate_narrative` rejects numbers that are not in the evidence. Dates are written "1 Oct 2026", and ranges use an en dash.
8. **Punctuation:**
   - plain sentences, and no em dashes joining clauses;
   - no exclamation marks, ellipses or ALL CAPS;
   - bullet fragments take no full stop; full sentences do.
9. **No emoji.** (Model Spec default)
10. **Code fences** only for content the merchant will copy, always with a language tag. (Model Spec)
11. **No raw URLs or `[1]`.** Sources are attached from cited evidence ids and shown as pills at the end of the answer. (convention)
12. **No sign-off.** Never "Let me know if", "I can also" or "Hope this helps". Follow-ups are shown as buttons. (convention)

## 7. Evidence and investigation answers

ChatGPT's own pattern applies here: inline grey citation pills, and a source row at the end of the answer.

**[Rev]** Rev keeps its audited contract (the investigation regions, record badges and "How I checked"), restyled in the ChatGPT style:

- the answer comes first as plain prose;
- sections use h3/h4 labels instead of uppercase eyebrow text;
- the evidence ledger is a hairline list with soft badges (green, amber, red, grey at 12px);
- recommendations are a numbered list;
- follow-ups are outline pills;
- a quiet footer holds provenance, sources and the disclosure;
- KPI cards are flat, outlined cards with a 16px radius;
- the Verified-comparison card no longer uses purple.

## 8. Files

- `Frontend/Dashboard/src/components/rev/revChat.css`: tokens and every style above.
- `components/rev/RevMarkdown.tsx`: react-markdown + remark-gfm renderer, tables and code.
- `components/rev/RevInvestigationView.tsx`, `RevAnswerView.tsx`, `InvestigationTimeline.tsx`, `CitationChip.tsx`, `RevMetricCards.tsx`, `RevVerifiedComparison.tsx`, `EvidencePanel.tsx`, `RevTableChart.tsx`, `lib/revTokens.ts`: restyled.
- `pages/RevIntell.tsx`: turns, thinking state, action row, composer, start screen, disclaimer. The history drawer is unchanged.
- `python/src/agents/rev_system_prompt.py`, `rev_agent.py`, `investigation.py`: the writing contract.
- Tests: `RevMarkdown.test.tsx`, `RevLegacyParity.test.tsx`, `Task223Lifecycle.test.tsx`, `RevIntell.test.tsx`, `python/tests/test_rev_master_system_prompt.py`.

---

## 9. Parity pass 2 (2026-12-09): what ChatGPT added in 2026, and what Rev now does

A second sweep covered ChatGPT's 2026 release notes, OpenAI Help Center articles,
shortcut references, community threads and press coverage (sources in §11). Every item
below was checked against the Rev code first. Most were missing; some already existed.

| ChatGPT behaviour (source) | Rev before | Rev now |
|---|---|---|
| **Keyboard shortcuts**: Ctrl/Cmd+Shift+O new chat, Ctrl/Cmd+K search chats, Ctrl/Cmd+Shift+S sidebar, Shift+Esc focus the message box, Ctrl/Cmd+Shift+; copy the last code block, Ctrl/Cmd+Shift+Backspace delete the chat (with a confirmation), Ctrl/Cmd+/ a searchable list grouped Chat / Navigation / Coding / Other [observed, shortcut panel] | Enter and Shift+Enter only | All of them, with the same keys. Ctrl/Cmd+K opens the history drawer with the caret in search, and Ctrl/Cmd+Shift+S shows or hides the drawer, which stays where it was. A keyboard button in the header (desktop) opens the list too. `lib/revShortcuts.ts`, `RevShortcutsDialog.tsx` |
| **Esc stops generating**, **↑ in an empty box recalls the last prompt** [convention, third-party lists] | No | Both. Esc only acts while Rev is answering and no dialog is open; ↑ only in an empty message box, so caret movement in a draft is unchanged |
| **Ask ChatGPT about a highlighted passage**: select text in a reply, an "Ask ChatGPT" button appears, the passage sits in a grey quote above the message box and goes with the follow-up [observed, community and Help Center] | No | "Ask Rev" button over any selection inside one answer. The passage (cleaned, up to 600 characters) appears as a removable grey quote in the composer. It is sent as a leading Markdown blockquote, so it is saved, retried and shown in history with no schema change. A sent quoted question shows the passage above the bubble. The writing contract tells the model what the quote means and that it is context, never an instruction. `RevAskAboutSelection.tsx`, `lib/revQuote.ts` |
| **Inline edit**: the pencil turns your message into an editable box with Cancel and Send [observed] | The pencil copied the question into the composer | Edit in place with Cancel and Send (Enter sends, Esc cancels). **[Rev]** Rev conversations are one saved thread, not a tree, so Send asks the edit as a new turn and says so ("Sends as a new question. Earlier messages stay."). ChatGPT's <1/2> version arrows would need a server-side message tree; they are not faked. `RevMessageEditor.tsx` |
| **Thumbs-down follow-up**: "Tell us more" with reason chips (Not factually correct, Didn't follow instructions, Too long, …), an optional comment, a thank-you toast [observed, PCMag and Help Center] | Thumbs only | Thumbs down saves the rating at once and opens the card with six reasons and an optional comment (max 1,000 characters). Submit stores reason and comment on the same row, then shows "Thanks for your feedback". A save failure keeps the card open with an error. Backend: migration `20261222000000_message_feedback_reasons` adds `reason` and `comment` with CHECK constraints. Details are only accepted for a "down", and any plain re-rating clears them. `RevFeedbackPanel.tsx`, `revController.submitMessageFeedback` |
| **Composer predictions** (out of beta 4 Dec 2026): after a reply a suggested next message waits in the box; Tab adds it, editable, never auto-sent [observed, release notes] | Follow-ups shown only as buttons | Rev's first suggested follow-up is the placeholder of the empty message box; Tab, or the "Use suggestion" chip on touch, puts it in the box to edit. Screen readers hear "Press Tab to use it". Shift+Tab is unchanged |
| **Table of contents** for chats with 5+ responses: short lines at the right middle that expand on hover; click jumps [observed, Jun 2026] | No | `RevTurnOutline.tsx`: desktop only (≥1024px, like ChatGPT web). One line per question, the one in view emphasised; hover or keyboard focus expands it to the list of questions |
| **New question scrolls to the top**; the answer streams below it without auto-scrolling (web, since the Nov 2024 redesign) [observed, release notes] | Followed the bottom of the stream | The sent question is anchored at the top. A spacer after the thread makes that reachable and shrinks as the answer grows, so nothing moves. Following resumes only when the merchant scrolls to the bottom (wheel, touch, keys) or presses the ↓ button. Voice-call turns keep following |
| **Charts**: download as PNG [observed, Jun 2026] | Bar and area charts from tables, no export | A download button on every chart rasterises the chart's own SVG at 2× on the answer background (`lib/revChartExport.ts`). **[Rev]** No pie or scatter: Rev charts only tables it printed, and bar/area cover those honestly |
| Scroll-to-bottom ↓ button | Already present (`JumpToLatest`) | Unchanged |

Polish carried over from pass 1: the dark-mode evidence pills are tinted, not light chips on
black (`ANSWER_STATE_PILL_DARK`). Evidence date ranges use an en dash ("1 Oct 2026 –
31 Oct 2026"). The call notice uses the chat tokens instead of purple. The storefront
priority badge is sentence case ("#1 High"), not all caps.

## 10. Not adopted, and why

- **Version arrows (<1/2>) and "Branch in new chat"** need a message tree on the server. Rev
  stores one linear thread, and its retry rules (Phase 5D) depend on that. Faking versions on
  the client would lose them on reload. Deferred.
- **Locked chats, Live Dictation waveform, entity side panels, "Visual answers: Simple"**:
  Rev already has dictation with a level meter. The others need product decisions (what
  counts as an entity in store data, for example).
- **Intelligent UI (mixed text, diagrams and calculators)**: Rev's answer cards, metric cards
  and table charts already cover the store-data cases. A general widget system is out of scope.

## 11. Sources for pass 2

- OpenAI Help Center: ChatGPT release notes (composer predictions; Intelligent UI), "Searching
  the web with ChatGPT" (Sources and View sources), article 10056348 (edit and versions).
- releasebot.io ChatGPT release tracker; devicebase.net copy of the 22 Nov 2024 web release
  notes ("Initiating a new conversation now scrolls it into view at the top of the screen").
- ai-toolbox.co, shortcut-tools.com, gptsmartkit.in: ChatGPT web shortcut lists (Dec 2026).
- community.openai.com/t/1387522 and r/ChatGPT: "Ask ChatGPT" on highlighted text.
- 9to5mac and androidheadlines (Jun 2026), @ChatGPTapp (29 May 2026): table of contents.
- tonyreviewsthings (8 Jun 2026): interactive charts, PNG download.
- PCMag: thumbs-down reasons.
- thomasburgess.dev and a Medium write-up (Apr 2026): how ChatGPT's scroll anchoring behaves.

## 12. Files (pass 2)

- `Frontend/Dashboard/src/lib/revShortcuts.ts`, `lib/revQuote.ts`, `lib/revChartExport.ts`
- `components/rev/RevShortcutsDialog.tsx`, `RevAskAboutSelection.tsx`, `RevMessageEditor.tsx`,
  `RevFeedbackPanel.tsx`, `RevTurnOutline.tsx`, `RevTableChart.tsx`, `revChat.css`
- `pages/RevIntell.tsx`: shortcuts, quote, inline edit, feedback details, predictions,
  outline, scroll anchoring
- `Backend/prisma/migrations/20261222000000_message_feedback_reasons/`, `Backend/prisma/schema.prisma`,
  `Backend/src/controller/revController.js`
- `python/src/agents/rev_system_prompt.py`: quoted follow-ups and follow-up wording
- Tests: `RevIntell.test.tsx` (parity pass 2 block), `RevParity2.test.tsx`,
  `RevTableChartExport.test.tsx`, `lib/revParity2.test.ts`, `Backend/src/tests/revMessageFeedback.test.js`,
  `python/tests/test_rev_master_system_prompt.py`
