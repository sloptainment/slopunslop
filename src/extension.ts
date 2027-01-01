import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as http from "http";
import * as crypto from "crypto";
import type * as core from "./core";
import {
  completeBlockName,
  findBlockReferences,
  findFileRootUncached,
  findNamedCell,
  getCellDisplayName,
  getCellTitle,
  getErrorMessage,
  getFileRootCells,
  getNamedCodeCells,
  getSelectedLineRange,
  mapCellOffsetToTangled,
  mapTangledOffsetToCell,
  mcpAnswer,
  mcpDescribeCursor,
  mcpPick,
  mcpRun,
  mcpToolResult,
  parseCells,
  planMerge,
  planRename,
  planSplit,
  pluralize,
  referenceLines,
  referencers,
  serializeCells,
  tangleBlock,
  validateNewBlockName,
  weaveNotebookCells
} from "./core";

type TangleSegment = core.TangleSegment<vscode.NotebookCell>;
type TangleResult = core.TangleResult<vscode.NotebookCell>;

class MarkdownNotebookSerializer implements vscode.NotebookSerializer {
  deserializeNotebook(content: Uint8Array): vscode.NotebookData {
    const source = new TextDecoder().decode(content);
    const cells = parseCells(source).map((parsed) => {
      const cell = new vscode.NotebookCellData(
        parsed.kind,
        parsed.text,
        parsed.languageId
      );
      if (parsed.title) {
        cell.metadata = { title: parsed.title };
      }
      return cell;
    });
    return new vscode.NotebookData(cells);
  }

  serializeNotebook(data: vscode.NotebookData): Uint8Array {
    const cells = data.cells.map((cell) => ({
      kind: cell.kind,
      text: cell.value,
      languageId: cell.languageId,
      title: getCellTitle(cell)
    }));
    return new TextEncoder().encode(serializeCells(cells));
  }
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
    const completion = completeBlockName(owningCell.notebook, linePrefix);
    if (!completion) {
      return undefined;
    }
    const replaceStart = position.translate(0, -completion.typed.length);
    const completionItems: vscode.CompletionItem[] = [];
    for (const name of completion.names) {
      const item = new vscode.CompletionItem(
        name,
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
function requireActiveNotebook(): vscode.NotebookDocument | undefined {
  const notebook = vscode.window.activeNotebookEditor?.notebook;
  if (!notebook) {
    vscode.window.showWarningMessage("Program Notebook: open a notebook first.");
    return undefined;
  }
  return notebook;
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
async function editCellTitle(cell: vscode.NotebookCell) {
  const notebook = cell.notebook;
  const plan = planRename(cell); // counts the mentions before the edit, not after
  const currentTitle = plan.currentTitle;
  const referenceLocations = currentTitle
    ? referenceRanges(notebook, currentTitle)
    : [];

  const input = await vscode.window.showInputBox({
    prompt: plan.prompt,
    value: currentTitle,
    validateInput: (candidate) =>
      validateNewBlockName(notebook, candidate, {
        currentTitle,
        currentCell: cell,
        emptyMessage: plan.emptyMessage
      })
  });
  if (input === undefined) {
    return;
  }
  const newTitle = input.trim();
  if (newTitle === currentTitle) {
    return;
  }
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
    vscode.window.showInformationMessage(`Program Notebook: ${plan.done}`);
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
  const confirmation = await vscode.window.showInformationMessage(
    `Tangle to ${targetDirectory}?`,
    { modal: true },
    "OK"
  );
  if (confirmation !== "OK") {
    return;
  }
  const resolvedTarget = path.resolve(targetDirectory);
  let writtenCount = 0;
  const failures: string[] = [];

  for (const rootBlock of rootBlocks) {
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
      const tangled = tangleBlock(rootBlock.cell, new Set());
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, tangled.text, "utf8");
      writtenCount += 1;
    } catch (error) {
      const message = getErrorMessage(error);
      failures.push(`${rootBlock.title} (${message})`);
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
  const documentTitle = notebook.uri.scheme === "file"
    ? path.basename(notebook.uri.fsPath)
    : path.posix.basename(notebook.uri.path) || "notebook.md";
  const woven = weaveNotebookCells(
    notebook.getCells(),
    inputTemplate,
    documentTitle
  );

  try {
    fs.writeFileSync(destinationUri.fsPath, woven.html, "utf8");
  } catch (error) {
    const message = getErrorMessage(error);
    vscode.window.showErrorMessage(
      `Program Notebook: could not write "${destinationUri.fsPath}": ${message}`
    );
    return;
  }

  if (woven.missing.length > 0) {
    vscode.window.showWarningMessage(
      `Program Notebook: wove to ${destinationUri.fsPath}, with missing block reference(s): ${woven.missing.join(", ")}.`
    );
    return;
  }

  vscode.window.showInformationMessage(
    `Program Notebook: wove to ${destinationUri.fsPath}.`
  );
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
  const plan = planMerge(cell);
  if ("problem" in plan) {
    vscode.window.showWarningMessage(`Program Notebook: ${plan.problem}`);
    return;
  }
  const notebook = plan.cell.notebook;
  const callerDocument = plan.caller.document;

  const mergeEdit = new vscode.WorkspaceEdit();
  mergeEdit.replace(
    callerDocument.uri,
    new vscode.Range(
      callerDocument.positionAt(plan.start),
      callerDocument.positionAt(plan.end)
    ),
    plan.text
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
      new vscode.NotebookRange(plan.cell.index, plan.cell.index + 1)
    )
  ]);
  const removed = await vscode.workspace.applyEdit(removeEdit);
  if (!removed) {
    vscode.window.showErrorMessage(
      `Program Notebook: the code is now in "${plan.callerName}", but the block "${plan.title}" was not deleted.`
    );
    return;
  }
  vscode.window.showInformationMessage(`Program Notebook: ${plan.done}`);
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
  const plan = planSplit(
    document.getText().replaceAll("\r\n", "\n"),
    getSelectedLineRange(selection)
  );
  if ("problem" in plan) {
    vscode.window.showWarningMessage(`Program Notebook: ${plan.problem}`);
    return;
  }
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
    plan.body
  );
  if (!inserted) {
    vscode.window.showErrorMessage("Program Notebook: could not add the new block.");
    return;
  }
  const updateOriginal = new vscode.WorkspaceEdit();
  const replacement = includeReference ? `${plan.indent}@{${title}}` : "";
  updateOriginal.replace(
    document.uri,
    new vscode.Range(
      plan.first,
      0,
      plan.last,
      document.lineAt(plan.last).text.length
    ),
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
const MCP_MAX_BODY = 1024 * 1024;

function mcpNotebook(wanted?: string): vscode.NotebookDocument {
  const openNotebooks = vscode.workspace.notebookDocuments.filter(
    (notebook) => notebook.notebookType === "notebook.markdown"
  );
  const openPaths = openNotebooks.map((notebook) => notebook.uri.fsPath);
  return openNotebooks[mcpPick(openPaths, wanted)];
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
  const serializedHead = serializeCells(
    notebook
      .getCells(new vscode.NotebookRange(0, cellIndex + 1))
      .map((notebookCell) => ({
        kind: notebookCell.kind,
        text: notebookCell === cell ? "" : notebookCell.document.getText(),
        languageId: notebookCell.document.languageId,
        title: getCellTitle(notebookCell)
      }))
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

  return mcpDescribeCursor(cell, notebook.uri.fsPath, selection);
}
async function mcpCall(tool: string, args: any): Promise<string> {
  if (tool === "get_cursor") {
    return mcpCursor(args.notebook);
  }

  const notebook = mcpNotebook(args.notebook);
  const outcome = mcpRun(notebook, tool, args);
  let applied = true;
  if ("insertAt" in outcome) {
    applied = await insertCodeCell(
      notebook,
      outcome.insertAt,
      outcome.name,
      outcome.languageId,
      outcome.code
    );
  } else if ("replace" in outcome) {
    applied = await replaceDocumentText(outcome.replace.document, outcome.code);
  }
  if (!applied) {
    throw new Error("VS Code rejected the edit");
  }
  return outcome.reply;
}
async function mcpReply(message: any): Promise<object> {
  const answer = mcpAnswer(message);
  if (answer) {
    return answer;
  }
  const { id, params } = message;
  try {
    const text = await mcpCall(params?.name, params?.arguments ?? {});
    return mcpToolResult(id, text, false);
  } catch (error) {
    return mcpToolResult(id, getErrorMessage(error), true);
  }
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
      new MarkdownNotebookSerializer()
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