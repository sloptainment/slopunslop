import * as vscode from "vscode";
import * as childProcess from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as http from "http";
import * as crypto from "crypto";

type CellMetadata = {
    title?: string
} | undefined;
function getCellTitle(
  cell: vscode.NotebookCell | vscode.NotebookCellData
): string | undefined {
  const metadata = cell.metadata as CellMetadata;
  return metadata?.title;
}
function getCellDisplayName(cell: vscode.NotebookCell): string {
  const title = getCellTitle(cell);
  if (title) {
    return title;
  }
  return `cell ${cell.index + 1}`;
}
function formatFenceLanguage(languageId: string): string {
  if (languageId === "plaintext") {
    return "";
  }
  return languageId;
}
function pushMarkupCellIfNotEmpty(
  cells: vscode.NotebookCellData[],
  text: string
): void {
  const trimmedText = text.trim();
  if (trimmedText.length > 0) {
    cells.push(
      new vscode.NotebookCellData(
        vscode.NotebookCellKind.Markup,
        trimmedText,
        "markdown"
      )
    );
  }
}
class MarkdownNotebookSerializer implements vscode.NotebookSerializer {
  deserializeNotebook(content: Uint8Array): vscode.NotebookData {
    const source = new TextDecoder().decode(content);
    const cells: vscode.NotebookCellData[] = [];
    let lastIndex = 0;

    const fence = /^```(\S*)[ \t]*([^\n]*)\n([\s\S]*?)^```$/gm;

    for (const match of source.matchAll(fence)) {
      pushMarkupCellIfNotEmpty(cells, source.slice(lastIndex, match.index));
      const [, language, title, code] = match;
      const cell = new vscode.NotebookCellData(
        vscode.NotebookCellKind.Code,
        code.replace(/\n$/, ""),
        language || "plaintext"
      );
      if (title) {
        cell.metadata = { title };
      }
      cells.push(cell);
      lastIndex = match.index + match[0].length;
    }
    pushMarkupCellIfNotEmpty(cells, source.slice(lastIndex));

    return new vscode.NotebookData(cells);
  }

  serializeNotebook(data: vscode.NotebookData): Uint8Array {
    const parts = data.cells.map((cell) => {
      if (cell.kind === vscode.NotebookCellKind.Markup) {
        return cell.value;
      }

      // code blocks
      const title = getCellTitle(cell);
      const language = formatFenceLanguage(cell.languageId);
      const titleSuffix = title ? " " + title : "";

      return `\`\`\`${language}${titleSuffix}\n${cell.value}\n\`\`\``;
    });

    return new TextEncoder().encode(parts.join("\n\n") + "\n");
  }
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
function findBlockReferences(text: string): BlockReferenceMatch[] {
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
class BlockRefLinkProvider implements vscode.DocumentLinkProvider {
  provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    const owningCell = findOwningCell(document);
    if (!owningCell) {
      return [];
    }
    const notebook = owningCell.notebook;
    const fromIndex = owningCell.index;

    const links: vscode.DocumentLink[] = [];
    const text = document.getText();
    for (const reference of findBlockReferences(text)) {
      if (reference.escaped) {
        continue;
      }
      const start = document.positionAt(reference.index);
      const end = document.positionAt(reference.index + reference.length);
      const encodedArgs = encodeURIComponent(
        JSON.stringify([notebook.uri.toString(), reference.name, fromIndex])
      );
      const link = new vscode.DocumentLink(
        new vscode.Range(start, end),
        vscode.Uri.parse("command:" + "notebook.markdown.revealBlock" + "?" + encodedArgs)
      );
      link.tooltip = `Go to "${reference.name}"`;
      links.push(link);
    }
    return links;
  }
}
interface TangleSegment {
  tangledStart: number;
  tangledEnd: number;
  cell: vscode.NotebookCell;
  cellOffset: number;
}
interface TangleResult {
  text: string;
  segments: TangleSegment[];
}
const jupyterOutputs = new Map<string, string>();
interface JupyterRunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}
interface ExpandExecutionOptions {
  executeJupyter: boolean;
  cwd: string;
  token?: vscode.CancellationToken;
}
function isJupyterBlock(name: string | undefined): boolean {
  if (!name) {
    return false;
  }
  return name.startsWith("!");
}
function hasJupyterBlocks(notebook: vscode.NotebookDocument): boolean {
  for (const entry of getNamedCodeCells(notebook)) {
    if (isJupyterBlock(entry.title)) {
      return true;
    }
  }
  return false;
}
function scriptCwdForNotebook(
  notebook: vscode.NotebookDocument,
  overrideCwd?: string
): string {
  if (overrideCwd) {
    return overrideCwd;
  }
  if (notebook.uri.scheme === "file") {
    return path.dirname(notebook.uri.fsPath);
  }
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length > 0) {
    return folders[0].uri.fsPath;
  }
  return os.tmpdir();
}
function clearJupyterOutputsForNotebook(
  notebook: vscode.NotebookDocument
): void {
  for (const cell of notebook.getCells()) {
    jupyterOutputs.delete(cell.document.uri.toString());
  }
}
function parseHashbang(
  code: string,
  platform: NodeJS.Platform
): { command: string; args: string[] } {
  const trimmed = code.trim();
  if (!trimmed.startsWith("#!")) {
    throw new Error("Missing #! line at start of ! block.");
  }

  const newlineIndex = trimmed.indexOf("\n");
  let firstLine = trimmed;
  if (newlineIndex !== -1) {
    firstLine = trimmed.slice(0, newlineIndex);
  }
  const hashbang = firstLine.slice(2).trim();
  if (hashbang.length === 0) {
    throw new Error("Missing interpreter after #!.");
  }

  // Match Linux / NailIt semantics: interpreter plus at most one argument.
  const words: string[] = [];
  const spaceMatch = /[ \t]+/.exec(hashbang);
  if (spaceMatch) {
    words.push(hashbang.slice(0, spaceMatch.index));
    words.push(hashbang.slice(spaceMatch.index + spaceMatch[0].length));
  } else {
    words.push(hashbang);
  }

  if (platform === "win32") {
    if (
      words.length === 2 &&
      path.win32.basename(words[0]) === "env" &&
      !words[1].startsWith("-")
    ) {
      words.shift();
    }
    words[0] = path.win32.basename(words[0]);
  } else if (!words[0].includes("/")) {
    // A kernel hashbang never searches PATH, so pin bare names to CWD.
    words[0] = "./" + words[0];
  }

  return {
    command: words[0],
    args: words.slice(1)
  };
}
async function runJupyterScript(
  code: string,
  cwd: string,
  token?: vscode.CancellationToken
): Promise<JupyterRunResult> {
  if (token?.isCancellationRequested) {
    throw new Error("Execution cancelled.");
  }

  const parsed = parseHashbang(code, process.platform);
  const trimmed = code.trim();
  const randomTag = crypto.randomBytes(6).toString("hex");
  const scriptPath = path.join(os.tmpdir(), `slopunslop_${randomTag}`);
  fs.writeFileSync(scriptPath, trimmed + "\n", { mode: 0o600 });

  try {
    return await new Promise<JupyterRunResult>((resolve, reject) => {
      const child = childProcess.spawn(
        parsed.command,
        [...parsed.args, scriptPath],
        {
          cwd,
          stdio: ["ignore", "pipe", "pipe"]
        }
      );

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let settled = false;
      let cancelSubscription: vscode.Disposable | undefined;

      const finish = (callback: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        cancelSubscription?.dispose();
        callback();
      };

      if (token) {
        cancelSubscription = token.onCancellationRequested(() => {
          child.kill();
          finish(() => {
            reject(new Error("Execution cancelled."));
          });
        });
      }

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutChunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrChunks.push(chunk);
      });
      child.on("error", (error: Error) => {
        finish(() => {
          reject(error);
        });
      });
      child.on("close", (exitCode: number | null) => {
        const stdout = Buffer.concat(stdoutChunks).toString("utf8");
        const stderr = Buffer.concat(stderrChunks).toString("utf8");
        let resolvedCode = 1;
        if (exitCode !== null) {
          resolvedCode = exitCode;
        }
        finish(() => {
          resolve({ stdout, stderr, exitCode: resolvedCode });
        });
      });
    });
  } finally {
    try {
      fs.rmSync(scriptPath, { force: true });
    } catch {
    }
  }
}
async function execJupyterOrThrow(
  code: string,
  cwd: string,
  token?: vscode.CancellationToken
): Promise<string> {
  const runResult = await runJupyterScript(code, cwd, token);
  if (runResult.exitCode !== 0) {
    let detail = `Script exited with code ${runResult.exitCode}`;
    const trimmedError = runResult.stderr.trim();
    if (trimmedError.length > 0) {
      detail += `: ${trimmedError}`;
    }
    throw new Error(detail);
  }
  return runResult.stdout;
}
async function expandBlockContent(
  content: string,
  lookupBlock: (name: string) => string | undefined,
  ancestors: Set<string>,
  options: ExpandExecutionOptions
): Promise<string> {
  let text = "";
  let lastIndex = 0;

  for (const reference of findBlockReferences(content)) {
    if (options.token?.isCancellationRequested) {
      throw new Error("Execution cancelled.");
    }

    text += content.slice(lastIndex, reference.index);

    if (reference.escaped) {
      text += reference.fullMatch.slice(1);
      lastIndex = reference.index + reference.length;
      continue;
    }

    const indent = getLineIndentAt(content, reference.index);
    const referencedText = lookupBlock(reference.name);
    if (referencedText === undefined) {
      text += reference.fullMatch;
      lastIndex = reference.index + reference.length;
      continue;
    }

    if (!ancestors.has(reference.name)) {
      const nextAncestors = new Set(ancestors);
      nextAncestors.add(reference.name);

      let expanded = await expandBlockContent(
        referencedText,
        lookupBlock,
        nextAncestors,
        options
      );
      if (options.executeJupyter && isJupyterBlock(reference.name)) {
        expanded = await execJupyterOrThrow(
          expanded,
          options.cwd,
          options.token
        );
      }
      text += indentMultilineText(expanded.trimEnd(), indent);
    }

    lastIndex = reference.index + reference.length;
  }

  text += content.slice(lastIndex);
  return text;
}
async function executeNotebookCells(
  cells: vscode.NotebookCell[],
  notebook: vscode.NotebookDocument,
  controller: vscode.NotebookController,
  refreshTangles: (notebook: vscode.NotebookDocument) => void
): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    vscode.window.showWarningMessage(
      "Program Notebook: trust this workspace before running ! blocks."
    );
    return;
  }

  const isBatch = cells.length > 1;
  const scriptCwd = scriptCwdForNotebook(notebook);
  const lookupBlock = (name: string): string | undefined => {
    const foundCell = findNamedCell(notebook, name);
    if (!foundCell) {
      return undefined;
    }
    return foundCell.document.getText();
  };

  for (const cell of cells) {
    const title = getCellTitle(cell);
    if (!isJupyterBlock(title)) {
      if (!isBatch) {
        vscode.window.showInformationMessage(
          "Program Notebook: only blocks whose title starts with ! can be executed."
        );
      }
      continue;
    }

    const execution = controller.createNotebookCellExecution(cell);
    execution.start(Date.now());
    const cellKey = cell.document.uri.toString();

    try {
      const expandedCode = await expandBlockContent(
        cell.document.getText(),
        lookupBlock,
        new Set([title!]),
        {
          executeJupyter: true,
          cwd: scriptCwd,
          token: execution.token
        }
      );
      const runResult = await runJupyterScript(
        expandedCode,
        scriptCwd,
        execution.token
      );

      const outputItems: vscode.NotebookCellOutputItem[] = [];
      if (runResult.stdout.length > 0) {
        outputItems.push(vscode.NotebookCellOutputItem.stdout(runResult.stdout));
      }
      if (runResult.stderr.length > 0) {
        outputItems.push(vscode.NotebookCellOutputItem.stderr(runResult.stderr));
      }
      if (runResult.exitCode !== 0 && runResult.stderr.length === 0) {
        outputItems.push(
          vscode.NotebookCellOutputItem.stderr(
            `Script exited with code ${runResult.exitCode}\n`
          )
        );
      }

      if (outputItems.length > 0) {
        await execution.replaceOutput([
          new vscode.NotebookCellOutput(outputItems)
        ]);
      } else {
        await execution.clearOutput();
      }

      if (runResult.exitCode === 0) {
        jupyterOutputs.set(cellKey, runResult.stdout);
        execution.end(true, Date.now());
      } else {
        jupyterOutputs.delete(cellKey);
        execution.end(false, Date.now());
      }
      refreshTangles(notebook);
    } catch (error) {
      if (execution.token.isCancellationRequested) {
        execution.end(undefined, Date.now());
        break;
      }
      let thrownError: Error;
      if (error instanceof Error) {
        thrownError = error;
      } else {
        thrownError = new Error(getErrorMessage(error));
      }
      await execution.replaceOutput([
        new vscode.NotebookCellOutput([
          vscode.NotebookCellOutputItem.error(thrownError)
        ])
      ]);
      jupyterOutputs.delete(cellKey);
      execution.end(false, Date.now());
      refreshTangles(notebook);
    }
  }
}
function findNamedCell(
  notebook: vscode.NotebookDocument,
  name: string
): vscode.NotebookCell | undefined {
  for (const entry of getNamedCodeCells(notebook)) {
    if (entry.title === name) {
      return entry.cell;
    }
  }
  return undefined;
}
function referencers(cell: vscode.NotebookCell): vscode.NotebookCell[] {
  const title = getCellTitle(cell);
  if (!title) {
    return [];
  }

  const result: vscode.NotebookCell[] = [];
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
const fileRootCache = new Map<
  vscode.NotebookCell,
  vscode.NotebookCell | undefined
>();
function findFileRoot(
  cell: vscode.NotebookCell
): vscode.NotebookCell | undefined {
  if (fileRootCache.has(cell)) {
    return fileRootCache.get(cell);
  }
  const root = findFileRootUncached(cell);
  fileRootCache.set(cell, root);
  return root;
}
function findFileRootUncached(
  cell: vscode.NotebookCell
): vscode.NotebookCell | undefined {
  const title = getCellTitle(cell);
  if (title?.startsWith("/")) {
    return cell;
  }
  const seen = new Set<number>([cell.index]);
  let frontier = [cell];
  while (frontier.length > 0) {
    const nextFrontier: vscode.NotebookCell[] = [];
    for (const currentCell of frontier) {
      for (const referencerCell of referencers(currentCell)) {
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
function tangleBlock(
  cell: vscode.NotebookCell,
  ancestors: Set<string>
): TangleResult {
  const title = getCellTitle(cell);
  if (title) {
    if (ancestors.has(title)) {
      return { text: "", segments: [] };
    }
    ancestors = new Set(ancestors).add(title);
  }

  const content = cell.document.getText();
  let text = "";
  const segments: TangleSegment[] = [];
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
      if (isJupyterBlock(reference.name)) {
        const cachedOutput = jupyterOutputs.get(
          referencedCell.document.uri.toString()
        );
        if (cachedOutput !== undefined) {
          text += indentMultilineText(cachedOutput.trimEnd(), indent);
        }
      } else {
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
function mapTangledOffsetToCell(
  segments: TangleSegment[],
  offset: number
): { cell: vscode.NotebookCell; offset: number } | undefined {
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
function rangeToCell(
  segments: TangleSegment[],
  document: vscode.TextDocument,
  range: vscode.Range
): vscode.Location | undefined {
  const startOffset = document.offsetAt(range.start);
  const endOffset = document.offsetAt(range.end);
  const start = mapTangledOffsetToCell(segments, startOffset);
  if (!start) {
    return undefined;
  }
  let endCellOffset = start.offset;
  for (const segment of segments) {
    if (
      segment.cell === start.cell &&
      endOffset >= segment.tangledStart &&
      endOffset <= segment.tangledEnd
    ) {
      endCellOffset = segment.cellOffset + (endOffset - segment.tangledStart);
      break;
    }
  }
  const cellDocument = start.cell.document;
  return new vscode.Location(
    cellDocument.uri,
    new vscode.Range(
      cellDocument.positionAt(start.offset),
      cellDocument.positionAt(Math.max(start.offset, endCellOffset))
    )
  );
}
function mapCellOffsetToTangled(
  segments: TangleSegment[],
  cell: vscode.NotebookCell,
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
const tangleCache = new Map<string, TangleResult>();
const LANGUAGE_EXTENSIONS: Record<string, string> = {
  python: "py",
  typescript: "ts",
  typescriptreact: "tsx",
  javascript: "js",
  javascriptreact: "jsx",
  shellscript: "sh",
  rust: "rs",
};
function extensionFor(cell: vscode.NotebookCell): string {
  const language = cell.document.languageId;
  return LANGUAGE_EXTENSIONS[language] ?? language;
}
function tangleUriFor(cell: vscode.NotebookCell): vscode.Uri | undefined {
  const title = getCellTitle(cell);
  if (!title) {
    return undefined;
  }
  return vscode.Uri.from({
    scheme: "program-tangled",
    path: `/tangled.${extensionFor(cell)}`,
    query: `notebook=${encodeURIComponent(cell.notebook.uri.toString())}&title=${encodeURIComponent(title)}`,
  });
}
function parseTangleQuery(
  uri: vscode.Uri
): { notebookUri: string; title: string } | undefined {
  const params = new URLSearchParams(uri.query);
  const notebookUri = params.get("notebook");
  const title = params.get("title");
  if (!notebookUri || !title) {
    return undefined;
  }
  return { notebookUri, title };
}
function getTangle(uri: vscode.Uri): TangleResult | undefined {
  const key = uri.toString();

  const cached = tangleCache.get(key);
  if (cached) {
    return cached;
  }

  const parsed = parseTangleQuery(uri);
  if (!parsed) {
    return undefined;
  }

  const notebook = findNotebookByUri(parsed.notebookUri);
  if (!notebook) {
    return undefined;
  }

  const cell = findNamedCell(notebook, parsed.title);
  if (!cell) {
    return undefined;
  }

  const result = tangleBlock(cell, new Set());
  tangleCache.set(key, result);
  return result;
}
class TangledContentProvider implements vscode.TextDocumentContentProvider {
  private emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  invalidate(uri: vscode.Uri) {
    tangleCache.delete(uri.toString());
    this.emitter.fire(uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return getTangle(uri)?.text ?? "";
  }
}
const tangleDirs = new Map<string, string>();
const rootFileCache = new Map<string, TangleResult>();
const rootFileOwners = new Map<
  string,
  { notebookUri: string; title: string }
>();
function tangleDirFor(notebook: vscode.NotebookDocument): string {
  const key = notebook.uri.toString();
  let directory = tangleDirs.get(key);
  if (!directory) {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "program-tangle-"));
    tangleDirs.set(key, directory);
  }
  return directory;
}
const rootFileWrites = new Map<string, Promise<void>>();
const rootFileLast = new Map<string, TangleResult>();
async function persistRootFile(
  filePath: string,
  notebookUri: string,
  title: string,
  tangledText: string
): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fileUri = vscode.Uri.file(filePath);
  const fileUriString = fileUri.toString();
  rootFileOwners.set(fileUriString, { notebookUri, title });

  let openDocument: vscode.TextDocument | undefined;
  for (const document of vscode.workspace.textDocuments) {
    if (document.uri.toString() === fileUriString) {
      openDocument = document;
      break;
    }
  }

  if (openDocument) {
    if (openDocument.getText() === tangledText) {
      return;
    }
    await replaceDocumentText(openDocument, tangledText);
    await openDocument.save();
    return;
  }

  let existingText: string | undefined;
  try {
    existingText = fs.readFileSync(filePath, "utf8");
  } catch {
  }
  if (existingText !== tangledText) {
    fs.writeFileSync(filePath, tangledText);
  }
}
async function writeRootFile(
  root: vscode.NotebookCell
): Promise<{ fsPath: string; result: TangleResult }> {
  const title = getCellTitle(root) ?? "";
  const notebookUri = root.notebook.uri.toString();
  const cacheKey = `${notebookUri} ${title}`;
  const fsPath = path.join(tangleDirFor(root.notebook), title.slice(1));
  let result = rootFileCache.get(cacheKey);
  if (!result) {
    const fresh = tangleBlock(root, new Set());
    result = fresh;
    rootFileCache.set(cacheKey, fresh);
    rootFileLast.set(cacheKey, fresh);
    rootFileWrites.set(
      cacheKey,
      persistRootFile(fsPath, notebookUri, title, fresh.text)
    );
  }
  await rootFileWrites.get(cacheKey);
  return { fsPath, result };
}
async function syncTangleTree(
  notebook: vscode.NotebookDocument
): Promise<void> {
  for (const entry of getFileRootCells(notebook)) {
    await writeRootFile(entry.cell);
  }
  await linkRustProjects();
}
const RA_ID = "rust-lang.rust-analyzer";
const TANGLE_DIR_MARK = "program-tangle-";
let linkedKey = "";
let linkedFor = "";
let savedOwn: unknown[] | undefined | null = null;
function raConfig(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration("rust-analyzer");
}
async function dropStaleLinks(): Promise<void> {
  if (!vscode.workspace.workspaceFolders?.length) {
    return;
  }

  const currentProjects =
    raConfig().inspect<unknown[]>("linkedProjects")?.workspaceValue;
  if (!Array.isArray(currentProjects)) {
    return;
  }

  const liveProjects = currentProjects.filter(
    (projectPath) =>
      !(
        typeof projectPath === "string" &&
        projectPath.includes(TANGLE_DIR_MARK) &&
        !fs.existsSync(projectPath)
      )
  );
  if (liveProjects.length === currentProjects.length) {
    return;
  }

  await raConfig().update(
    "linkedProjects",
    liveProjects.length > 0 ? liveProjects : undefined,
    vscode.ConfigurationTarget.Workspace
  );
}
async function linkRustProjects(): Promise<void> {
  const tangledManifests = [...tangleDirs.values()]
    .map((directory) => path.join(directory, "Cargo.toml"))
    .filter((manifestPath) => fs.existsSync(manifestPath));
  if (tangledManifests.length === 0 || !vscode.extensions.getExtension(RA_ID)) {
    return;
  }
  if (!vscode.workspace.workspaceFolders?.length) {
    return;
  }
  const tangledKey = tangledManifests.join("\n");
  if (tangledKey === linkedFor && linkedKey) {
    return;
  }
  linkedFor = tangledKey;
  if (savedOwn === null) {
    const existingProjects =
      raConfig().inspect<unknown[]>("linkedProjects")?.workspaceValue ?? [];
    const userProjects = existingProjects.filter(
      (projectPath) =>
        !(typeof projectPath === "string" && projectPath.includes(TANGLE_DIR_MARK))
    );
    savedOwn = userProjects.length > 0 ? userProjects : undefined;
  }
  const foundManifestUris = await vscode.workspace.findFiles(
    "{Cargo.toml,*/Cargo.toml,rust-project.json,*/rust-project.json}",
    "**/{target,node_modules}/**",
    50
  );
  const discovered = foundManifestUris.map((fileUri) => fileUri.fsPath);
  discovered.sort();
  const baseProjects = savedOwn ?? discovered;
  const manifests = [...baseProjects, ...tangledManifests];
  const key = JSON.stringify(manifests);
  if (key === linkedKey) {
    return;
  }
  linkedKey = key;
  try {
    await raConfig().update(
      "linkedProjects",
      manifests,
      vscode.ConfigurationTarget.Workspace
    );
  } catch (error) {
    linkedKey = "";
    vscode.window.showWarningMessage(
      `Program Notebook: cannot set rust-analyzer.linkedProjects: ${error}`
    );
  }
}
async function tangledDocFor(
  cell: vscode.NotebookCell
): Promise<
  | { uri: vscode.Uri; document: vscode.TextDocument; segments: TangleSegment[] }
  | undefined
> {
  const root = findFileRoot(cell);
  if (root) {
    await syncTangleTree(root.notebook);
    const { fsPath, result } = await writeRootFile(root);
    const uri = vscode.Uri.file(fsPath);
    const document = await vscode.workspace.openTextDocument(uri);
    return { uri, document, segments: result.segments };
  }
  const uri = tangleUriFor(cell);
  if (!uri) {
    return undefined;
  }
  const result = getTangle(uri);
  if (!result) {
    return undefined;
  }
  const document = await vscode.workspace.openTextDocument(uri);
  return { uri, document, segments: result.segments };
}
function findOwningCell(
  document: vscode.TextDocument
): vscode.NotebookCell | undefined {
  const targetUri = document.uri.toString();
  for (const notebook of vscode.workspace.notebookDocuments) {
    for (const cell of notebook.getCells()) {
      if (cell.document.uri.toString() === targetUri) {
        return cell;
      }
    }
  }
  return undefined;
}
async function resolveTangledPosition(
  document: vscode.TextDocument,
  position: vscode.Position
): Promise<
  | {
      cell: vscode.NotebookCell;
      tangled: {
        uri: vscode.Uri;
        document: vscode.TextDocument;
        segments: TangleSegment[];
      };
      tangledPosition: vscode.Position;
    }
  | undefined
> {
  const cell = findOwningCell(document);
  if (!cell) {
    return undefined;
  }

  const tangled = await tangledDocFor(cell);
  if (!tangled) {
    return undefined;
  }

  const tangledOffset = mapCellOffsetToTangled(
    tangled.segments,
    cell,
    document.offsetAt(position)
  );

  if (tangledOffset === undefined) {
    return undefined;
  }

  return {
    cell,
    tangled,
    tangledPosition: tangled.document.positionAt(tangledOffset)
  };
}
function getLastTangleForFile(uri: vscode.Uri): TangleResult | undefined {
  const owner = rootFileOwners.get(uri.toString());
  if (!owner) {
    return undefined;
  }
  return rootFileLast.get(`${owner.notebookUri} ${owner.title}`);
}
class TangledHoverProvider implements vscode.HoverProvider {
  async provideHover(document: vscode.TextDocument, position: vscode.Position) {
    const resolved = await resolveTangledPosition(document, position);
    if (!resolved) {
      return undefined;
    }
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      resolved.tangled.uri,
      resolved.tangledPosition
    );
    return hovers?.[0];
  }
}
class TangledDefinitionProvider implements vscode.DefinitionProvider {
  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    const resolved = await resolveTangledPosition(document, position);
    if (!resolved) {
      return undefined;
    }
    const locations = await vscode.commands.executeCommand<
      Array<vscode.Location | vscode.LocationLink>
    >(
      "vscode.executeDefinitionProvider",
      resolved.tangled.uri,
      resolved.tangledPosition
    );
    if (!locations) {
      return undefined;
    }
    const mappedLocations: vscode.Location[] = [];
    for (const item of locations) {
      const link = item as vscode.LocationLink;
      let targetUri: vscode.Uri;
      let targetRange: vscode.Range;
      if (link.targetUri !== undefined) {
        targetUri = link.targetUri;
        targetRange = link.targetSelectionRange ?? link.targetRange;
      } else {
        const location = item as vscode.Location;
        targetUri = location.uri;
        targetRange = location.range;
      }
      const cellLocation = await locationInCell(
        targetUri,
        targetRange,
        resolved.tangled
      );
      if (cellLocation) {
        mappedLocations.push(cellLocation);
      } else {
        mappedLocations.push(new vscode.Location(targetUri, targetRange));
      }
    }
    return mappedLocations;
  }
}
async function locationInCell(
  uri: vscode.Uri,
  range: vscode.Range,
  asked: {
    uri: vscode.Uri;
    document: vscode.TextDocument;
    segments: TangleSegment[];
  }
): Promise<vscode.Location | undefined> {
  if (uri.toString() === asked.uri.toString()) {
    return rangeToCell(asked.segments, asked.document, range);
  }
  const result = getLastTangleForFile(uri);
  if (!result) {
    return undefined;
  }
  return rangeToCell(
    result.segments,
    await vscode.workspace.openTextDocument(uri),
    range
  );
}
class TangledCompletionProvider implements vscode.CompletionItemProvider {
  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    const resolved = await resolveTangledPosition(document, position);
    if (!resolved) {
      return undefined;
    }
    const list = await vscode.commands.executeCommand<
      vscode.CompletionList | vscode.CompletionItem[]
    >(
      "vscode.executeCompletionItemProvider",
      resolved.tangled.uri,
      resolved.tangledPosition
    );
    const items = Array.isArray(list) ? list : list?.items;
    if (!items) {
      return undefined;
    }
    const wordRange =
      document.getWordRangeAtPosition(position) ??
      new vscode.Range(position, position);
    for (const item of items) {
      item.range = wordRange;
    }
    return items;
  }
}
class TangledSignatureHelpProvider implements vscode.SignatureHelpProvider {
  async provideSignatureHelp(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    const resolved = await resolveTangledPosition(document, position);
    if (!resolved) {
      return undefined;
    }
    return vscode.commands.executeCommand<vscode.SignatureHelp>(
      "vscode.executeSignatureHelpProvider",
      resolved.tangled.uri,
      resolved.tangledPosition
    );
  }
}
const BLOCK_REF_TRIGGER = /@\{([^}]*)$/;
class BlockRefCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    const owningCell = findOwningCell(document);
    if (!owningCell) {
      return undefined;
    }
    const linePrefix = document.getText(
      new vscode.Range(position.line, 0, position.line, position.character)
    );
    const triggerMatch = linePrefix.match(BLOCK_REF_TRIGGER);
    if (!triggerMatch) {
      return undefined;
    }
    const typedPrefix = triggerMatch[1];
    const replaceStart = position.translate(0, -typedPrefix.length);
    const completionItems: vscode.CompletionItem[] = [];
    for (const entry of getNamedCodeCells(owningCell.notebook)) {
      if (!entry.title.startsWith(typedPrefix)) {
        continue;
      }
      const item = new vscode.CompletionItem(
        entry.title,
        vscode.CompletionItemKind.Reference
      );
      item.range = new vscode.Range(replaceStart, position);
      completionItems.push(item);
    }
    return completionItems;
  }
}
const diagnosticsByFile = new Map<
  string,
  Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>
>();
async function syncFileDiagnostics(
  collection: vscode.DiagnosticCollection,
  fileUri: vscode.Uri,
  result: TangleResult
) {
  const fileKey = fileUri.toString();
  const fileDiagnostics = vscode.languages.getDiagnostics(fileUri);
  let document: vscode.TextDocument | undefined;
  for (const openDocument of vscode.workspace.textDocuments) {
    if (openDocument.uri.toString() === fileKey) {
      document = openDocument;
      break;
    }
  }
  if (!document && fileDiagnostics.length > 0) {
    try {
      document = await vscode.workspace.openTextDocument(fileUri);
    } catch {
      return;
    }
  }
  const nextByCell = new Map<
    string,
    { uri: vscode.Uri; list: vscode.Diagnostic[] }
  >();
  if (document) {
    for (const diagnostic of fileDiagnostics) {
      const location = rangeToCell(result.segments, document, diagnostic.range);
      if (!location) {
        continue;
      }
      const mapped = new vscode.Diagnostic(
        location.range,
        diagnostic.message,
        diagnostic.severity
      );
      mapped.source = diagnostic.source;
      mapped.code = diagnostic.code;
      mapped.tags = diagnostic.tags;
      if (diagnostic.relatedInformation) {
        const mappedRelated: vscode.DiagnosticRelatedInformation[] = [];
        for (const related of diagnostic.relatedInformation) {
          if (related.location.uri.toString() !== fileKey) {
            mappedRelated.push(related);
            continue;
          }
          const mappedLocation = rangeToCell(
            result.segments,
            document,
            related.location.range
          );
          if (mappedLocation) {
            mappedRelated.push(
              new vscode.DiagnosticRelatedInformation(
                mappedLocation,
                related.message
              )
            );
          } else {
            mappedRelated.push(related);
          }
        }
        mapped.relatedInformation = mappedRelated;
      }
      const cellKey = location.uri.toString();
      const entry = nextByCell.get(cellKey) ?? { uri: location.uri, list: [] };
      entry.list.push(mapped);
      nextByCell.set(cellKey, entry);
    }
  }
  const previousByCell = diagnosticsByFile.get(fileKey);
  diagnosticsByFile.set(fileKey, nextByCell);
  const touchedCells = new Map<string, vscode.Uri>();
  if (previousByCell) {
    for (const [cellKey, entry] of previousByCell) {
      touchedCells.set(cellKey, entry.uri);
    }
  }
  for (const [cellKey, entry] of nextByCell) {
    touchedCells.set(cellKey, entry.uri);
  }
  for (const [cellKey, cellUri] of touchedCells) {
    const combined: vscode.Diagnostic[] = [];
    for (const perFile of diagnosticsByFile.values()) {
      const fileEntry = perFile.get(cellKey);
      if (fileEntry) {
        combined.push(...fileEntry.list);
      }
    }
    collection.set(cellUri, combined);
  }
}
class BlockTitleSymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(
    document: vscode.TextDocument
  ): vscode.DocumentSymbol[] {
    const cell = findOwningCell(document);
    if (!cell) {
      return [];
    }
    const title = getCellTitle(cell);
    if (!title) {
      return [];
    }
    const lastLine = document.lineAt(document.lineCount - 1);
    const fullRange = new vscode.Range(
      0,
      0,
      lastLine.lineNumber,
      lastLine.text.length
    );
    return [
      new vscode.DocumentSymbol(
        title,
        "",
        vscode.SymbolKind.Function,
        fullRange,
        fullRange
      )
    ];
  }
}
const TOKEN_TYPES = ["blockRef"];
const BLOCK_REF_LEGEND = new vscode.SemanticTokensLegend(TOKEN_TYPES);
class BlockRefSemanticTokensProvider
  implements vscode.DocumentSemanticTokensProvider {
  provideDocumentSemanticTokens(
    document: vscode.TextDocument
  ): vscode.SemanticTokens {
    const builder = new vscode.SemanticTokensBuilder(BLOCK_REF_LEGEND);
    const text = document.getText();
    for (const reference of findBlockReferences(text)) {
      if (reference.escaped) {
        continue;
      }
      const start = document.positionAt(reference.index);
      const end = document.positionAt(reference.index + reference.length);
      builder.push(new vscode.Range(start, end), "blockRef");
    }
    return builder.build();
  }
}
function findNotebookByUri(
  notebookUriString: string
): vscode.NotebookDocument | undefined {
  for (const notebook of vscode.workspace.notebookDocuments) {
    if (notebook.uri.toString() === notebookUriString) {
      return notebook;
    }
  }
  return undefined;
}
async function revealCellIndex(notebookUriString: string, index: number) {
  const notebook = findNotebookByUri(notebookUriString);
  if (!notebook) {
    return;
  }

  const editor = await vscode.window.showNotebookDocument(notebook);
  editor.revealRange(
    new vscode.NotebookRange(index, index + 1),
    vscode.NotebookEditorRevealType.AtTop
  );

  editor.selection = new vscode.NotebookRange(index, index + 1);
}
async function pickUsage(cell: vscode.NotebookCell) {
  const items = referencers(cell).map((usage) => ({
    label: getCellDisplayName(usage),
    index: usage.index
  }));
  const pick = await vscode.window.showQuickPick(items, {
    placeHolder: "Go to where it is used"
  });
  if (pick) {
    await revealCellIndex(cell.notebook.uri.toString(), pick.index);
  }
}
async function revealBlock(notebookUriString: string, name: string, from: number) {
  const notebook = findNotebookByUri(notebookUriString);
  if (!notebook) {
    return;
  }
  const cell = findNamedCell(notebook, name);
  if (!cell) {
    const sourceCell = notebook.cellAt(from);
    if (!sourceCell) {
      return;
    }

    const choice = await vscode.window.showInformationMessage(
      `No block named "${name}". Create it below this one?`,
      { modal: true },
      "Create"
    );
    if (!choice) {
      return;
    }

    await insertCodeCell(
      notebook,
      from + 1,
      name,
      sourceCell.document.languageId,
      ""
    );
    await revealCellIndex(notebookUriString, from + 1);
    return;
  }
  await revealCellIndex(notebookUriString, cell.index);
}
class TitleStatusBarProvider
  implements vscode.NotebookCellStatusBarItemProvider {
  provideCellStatusBarItems(
    cell: vscode.NotebookCell
  ): vscode.NotebookCellStatusBarItem[] | undefined {
    if (cell.kind !== vscode.NotebookCellKind.Code) {
      return undefined;
    }

    const title = getCellTitle(cell);
    const titleItem = new vscode.NotebookCellStatusBarItem(
      title || "Set title…",
      vscode.NotebookCellStatusBarAlignment.Left
    );
    titleItem.command = {
      command: "notebook.markdown.editTitle",
      title: "Edit title",
      arguments: [cell]
    };
    const items = [titleItem];

    if (title) {
      const usages = referencers(cell);
      if (usages.length > 0) {
        const usageLabels = usages
          .map((usage) => getCellDisplayName(usage))
          .map((usageTitle) => `\`${usageTitle}\``);

        const usageItem = new vscode.NotebookCellStatusBarItem(
          `· used in ${usageLabels.join(", ")}`,
          vscode.NotebookCellStatusBarAlignment.Left
        );

        if (usages.length === 1) {
          usageItem.command = {
            command: "notebook.markdown.revealCellIndex",
            title: "Go to usage",
            arguments: [cell.notebook.uri.toString(), usages[0].index]
          };
        } else {
          usageItem.command = {
            command: "notebook.markdown.pickUsage",
            title: "Go to usage",
            arguments: [cell]
          };
        }

        items.push(usageItem);
      }
    }
    return items;
  }
}
class BlockItem extends vscode.TreeItem {
  constructor(
    public notebookUri: vscode.Uri,
    public cellIndex: number,
    public readonly title: string
  ) {
    super(title, vscode.TreeItemCollapsibleState.None);
    this.id = `${notebookUri.toString()}#${title}`;
    this.point(notebookUri, cellIndex);
  }

  point(notebookUri: vscode.Uri, cellIndex: number) {
    this.notebookUri = notebookUri;
    this.cellIndex = cellIndex;
    this.command = {
      command: "notebook.markdown.revealCellIndex",
      title: "Go to block",
      arguments: [notebookUri.toString(), cellIndex]
    };
  }
}
class BlocksTreeProvider implements vscode.TreeDataProvider<BlockItem> {
  private byAlpha = false;
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private items = new Map<string, BlockItem>();

  toggleSort() {
    this.byAlpha = !this.byAlpha;
    this.emitter.fire();
  }

  refresh() {
    this.emitter.fire();
  }

  getTreeItem(element: BlockItem): vscode.TreeItem {
    return element;
  }

  getParent(): BlockItem | undefined {
    return undefined;
  }

  getChildren(): BlockItem[] {
    const notebook = vscode.window.activeNotebookEditor?.notebook;
    if (!notebook) {
      this.items.clear();
      return [];
    }
    const keptItems = new Map<string, BlockItem>();
    const items: BlockItem[] = [];
    for (const entry of getNamedCodeCells(notebook)) {
      const itemId = `${notebook.uri.toString()}#${entry.title}`;
      let item = this.items.get(itemId);
      if (!item) {
        item = new BlockItem(notebook.uri, entry.cell.index, entry.title);
      }
      item.point(notebook.uri, entry.cell.index);
      keptItems.set(itemId, item);
      items.push(item);
    }
    this.items = keptItems;
    if (this.byAlpha) {
      items.sort((firstItem, secondItem) =>
        firstItem.title.localeCompare(secondItem.title)
      );
    }
    return items;
  }

  itemFor(cell: vscode.NotebookCell | undefined): BlockItem | undefined {
    if (!cell || cell.kind !== vscode.NotebookCellKind.Code) {
      return undefined;
    }
    const title = getCellTitle(cell);
    if (!title) {
      return undefined;
    }
    this.getChildren(); // make sure the items match the notebook now
    return this.items.get(`${cell.notebook.uri.toString()}#${title}`);
  }
}
let followEnabled = true;
function ignoreRejection(thenable: Thenable<unknown>): void {
  Promise.resolve(thenable).then(undefined, () => undefined);
}
function followCell(
  view: vscode.TreeView<BlockItem>,
  provider: BlocksTreeProvider,
  cell: vscode.NotebookCell | undefined
) {
  if (!followEnabled || !view.visible) {
    return; // shown later: see onDidChangeVisibility
  }
  const item = provider.itemFor(cell);
  if (!item || view.selection[0] === item) {
    return; // also stops a loop with a click in the pane
  }
  ignoreRejection(
    view.reveal(item, { select: true, focus: false, expand: false })
  );
}
function selectedCell(
  editor: vscode.NotebookEditor | undefined
): vscode.NotebookCell | undefined {
  const range = editor?.selections[0];
  if (!editor || !range || range.start >= editor.notebook.cellCount) {
    return undefined;
  }
  return editor.notebook.cellAt(range.start);
}
function getLineIndentAt(text: string, offset: number): string {
  const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
  const linePrefix = text.slice(lineStart, offset);
  const indentMatch = /^[ \t]*/.exec(linePrefix);
  if (indentMatch) {
    return indentMatch[0];
  }
  return "";
}
function referenceLines(
  notebook: vscode.NotebookDocument,
  name: string
): Array<{
  cell: vscode.NotebookCell;
  start: number;
  end: number;
  indent: string;
}> {
  const found: Array<{
    cell: vscode.NotebookCell;
    start: number;
    end: number;
    indent: string;
  }> = [];
  for (const cell of notebook.getCells()) {
    if (cell.kind !== vscode.NotebookCellKind.Code) {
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
function referenceRanges(
  notebook: vscode.NotebookDocument,
  name: string
): Array<{ cell: vscode.NotebookCell; range: vscode.Range }> {
  return referenceLines(notebook, name).map((reference) => {
    const document = reference.cell.document;
    const start = reference.start + 2; // after the "@{"
    return {
      cell: reference.cell,
      range: new vscode.Range(
        document.positionAt(start),
        document.positionAt(start + name.length)
      )
    };
  });
}
function mentions(notebook: vscode.NotebookDocument, name: string): number {
  let mentionCount = 0;
  for (const cell of notebook.getCells()) {
    mentionCount += cell.document.getText().split("@{" + name + "}").length - 1;
  }
  return mentionCount;
}
function getNamedCodeCells(
  notebook: vscode.NotebookDocument
): Array<{ cell: vscode.NotebookCell; title: string }> {
  const namedCells: Array<{ cell: vscode.NotebookCell; title: string }> = [];
  for (const cell of notebook.getCells()) {
    if (cell.kind !== vscode.NotebookCellKind.Code) {
      continue;
    }
    const title = getCellTitle(cell);
    if (title) {
      namedCells.push({ cell, title });
    }
  }
  return namedCells;
}
function getFileRootCells(
  notebook: vscode.NotebookDocument
): Array<{ cell: vscode.NotebookCell; title: string }> {
  const rootBlocks: Array<{ cell: vscode.NotebookCell; title: string }> = [];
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
function requireActiveNotebook(): vscode.NotebookDocument | undefined {
  const notebook = vscode.window.activeNotebookEditor?.notebook;
  if (!notebook) {
    vscode.window.showWarningMessage("Program Notebook: open a notebook first.");
    return undefined;
  }
  return notebook;
}
function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
function pluralize(count: number, singular: string): string {
  if (count === 1) {
    return `${count} ${singular}`;
  }
  return `${count} ${singular}s`;
}
function insertCodeCell(
  notebook: vscode.NotebookDocument,
  insertIndex: number,
  title: string,
  languageId: string,
  code: string
): Thenable<boolean> {
  const cellData = new vscode.NotebookCellData(
    vscode.NotebookCellKind.Code,
    code,
    languageId
  );
  cellData.metadata = { title };
  const workspaceEdit = new vscode.WorkspaceEdit();
  workspaceEdit.set(notebook.uri, [
    vscode.NotebookEdit.insertCells(insertIndex, [cellData])
  ]);
  return vscode.workspace.applyEdit(workspaceEdit);
}
function replaceDocumentText(
  document: vscode.TextDocument,
  newText: string
): Thenable<boolean> {
  const workspaceEdit = new vscode.WorkspaceEdit();
  workspaceEdit.replace(
    document.uri,
    new vscode.Range(0, 0, document.lineCount, 0),
    newText
  );
  return vscode.workspace.applyEdit(workspaceEdit);
}
function validateNewBlockName(
  notebook: vscode.NotebookDocument,
  rawName: string,
  options?: {
    currentTitle?: string;
    currentCell?: vscode.NotebookCell;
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
async function editCellTitle(cell: vscode.NotebookCell) {
  const notebook = cell.notebook;
  const currentTitle = getCellTitle(cell) ?? "";
  const referenceLocations = currentTitle
    ? referenceRanges(notebook, currentTitle)
    : [];

  const emptyMessage =
    referenceLocations.length > 0
      ? `This block is used ${pluralize(referenceLocations.length, "time")}: it needs a name`
      : undefined;
  const promptText =
    referenceLocations.length > 0
      ? `Block title (renames ${pluralize(referenceLocations.length, "reference")})`
      : "Block title";
  const input = await vscode.window.showInputBox({
    prompt: promptText,
    value: currentTitle,
    validateInput: (candidate) =>
      validateNewBlockName(notebook, candidate, {
        currentTitle,
        currentCell: cell,
        emptyMessage
      })
  });
  if (input === undefined) {
    return;
  }
  const newTitle = input.trim();
  if (newTitle === currentTitle) {
    return;
  }
  const mentionsBefore = currentTitle ? mentions(notebook, currentTitle) : 0; // counted before the edit, not after
  if (referenceLocations.length > 0) {
    const renameRefsEdit = new vscode.WorkspaceEdit();
    for (const location of referenceLocations) {
      renameRefsEdit.replace(location.cell.document.uri, location.range, newTitle);
    }
    const appliedRefs = await vscode.workspace.applyEdit(renameRefsEdit);
    if (!appliedRefs) {
      vscode.window.showErrorMessage(
        "Program Notebook: could not rename the references. Nothing was changed."
      );
      return;
    }
  }
  const renameCellEdit = new vscode.WorkspaceEdit();
  renameCellEdit.set(notebook.uri, [
    vscode.NotebookEdit.updateCellMetadata(cell.index, {
      ...(cell.metadata as object),
      title: newTitle
    })
  ]);
  const appliedTitle = await vscode.workspace.applyEdit(renameCellEdit);
  if (!appliedTitle) {
    vscode.window.showErrorMessage(
      `Program Notebook: ${referenceLocations.length} reference(s) now say "${newTitle}", but the block title was not changed.`
    );
    return;
  }
  if (referenceLocations.length > 0) {
    const remainingMentions = mentionsBefore - referenceLocations.length;
    let message =
      `Program Notebook: renamed the block and ` +
      `${pluralize(referenceLocations.length, "reference")}.`;
    if (remainingMentions > 0) {
      message +=
        ` ${pluralize(remainingMentions, "other mention")} of ` +
        `@{${currentTitle}} (prose or an escape) left as they are.`;
    }
    vscode.window.showInformationMessage(message);
  }
}
async function goToBlock() {
  const notebook = requireActiveNotebook();
  if (!notebook) {
    return;
  }
  const items = getNamedCodeCells(notebook).map((entry) => ({
    label: entry.title.replace(/\$\(/g, "\\$("),
    description: entry.title.startsWith("/") ? "file" : "",
    index: entry.cell.index
  }));
  if (items.length === 0) {
    vscode.window.showInformationMessage(
      "Program Notebook: this notebook has no named blocks."
    );
    return;
  }
  const pick = await vscode.window.showQuickPick(items, {
    placeHolder: "Type part of a block name",
    matchOnDescription: false,
    matchOnDetail: false
  });
  if (pick) {
    await revealCellIndex(notebook.uri.toString(), pick.index);
  }
}
async function tangleNotebook() {
  const notebook = requireActiveNotebook();
  if (!notebook) {
    return;
  }

  const rootBlocks = getFileRootCells(notebook);
  if (rootBlocks.length === 0) {
    vscode.window.showInformationMessage(
      "Program Notebook: this notebook has no file blocks starting with /."
    );
    return;
  }

  const dialogOptions: vscode.OpenDialogOptions = {
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    openLabel: "Select Folder"
  };
  if (notebook.uri.scheme === "file") {
    dialogOptions.defaultUri = vscode.Uri.file(path.dirname(notebook.uri.fsPath));
  }

  const selectedFolders = await vscode.window.showOpenDialog(dialogOptions);
  if (!selectedFolders || selectedFolders.length === 0) {
    return;
  }

  const targetDirectory = selectedFolders[0].fsPath;
  const notebookHasJupyter = hasJupyterBlocks(notebook);
  let executeJupyter = false;

  if (notebookHasJupyter && vscode.workspace.isTrusted) {
    const choice = await vscode.window.showInformationMessage(
      `Tangle to ${targetDirectory}?`,
      { modal: true },
      "Tangle & Run ! blocks",
      "Tangle without running"
    );
    if (choice === "Tangle & Run ! blocks") {
      executeJupyter = true;
    } else if (choice !== "Tangle without running") {
      return;
    }
  } else {
    let promptMessage = `Tangle to ${targetDirectory}?`;
    if (notebookHasJupyter) {
      promptMessage +=
        " (Workspace is untrusted; ! blocks will not be executed.)";
    }
    const confirmation = await vscode.window.showInformationMessage(
      promptMessage,
      { modal: true },
      "OK"
    );
    if (confirmation !== "OK") {
      return;
    }
  }
  const resolvedTarget = path.resolve(targetDirectory);
  const plannedFiles: Array<{ outputPath: string; text: string }> = [];
  const failures: string[] = [];
  let wasCancelled = false;

  const lookupBlock = (name: string): string | undefined => {
    const foundCell = findNamedCell(notebook, name);
    if (!foundCell) {
      return undefined;
    }
    return foundCell.document.getText();
  };

  const realizeFiles = async (
    token?: vscode.CancellationToken
  ): Promise<void> => {
    for (const rootBlock of rootBlocks) {
      if (token?.isCancellationRequested) {
        wasCancelled = true;
        return;
      }
      const outputPath = path.resolve(targetDirectory, rootBlock.title.slice(1));
      const relativePath = path.relative(resolvedTarget, outputPath);
      if (
        relativePath === "" ||
        relativePath === ".." ||
        relativePath.startsWith(".." + path.sep) ||
        path.isAbsolute(relativePath)
      ) {
        failures.push(`${rootBlock.title} (outside target folder)`);
        continue;
      }

      try {
        const tangledText = await expandBlockContent(
          rootBlock.cell.document.getText(),
          lookupBlock,
          new Set([rootBlock.title]),
          {
            executeJupyter,
            cwd: targetDirectory,
            token
          }
        );
        plannedFiles.push({ outputPath, text: tangledText });
      } catch (error) {
        if (token?.isCancellationRequested) {
          wasCancelled = true;
          return;
        }
        const message = getErrorMessage(error);
        failures.push(`${rootBlock.title} (${message})`);
        if (executeJupyter) {
          return;
        }
      }
    }
  };

  if (executeJupyter) {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Program Notebook: tangling and running ! blocks...",
        cancellable: true
      },
      async (_progress, token) => {
        await realizeFiles(token);
      }
    );
  } else {
    await realizeFiles();
  }

  if (wasCancelled) {
    vscode.window.showInformationMessage(
      "Program Notebook: tangle cancelled; no files were written."
    );
    return;
  }

  if (failures.length > 0) {
    vscode.window.showErrorMessage(
      `Program Notebook: tangle aborted (no files written): ${failures.join(", ")}.`
    );
    return;
  }

  let writtenCount = 0;
  for (const planned of plannedFiles) {
    try {
      fs.mkdirSync(path.dirname(planned.outputPath), { recursive: true });
      fs.writeFileSync(planned.outputPath, planned.text, "utf8");
      writtenCount += 1;
    } catch (error) {
      const message = getErrorMessage(error);
      failures.push(`${planned.outputPath} (${message})`);
    }
  }
  if (failures.length > 0) {
    vscode.window.showErrorMessage(
      `Program Notebook: tangled ${writtenCount} file(s), failed ${failures.length}: ${failures.join(", ")}.`
    );
    return;
  }

  vscode.window.showInformationMessage(
    `Program Notebook: tangled ${pluralize(writtenCount, "file")} to ${targetDirectory}.`
  );
}
const DEFAULT_WEAVE_TEMPLATE = `<!DOCTYPE html>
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

      .code-block pre:has(.cb-output) {
        border-top: 1px dashed var(--rule);
        background: var(--bg);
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
interface WeaveBlock {
  kind: "prose" | "code";
  content: string;
  name: string;
  language: string;
}
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function toHtmlId(name: string): string {
  return name
    .replaceAll("_", "")
    .replaceAll(" ", "")
    .toLowerCase();
}
function slugifyHeading(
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
function renderInlineMarkdown(rawText: string): string {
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
function splitTableRow(rowLine: string): string[] {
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
function renderProseToHtml(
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
function renderCodeContent(rawContent: string): string {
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
async function weaveBlocks(
  blocks: WeaveBlock[],
  options?: ExpandExecutionOptions
): Promise<{
  html: string;
  missingReferences: string[];
}> {
  const referenceLists = new Map<string, Set<string>>();
  const blockContentMap = new Map<string, string>();
  const missingReferences: string[] = [];

  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.kind === "code" && block.name.length > 0) {
      if (!referenceLists.has(block.name)) {
        referenceLists.set(block.name, new Set<string>());
      }
      if (!blockContentMap.has(block.name)) {
        blockContentMap.set(block.name, block.content);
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

  const lookupBlock = (name: string): string | undefined => {
    return blockContentMap.get(name);
  };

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
      if (options?.executeJupyter && isJupyterBlock(block.name)) {
        const expandedCode = await expandBlockContent(
          block.content,
          lookupBlock,
          new Set([block.name]),
          options
        );
        const output = await execJupyterOrThrow(
          expandedCode,
          options.cwd,
          options.token
        );
        generatedHtml += `<pre><code class="cb-output">${escapeHtml(output)}</code></pre>`;
      }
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
function buildToc(weavedHtml: string): string {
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
function buildBlockIndex(weavedHtml: string): string {
  const codeBlockEntryPattern = /<header class="block-title"><a href="#(.*?)">(.*?)<\/a><\/header>/g;
  let result = `<ul class="block-index">`;
  let match: RegExpExecArray | null;
  while ((match = codeBlockEntryPattern.exec(weavedHtml)) !== null) {
    result += `<li><a href="#${match[1]}">${match[2]}</a></li>`;
  }
  result += `</ul>`;
  return result;
}
function applyHtmlTemplate(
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
function resolveTemplatePath(
  rawPath: string,
  notebook: vscode.NotebookDocument
): string {
  let expandedPath = rawPath.trim();
  if (expandedPath === "~") {
    expandedPath = os.homedir();
  } else if (expandedPath.startsWith("~/") || expandedPath.startsWith("~\\")) {
    expandedPath = path.join(os.homedir(), expandedPath.slice(2));
  }
  if (path.isAbsolute(expandedPath)) {
    return expandedPath;
  }
  if (notebook.uri.scheme === "file") {
    return path.resolve(path.dirname(notebook.uri.fsPath), expandedPath);
  }
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (workspaceFolders !== undefined && workspaceFolders.length > 0) {
    return path.resolve(workspaceFolders[0].uri.fsPath, expandedPath);
  }
  return path.resolve(expandedPath);
}
async function weaveNotebook() {
  const notebook = requireActiveNotebook();
  if (!notebook) {
    return;
  }

  const configuredTemplate = vscode.workspace
    .getConfiguration("slopunslop")
    .get<string>("templateHtml", "")
    .trim();

  let inputTemplate = "";
  if (configuredTemplate.length > 0) {
    const templatePath = resolveTemplatePath(configuredTemplate, notebook);
    try {
      inputTemplate = fs.readFileSync(templatePath, "utf8");
    } catch (error) {
      const message = getErrorMessage(error);
      vscode.window.showErrorMessage(
        `Program Notebook: could not read template HTML "${templatePath}": ${message}`
      );
      return;
    }
    if (!inputTemplate.includes("<!-- BODY -->")) {
      vscode.window.showErrorMessage(
        `Program Notebook: template HTML "${templatePath}" is missing <!-- BODY -->.`
      );
      return;
    }
  }
  const saveOptions: vscode.SaveDialogOptions = {
    saveLabel: "Weave",
    filters: {
      HTML: ["html", "htm"]
    }
  };
  if (notebook.uri.scheme === "file") {
    const parsedPath = path.parse(notebook.uri.fsPath);
    saveOptions.defaultUri = vscode.Uri.file(
      path.join(parsedPath.dir, `${parsedPath.name}.html`)
    );
  }

  const destinationUri = await vscode.window.showSaveDialog(saveOptions);
  if (!destinationUri) {
    return;
  }
  const blocks: WeaveBlock[] = [];
  const cells = notebook.getCells();
  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index];
    if (cell.kind === vscode.NotebookCellKind.Markup) {
      blocks.push({
        kind: "prose",
        content: cell.document.getText(),
        name: "",
        language: ""
      });
    } else {
      const title = getCellTitle(cell) ?? "";
      const language = formatFenceLanguage(cell.document.languageId);
      blocks.push({
        kind: "code",
        content: cell.document.getText(),
        name: title,
        language
      });
    }
  }
  const notebookHasJupyter = hasJupyterBlocks(notebook);
  let executeJupyter = false;

  if (notebookHasJupyter && vscode.workspace.isTrusted) {
    const choice = await vscode.window.showInformationMessage(
      "This notebook has ! blocks. Execute them while weaving?",
      { modal: true },
      "Weave & Run ! blocks",
      "Weave without running"
    );
    if (choice === "Weave & Run ! blocks") {
      executeJupyter = true;
    } else if (choice !== "Weave without running") {
      return;
    }
  } else if (notebookHasJupyter) {
    vscode.window.showWarningMessage(
      "Program Notebook: workspace is untrusted; weaving without running ! blocks."
    );
  }

  const scriptCwd = scriptCwdForNotebook(notebook);
  let weaveResult: { html: string; missingReferences: string[] } | undefined;
  let wasCancelled = false;

  try {
    if (executeJupyter) {
      weaveResult = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Program Notebook: weaving and running ! blocks...",
          cancellable: true
        },
        async (_progress, token) => {
          try {
            return await weaveBlocks(blocks, {
              executeJupyter: true,
              cwd: scriptCwd,
              token
            });
          } catch (error) {
            if (token.isCancellationRequested) {
              wasCancelled = true;
              return undefined;
            }
            throw error;
          }
        }
      );
    } else {
      weaveResult = await weaveBlocks(blocks);
    }
  } catch (error) {
    const message = getErrorMessage(error);
    vscode.window.showErrorMessage(
      `Program Notebook: weave aborted (no file written): ${message}`
    );
    return;
  }

  if (wasCancelled || !weaveResult) {
    vscode.window.showInformationMessage(
      "Program Notebook: weave cancelled; no file was written."
    );
    return;
  }

  let documentTitle = "notebook.md";
  if (notebook.uri.scheme === "file") {
    documentTitle = path.basename(notebook.uri.fsPath);
  } else {
    const baseName = path.posix.basename(notebook.uri.path);
    if (baseName) {
      documentTitle = baseName;
    }
  }
  const fullHtml = applyHtmlTemplate(weaveResult.html, inputTemplate, documentTitle);

  try {
    fs.writeFileSync(destinationUri.fsPath, fullHtml, "utf8");
  } catch (error) {
    const message = getErrorMessage(error);
    vscode.window.showErrorMessage(
      `Program Notebook: could not write "${destinationUri.fsPath}": ${message}`
    );
    return;
  }

  if (weaveResult.missingReferences.length > 0) {
    const uniqueMissing = Array.from(new Set(weaveResult.missingReferences));
    vscode.window.showWarningMessage(
      `Program Notebook: wove to ${destinationUri.fsPath}, with missing block reference(s): ${uniqueMissing.join(", ")}.`
    );
    return;
  }

  vscode.window.showInformationMessage(
    `Program Notebook: wove to ${destinationUri.fsPath}.`
  );
}
function indentMultilineText(content: string, indent: string): string {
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
async function mergeIntoCaller(argument?: unknown) {
  let cell: vscode.NotebookCell | undefined;
  if (argument instanceof BlockItem) {
    const targetNotebook = findNotebookByUri(argument.notebookUri.toString());
    if (targetNotebook && argument.cellIndex < targetNotebook.cellCount) {
      cell = targetNotebook.cellAt(argument.cellIndex);
    }
  } else {
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor) {
      cell = findOwningCell(activeEditor.document);
    }
    if (!cell) {
      cell = selectedCell(vscode.window.activeNotebookEditor);
    }
  }
  const title = cell ? getCellTitle(cell) : undefined;
  if (!cell || cell.kind !== vscode.NotebookCellKind.Code || !title) {
    vscode.window.showWarningMessage(
      "Program Notebook: put the cursor in a named code block."
    );
    return;
  }
  const notebook = cell.notebook;
  if (title.startsWith("/")) {
    vscode.window.showWarningMessage(
      `Program Notebook: "${title}" is written to a file; it cannot be merged into another block.`
    );
    return;
  }
  const refs = referenceLines(notebook, title);
  const callers = [
    ...new Set(refs.map((reference) => getCellDisplayName(reference.cell)))
  ];
  if (refs.length === 0) {
    vscode.window.showWarningMessage(
      `Program Notebook: no block references "${title}".`
    );
    return;
  }
  if (refs.length > 1) {
    if (callers.length > 1) {
      const callerList = callers.map((callerName) => `"${callerName}"`).join(", ");
      vscode.window.showWarningMessage(
        `Program Notebook: "${title}" is referenced ${refs.length} times, by ${callerList}. It must have exactly one.`
      );
    } else {
      vscode.window.showWarningMessage(
        `Program Notebook: "${callers[0]}" references "${title}" ${refs.length} times. It must be once.`
      );
    }
    return;
  }
  const ref = refs[0];
  if (ref.cell === cell) {
    vscode.window.showWarningMessage(
      `Program Notebook: "${title}" references itself.`
    );
    return;
  }
  const mentionsBefore = mentions(notebook, title);
  const caller = ref.cell;
  const callerDocument = caller.document;
  const text = indentMultilineText(cell.document.getText(), ref.indent);

  const mergeEdit = new vscode.WorkspaceEdit();
  mergeEdit.replace(
    callerDocument.uri,
    new vscode.Range(
      callerDocument.positionAt(ref.start),
      callerDocument.positionAt(ref.end)
    ),
    text
  );
  const merged = await vscode.workspace.applyEdit(mergeEdit);
  if (!merged) {
    vscode.window.showErrorMessage(
      "Program Notebook: could not change the calling block. Nothing was changed."
    );
    return;
  }
  const removeEdit = new vscode.WorkspaceEdit();
  removeEdit.set(notebook.uri, [
    vscode.NotebookEdit.deleteCells(
      new vscode.NotebookRange(cell.index, cell.index + 1)
    )
  ]);
  const removed = await vscode.workspace.applyEdit(removeEdit);
  if (!removed) {
    vscode.window.showErrorMessage(
      `Program Notebook: the code is now in "${callers[0]}", but the block "${title}" was not deleted.`
    );
    return;
  }
  const remainingMentions = mentionsBefore - 1;
  let message = `Program Notebook: merged "${title}" into "${callers[0]}".`;
  if (remainingMentions > 0) {
    message +=
      ` ${pluralize(remainingMentions, "other mention")} of ` +
      `@{${title}} (prose or an escape) left as they are.`;
  }
  vscode.window.showInformationMessage(message);
}
function getSelectedLineRange(selection: vscode.Selection): {
  firstLine: number;
  lastLine: number;
} {
  const firstLine = selection.start.line;
  let lastLine = selection.end.line;
  // a selection ending at the start of a line does not include that line
  if (selection.end.character === 0 && lastLine > firstLine) {
    lastLine -= 1;
  }
  return { firstLine, lastLine };
}
async function splitSelection(resource?: vscode.Uri, includeReference = true) {
  let editor: vscode.TextEditor | undefined;
  if (resource) {
    const resourceUri = resource.toString();
    for (const visibleEditor of vscode.window.visibleTextEditors) {
      if (visibleEditor.document.uri.toString() === resourceUri) {
        editor = visibleEditor;
        break;
      }
    }
  }
  if (!editor) {
    editor = vscode.window.activeTextEditor;
  }
  if (!editor) {
    return;
  }

  const document = editor.document;

  const cell = findOwningCell(document);
  if (!cell || cell.kind !== vscode.NotebookCellKind.Code) {
    vscode.window.showWarningMessage(
      "Program Notebook: put the selection in a code block."
    );
    return;
  }

  const notebook = cell.notebook;

  const selection = editor.selection;
  if (selection.isEmpty) {
    vscode.window.showWarningMessage("Program Notebook: select some lines first.");
    return;
  }
  const selectedRange = getSelectedLineRange(selection);
  let first = selectedRange.firstLine;
  let last = selectedRange.lastLine;
  const isBlankLine = (lineNumber: number) =>
    document.lineAt(lineNumber).text.trim() === "";
  while (first <= last && isBlankLine(first)) {
    first += 1; // blank edge lines stay where they are
  }
  while (last >= first && isBlankLine(last)) {
    last -= 1;
  }
  if (first > last) {
    vscode.window.showWarningMessage(
      "Program Notebook: the selection holds only blank lines."
    );
    return;
  }
  const lines: string[] = [];
  for (let lineIndex = first; lineIndex <= last; lineIndex++) {
    lines.push(document.lineAt(lineIndex).text);
  }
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
  const documentVersion = document.version;
  const name = await vscode.window.showInputBox({
    prompt: "Name of the new block",
    validateInput: (candidate) =>
      validateNewBlockName(notebook, candidate, {
        emptyMessage: "The name is empty"
      })
  });
  if (name === undefined) {
    return;
  }
  const title = name.trim();
  if (!title || findNamedCell(notebook, title)) {
    return; // the notebook changed while the box was open
  }
  if (document.version !== documentVersion) {
    vscode.window.showWarningMessage(
      "Program Notebook: the block changed while you typed the name. Nothing was split."
    );
    return;
  }
  const inserted = await insertCodeCell(
    notebook,
    cell.index + 1,
    title,
    document.languageId,
    body
  );
  if (!inserted) {
    vscode.window.showErrorMessage("Program Notebook: could not add the new block.");
    return;
  }
  const updateOriginal = new vscode.WorkspaceEdit();
  const replacement = includeReference ? `${indent}@{${title}}` : "";
  updateOriginal.replace(
    document.uri,
    new vscode.Range(first, 0, last, document.lineAt(last).text.length),
    replacement
  );
  const updated = await vscode.workspace.applyEdit(updateOriginal);
  if (!updated) {
    const action = includeReference ? "replaced" : "removed";
    vscode.window.showErrorMessage(
      `Program Notebook: block "${title}" was added, but the selection was not ${action}.`
    );
  }
}
let copiedTitles: (string | undefined)[] = [];
let isPasting = false;
function copyCells(native: string) {
  return async () => {
    const editor = vscode.window.activeNotebookEditor;
    if (editor) {
      copiedTitles = editor.selections.flatMap((range) =>
        editor.notebook.getCells(range).map((cell) => getCellTitle(cell))
      );
    }
    await vscode.commands.executeCommand(native);
  };
}
async function pasteCells() {
  isPasting = true;
  try {
    await vscode.commands.executeCommand("notebook.cell.paste");
  } finally {
    isPasting = false;
  }
}
const MCP_PROTOCOLS = ["2025-06-18", "2025-11-25"];
const MCP_MAX_BODY = 1024 * 1024;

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

function mcpNotebook(wanted?: string): vscode.NotebookDocument {
  const openNotebooks = vscode.workspace.notebookDocuments.filter(
    (notebook) => notebook.notebookType === "notebook.markdown"
  );
  const matchingNotebooks = wanted
    ? openNotebooks.filter((notebook) => notebook.uri.fsPath === wanted)
    : openNotebooks;
  if (matchingNotebooks.length === 1) {
    return matchingNotebooks[0];
  }
  const openPaths = openNotebooks.map((notebook) => notebook.uri.fsPath);
  throw new Error(
    `Pass "notebook" as one of the open notebooks: ${JSON.stringify(openPaths)}`
  );
}
function mcpCheckCode(code: unknown): string {
  if (typeof code !== "string") {
    throw new Error(`"code" must be a string`);
  }
  if (/^```/m.test(code)) {
    throw new Error("A line starting with ``` would break the notebook file");
  }
  return code;
}
function mcpCursor(wanted?: string): string {
  // typing to the AI takes focus away, so fall back to a visible notebook
  const visibleEditors = vscode.window.visibleNotebookEditors.filter(
    (notebookEditor) => notebookEditor.notebook.notebookType === "notebook.markdown"
  );
  const activeEditor = vscode.window.activeNotebookEditor;
  let notebook: vscode.NotebookDocument;
  if (!wanted && activeEditor && visibleEditors.includes(activeEditor)) {
    notebook = activeEditor.notebook;
  } else if (!wanted && visibleEditors.length === 1) {
    notebook = visibleEditors[0].notebook;
  } else {
    notebook = mcpNotebook(wanted);
  }

  let editor: vscode.NotebookEditor | undefined;
  for (const visibleEditor of visibleEditors) {
    if (visibleEditor.notebook === notebook) {
      editor = visibleEditor;
      break;
    }
  }
  if (!editor) {
    throw new Error("That notebook is not visible");
  }
  const cellIndex = editor.selection.start;
  const cell =
    cellIndex < notebook.cellCount ? notebook.cellAt(cellIndex) : undefined;
  if (!cell || cell.kind !== vscode.NotebookCellKind.Code) {
    throw new Error("The cursor is not in a code block");
  }
  // the file as it would be saved, cut off at an empty copy of this block
  const prefixCells = notebook
    .getCells(new vscode.NotebookRange(0, cellIndex + 1))
    .map((notebookCell) => ({
      kind: notebookCell.kind,
      value: notebookCell === cell ? "" : notebookCell.document.getText(),
      languageId: notebookCell.document.languageId,
      metadata: notebookCell.metadata
    }));
  const serializedHead = new TextDecoder().decode(
    new MarkdownNotebookSerializer().serializeNotebook({ cells: prefixCells })
  );
  const firstLine = serializedHead.split("\n").length - 2;
  let textEditor: vscode.TextEditor | undefined;
  for (const visibleEditor of vscode.window.visibleTextEditors) {
    if (visibleEditor.document === cell.document) {
      textEditor = visibleEditor;
      break;
    }
  }
  let selection = null; // the block is scrolled out of view
  if (textEditor) {
    const selectedRange = getSelectedLineRange(textEditor.selection);
    selection = {
      startLine: firstLine + selectedRange.firstLine,
      endLine: firstLine + selectedRange.lastLine,
      text: cell.document.getText(textEditor.selection)
    };
  }

  return JSON.stringify({
    notebook: notebook.uri.fsPath,
    name: getCellTitle(cell),
    language: cell.document.languageId,
    selection,
    code: cell.document.getText()
  });
}
async function mcpCall(tool: string, args: any): Promise<string> {
  if (tool === "get_cursor") {
    return mcpCursor(args.notebook);
  }

  const notebook = mcpNotebook(args.notebook);
  if (tool === "list_blocks") {
    const blockSummaries = getNamedCodeCells(notebook).map((entry) => ({
      name: entry.title,
      language: entry.cell.document.languageId
    }));
    return JSON.stringify(blockSummaries);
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
    let insertIndex = notebook.cellCount;
    if (args.after !== undefined) {
      const precedingCell = findNamedCell(notebook, args.after);
      if (!precedingCell) {
        throw new Error(`No block named "${args.after}"`);
      }
      insertIndex = precedingCell.index + 1;
    }
    const inserted = await insertCodeCell(
      notebook,
      insertIndex,
      name,
      args.language,
      mcpCheckCode(args.code)
    );
    if (!inserted) {
      throw new Error("VS Code rejected the edit");
    }
    return `Created "${name}"`;
  }

  if (!cell) {
    throw new Error(`No block named "${name}"`);
  }

  if (tool === "read_block") {
    return cell.document.getText();
  }

  if (tool === "edit_block") {
    const edited = await replaceDocumentText(
      cell.document,
      mcpCheckCode(args.code)
    );
    if (!edited) {
      throw new Error("VS Code rejected the edit");
    }
    return `Edited "${name}"`;
  }

  throw new Error(`Unknown tool "${tool}"`);
}
async function mcpReply(message: any): Promise<object> {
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
    try {
      const text = await mcpCall(params?.name, params?.arguments ?? {});
      return buildSuccessResponse({ content: [{ type: "text", text }] });
    } catch (error) {
      const text = getErrorMessage(error);
      return buildSuccessResponse({
        content: [{ type: "text", text }],
        isError: true
      });
    }
  }
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: "Method not found" }
  };
}
function startMcpServer(token: string, port: number): http.Server {
  const server = http.createServer((request, response) => {
    const send = (status: number, body?: object) => {
      response.writeHead(
        status,
        body ? { "Content-Type": "application/json" } : {}
      );
      response.end(body ? JSON.stringify(body) : undefined);
    };
    if (request.headers.origin !== undefined) {
      return send(403);
    }
    if (request.headers.authorization !== `Bearer ${token}`) {
      return send(401);
    }
    if (request.url !== "/mcp") {
      return send(404);
    }
    if (request.method !== "POST") {
      return send(405);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MCP_MAX_BODY) {
        request.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    request.on("end", async () => {
      let message: any;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return send(400);
      }
      // notifications and responses need no answer
      if (message?.id === undefined || !message.method) {
        return send(202);
      }
      send(200, await mcpReply(message));
    });
  });
  server.on("error", (error) => {
    vscode.window.showWarningMessage(
      `Program Notebook: the MCP server did not start: ${error.message}`
    );
  });
  server.listen(port, "127.0.0.1", ()=>{
    vscode.window.showInformationMessage(
      `Program Notebook: MCP enabled at port ${port}`
    );
  });
  return server;
}
export function activate(context: vscode.ExtensionContext) {
  ignoreRejection(dropStaleLinks());

  const blocksTreeProvider = new BlocksTreeProvider();

  const blocksView = vscode.window.createTreeView(
    "notebook.markdown.blocks", {
      treeDataProvider: blocksTreeProvider
    }
  );

  context.subscriptions.push(blocksView);

  context.subscriptions.push(
    vscode.workspace.registerNotebookSerializer(
      "notebook.markdown",
      new MarkdownNotebookSerializer(),
      { transientOutputs: true }
    )
  );
  context.subscriptions.push(
    vscode.notebooks.registerNotebookCellStatusBarItemProvider(
      "notebook.markdown",
      new TitleStatusBarProvider()
    )
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.editTitle", editCellTitle)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.revealBlock", revealBlock)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.revealCellIndex", revealCellIndex)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.pickUsage", pickUsage)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.toggleBlocksSort", () =>
      blocksTreeProvider.toggleSort()
    )
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.splitSelection", (resource?: vscode.Uri) => {
      return splitSelection(resource, true);
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.splitOff", (resource?: vscode.Uri) => {
      return splitSelection(resource, false);
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.copyCells", copyCells("notebook.cell.copy"))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.cutCells", copyCells("notebook.cell.cut"))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.pasteCells", pasteCells)
  );
  context.subscriptions.push(
    vscode.workspace.onDidChangeNotebookDocument((changeEvent) => {
      const added = changeEvent.contentChanges.flatMap((change) => change.addedCells);
      const titles = copiedTitles;

      // hopeful thinking here
      if (!isPasting ||
      added.length === 0 ||
      added.length !== titles.length) {
        return;
      }

      isPasting = false;
      const edits: vscode.NotebookEdit[] = [];
      for (let index = 0; index < added.length; index++) {
        const cell = added[index];
        const title = titles[index];
        if (title) {
          edits.push(
            vscode.NotebookEdit.updateCellMetadata(cell.index, {
              ...cell.metadata,
              title
            })
          );
        }
      }
      const workspaceEdit = new vscode.WorkspaceEdit();
      workspaceEdit.set(changeEvent.notebook.uri, edits);
      void vscode.workspace.applyEdit(workspaceEdit);
    })
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.mergeIntoCaller", mergeIntoCaller)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.goToBlock", goToBlock)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.tangle", tangleNotebook)
  );
  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.weave", weaveNotebook)
  );
  context.subscriptions.push(
    vscode.languages.registerDocumentLinkProvider(
      { notebookType: "notebook.markdown" },
      new BlockRefLinkProvider()
    )
  );
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(
      { notebookType: "notebook.markdown" },
      new BlockRefCompletionProvider(),
      "{"
    )
  );
  context.subscriptions.push(
    vscode.languages.registerDocumentSemanticTokensProvider(
      { notebookType: "notebook.markdown" },
      new BlockRefSemanticTokensProvider(),
      BLOCK_REF_LEGEND
    )
  );
  context.subscriptions.push(
    vscode.languages.registerDocumentSymbolProvider(
      { notebookType: "notebook.markdown" },
      new BlockTitleSymbolProvider()
    )
  );
  const mcpPort = vscode.workspace
    .getConfiguration("slopunslop")
    .get<number>("mcpPort", 47615);

  let setupFunction = async () => {  };

  if (!Number.isInteger(mcpPort) || mcpPort > 65535)
  {
    vscode.window.showErrorMessage(
      "Program Notebook: Invalid MCP port number. Change it, then reload again"
    );
  }
  else
  {
    if (mcpPort >= 1024)
    {
      const mcpToken =
        context.globalState.get<string>("mcpToken") ??
        crypto.randomBytes(24).toString("hex");

      void context.globalState.update("mcpToken", mcpToken);
      const mcpServer = startMcpServer(mcpToken, mcpPort);
      context.subscriptions.push(
        { dispose: () => mcpServer.close() }
      );
      setupFunction = async() => { await vscode.env.clipboard.writeText(
        `claude mcp add --transport http slopunslop http://127.0.0.1:${mcpPort}/mcp --header "Authorization: Bearer ${mcpToken}"`
      );
      vscode.window.showInformationMessage(
        "Program Notebook: copied the Claude MCP setup command"
      ); };
    }
    else
    {
      setupFunction = async() => {
        vscode.window.showInformationMessage(
          "Program Notebook: MCP currently disabled, set its port to 1024 or higher to enable it"
        );
      };
    }
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "notebook.markdown.copyMcpSetup",
      setupFunction
    )
  );

  const setFollow = async (enabled: boolean) => {
    followEnabled = enabled;
    await context.workspaceState.update("slopunslop.follow", enabled);
    await vscode.commands.executeCommand("setContext", "slopunslop.follow", enabled);
    if (enabled) {
      // catch up at once
      followCell(
        blocksView,
        blocksTreeProvider,
        selectedCell(vscode.window.activeNotebookEditor)
      );
    }
  };

  followEnabled = context.workspaceState.get<boolean>("slopunslop.follow", true);

  void vscode.commands.executeCommand("setContext", "slopunslop.follow", followEnabled);

  context.subscriptions.push(
    vscode.commands.registerCommand("notebook.markdown.followOn", () => setFollow(true)),
    vscode.commands.registerCommand("notebook.markdown.followOff", () => setFollow(false))
  );

  context.subscriptions.push(
    blocksView.onDidChangeVisibility((visibilityEvent) => {
      if (visibilityEvent.visible) {
        followCell(
          blocksView,
          blocksTreeProvider,
          selectedCell(vscode.window.activeNotebookEditor)
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeNotebookEditorSelection((selectionEvent) => {
      followCell(
        blocksView,
        blocksTreeProvider,
        selectedCell(selectionEvent.notebookEditor)
      );
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((textEditor) => {
      if (textEditor) {
        followCell(
          blocksView,
          blocksTreeProvider,
          findOwningCell(textEditor.document)
        );
      }
    })
  );

  context.subscriptions.push(
    vscode.window.onDidChangeActiveNotebookEditor((notebookEditor) => {
      blocksTreeProvider.refresh();
      followCell(blocksView, blocksTreeProvider, selectedCell(notebookEditor));
    })
  );

  const tangledContentProvider = new TangledContentProvider();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      "program-tangled",
      tangledContentProvider
    )
  );

  const jupyterController = vscode.notebooks.createNotebookController(
    "slopunslop-jupyter",
    "notebook.markdown",
    "NailIt (! blocks)"
  );
  jupyterController.description = "Runs ! blocks via their #! line";
  jupyterController.supportsExecutionOrder = false;
  jupyterController.executeHandler = async (cells, notebook, controller) => {
    await executeNotebookCells(
      cells,
      notebook,
      controller,
      (editedNotebook) => {
        for (const cell of editedNotebook.getCells()) {
          const uri = tangleUriFor(cell);
          if (uri) {
            tangledContentProvider.invalidate(uri);
          }
        }
        const notebookPrefix = editedNotebook.uri.toString() + " ";
        for (const cacheKey of [...rootFileCache.keys()]) {
          if (cacheKey.startsWith(notebookPrefix)) {
            rootFileCache.delete(cacheKey);
            rootFileWrites.delete(cacheKey);
          }
        }

        fileRootCache.clear();
        const notebookKey = editedNotebook.uri.toString();
        if (tangleDirs.has(notebookKey)) {
          clearTimeout(resyncTimers.get(notebookKey));
          resyncTimers.delete(notebookKey);
          ignoreRejection(syncTangleTree(editedNotebook));
        }
      }
    );
  };
  context.subscriptions.push(jupyterController);
  context.subscriptions.push(
    vscode.workspace.onDidCloseNotebookDocument((closedNotebook) => {
      clearJupyterOutputsForNotebook(closedNotebook);
    })
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeNotebookDocument((changeEvent) => {
      const editedNotebook = changeEvent.notebook;
      if (editedNotebook === vscode.window.activeNotebookEditor?.notebook) {
        blocksTreeProvider.refresh();
      }
      for (const cell of editedNotebook.getCells()) {
        const uri = tangleUriFor(cell);
        if (uri) {
          tangledContentProvider.invalidate(uri);
        }
      }
      const notebookPrefix = editedNotebook.uri.toString() + " ";
      for (const cacheKey of [...rootFileCache.keys()]) {
        if (cacheKey.startsWith(notebookPrefix)) {
          rootFileCache.delete(cacheKey);
          rootFileWrites.delete(cacheKey);
        }
      }

      fileRootCache.clear();
      const notebookKey = editedNotebook.uri.toString();
      if (tangleDirs.has(notebookKey)) {
        clearTimeout(resyncTimers.get(notebookKey));
        resyncTimers.set(
          notebookKey,
          setTimeout(() => {
            resyncTimers.delete(notebookKey);
            ignoreRejection(syncTangleTree(editedNotebook));
          }, 800)
        );
      }
    })
  );
  context.subscriptions.push(
    vscode.languages.registerHoverProvider(
      { notebookType: "notebook.markdown" },
      new TangledHoverProvider()
    ),
    vscode.languages.registerDefinitionProvider(
      { notebookType: "notebook.markdown" },
      new TangledDefinitionProvider()
    ),
    vscode.languages.registerCompletionItemProvider(
      { notebookType: "notebook.markdown" },
      new TangledCompletionProvider()
    ),
    vscode.languages.registerSignatureHelpProvider(
      { notebookType: "notebook.markdown" },
      new TangledSignatureHelpProvider(),
      "(",
      ","
    )
  );
  const tangledDiagnostics =
    vscode.languages.createDiagnosticCollection("program-tangled");

  context.subscriptions.push(
    tangledDiagnostics,
    vscode.languages.onDidChangeDiagnostics((diagnosticEvent) => {
      for (const uri of diagnosticEvent.uris) {
        if (uri.scheme === "program-tangled") {
          const tangled = getTangle(uri);
          if (tangled) {
            void syncFileDiagnostics(tangledDiagnostics, uri, tangled);
          }
          continue;
        }
        const result = getLastTangleForFile(uri);
        if (result) {
          void syncFileDiagnostics(tangledDiagnostics, uri, result);
        }
      }
    })
  );
}
const resyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
export async function deactivate() {
  for (const timer of resyncTimers.values()) {
    clearTimeout(timer);
  }
  resyncTimers.clear();
  if (linkedKey && savedOwn !== null) {
    ignoreRejection(
      raConfig().update(
        "linkedProjects",
        savedOwn,
        vscode.ConfigurationTarget.Workspace
      )
    );
  }
  for (const directory of tangleDirs.values()) {
    fs.rmSync(directory, { recursive: true, force: true });
  }

  tangleDirs.clear();
}