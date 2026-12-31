// tangled from docs/slopunslop.md
import * as core from "./core";

interface SourceCell {
  readonly notebook: SourceNotebook;
  readonly index: number;
  readonly kind: number;
  readonly at: core.ParsedCell;
  readonly document: { readonly languageId: string; getText(): string };
  readonly metadata: { readonly title?: string };
}
class SourceNotebook implements core.Notebook<SourceCell> {
  readonly cells: SourceCell[];
  private callerIndex?: Map<string, SourceCell[]>;
  private tangles = new Map<SourceCell, core.TangleResult<SourceCell>>();
  private sizes = new Map<SourceCell, number>();

  constructor(readonly source: string) {
    this.cells = core.parseCells(source).map((at, index) => ({
      notebook: this,
      index,
      kind: at.kind,
      at,
      document: { languageId: at.languageId, getText: () => at.text },
      metadata: { title: at.title }
    }));
  }

  getCells(): readonly SourceCell[] {
    return this.cells;
  }

  callersOf(cell: SourceCell): SourceCell[] {
    if (!this.callerIndex) {
      this.callerIndex = new Map();
      for (const caller of this.cells) {
        if (caller.kind !== core.CellKind.Code) {
          continue;
        }
        for (const reference of core.findBlockReferences(caller.at.text)) {
          if (reference.escaped) {
            continue;
          }
          const callers = this.callerIndex.get(reference.name) ?? [];
          if (!callers.includes(caller)) {
            callers.push(caller);
          }
          this.callerIndex.set(reference.name, callers);
        }
      }
    }
    const callers = this.callerIndex.get(cell.at.title ?? "") ?? [];
    return callers.filter((caller) => caller !== cell);
  }

  tangle(cell: SourceCell): core.TangleResult<SourceCell> {
    let result = this.tangles.get(cell);
    if (!result) {
      result = core.tangleBlock(cell, new Set());
      this.tangles.set(cell, result);
    }
    return result;
  }

  tangledSize(cell: SourceCell): number {
    const known = this.sizes.get(cell);
    if (known !== undefined) {
      return known;
    }
    this.sizes.set(cell, 0); // a cycle tangles to nothing
    let size = cell.at.text.length;
    for (const reference of core.findBlockReferences(cell.at.text)) {
      const used = reference.escaped
        ? undefined
        : core.findNamedCell(this, reference.name);
      if (used) {
        size += this.tangledSize(used);
      }
    }
    this.sizes.set(cell, size);
    return size;
  }
}
interface TextEdit {
  start: number;
  end: number;
  text: string;
}

export function openSource(source: string): SourceNotebook {
  return new SourceNotebook(source);
}
export function describe(notebook: SourceNotebook): string {
  const cells = notebook.cells.map((cell) => {
    const isCode = cell.kind === core.CellKind.Code;
    return {
      code: isCode,
      title: cell.at.title,
      label: core.getCellDisplayName(cell),
      languageId: cell.at.languageId,
      start: cell.at.start,
      end: cell.at.end,
      textStart: cell.at.textStart,
      textEnd: cell.at.textEnd,
      usedIn: isCode && cell.at.title
        ? notebook.callersOf(cell).map((caller) => caller.index)
        : [],
      references: isCode ? core
        .findBlockReferences(cell.at.text)
        .filter((reference) => !reference.escaped)
        .map((reference) => ({
          name: reference.name,
          start: cell.at.textStart + reference.index,
          end: cell.at.textStart + reference.index + reference.length,
          target: core.findNamedCell(notebook, reference.name)?.index ?? -1
        })) : []
    };
  });
  return JSON.stringify(cells);
}
export function completeName(
  notebook: SourceNotebook,
  linePrefix: string
): string | null {
  const completion = core.completeBlockName(notebook, linePrefix);
  return completion ? JSON.stringify(completion) : null;
}
const MAX_CONTEXT = 2_000_000;

function contextFor(
  notebook: SourceNotebook,
  cell: SourceCell,
  budget: number,
  focused: boolean
): core.TangleResult<SourceCell> | undefined {
  const root = core.findFileRootUncached(cell, (block) =>
    notebook.callersOf(block)
  );
  if (root) {
    const size = notebook.tangledSize(root);
    const copies = notebook.cells.length;
    if (size <= MAX_CONTEXT && (focused || size * copies <= budget)) {
      const whole = notebook.tangle(root);
      // a block that only a cycle leads to is not really in there
      if (whole.segments.some((segment) => segment.cell === cell)) {
        return whole;
      }
    }
  }
  if (notebook.tangledSize(cell) > MAX_CONTEXT) {
    return undefined;
  }
  return notebook.tangle(cell);
}
export function contextOf(
  notebook: SourceNotebook,
  index: number,
  budget: number,
  focused: boolean
): string | null {
  const cell = notebook.cells[index];
  const context = contextFor(notebook, cell, budget, focused);
  if (!context) {
    return null;
  }
  const pieces: Array<{ prefix: string; start: number; end: number }> = [];
  let tangledEnd = 0;
  let cellEnd = 0;
  for (const segment of context.segments) {
    if (segment.cell !== cell) {
      continue;
    }
    if (segment.cellOffset < cellEnd) {
      break; // it starts over: this is the second use
    }
    const length = segment.tangledEnd - segment.tangledStart;
    const start = cell.at.textStart + segment.cellOffset;
    const previous = pieces[pieces.length - 1];
    if (
      previous &&
      segment.tangledStart === tangledEnd &&
      previous.end === start
    ) {
      previous.end += length;
    } else {
      pieces.push({
        prefix: context.text.slice(tangledEnd, segment.tangledStart),
        start,
        end: start + length
      });
    }
    tangledEnd = segment.tangledEnd;
    cellEnd = segment.cellOffset + length;
  }
  if (pieces.length === 0) {
    return null;
  }
  // only a context that starts at a file is a complete program. without that,
  // "return outside a function" is not something worth complaining about
  const whole = context.segments[0].cell.at.title?.startsWith("/") ?? false;
  return JSON.stringify({ pieces, suffix: context.text.slice(tangledEnd), whole });
}
export function locate(
  notebook: SourceNotebook,
  index: number,
  budget: number,
  focused: boolean,
  tangledOffset: number
): number {
  const context = contextFor(notebook, notebook.cells[index], budget, focused);
  const found =
    context && core.mapTangledOffsetToCell(context.segments, tangledOffset);
  return found ? found.cell.at.textStart + found.offset : -1;
}
function answer(result: object): string {
  return JSON.stringify(result);
}
function inOrder(edits: TextEdit[]): TextEdit[] {
  return edits.sort((first, second) => first.start - second.start);
}
function replaceCode(cell: SourceCell, code: string): TextEdit {
  const at = cell.at;
  const hasLine = at.textEnd < at.end - "```".length;
  return {
    start: at.textStart,
    end: at.textEnd,
    text: hasLine || code === "" ? code : code + "\n"
  };
}
function insertFence(
  notebook: SourceNotebook,
  insertAt: number,
  name: string,
  languageId: string,
  code: string
): TextEdit {
  const fence = core
    .serializeCells([
      { kind: core.CellKind.Code, text: code, languageId, title: name }
    ])
    .trimEnd();
  const previous = notebook.cells[insertAt - 1];
  if (!previous) {
    return { start: 0, end: 0, text: fence + "\n" + (notebook.source ? "\n" : "") };
  }
  const atEnd = previous.at.end === notebook.source.length;
  return {
    start: previous.at.end,
    end: previous.at.end,
    text: "\n\n" + fence + (atEnd ? "\n" : "")
  };
}
function removal(notebook: SourceNotebook, cell: SourceCell): TextEdit {
  let { start, end } = cell.at;
  const { source } = notebook;
  if (source.slice(end).trim() === "") {
    while (start > 0 && source[start - 1] === "\n") {
      start -= 1;
    }
  } else {
    for (let count = 0; count < 2 && source[end] === "\n"; count++) {
      end += 1;
    }
  }
  return { start, end, text: "" };
}
export function checkName(
  notebook: SourceNotebook,
  name: string,
  index: number,
  emptyMessage: string
): string | null {
  const cell = notebook.cells[index];
  const problem = core.validateNewBlockName(notebook, name, {
    currentTitle: cell ? (cell.at.title ?? "") : undefined,
    currentCell: cell,
    emptyMessage: (cell && core.planRename(cell).emptyMessage) || emptyMessage
  });
  return problem ?? null;
}
export function createBlock(
  notebook: SourceNotebook,
  after: number,
  name: string
): string {
  const problem = core.validateNewBlockName(notebook, name, {
    emptyMessage: "The name is empty"
  });
  if (problem) {
    return answer({ problem });
  }
  const { languageId } = notebook.cells[after].at;
  return answer({
    edits: [insertFence(notebook, after + 1, name, languageId, "")]
  });
}
export function rename(
  notebook: SourceNotebook,
  index: number,
  newName: string
): string {
  const cell = notebook.cells[index];
  const title = newName.trim();
  const problem = checkName(notebook, title, index, "");
  if (problem) {
    return answer({ problem });
  }
  const plan = core.planRename(cell);
  const headerEnd = cell.at.textStart - 1;
  const edits = plan.references.map((reference) => {
    const start = reference.cell.at.textStart + reference.start + 2; // after the "@{"
    return { start, end: start + plan.currentTitle.length, text: title };
  });
  edits.push({
    start: cell.at.infoEnd,
    end: headerEnd,
    text: title ? " " + title : ""
  });
  return answer({
    edits: inOrder(edits),
    done: plan.references.length > 0 ? plan.done : ""
  });
}
export function merge(notebook: SourceNotebook, index: number): string {
  const plan = core.planMerge(notebook.cells[index]);
  if ("problem" in plan) {
    return answer(plan);
  }
  const callerStart = plan.caller.at.textStart;
  return answer({
    edits: inOrder([
      {
        start: callerStart + plan.start,
        end: callerStart + plan.end,
        text: plan.text
      },
      removal(notebook, plan.cell)
    ]),
    done: plan.done
  });
}
export function addCode(notebook: SourceNotebook, after: number): string {
  let languageId = "plaintext";
  for (const cell of notebook.cells.slice(0, after + 1)) {
    if (cell.kind === core.CellKind.Code) {
      languageId = cell.at.languageId;
    }
  }
  const edit = insertFence(notebook, after + 1, "", languageId, "");
  return answer({
    edits: [edit],
    caret: edit.start + edit.text.lastIndexOf("\n```")
  });
}
export function addProse(notebook: SourceNotebook, after: number): string {
  const cell = notebook.cells[after];
  if (!cell) {
    return answer({ edits: [{ start: 0, end: 0, text: "\n\n" }], caret: 0 });
  }
  const { end } = cell.at;
  return answer({ edits: [{ start: end, end, text: "\n\n" }], caret: end + 2 });
}
export function moveCell(
  notebook: SourceNotebook,
  index: number,
  by: number
): string {
  const cell = notebook.cells[index];
  const neighbor = notebook.cells[index + by];
  if (!cell) {
    return answer({ problem: "put the cursor in a cell." });
  }
  if (!neighbor) {
    return answer({ problem: `this is already the ${by < 0 ? "first" : "last"} cell.` });
  }
  const textOf = ({ at }: SourceCell) => notebook.source.slice(at.start, at.end);
  const swap = (from: SourceCell, to: SourceCell) => ({
    start: to.at.start,
    end: to.at.end,
    text: textOf(from)
  });
  const longer = textOf(neighbor).length - textOf(cell).length;
  return answer({
    edits: inOrder([swap(cell, neighbor), swap(neighbor, cell)]),
    caret: by < 0 ? neighbor.at.start : neighbor.at.start + longer
  });
}
export function deleteCell(notebook: SourceNotebook, index: number): string {
  const cell = notebook.cells[index];
  return answer(
    cell ? { edits: [removal(notebook, cell)] } : { problem: "put the cursor in a cell." }
  );
}
export function split(
  notebook: SourceNotebook,
  index: number,
  from: number,
  to: number,
  name: string,
  includeReference: boolean
): string {
  const cell = notebook.cells[index];
  if (!cell || cell.kind !== core.CellKind.Code) {
    return answer({ problem: "put the selection in a code block." });
  }
  const { text, textStart, textEnd } = cell.at;
  if (from < textStart || to > textEnd + 1) {
    return answer({ problem: "the selection goes past the end of the block." });
  }
  if (from >= to) {
    return answer({ problem: "select some lines first." });
  }
  const positionAt = (offset: number) => {
    const before = text.slice(0, offset - textStart).split("\n");
    return { line: before.length - 1, character: before[before.length - 1].length };
  };
  const plan = core.planSplit(
    text,
    core.getSelectedLineRange({ start: positionAt(from), end: positionAt(to) })
  );
  if ("problem" in plan) {
    return answer(plan);
  }
  if (name === "") {
    return answer({ edits: [] });
  }
  const title = name.trim();
  const problem = checkName(notebook, title, -1, "The name is empty");
  if (problem) {
    return answer({ problem });
  }
  const lines = text.split("\n");
  const lengthOf = (count: number) =>
    lines.slice(0, count).reduce((sum, line) => sum + line.length + 1, 0);
  const start = textStart + lengthOf(plan.first);
  const end = textStart + lengthOf(plan.last + 1) - 1;
  return answer({
    edits: [
      { start, end, text: includeReference ? `${plan.indent}@{${title}}` : "" },
      insertFence(notebook, index + 1, title, cell.at.languageId, plan.body)
    ]
  });
}
export function tangleFiles(notebook: SourceNotebook): string {
  return JSON.stringify(
    core.getFileRootCells(notebook).map(({ cell, title }) => ({
      title,
      text: notebook.tangle(cell).text
    }))
  );
}
export function proseHtml(notebook: SourceNotebook): string {
  const usedHeadingIds = new Map<string, number>();
  return JSON.stringify(
    notebook.cells.map((cell) =>
      cell.kind === core.CellKind.Code
        ? ""
        : core.renderProseToHtml(
            cell.at.text.replace(/^[ \t]*<!--[\s\S]*?-->[ \t]*$/gm, ""),
            usedHeadingIds
          )
    )
  );
}
export function weave(
  notebook: SourceNotebook,
  template: string,
  title: string
): string {
  return JSON.stringify(
    core.weaveNotebookCells(notebook.cells, template, title)
  );
}
function attempt(run: () => object): string {
  try {
    return JSON.stringify(run());
  } catch (error) {
    return JSON.stringify({ error: core.getErrorMessage(error) });
  }
}
export function mcpAnswer(message: string): string | null {
  const response = core.mcpAnswer(JSON.parse(message));
  return response ? JSON.stringify(response) : null;
}
export function mcpToolResult(id: string, text: string, isError: boolean): string {
  return JSON.stringify(core.mcpToolResult(JSON.parse(id), text, isError));
}
export function mcpPick(openPaths: string, wanted: string | null): string {
  return attempt(() => ({
    index: core.mcpPick(JSON.parse(openPaths), wanted ?? undefined)
  }));
}
export function mcpCursor(
  notebook: SourceNotebook,
  path: string,
  from: number,
  to: number
): string {
  return attempt(() => {
    const cell = notebook.cells.find(
      (candidate) => candidate.at.start <= from && from <= candidate.at.end
    );
    if (!cell || cell.kind !== core.CellKind.Code) {
      throw new Error("The cursor is not in a code block");
    }
    const { source } = notebook;
    const positionAt = (offset: number) => {
      const before = source.slice(0, offset).split("\n");
      return { line: before.length - 1, character: before[before.length - 1].length };
    };
    const range = core.getSelectedLineRange({
      start: positionAt(from),
      end: positionAt(to)
    });
    return {
      reply: core.mcpDescribeCursor(cell, path, {
        startLine: range.firstLine + 1,
        endLine: range.lastLine + 1,
        text: source.slice(from, to)
      })
    };
  });
}
export function mcpRun(
  notebook: SourceNotebook,
  tool: string,
  args: string
): string {
  return attempt(() => {
    const outcome = core.mcpRun(notebook, tool, JSON.parse(args));
    if ("insertAt" in outcome) {
      const { insertAt, name, languageId, code } = outcome;
      return {
        reply: outcome.reply,
        edits: [insertFence(notebook, insertAt, name, languageId, code)]
      };
    }
    if ("replace" in outcome) {
      return {
        reply: outcome.reply,
        edits: [replaceCode(outcome.replace, outcome.code)]
      };
    }
    return { reply: outcome.reply, edits: [] };
  });
}