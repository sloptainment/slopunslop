// tangled from docs/slopunslop.md. imports nothing on purpose: every editor runs this file
export const CellKind = { Markup: 1, Code: 2 } as const; // same numbers as vscode.NotebookCellKind

export interface Notebook<C> {
  getCells(): readonly C[];
}
export interface Cell {
  readonly index: number;
  readonly kind: number;
  readonly metadata: { readonly [key: string]: any };
  readonly document: { readonly languageId: string; getText(): string };
  readonly notebook: Notebook<this>;
}
export interface CellSource {
  kind: number;
  text: string;
  languageId: string;
  title?: string;
}
export interface ParsedCell extends CellSource {
  start: number; // the whole cell, with its fences
  end: number;
  textStart: number; // only what's in `text`
  textEnd: number;
  infoEnd: number; // right after the language
}
type CellMetadata = {
    title?: string
} | undefined;
export function getCellTitle(
  cell: { readonly metadata?: { readonly [key: string]: any } }
): string | undefined {
  const metadata = cell.metadata as CellMetadata;
  return metadata?.title;
}
export function getCellDisplayName(cell: Cell): string {
  const title = getCellTitle(cell);
  if (title) {
    return title;
  }
  return `cell ${cell.index + 1}`;
}
export function formatFenceLanguage(languageId: string): string {
  if (languageId === "plaintext") {
    return "";
  }
  return languageId;
}
export function pushMarkupCellIfNotEmpty(
  cells: ParsedCell[],
  source: string,
  from: number,
  to: number
): void {
  const raw = source.slice(from, to);
  const text = raw.trim();
  if (text.length > 0) {
    const start = from + (raw.length - raw.trimStart().length);
    const end = start + text.length;
    cells.push({
      kind: CellKind.Markup,
      text,
      languageId: "markdown",
      start,
      end,
      textStart: start,
      textEnd: end,
      infoEnd: start
    });
  }
}
export function parseCells(source: string): ParsedCell[] {
  const cells: ParsedCell[] = [];
  let lastIndex = 0;

  const fence = /^```(\S*)[ \t]*([^\n]*)\n([\s\S]*?)^```$/gm;

  for (const match of source.matchAll(fence)) {
    pushMarkupCellIfNotEmpty(cells, source, lastIndex, match.index);
    const [whole, language, title, code] = match;
    const text = code.replace(/\n$/, "");
    const textStart = match.index + whole.length - "```".length - code.length;
    cells.push({
      kind: CellKind.Code,
      text,
      languageId: language || "plaintext",
      title: title || undefined,
      start: match.index,
      end: match.index + whole.length,
      textStart,
      textEnd: textStart + text.length,
      infoEnd: match.index + "```".length + language.length
    });
    lastIndex = match.index + match[0].length;
  }
  pushMarkupCellIfNotEmpty(cells, source, lastIndex, source.length);

  return cells;
}
export function serializeCells(cells: CellSource[]): string {
  const parts = cells.map((cell) => {
    if (cell.kind === CellKind.Markup) {
      return cell.text;
    }

    // code blocks
    const language = formatFenceLanguage(cell.languageId);
    const titleSuffix = cell.title ? " " + cell.title : "";

    return `\`\`\`${language}${titleSuffix}\n${cell.text}\n\`\`\``;
  });

  return parts.join("\n\n") + "\n";
}
const REF_TANGLE = /(\\*)@\{([^}\r\n]+)\}/g;
interface BlockReferenceMatch {
  index: number;
  length: number;
  backslashes: string;
  name: string;
  fullMatch: string;
  escaped: boolean;
}
export function findBlockReferences(text: string): BlockReferenceMatch[] {
  const matches: BlockReferenceMatch[] = [];
  REF_TANGLE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = REF_TANGLE.exec(text)) !== null) {
    const backslashes = match[1];
    matches.push({
      index: match.index,
      length: match[0].length,
      backslashes,
      name: match[2],
      fullMatch: match[0],
      escaped: backslashes.length > 0
    });
  }
  return matches;
}
export function getNamedCodeCells<C extends Cell>(
  notebook: Notebook<C>
): Array<{ cell: C; title: string }> {
  const namedCells: Array<{ cell: C; title: string }> = [];
  for (const cell of notebook.getCells()) {
    if (cell.kind !== CellKind.Code) {
      continue;
    }
    const title = getCellTitle(cell);
    if (title) {
      namedCells.push({ cell, title });
    }
  }
  return namedCells;
}
export function findNamedCell<C extends Cell>(
  notebook: Notebook<C>,
  name: string
): C | undefined {
  for (const entry of getNamedCodeCells(notebook)) {
    if (entry.title === name) {
      return entry.cell;
    }
  }
  return undefined;
}
export function getFileRootCells<C extends Cell>(
  notebook: Notebook<C>
): Array<{ cell: C; title: string }> {
  const rootBlocks: Array<{ cell: C; title: string }> = [];
  const seenTitles = new Set<string>();
  for (const entry of getNamedCodeCells(notebook)) {
    if (!entry.title.startsWith("/") || seenTitles.has(entry.title)) {
      continue;
    }
    seenTitles.add(entry.title);
    rootBlocks.push(entry);
  }
  return rootBlocks;
}
export function getLineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const linePrefix = text.slice(lineStart, offset);
  const indentMatch = /^[ \t]*/.exec(linePrefix);
  if (indentMatch) {
    return indentMatch[0];
  }
  return "";
}
export function referenceLines<C extends Cell>(
  notebook: Notebook<C>,
  name: string
): Array<{ cell: C; start: number; end: number; indent: string }> {
  const found: Array<{
    cell: C;
    start: number;
    end: number;
    indent: string;
  }> = [];
  for (const cell of notebook.getCells()) {
    if (cell.kind !== CellKind.Code) {
      continue;
    }
    const text = cell.document.getText();
    for (const reference of findBlockReferences(text)) {
      if (reference.escaped || reference.name !== name) {
        continue;
      }
      // the indent is that of the whole line, which is what tangle pads with
      const indent = getLineIndentAt(text, reference.index);
      found.push({
        cell,
        start: reference.index,
        end: reference.index + reference.length,
        indent
      });
    }
  }
  return found;
}
export function referencers<C extends Cell>(cell: C): C[] {
  const title = getCellTitle(cell);
  if (!title) {
    return [];
  }

  const result: C[] = [];
  const seenIndexes = new Set<number>();
  for (const reference of referenceLines(cell.notebook, title)) {
    const otherCell = reference.cell;
    if (otherCell.index === cell.index || seenIndexes.has(otherCell.index)) {
      continue;
    }
    seenIndexes.add(otherCell.index);
    result.push(otherCell);
  }
  return result;
}
export function mentions(notebook: Notebook<Cell>, name: string): number {
  let mentionCount = 0;
  for (const cell of notebook.getCells()) {
    mentionCount += cell.document.getText().split("@{" + name + "}").length - 1;
  }
  return mentionCount;
}
export function findFileRootUncached<C extends Cell>(
  cell: C,
  callersOf: (cell: C) => C[] = referencers
): C | undefined {
  const title = getCellTitle(cell);
  if (title?.startsWith("/")) {
    return cell;
  }
  const seen = new Set<number>([cell.index]);
  let frontier = [cell];
  while (frontier.length > 0) {
    const nextFrontier: C[] = [];
    for (const currentCell of frontier) {
      for (const referencerCell of callersOf(currentCell)) {
        if (seen.has(referencerCell.index)) {
          continue;
        }
        seen.add(referencerCell.index);
        if (getCellTitle(referencerCell)?.startsWith("/")) {
          return referencerCell;
        }
        nextFrontier.push(referencerCell);
      }
    }
    frontier = nextFrontier;
  }
  return undefined;
}
export interface TangleSegment<C> {
  tangledStart: number;
  tangledEnd: number;
  cell: C;
  cellOffset: number;
}
export interface TangleResult<C> {
  text: string;
  segments: TangleSegment<C>[];
}
export function indentMultilineText(content: string, indent: string): string {
  // same text nailit's tangle would put in place of the reference:
  // the first line goes where the reference was, every later non-empty
  // line gets the indent of the line the reference sits on
  const lines = content.trimEnd().split(/\r?\n/);
  let result = lines[0];
  for (let lineIndex = 1; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (line.length > 0) {
      result += "\n" + indent + line;
    } else {
      result += "\n" + line;
    }
  }
  return result;
}
export function tangleBlock<C extends Cell>(
  cell: C,
  ancestors: Set<string>
): TangleResult<C> {
  const title = getCellTitle(cell);
  if (title) {
    if (ancestors.has(title)) {
      return { text: "", segments: [] };
    }
    ancestors = new Set(ancestors).add(title);
  }

  const content = cell.document.getText();
  let text = "";
  const segments: TangleSegment<C>[] = [];
  let lastIndex = 0;

  function appendSegment(chunk: string, cellOffset: number): void {
    if (chunk.length === 0) {
      return;
    }
    segments.push({
      tangledStart: text.length,
      tangledEnd: text.length + chunk.length,
      cell,
      cellOffset
    });
    text += chunk;
  }

  for (const reference of findBlockReferences(content)) {
    const before = content.slice(lastIndex, reference.index);
    appendSegment(before, lastIndex);

    if (reference.escaped) {
      const literal = reference.fullMatch.slice(1);
      appendSegment(literal, reference.index + 1);
      lastIndex = reference.index + reference.length;
      continue;
    }

    const indent = getLineIndentAt(content, reference.index);
    const referencedCell = findNamedCell(cell.notebook, reference.name);
    if (referencedCell) {
      const inner = tangleBlock(referencedCell, ancestors);
      const innerText = inner.text.trimEnd();
      const outerStart = text.length;
      text += indentMultilineText(innerText, indent);
      const addedIndentOffsets = new Uint32Array(innerText.length + 1);
      for (let charIndex = 0; charIndex < innerText.length; charIndex++) {
        let extraIndent = 0;
        if (
          charIndex > 0 &&
          innerText[charIndex - 1] === "\n" &&
          innerText[charIndex] !== "\n"
        ) {
          extraIndent = indent.length;
        }
        addedIndentOffsets[charIndex + 1] =
          addedIndentOffsets[charIndex] + extraIndent;
      }
      const shiftAt = (position: number) =>
        addedIndentOffsets[Math.min(position, innerText.length) + 1];

      for (const segment of inner.segments) {
        const segmentEnd = Math.min(segment.tangledEnd, innerText.length);
        let lineStart = segment.tangledStart;
        while (lineStart < segmentEnd) {
          let lineEnd = segmentEnd;
          if (indent !== "") {
            const newlineIndex = innerText.indexOf("\n", lineStart);
            if (newlineIndex !== -1 && newlineIndex < segmentEnd) {
              lineEnd = newlineIndex + 1;
            }
          }
          const start = outerStart + lineStart + shiftAt(lineStart);
          segments.push({
            tangledStart: start,
            tangledEnd: start + (lineEnd - lineStart),
            cell: segment.cell,
            cellOffset: segment.cellOffset + (lineStart - segment.tangledStart)
          });
          lineStart = lineEnd;
        }
      }
    } else {
      appendSegment(reference.fullMatch, reference.index);
    }
    lastIndex = reference.index + reference.length;
  }

  const remainder = content.slice(lastIndex);
  appendSegment(remainder, lastIndex);
  return { text, segments };
}
export function mapTangledOffsetToCell<C>(
  segments: TangleSegment<C>[],
  offset: number
): { cell: C; offset: number } | undefined {
  for (const segment of segments) {
    if (offset >= segment.tangledStart && offset < segment.tangledEnd) {
      return {
        cell: segment.cell,
        offset: segment.cellOffset + (offset - segment.tangledStart)
      };
    }
  }
  for (const segment of segments) {
    if (offset === segment.tangledEnd) {
      return {
        cell: segment.cell,
        offset: segment.cellOffset + (offset - segment.tangledStart)
      };
    }
  }
  return undefined;
}
export function mapCellOffsetToTangled<C>(
  segments: TangleSegment<C>[],
  cell: C,
  offset: number
): number | undefined {
  for (const segment of segments) {
    if (
      segment.cell === cell &&
      offset >= segment.cellOffset &&
      offset < segment.cellOffset + (segment.tangledEnd - segment.tangledStart)
    ) {
      return segment.tangledStart + (offset - segment.cellOffset);
    }
  }

  for (const segment of segments) {
    if (
      segment.cell === cell &&
      offset === segment.cellOffset + (segment.tangledEnd - segment.tangledStart)
    ) {
      return segment.tangledStart + (offset - segment.cellOffset);
    }
  }
  return undefined;
}
const BLOCK_REF_TRIGGER = /@\{([^}]*)$/;
export function completeBlockName(
  notebook: Notebook<Cell>,
  linePrefix: string
): { typed: string; names: string[] } | undefined {
  const triggerMatch = linePrefix.match(BLOCK_REF_TRIGGER);
  if (!triggerMatch) {
    return undefined;
  }
  const typed = triggerMatch[1];
  const names = getNamedCodeCells(notebook)
    .map((entry) => entry.title)
    .filter((title) => title.startsWith(typed));
  return { typed, names };
}
export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
export function pluralize(count: number, singular: string): string {
  if (count === 1) {
    return `${count} ${singular}`;
  }
  return `${count} ${singular}s`;
}
export function validateNewBlockName<C extends Cell>(
  notebook: Notebook<C>,
  rawName: string,
  options?: {
    currentTitle?: string;
    currentCell?: C;
    emptyMessage?: string;
    rejectParentPath?: boolean;
  }
): string | undefined {
  const trimmedName = rawName.trim();
  if (options?.currentTitle !== undefined && trimmedName === options.currentTitle) {
    return undefined;
  }
  if (!trimmedName) {
    if (options?.emptyMessage) {
      return options.emptyMessage;
    }
    return undefined;
  }
  if (options?.rejectParentPath) {
    if (/[}\r\n]/.test(trimmedName) || trimmedName.split(/[\/\\]/).includes("..")) {
      return `The name cannot hold }, a line break or a ".." path part`;
    }
  } else if (/[}\r\n]/.test(trimmedName)) {
    return "The name cannot hold } or a line break";
  }
  const existingCell = findNamedCell(notebook, trimmedName);
  if (existingCell && existingCell !== options?.currentCell) {
    return `A block named "${trimmedName}" already exists`;
  }
  return undefined;
}
function otherMentions(count: number, title: string): string {
  if (count <= 0) {
    return "";
  }
  return (
    ` ${pluralize(count, "other mention")} of ` +
    `@{${title}} (prose or an escape) left as they are.`
  );
}
export function planRename<C extends Cell>(cell: C) {
  const currentTitle = getCellTitle(cell) ?? "";
  const references = currentTitle
    ? referenceLines(cell.notebook, currentTitle)
    : [];
  const count = references.length;
  const emptyMessage =
    count > 0
      ? `This block is used ${pluralize(count, "time")}: it needs a name`
      : undefined;
  const prompt =
    count > 0
      ? `Block title (renames ${pluralize(count, "reference")})`
      : "Block title";
  const left = currentTitle ? mentions(cell.notebook, currentTitle) - count : 0;
  const done =
    `renamed the block and ${pluralize(count, "reference")}.` +
    otherMentions(left, currentTitle);
  return { currentTitle, references, prompt, emptyMessage, done };
}
export function planMerge<C extends Cell>(cell: C | undefined) {
  const title = cell ? getCellTitle(cell) : undefined;
  if (!cell || cell.kind !== CellKind.Code || !title) {
    return { problem: "put the cursor in a named code block." };
  }
  if (title.startsWith("/")) {
    return {
      problem: `"${title}" is written to a file; it cannot be merged into another block.`
    };
  }
  const refs = referenceLines(cell.notebook, title);
  const callers = [
    ...new Set(refs.map((reference) => getCellDisplayName(reference.cell)))
  ];
  if (refs.length === 0) {
    return { problem: `no block references "${title}".` };
  }
  if (refs.length > 1) {
    if (callers.length > 1) {
      const callerList = callers.map((callerName) => `"${callerName}"`).join(", ");
      return {
        problem: `"${title}" is referenced ${refs.length} times, by ${callerList}. It must have exactly one.`
      };
    }
    return {
      problem: `"${callers[0]}" references "${title}" ${refs.length} times. It must be once.`
    };
  }
  const ref = refs[0];
  if (ref.cell === cell) {
    return { problem: `"${title}" references itself.` };
  }
  const left = mentions(cell.notebook, title) - 1;
  return {
    cell,
    title,
    caller: ref.cell,
    callerName: callers[0],
    start: ref.start,
    end: ref.end,
    text: indentMultilineText(cell.document.getText(), ref.indent),
    done: `merged "${title}" into "${callers[0]}".` + otherMentions(left, title)
  };
}
export function getSelectedLineRange(selection: {
  start: { line: number };
  end: { line: number; character: number };
}): { firstLine: number; lastLine: number } {
  const firstLine = selection.start.line;
  let lastLine = selection.end.line;
  // a selection ending at the start of a line does not include that line
  if (selection.end.character === 0 && lastLine > firstLine) {
    lastLine -= 1;
  }
  return { firstLine, lastLine };
}
export function planSplit(
  text: string,
  range: { firstLine: number; lastLine: number }
) {
  const textLines = text.split("\n");
  let first = range.firstLine;
  let last = range.lastLine;
  const isBlankLine = (lineNumber: number) =>
    textLines[lineNumber].trim() === "";
  while (first <= last && isBlankLine(first)) {
    first += 1; // blank edge lines stay where they are
  }
  while (last >= first && isBlankLine(last)) {
    last -= 1;
  }
  if (first > last) {
    return { problem: "the selection holds only blank lines." };
  }
  const lines = textLines.slice(first, last + 1);
  let commonIndent: string | undefined;
  for (const line of lines) {
    if (line.trim() === "") {
      continue;
    }
    const leadMatch = /^[ \t]*/.exec(line);
    const lead = leadMatch ? leadMatch[0] : "";
    if (commonIndent === undefined) {
      commonIndent = lead;
      continue;
    }
    let sharedLength = 0;
    while (
      sharedLength < commonIndent.length &&
      sharedLength < lead.length &&
      commonIndent[sharedLength] === lead[sharedLength]
    ) {
      sharedLength += 1;
    }
    commonIndent = commonIndent.slice(0, sharedLength);
  }
  const indent = commonIndent ?? "";
  const bodyLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith(indent)) {
      bodyLines.push(line.slice(indent.length));
    } else {
      bodyLines.push(line.trimStart());
    }
  }
  const body = bodyLines.join("\n");
  return { first, last, indent, body };
}
export const DEFAULT_WEAVE_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><!-- TITLE --></title>
    <style>
      :root {
        color-scheme: light;
        --bg: #ffffff;
        --ink: #1d2430;
        --muted: #55606e;
        --rule: #d5dbe3;
        --panel: #f5f7fa;
        --head: #e6ecf3;
        --accent: #1f5f99;
        --ref-bg: #dcebf8;
        --sidebar-width: 18rem;
        --serif: Georgia, "Times New Roman", serif;
        --sans: system-ui, -apple-system, sans-serif;
        --mono: ui-monospace, "Cascadia Mono", "Source Code Pro", Menlo, Consolas, monospace;
      }

      @media (prefers-color-scheme: dark) {
        :root {
          color-scheme: dark;
          --bg: #141820;
          --ink: #e3e8f0;
          --muted: #9aa5b5;
          --rule: #333d4d;
          --panel: #1b212c;
          --head: #232b38;
          --accent: #6eb4f7;
          --ref-bg: #1f344d;
        }
      }

      :root:has(#theme-toggle:checked) {
        color-scheme: dark;
        --bg: #141820;
        --ink: #e3e8f0;
        --muted: #9aa5b5;
        --rule: #333d4d;
        --panel: #1b212c;
        --head: #232b38;
        --accent: #6eb4f7;
        --ref-bg: #1f344d;
      }

      @media (prefers-color-scheme: dark) {
        :root:has(#theme-toggle:checked) {
          color-scheme: light;
          --bg: #ffffff;
          --ink: #1d2430;
          --muted: #55606e;
          --rule: #d5dbe3;
          --panel: #f5f7fa;
          --head: #e6ecf3;
          --accent: #1f5f99;
          --ref-bg: #dcebf8;
        }
      }
      * {
        box-sizing: border-box;
      }

      html {
        background: var(--bg);
      }

      body {
        display: grid;
        grid-template-columns: var(--sidebar-width) minmax(0, 1fr);
        margin: 0;
        background: var(--bg);
        color: var(--ink);
        font-family: var(--serif);
        font-size: 16px;
        line-height: 1.55;
      }

      a {
        color: var(--accent);
        text-decoration: none;
      }

      a:hover,
      a:focus-visible {
        text-decoration: underline;
      }

      /* Visually hidden checkboxes drive all toggles without JavaScript. */
      .state-toggle,
      .sr-only {
        position: fixed;
        width: 1px;
        height: 1px;
        margin: -1px;
        padding: 0;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }

      .nav-btn,
      .theme-btn {
        display: flex;
        align-items: center;
        justify-content: center;
        position: fixed;
        z-index: 20;
        width: 1.85rem;
        height: 1.85rem;
        border: 1px solid var(--rule);
        border-radius: 4px;
        background: var(--panel);
        color: var(--ink);
        font-family: var(--sans);
        font-size: 0.95rem;
        line-height: 1;
        cursor: pointer;
        user-select: none;
      }

      .nav-btn:hover,
      .theme-btn:hover {
        border-color: var(--accent);
      }

      #nav-toggle:focus-visible ~ .nav-btn,
      #theme-toggle:focus-visible ~ .theme-btn,
      #toc-toggle:focus-visible ~ .sidebar .panel-toc .panel-title,
      #index-toggle:focus-visible ~ .sidebar .panel-index .panel-title {
        outline: 2px solid var(--accent);
        outline-offset: 2px;
      }

      .nav-btn {
        top: 0.25rem;
        left: calc(var(--sidebar-width) - 2.15rem);
      }

      .nav-btn::before {
        content: "\\2715";
      }

      #nav-toggle:checked ~ .nav-btn {
        top: 0.5rem;
        left: 0.5rem;
      }

      #nav-toggle:checked ~ .nav-btn::before {
        content: "\\2630";
      }

      .theme-btn {
        top: 0.5rem;
        right: 0.6rem;
      }

      .theme-btn::before {
        content: "\\263E\\FE0E";
      }

      #theme-toggle:checked ~ .theme-btn::before {
        content: "\\2600\\FE0E";
      }

      @media (prefers-color-scheme: dark) {
        .theme-btn::before {
          content: "\\2600\\FE0E";
        }

        #theme-toggle:checked ~ .theme-btn::before {
          content: "\\263E\\FE0E";
        }
      }

      .backdrop {
        display: none;
      }

      .sidebar {
        position: sticky;
        top: 0;
        align-self: start;
        display: flex;
        flex-direction: column;
        height: 100vh;
        height: 100dvh;
        min-width: 0;
        border-right: 1px solid var(--rule);
        background: var(--panel);
        font-family: var(--sans);
        font-size: 0.85rem;
        line-height: 1.35;
      }

      #nav-toggle:checked ~ .sidebar {
        display: none;
      }

      #nav-toggle:checked ~ main {
        grid-column: 1 / -1;
        width: 100%;
        margin: 0 auto;
        padding-left: 3rem;
        padding-right: 3rem;
      }

      .panel {
        display: flex;
        flex: 0 0 auto;
        flex-direction: column;
        min-height: 0;
      }

      .panel + .panel {
        border-top: 2px solid var(--rule);
      }

      #toc-toggle:checked ~ .sidebar .panel-toc,
      #index-toggle:checked ~ .sidebar .panel-index {
        flex: 1 1 0;
      }

      .panel-title {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        margin: 0;
        padding: 0.5rem 2.5rem 0.5rem 0.75rem;
        border-bottom: 1px solid var(--rule);
        color: var(--muted);
        font-weight: 600;
        cursor: pointer;
        user-select: none;
      }

      .panel-title::before {
        content: "\\25B8";
        font-size: 0.8em;
      }

      #toc-toggle:checked ~ .sidebar .panel-toc .panel-title::before,
      #index-toggle:checked ~ .sidebar .panel-index .panel-title::before {
        content: "\\25BE";
      }

      .panel-scroll {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 0.5rem 0.85rem 0.75rem;
      }

      #toc-toggle:not(:checked) ~ .sidebar .panel-toc .panel-scroll,
      #index-toggle:not(:checked) ~ .sidebar .panel-index .panel-scroll {
        display: none;
      }

      #toc-toggle:not(:checked) ~ .sidebar .panel-toc .panel-title,
      #index-toggle:not(:checked) ~ .sidebar .panel-index .panel-title {
        border-bottom: 0;
      }

      .toc,
      .toc ol,
      .block-index {
        margin: 0;
        padding: 0;
        list-style: none;
      }

      .toc ol {
        padding-left: 1rem;
      }

      .toc li,
      .block-index li {
        margin: 0.2rem 0;
        overflow-wrap: anywhere;
      }
      main {
        max-width: 54rem;
        width: 100%;
        min-width: 0;
        margin: 0 auto;
        padding: 1rem 3rem 3rem 2rem;
        overflow-wrap: break-word;
      }

      h1, h2, h3, h4, h5, h6 {
        font-family: var(--sans);
        line-height: 1.25;
        margin-top: 1.6em;
        margin-bottom: 0.5em;
        scroll-margin-top: 1rem;
      }

      h1 {
        margin-top: 0.2em;
        font-size: 1.85rem;
      }

      h2 {
        padding-bottom: 0.2rem;
        border-bottom: 1px solid var(--rule);
        font-size: 1.4rem;
      }

      p, ul, ol, blockquote, table, figure, hr {
        margin: 0.7rem 0;
      }

      ul, ol {
        padding-left: 1.5rem;
      }

      blockquote {
        padding: 0.2rem 0.9rem;
        border-left: 3px solid var(--rule);
        color: var(--muted);
      }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.92rem;
      }

      th, td {
        padding: 0.3rem 0.55rem;
        border: 1px solid var(--rule);
        text-align: left;
        vertical-align: top;
      }

      th {
        background: var(--head);
      }

      hr {
        border: 0;
        border-top: 1px solid var(--rule);
      }

      img {
        max-width: 100%;
        height: auto;
      }

      code {
        font-family: var(--mono);
        font-size: 0.88em;
        padding: 0.08em 0.25em;
        border-radius: 3px;
        background: var(--panel);
        overflow-wrap: break-word;
      }

      .code-block {
        min-width: 0;
        max-width: 100%;
        margin: 1rem 0;
        border: 1px solid var(--rule);
        border-radius: 5px;
        background: var(--panel);
        scroll-margin-top: 1rem;
      }

      .code-block:target {
        outline: 2px solid var(--accent);
      }

      .block-title {
        padding: 0.3rem 0.75rem;
        border-bottom: 1px solid var(--rule);
        background: var(--head);
        font-family: var(--sans);
        font-size: 0.86rem;
        font-weight: 600;
        overflow-wrap: anywhere;
      }

      .code-block pre {
        max-width: 100%;
        margin: 0;
        padding: 0.65rem 0.75rem;
        overflow-x: auto;
        font-family: var(--mono);
        font-size: 0.84rem;
        line-height: 1.45;
        tab-size: 4;
      }

      .code-block pre code {
        padding: 0;
        background: transparent;
        font-size: inherit;
        overflow-wrap: normal;
      }

      .cb-reference a {
        padding: 0 0.15em;
        border-radius: 3px;
        background: var(--ref-bg);
        font-style: italic;
      }

      .used-by {
        padding: 0.28rem 0.75rem;
        border-top: 1px solid var(--rule);
        color: var(--muted);
        font-family: var(--sans);
        font-size: 0.8rem;
        overflow-wrap: anywhere;
      }

      .used-by a + a::before {
        content: ", ";
        color: var(--muted);
      }
      /* Mobile and tablet: drawer is closed by default and opens when checked. */
      @media (max-width: 62rem) {
        body {
          display: block;
        }

        .sidebar,
        #nav-toggle:checked ~ .sidebar {
          display: flex;
          position: fixed;
          inset: 0 auto 0 0;
          z-index: 15;
          width: min(19rem, 84vw);
          height: 100vh;
          height: 100dvh;
          transform: translateX(-100%);
          visibility: hidden;
          transition: transform 0.2s ease, visibility 0s 0.2s;
          box-shadow: 0 0 1rem rgba(0, 0, 0, 0.3);
        }

        #nav-toggle:checked ~ .sidebar {
          transform: translateX(0);
          visibility: visible;
          transition: transform 0.2s ease;
        }

        #nav-toggle:checked ~ .backdrop {
          display: block;
          position: fixed;
          inset: 0;
          z-index: 14;
          background: rgba(0, 0, 0, 0.45);
          cursor: pointer;
        }

        .nav-btn,
        #nav-toggle:checked ~ .nav-btn {
          top: auto;
          left: auto;
          right: 1rem;
          bottom: 1rem;
          width: 2.9rem;
          height: 2.9rem;
          border-radius: 50%;
          font-size: 1.3rem;
          box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        }

        .nav-btn::before {
          content: "\\2630";
        }

        #nav-toggle:checked ~ .nav-btn::before {
          content: "\\2715";
        }

        .theme-btn {
          z-index: 13;
        }

        .panel-title {
          padding-right: 0.75rem;
        }

        main,
        #nav-toggle:checked ~ main {
          max-width: none;
          padding: 0.85rem 1rem 5rem;
        }

        h1 {
          padding-right: 2.5rem;
          font-size: 1.55rem;
        }

        h2 {
          font-size: 1.25rem;
        }

        table {
          display: block;
          max-width: 100%;
          overflow-x: auto;
        }

        .code-block pre {
          font-size: 0.78rem;
        }
      }
      @media print {
        :root,
        :root:has(#theme-toggle:checked) {
          color-scheme: light;
          --bg: #ffffff;
          --ink: #000000;
          --muted: #444444;
          --rule: #bbbbbb;
          --panel: #f7f7f7;
          --head: #eaeaea;
          --accent: #000000;
          --ref-bg: #eeeeee;
        }

        body {
          display: block;
          font-size: 11pt;
        }

        .state-toggle,
        .nav-btn,
        .theme-btn,
        .backdrop,
        .sidebar,
        #nav-toggle:checked ~ .sidebar {
          display: none;
        }

        main,
        #nav-toggle:checked ~ main {
          max-width: none;
          padding: 0;
        }

        h1 {
          padding-right: 0;
        }

        .code-block {
          break-inside: avoid;
        }
      }
    </style>
  </head>
  <body>
    <input type="checkbox" id="nav-toggle" class="state-toggle">
    <input type="checkbox" id="theme-toggle" class="state-toggle">
    <input type="checkbox" id="toc-toggle" class="state-toggle" checked>
    <input type="checkbox" id="index-toggle" class="state-toggle" checked>
    <label for="nav-toggle" class="nav-btn" title="Toggle navigation"><span class="sr-only">Toggle navigation</span></label>
    <label for="theme-toggle" class="theme-btn" title="Toggle light/dark theme"><span class="sr-only">Toggle light/dark theme</span></label>
    <label for="nav-toggle" class="backdrop" aria-hidden="true"></label>
    <aside class="sidebar" id="sidebar">
      <section class="panel panel-toc">
        <label for="toc-toggle" class="panel-title">Contents</label>
        <nav class="panel-scroll" aria-label="Table of contents">
          <!-- TOC -->
        </nav>
      </section>
      <section class="panel panel-index">
        <label for="index-toggle" class="panel-title">Code blocks</label>
        <nav class="panel-scroll" aria-label="Code blocks">
          <!-- INDEX -->
        </nav>
      </section>
    </aside>
    <main>
      <!-- BODY -->
    </main>
  </body>
</html>
`;
export interface WeaveBlock {
  kind: "prose" | "code";
  content: string;
  name: string;
  language: string;
}
export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
export function toHtmlId(name: string): string {
  return name
    .replaceAll("_", "")
    .replaceAll(" ", "")
    .toLowerCase();
}
export function slugifyHeading(
  text: string,
  usedHeadingIds: Map<string, number>
): string {
  const plainText = text.replace(/<[^>]+>/g, "").trim().toLowerCase();
  let baseSlug = plainText
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (baseSlug.length === 0) {
    baseSlug = "section";
  }
  const seenCount = usedHeadingIds.get(baseSlug) ?? 0;
  usedHeadingIds.set(baseSlug, seenCount + 1);
  if (seenCount === 0) {
    return baseSlug;
  }
  return `${baseSlug}-${seenCount + 1}`;
}
export function renderInlineMarkdown(rawText: string): string {
  const placeholders: string[] = [];
  function savePlaceholder(html: string): string {
    const token = `\u0000P${placeholders.length}\u0000`;
    placeholders.push(html);
    return token;
  }

  function isSafeUrl(url: string): boolean {
    const trimmedUrl = url.trim().toLowerCase();
    if (trimmedUrl.startsWith("javascript:") || trimmedUrl.startsWith("vbscript:")) {
      return false;
    }
    return true;
  }

  let text = rawText;
  // Preserve inline code spans before escaping or formatting.
  text = text.replace(
    /(`+)([\s\S]*?)\1/g,
    function (_fullMatch, _backticks, codeContent: string) {
      const cleaned = codeContent.replace(/^ (.*) $/, "$1");
      return savePlaceholder(`<code>${escapeHtml(cleaned)}</code>`);
    }
  );

  // Escape raw HTML in prose text.
  text = escapeHtml(text);
  // Images: ![alt](url)
  text = text.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    function (_fullMatch, altText: string, url: string) {
      if (!isSafeUrl(url)) {
        return escapeHtml(altText);
      }
      return savePlaceholder(`<img src="${url}" alt="${altText}">`);
    }
  );

  // Links: [label](url)
  text = text.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
    function (_fullMatch, label: string, url: string) {
      if (!isSafeUrl(url)) {
        return label;
      }
      return savePlaceholder(`<a href="${url}">${label}</a>`);
    }
  );
  // Emphasis and strikethrough.
  text = text.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  text = text.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  text = text.replace(/~~(.+?)~~/g, "<del>$1</del>");
  text = text.replace(/(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)/g, "<em>$1</em>");
  text = text.replace(
    /(?<![a-zA-Z0-9])_(?!\s)(.+?)(?<!\s)_(?![a-zA-Z0-9])/g,
    "<em>$1</em>"
  );

  // Restore placeholders.
  for (let index = 0; index < placeholders.length; index++) {
    const token = `\u0000P${index}\u0000`;
    text = text.replace(token, function () {
      return placeholders[index];
    });
  }
  return text;
}
export function splitTableRow(rowLine: string): string[] {
  let trimmed = rowLine.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|")) {
    trimmed = trimmed.slice(0, -1);
  }
  const rawCells = trimmed.split("|");
  const cells: string[] = [];
  for (let index = 0; index < rawCells.length; index++) {
    cells.push(rawCells[index].trim());
  }
  return cells;
}
export function renderProseToHtml(
  markdown: string,
  usedHeadingIds: Map<string, number>
): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const output: string[] = [];
  let lineIndex = 0;

  function isTableSeparator(line: string): boolean {
    const trimmed = line.trim();
    return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
  }

  function isHorizontalRule(line: string): boolean {
    return /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line);
  }

  function isListLine(
    line: string
  ): { ordered: boolean; indent: number; content: string } | null {
    const unorderedMatch = /^(\s*)[-*+]\s+(.*)$/.exec(line);
    if (unorderedMatch) {
      return {
        ordered: false,
        indent: unorderedMatch[1].length,
        content: unorderedMatch[2]
      };
    }
    const orderedMatch = /^(\s*)\d+\.\s+(.*)$/.exec(line);
    if (orderedMatch) {
      return {
        ordered: true,
        indent: orderedMatch[1].length,
        content: orderedMatch[2]
      };
    }
    return null;
  }

  function isBlockStart(index: number): boolean {
    const line = lines[index];
    if (line.trim().length === 0) {
      return true;
    }
    if (/^#{1,6}\s+/.test(line)) {
      return true;
    }
    if (/^\s*>/.test(line)) {
      return true;
    }
    if (isHorizontalRule(line)) {
      return true;
    }
    if (isListLine(line) !== null) {
      return true;
    }
    if (
      index + 1 < lines.length &&
      line.includes("|") &&
      isTableSeparator(lines[index + 1])
    ) {
      return true;
    }
    return false;
  }

  function consumeList(baseIndent: number, ordered: boolean): string {
    const tagName = ordered ? "ol" : "ul";
    const items: string[] = [];
    while (lineIndex < lines.length) {
      const currentLine = lines[lineIndex];
      if (currentLine.trim().length === 0) {
        break;
      }
      const listInfo = isListLine(currentLine);
      if (listInfo === null) {
        break;
      }
      if (listInfo.indent < baseIndent) {
        break;
      }
      if (listInfo.indent === baseIndent && listInfo.ordered !== ordered) {
        break;
      }
      if (listInfo.indent > baseIndent) {
        const nestedHtml = consumeList(listInfo.indent, listInfo.ordered);
        if (items.length > 0) {
          items[items.length - 1] = items[items.length - 1].replace(
            /<\/li>$/,
            `${nestedHtml}</li>`
          );
        } else {
          items.push(`<li>${nestedHtml}</li>`);
        }
        continue;
      }
      lineIndex += 1;
      const itemParts: string[] = [renderInlineMarkdown(listInfo.content)];
      const nestedLists: string[] = [];
      while (lineIndex < lines.length) {
        const nextLine = lines[lineIndex];
        if (nextLine.trim().length === 0) {
          break;
        }
        const nextListInfo = isListLine(nextLine);
        if (nextListInfo !== null) {
          if (nextListInfo.indent > baseIndent) {
            nestedLists.push(
              consumeList(nextListInfo.indent, nextListInfo.ordered)
            );
          }
          break;
        }
        itemParts.push(renderInlineMarkdown(nextLine.trim()));
        lineIndex += 1;
      }
      items.push(`<li>${itemParts.join(" ")}${nestedLists.join("")}</li>`);
    }
    return `<${tagName}>${items.join("")}</${tagName}>`;
  }

  while (lineIndex < lines.length) {
    const currentLine = lines[lineIndex];
    if (currentLine.trim().length === 0) {
      lineIndex += 1;
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.*?)(?:\s+#+\s*)?$/.exec(currentLine);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const headingHtml = renderInlineMarkdown(headingMatch[2].trim());
      const headingId = slugifyHeading(headingHtml, usedHeadingIds);
      output.push(
        `<h${level} id="${escapeHtml(headingId)}">${headingHtml}</h${level}>`
      );
      lineIndex += 1;
      continue;
    }

    if (isHorizontalRule(currentLine)) {
      output.push("<hr>");
      lineIndex += 1;
      continue;
    }

    if (/^\s*>/.test(currentLine)) {
      const quoteLines: string[] = [];
      while (lineIndex < lines.length && /^\s*>/.test(lines[lineIndex])) {
        quoteLines.push(lines[lineIndex].replace(/^\s*>\s?/, ""));
        lineIndex += 1;
      }
      const innerHtml = renderProseToHtml(quoteLines.join("\n"), usedHeadingIds);
      output.push(`<blockquote>${innerHtml}</blockquote>`);
      continue;
    }

    if (
      lineIndex + 1 < lines.length &&
      currentLine.includes("|") &&
      isTableSeparator(lines[lineIndex + 1])
    ) {
      const headerCells = splitTableRow(currentLine);
      const headerParts: string[] = [];
      for (let columnIndex = 0; columnIndex < headerCells.length; columnIndex++) {
        headerParts.push(`<th>${renderInlineMarkdown(headerCells[columnIndex])}</th>`);
      }
      lineIndex += 2;
      const bodyRows: string[] = [];
      while (
        lineIndex < lines.length &&
        lines[lineIndex].trim().length > 0 &&
        lines[lineIndex].includes("|")
      ) {
        const rowCells = splitTableRow(lines[lineIndex]);
        const cellParts: string[] = [];
        for (let columnIndex = 0; columnIndex < rowCells.length; columnIndex++) {
          cellParts.push(`<td>${renderInlineMarkdown(rowCells[columnIndex])}</td>`);
        }
        bodyRows.push(`<tr>${cellParts.join("")}</tr>`);
        lineIndex += 1;
      }
      output.push(
        `<table><thead><tr>${headerParts.join("")}</tr></thead><tbody>${bodyRows.join("")}</tbody></table>`
      );
      continue;
    }

    const listInfo = isListLine(currentLine);
    if (listInfo !== null) {
      output.push(consumeList(listInfo.indent, listInfo.ordered));
      continue;
    }

    const paragraphLines: string[] = [];
    while (lineIndex < lines.length && !isBlockStart(lineIndex)) {
      paragraphLines.push(lines[lineIndex].trim());
      lineIndex += 1;
    }
    if (paragraphLines.length > 0) {
      output.push(`<p>${renderInlineMarkdown(paragraphLines.join(" "))}</p>`);
    }
  }

  return output.join("\n");
}
export function renderCodeContent(rawContent: string): string {
  let html = "";
  let lastIndex = 0;
  for (const reference of findBlockReferences(rawContent)) {
    const beforeText = rawContent.slice(lastIndex, reference.index);
    if (beforeText.length > 0) {
      html += escapeHtml(beforeText);
    }
    if (reference.escaped) {
      html += escapeHtml(reference.fullMatch.slice(1));
    } else {
      const fullReference = reference.fullMatch.slice(reference.backslashes.length);
      const referenceId = escapeHtml(toHtmlId(reference.name));
      html += `</code><code class="cb-reference"><a href="#${referenceId}">${escapeHtml(fullReference)}</a></code><code class="cb-content">`;
    }
    lastIndex = reference.index + reference.length;
  }
  const remainder = rawContent.slice(lastIndex);
  if (remainder.length > 0) {
    html += escapeHtml(remainder);
  }
  return html;
}
export function weaveBlocks(blocks: WeaveBlock[]): {
  html: string;
  missingReferences: string[];
} {
  const referenceLists = new Map<string, Set<string>>();
  const missingReferences: string[] = [];

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.kind === "code" && block.name.length > 0) {
      if (!referenceLists.has(block.name)) {
        referenceLists.set(block.name, new Set<string>());
      }
    }
  }
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.kind !== "code") {
      continue;
    }
    for (const reference of findBlockReferences(block.content)) {
      if (reference.escaped || reference.name.length === 0) {
        continue;
      }
      const callers = referenceLists.get(reference.name);
      if (callers !== undefined) {
        if (block.name.length > 0) {
          callers.add(block.name);
        }
      } else {
        missingReferences.push(reference.name);
      }
    }
  }

  const usedHeadingIds = new Map<string, number>();
  let generatedHtml = "";

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.kind === "prose") {
      generatedHtml += renderProseToHtml(block.content, usedHeadingIds);
      continue;
    }

    const trimmedLanguage = block.language.trim();
    const languageClass =
      trimmedLanguage.length > 0
        ? ` language-${escapeHtml(trimmedLanguage)}`
        : "";
    const escapedCode = renderCodeContent(block.content);

    if (block.name.length > 0) {
      const normalizedId = escapeHtml(toHtmlId(block.name));
      generatedHtml += `<div class="code-block${languageClass}" id="${normalizedId}">`;
      generatedHtml += `<header class="block-title"><a href="#${normalizedId}">${escapeHtml(block.name)}</a></header>`;
      generatedHtml += `<pre><code class="cb-content">${escapedCode}</code></pre>`;
      const callers = referenceLists.get(block.name);
      if (callers !== undefined && callers.size > 0) {
        generatedHtml += `<footer class="used-by">Used by `;
        for (const callerName of callers) {
          const callerId = escapeHtml(toHtmlId(callerName));
          generatedHtml += `<a href="#${callerId}">${escapeHtml(callerName)}</a> `;
        }
        generatedHtml += `</footer>`;
      }
      generatedHtml += `</div>`;
    } else {
      generatedHtml += `<div class="code-block${languageClass}">`;
      generatedHtml += `<pre><code class="cb-content">${escapedCode}</code></pre>`;
      generatedHtml += `</div>`;
    }
  }

  return {
    html: generatedHtml,
    missingReferences
  };
}
export function buildToc(weavedHtml: string): string {
  const tocEntryPattern = /<h([1-6]) id="([^"]*)">(.*?)<\/h[1-6]>/g;
  const linkTagPattern = /<\/?a\b[^>]*>/g;
  const levels: number[] = [];
  let result = "";
  let match: RegExpExecArray | null;
  while ((match = tocEntryPattern.exec(weavedHtml)) !== null) {
    const level = parseInt(match[1], 10);
    if (levels.length === 0 || level > levels[levels.length - 1]) {
      if (levels.length === 0) {
        result += `<ol class="toc">`;
      } else {
        result += `<ol>`;
      }
      levels.push(level);
    } else {
      while (levels.length > 1 && levels[levels.length - 2] >= level) {
        result += `</li></ol>`;
        levels.pop();
      }
      result += `</li>`;
      levels[levels.length - 1] = level;
    }
    const headingText = match[3].replace(linkTagPattern, "");
    result += `<li><a href="#${match[2]}">${headingText}</a>`;
  }
  for (let index = 0; index < levels.length; index++) {
    result += `</li></ol>`;
  }
  return result;
}
export function buildBlockIndex(weavedHtml: string): string {
  const codeBlockEntryPattern = /<header class="block-title"><a href="#(.*?)">(.*?)<\/a><\/header>/g;
  let result = `<ul class="block-index">`;
  let match: RegExpExecArray | null;
  while ((match = codeBlockEntryPattern.exec(weavedHtml)) !== null) {
    result += `<li><a href="#${match[1]}">${match[2]}</a></li>`;
  }
  result += `</ul>`;
  return result;
}
export function applyHtmlTemplate(
  weavedHtml: string,
  inputTemplate: string,
  title: string
): string {
  let templateToUse = DEFAULT_WEAVE_TEMPLATE;
  if (inputTemplate.trim().length > 0) {
    templateToUse = inputTemplate;
  }

  const escapedTitle = escapeHtml(title);
  const tocHtml = buildToc(weavedHtml);
  const indexHtml = buildBlockIndex(weavedHtml);

  let output = templateToUse;
  output = output.replaceAll("<!-- TITLE -->", function () {
    return escapedTitle;
  });
  output = output.replaceAll("<!-- TOC -->", function () {
    return tocHtml;
  });
  output = output.replaceAll("<!-- INDEX -->", function () {
    return indexHtml;
  });
  output = output.replaceAll("<!-- BODY -->", function () {
    return weavedHtml;
  });
  return output;
}
export function weaveNotebookCells(
  cells: readonly Cell[],
  template: string,
  title: string
): { html: string; missing: string[] } {
  const blocks: WeaveBlock[] = [];
  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index];
    if (cell.kind === CellKind.Markup) {
      blocks.push({
        kind: "prose",
        content: cell.document.getText(),
        name: "",
        language: ""
      });
    } else {
      const name = getCellTitle(cell) ?? "";
      const language = formatFenceLanguage(cell.document.languageId);
      blocks.push({
        kind: "code",
        content: cell.document.getText(),
        name,
        language
      });
    }
  }
  const woven = weaveBlocks(blocks);
  return {
    html: applyHtmlTemplate(woven.html, template, title),
    missing: Array.from(new Set(woven.missingReferences))
  };
}
const MCP_PROTOCOLS = ["2025-06-18", "2025-11-25"];

const mcpString = { type: "string" };
const mcpTool = (
  name: string,
  description: string,
  properties: object,
  required: string[]
) => ({
  name,
  description,
  inputSchema: {
    type: "object",
    properties: { ...properties, notebook: mcpString },
    required
  }
});
const MCP_TOOLS = [
  mcpTool(
    "get_cursor",
    'Get the block under the user\'s cursor and the selection, with line numbers in the .md file as it would be saved. Call this first when the user says "this" or "here". Editor selection notes for notebooks have cell-relative line numbers',
    {},
    []
  ),
  mcpTool(
    "list_blocks",
    "List the named code blocks of an open notebook",
    {},
    []
  ),
  mcpTool(
    "read_block",
    "Read the code of a named block",
    { name: mcpString },
    ["name"]
  ),
  mcpTool(
    "edit_block",
    "Replace the code of a named block. The notebook is left unsaved",
    { name: mcpString, code: mcpString },
    ["name", "code"]
  ),
  mcpTool(
    "create_block",
    "Create a named block below the block called `after`, or at the end. The notebook is left unsaved",
    { name: mcpString, code: mcpString, language: mcpString, after: mcpString },
    ["name", "code", "language"]
  )
];

export type McpOutcome<C> =
  | { reply: string }
  | { reply: string; insertAt: number; name: string; languageId: string; code: string }
  | { reply: string; replace: C; code: string };

function mcpCheckCode(code: unknown): string {
  if (typeof code !== "string") {
    throw new Error(`"code" must be a string`);
  }
  if (/^```/m.test(code)) {
    throw new Error("A line starting with ``` would break the notebook file");
  }
  return code;
}
export function mcpPick(openPaths: string[], wanted?: string): number {
  const matching = wanted
    ? openPaths.filter((openPath) => openPath === wanted)
    : openPaths;
  if (matching.length === 1) {
    return openPaths.indexOf(matching[0]);
  }
  throw new Error(
    `Pass "notebook" as one of the open notebooks: ${JSON.stringify(openPaths)}`
  );
}
export function mcpDescribeCursor(
  cell: Cell,
  notebook: string,
  selection: { startLine: number; endLine: number; text: string } | null
): string {
  return JSON.stringify({
    notebook,
    name: getCellTitle(cell),
    language: cell.document.languageId,
    selection,
    code: cell.document.getText()
  });
}
export function mcpRun<C extends Cell>(
  notebook: Notebook<C>,
  tool: string,
  args: any
): McpOutcome<C> {
  if (tool === "list_blocks") {
    const blockSummaries = getNamedCodeCells(notebook).map((entry) => ({
      name: entry.title,
      language: entry.cell.document.languageId
    }));
    return { reply: JSON.stringify(blockSummaries) };
  }

  const name = args.name;
  if (typeof name !== "string" || !name.trim() || name !== name.trim()) {
    throw new Error(`"name" must be a non-empty, trimmed string`);
  }

  const cell = findNamedCell(notebook, name);

  if (tool === "create_block") {
    const nameError = validateNewBlockName(notebook, name, {
      rejectParentPath: true
    });
    if (nameError) {
      throw new Error(nameError);
    }
    if (typeof args.language !== "string" || !/^[\w+#.-]+$/.test(args.language)) {
      throw new Error(`"language" must be a language id such as "c"`);
    }
    let insertIndex = notebook.getCells().length;
    if (args.after !== undefined) {
      const precedingCell = findNamedCell(notebook, args.after);
      if (!precedingCell) {
        throw new Error(`No block named "${args.after}"`);
      }
      insertIndex = precedingCell.index + 1;
    }
    return {
      reply: `Created "${name}"`,
      insertAt: insertIndex,
      name,
      languageId: args.language,
      code: mcpCheckCode(args.code)
    };
  }

  if (!cell) {
    throw new Error(`No block named "${name}"`);
  }

  if (tool === "read_block") {
    return { reply: cell.document.getText() };
  }

  if (tool === "edit_block") {
    return {
      reply: `Edited "${name}"`,
      replace: cell,
      code: mcpCheckCode(args.code)
    };
  }

  throw new Error(`Unknown tool "${tool}"`);
}
export function mcpAnswer(message: any): object | undefined {
  const { id, method, params } = message;
  const buildSuccessResponse = (result: object) => ({
    jsonrpc: "2.0",
    id,
    result
  });
  if (method === "initialize") {
    const protocolVersion = MCP_PROTOCOLS.includes(params?.protocolVersion)
      ? params.protocolVersion
      : MCP_PROTOCOLS[0];
    return buildSuccessResponse({
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "slopunslop", version: "0.0.1" }
    });
  }
  if (method === "ping") {
    return buildSuccessResponse({});
  }
  if (method === "tools/list") {
    return buildSuccessResponse({ tools: MCP_TOOLS });
  }
  if (method === "tools/call") {
    return undefined; // this one needs the editor
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Method not found" }
  };
}
export function mcpToolResult(id: unknown, text: string, isError: boolean): object {
  const result: any = { content: [{ type: "text", text }] };
  if (isError) {
    result.isError = true;
  }
  return { jsonrpc: "2.0", id, result };
}