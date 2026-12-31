<!-- notebook -->

# slopunslop

a.k.a **Only YOU can unslop the slop**!

a.k.a **WHERE THE FUCK HAS THIS BEEN ALL MY LIFE**

it's a VS Code extension that renders a literate programming markdown file
(of the [Nailit](https://github.com/zoomten/nailit) format) as a modern "literate"
programming notebook, the same kind as used by jupyter notebook.

it's surprisingly workable

## why have this?

"vibe coding" *usually means* you don't look at the code.

it is ONE mode of using AI to code, not the ONLY mode.

it's basically the default because you have to look at so many files and 90%
of the time it does what you want (with a good model) so there's less of a
reason to look at what it does so you just ""trust"" the thing

### first, read the code

you want to *force* yourself to look at the code, and a good way to do that
is by having it in one file

you'll be able to question the AI's decisions and actually figure out
how exactly it can be made better, whether if you know a more pragmatic
approach to X or that the architecture is fucked up to begin with

### second, explain the code

your next goal is to be able to explain it

not only what it does, but also *why* it does, like what warts does this
try to avoid

the AI certainly can recover the mechanical WHYs like that for you, but
the existential WHY (as in "why do we have this thing to begin with") remains
with you to add

### third, own the code

you want to add something to it. since knuthian literate programming allows
reordering in ANY context -- *ABSOLUTELY* ANY context -- your goal should be
to make it so that everything you need to add a feature is right next to
each other, i.e. high locality

less chance for you to "miss something" that way

### this also helps you build something up

far easier than recovering a literate program from an existing program
as described above

you just start by making a file code block `/something.c` for instance

and then just sketch out: `@{step 1}`, `@{step 2}`, whatever

this is a use case that works really well with AI

sometimes you'll be surprised that the code blocks it makes is WAY longer
than you've anticipated

and then you'll realize that there's a lot you don't know when you say
"do something here", and then you can learn a bunch from it

## does it apply here?

yes to a degree.

the entire thing is slopped, but i'm using slopunslop itself to unslop the slop

that's why...it's called that

i'm still working on taking my own advice HERE, but it's working pretty well
on a few projects so far where I want to force myself to understand what
i'm writing

## what's in here

* ctrl+click on references works, most basic
* ctrl+click on functions, symbols, etc. for languages with LSP works most of the time
* tangle to a directory
* weave to an html file (built-in template or otherwise)
* split selected into its own block (Split and Include, Split Off)
* merge block
* goto block
* an MCP server

aside from the usual vscode notebook controls

available settings:

* `slopunslop.templateHtml`
* `slopunslop.mcpPort` (< 1024 = disabled)

to use slopunslop's notebook mode, right click any .md and select Open With / Reopen Editor With

## current limitations

* **A LOT OF BUILT-IN VSCODE LANGUAGES doesn't work right**. LSP doesn't ignore their code blocks and there isn't really an elegant way to "fake" it short of adding an unnecessary `program-tangle-*` thing. list below
* this thing **will edit your .vscode** so rust-analyzer can process rust stuff properly, with a cargo.toml. See "Dealing with Rust" for more details.

## these langs may work like shit

ft. red squigglies you didn't ask for

* `json`, `jsonc`, `snippets`
* `typescript` (not `ts` for some reason)
* `javascript`?
* `php`
* `html`
* `css`, `scss`, `sass`

if your lang has a working lsp, it'll probably work well :)

## how to build

just use make, it's got these targets:

```makefile /Makefile
NAILIT ?= nailit

run:
	npm run compile
	vscode --extensionDevelopmentPath=$(CURDIR) sample.md

package:
	npx vsce package

tangle: docs/slopunslop.md docs/slopunslop-jetbrains.md
	$(NAILIT) tangle docs/slopunslop.md .
	$(NAILIT) tangle docs/slopunslop-jetbrains.md .

jetbrains:
	cd jetbrains && ./gradlew buildPlugin

.PHONY: run package tangle jetbrains
```

## one core, two editors

there's also a JetBrains version, and nobody wants to keep two copies of tangle in sync. so the program is cut in three:

* `/src/core.ts` is everything that's only about the *text*: finding fences, references, tangling, weaving, planning a split or a merge, what the MCP tools say. it imports nothing, not even `vscode`
* `/src/extension.ts` is the VS Code half: panels, commands, and asking language servers for things
* `/src/bridge.ts` is the same core for an editor that only has a string to offer. the JetBrains plugin runs the compiled `core.js` and `bridge.js` as they are, see `slopunslop-jetbrains.md`

**if it can be decided by looking at the text, it goes in the core.** then both editors get it.

the core never sees a real `vscode.NotebookCell`, it only asks for something that looks enough like one:

```ts interface Cell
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
```

`vscode.NotebookCell` fits that shape without any wrapping. the functions take a `C extends Cell` and give the same `C` back, so on the VS Code side you put real cells in and get real cells out.

## the entry point

let's see here. when does the extension activate itself? it's a notebook, so it's gonna be when `onNotebook` is fired, and we want a plain markdown notebook:

```json when does the extension activate?
"activationEvents": [
  "onNotebook:@{notebook type}"
],
```

on activation, it's mostly attaching hooks, what these hooks are exactly will be covered here later

```ts function activate(context)
@{remove outdated rust-analyzer project dirs}

@{instantiate blocksTreeProvider}

context.subscriptions.push(
  @{register the serializer}
);
context.subscriptions.push(
  @{register the status bar provider}
);
context.subscriptions.push(
  @{register the edit title command}
);
context.subscriptions.push(
  @{register the reveal block command}
);
context.subscriptions.push(
  @{register the reveal cell command}
);
context.subscriptions.push(
  @{register the pick usage command}
);
context.subscriptions.push(
  @{register the sort command}
);
context.subscriptions.push(
  @{register the split command}
);
context.subscriptions.push(
  @{register the split off command}
);
context.subscriptions.push(
  @{register copy command}
);
context.subscriptions.push(
  @{register cut command}
);
context.subscriptions.push(
  @{register paste command}
);
context.subscriptions.push(
  @{retitle pasted cells}
);
context.subscriptions.push(
  @{register the merge command}
);
context.subscriptions.push(
  @{register the go to block command}
);
context.subscriptions.push(
  @{register the tangle command}
);
context.subscriptions.push(
  @{register the weave command}
);
context.subscriptions.push(
  @{register the reference link provider}
);
context.subscriptions.push(
  @{register the block reference completion provider}
);
context.subscriptions.push(
  @{register the semantic token provider}
);
context.subscriptions.push(
  @{register the symbol provider}
);
@{register the MCP server}

@{connect the Code Blocks view to the cursor}

@{register the tangled content provider}

context.subscriptions.push(
  @{react to a notebook edit}
);
context.subscriptions.push(
  @{register the tangled language features}
);
@{map language server diagnostics to cells}
```

and then these if an edit to the notebook is registered:

```ts react to a notebook edit
vscode.workspace.onDidChangeNotebookDocument((changeEvent) => {
  const editedNotebook = changeEvent.notebook;
  @{refresh the Code Blocks pane if it shows this notebook}
  @{drop the tangled documents of the edited notebook}
  @{drop the cached files and roots of the edited notebook}
  @{schedule a re-sync of the scratch directory}
})
```

## on an unload

it'll try to clean up after itself, of course

```ts function deactivate()
@{cancel the pending re-syncs}
@{restore the rust-analyzer setting on deactivate}
@{delete the scratch directories}
```

## what's a notebook like?

it follows the [NailIt](https://zoomten.github.io/nailit/) format, where it's this lightweight md file that (tries to be) compatible with especially the github markdown renderer

and so code fences are literally the only separation there is

``` notebook type
notebook.markdown
```

you can open a markdown file as a notebook by right clicking and selecting "open with..." or "reopen with...".

### saving

let's start here because this part's easy: just dump the markdown and wrap the code blocks, done

```ts function serializeNotebook(data)
const cells = data.cells.map((cell) => ({
  kind: cell.kind,
  text: cell.value,
  languageId: cell.languageId,
  title: getCellTitle(cell)
}));
return new TextEncoder().encode(serializeCells(cells));
```

```ts function serializeCells(cells)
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
```

each cell's code block has a title in a custom type:

```ts type CellMetadata
type CellMetadata = {
    title?: string
} | undefined;
```

```ts function getCellTitle(cell)
const metadata = cell.metadata as CellMetadata;
return metadata?.title;
```

```ts function getCellDisplayName(cell)
const title = getCellTitle(cell);
if (title) {
  return title;
}
return `cell ${cell.index + 1}`;
```

```ts function formatFenceLanguage(languageId)
if (languageId === "plaintext") {
  return "";
}
return languageId;
```

### loading

*parsing* one on the other hand, isn't so trivial

```ts function deserializeNotebook(content)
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
```

the core remembers where in the file every cell came from. VS Code doesn't care, but an editor that works on the file itself does:

```ts interface ParsedCell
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
```

```ts function parseCells(source)
const cells: ParsedCell[] = [];
let lastIndex = 0;

@{populate cells}

return cells;
```

the fence regex should cleanly match:
* things before it (trimmed from `lastIndex` which is set *after* the code fence)
* things after it

the loop ends at 1 cell before the end so what's left is pushed as well

```ts populate cells
const fence = /^```(\S*)[ \t]*([^\n]*)\n([\s\S]*?)^```$/gm;

for (const match of source.matchAll(fence)) {
  pushMarkupCellIfNotEmpty(cells, source, lastIndex, match.index);
  @{push a code cell for the fence}
  lastIndex = match.index + match[0].length;
}
pushMarkupCellIfNotEmpty(cells, source, lastIndex, source.length);
```

```ts function pushMarkupCellIfNotEmpty(cells, source, from, to)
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
```

as in the format, code blocks actually define the language of the block, the block's title, and the code itself

```ts push a code cell for the fence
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
```

### register the serializer

```ts class MarkdownNotebookSerializer
class MarkdownNotebookSerializer implements vscode.NotebookSerializer {
  deserializeNotebook(content: Uint8Array): vscode.NotebookData {
    @{function deserializeNotebook(content)}
  }

  serializeNotebook(data: vscode.NotebookData): Uint8Array {
    @{function serializeNotebook(data)}
  }
}
```

```ts register the serializer
vscode.workspace.registerNotebookSerializer(
  "@{notebook type}",
  new MarkdownNotebookSerializer()
)
```

## references

to find *code block* references in other code blocks it has to scan every cell
and catch this specific regex:

```ts patterns for references and escapes
const REF_TANGLE = /(\\*)@\{([^}\r\n]+)\}/g;
```

```ts interface BlockReferenceMatch
interface BlockReferenceMatch {
  index: number;
  length: number;
  backslashes: string;
  name: string;
  fullMatch: string;
  escaped: boolean;
}
```

```ts function findBlockReferences(text)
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
```

```ts function referencers(cell)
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
```

```ts function findOwningCell(document)
const targetUri = document.uri.toString();
for (const notebook of vscode.workspace.notebookDocuments) {
  for (const cell of notebook.getCells()) {
    if (cell.document.uri.toString() === targetUri) {
      return cell;
    }
  }
}
return undefined;
```

### go-to references

makes references a link you can ctrl+click through to go to its definition

```ts function BlockRefLinkProvider.provideDocumentLinks(document)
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
    vscode.Uri.parse("command:" + @{reveal block command} + "?" + encodedArgs)
  );
  link.tooltip = `Go to "${reference.name}"`;
  links.push(link);
}
return links;
```

``` reveal block command
"notebook.markdown.revealBlock"
```

```ts class BlockRefLinkProvider
class BlockRefLinkProvider implements vscode.DocumentLinkProvider {
  provideDocumentLinks(document: vscode.TextDocument): vscode.DocumentLink[] {
    @{function BlockRefLinkProvider.provideDocumentLinks(document)}
  }
}
```

```ts register the reference link provider
vscode.languages.registerDocumentLinkProvider(
  { notebookType: "@{notebook type}" },
  new BlockRefLinkProvider()
)
```

### completion

so you can type in `@`, `{`, and then you can pick out a reference to add in there.

```ts constant BLOCK_REF_TRIGGER
const BLOCK_REF_TRIGGER = /@\{([^}]*)$/;
```

```ts function completeBlockName(notebook, linePrefix)
const triggerMatch = linePrefix.match(BLOCK_REF_TRIGGER);
if (!triggerMatch) {
  return undefined;
}
const typed = triggerMatch[1];
const names = getNamedCodeCells(notebook)
  .map((entry) => entry.title)
  .filter((title) => title.startsWith(typed));
return { typed, names };
```

```ts function BlockRefCompletionProvider.provideCompletionItems(document, position)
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
```

```ts class BlockRefCompletionProvider
class BlockRefCompletionProvider implements vscode.CompletionItemProvider {
  provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    @{function BlockRefCompletionProvider.provideCompletionItems(document, position)}
  }
}
```

```ts register the block reference completion provider
vscode.languages.registerCompletionItemProvider(
  { notebookType: "@{notebook type}" },
  new BlockRefCompletionProvider(),
  "{"
)
```

### semantic tokens

for making the links show as bright links and not by the underlying language's tokenizer, which is almost guaranteed to freak out on these things.

```ts constants for semantic tokens
const TOKEN_TYPES = ["blockRef"];
const BLOCK_REF_LEGEND = new vscode.SemanticTokensLegend(TOKEN_TYPES);
```

```ts function BlockRefSemanticTokensProvider.provideDocumentSemanticTokens(document)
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
```

```ts class BlockRefSemanticTokensProvider
class BlockRefSemanticTokensProvider
  implements vscode.DocumentSemanticTokensProvider {
  provideDocumentSemanticTokens(
    document: vscode.TextDocument
  ): vscode.SemanticTokens {
    @{function BlockRefSemanticTokensProvider.provideDocumentSemanticTokens(document)}
  }
}
```

```ts register the semantic token provider
vscode.languages.registerDocumentSemanticTokensProvider(
  { notebookType: "@{notebook type}" },
  new BlockRefSemanticTokensProvider(),
  BLOCK_REF_LEGEND
)
```

### symbols

so it can show up in the outline

```ts function BlockTitleSymbolProvider.provideDocumentSymbols(document)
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
```

```ts class BlockTitleSymbolProvider
class BlockTitleSymbolProvider implements vscode.DocumentSymbolProvider {
  provideDocumentSymbols(
    document: vscode.TextDocument
  ): vscode.DocumentSymbol[] {
    @{function BlockTitleSymbolProvider.provideDocumentSymbols(document)}
  }
}
```

```ts register the symbol provider
vscode.languages.registerDocumentSymbolProvider(
  { notebookType: "@{notebook type}" },
  new BlockTitleSymbolProvider()
)
```

## showing the title

``` edit title command
"notebook.markdown.editTitle"
```

``` reveal cell command
"notebook.markdown.revealCellIndex"
```

``` pick usage command
"notebook.markdown.pickUsage"
```

```ts function TitleStatusBarProvider.provideCellStatusBarItems(cell)
if (cell.kind !== vscode.NotebookCellKind.Code) {
  return undefined;
}

const title = getCellTitle(cell);
const titleItem = new vscode.NotebookCellStatusBarItem(
  title || "Set title…",
  vscode.NotebookCellStatusBarAlignment.Left
);
titleItem.command = {
  command: @{edit title command},
  title: "Edit title",
  arguments: [cell]
};
const items = [titleItem];

if (title) {
  const usages = referencers(cell);
  if (usages.length > 0) {
    @{add status bar item listing code block's refs}
  }
}
return items;
```

```ts add status bar item listing code block's refs
const usageLabels = usages
  .map((usage) => getCellDisplayName(usage))
  .map((usageTitle) => `\`${usageTitle}\``);

const usageItem = new vscode.NotebookCellStatusBarItem(
  `· used in ${usageLabels.join(", ")}`,
  vscode.NotebookCellStatusBarAlignment.Left
);

if (usages.length === 1) {
  usageItem.command = {
    command: @{reveal cell command},
    title: "Go to usage",
    arguments: [cell.notebook.uri.toString(), usages[0].index]
  };
} else {
  usageItem.command = {
    command: @{pick usage command},
    title: "Go to usage",
    arguments: [cell]
  };
}

items.push(usageItem);
```

```ts class TitleStatusBarProvider
class TitleStatusBarProvider
  implements vscode.NotebookCellStatusBarItemProvider {
  provideCellStatusBarItems(
    cell: vscode.NotebookCell
  ): vscode.NotebookCellStatusBarItem[] | undefined {
    @{function TitleStatusBarProvider.provideCellStatusBarItems(cell)}
  }
}
```

```ts register the status bar provider
vscode.notebooks.registerNotebookCellStatusBarItemProvider(
  "@{notebook type}",
  new TitleStatusBarProvider()
)
```

### going to where a code block is

```ts function findNotebookByUri(notebookUriString)
for (const notebook of vscode.workspace.notebookDocuments) {
  if (notebook.uri.toString() === notebookUriString) {
    return notebook;
  }
}
return undefined;
```

```ts function revealCellIndex(notebookUriString, index)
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
```

```ts register the reveal cell command
vscode.commands.registerCommand(@{reveal cell command}, revealCellIndex)
```

```ts function pickUsage(cell)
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
```

```ts register the pick usage command
vscode.commands.registerCommand(@{pick usage command}, pickUsage)
```

```ts function revealBlock(notebookUriString, name, from)
const notebook = findNotebookByUri(notebookUriString);
if (!notebook) {
  return;
}
const cell = findNamedCell(notebook, name);
if (!cell) {
  @{offer to make the nonexistent block a new one under it}
  return;
}
await revealCellIndex(notebookUriString, cell.index);
```

used to just warn when a block didn't exist

now the way litpro works is that you sketch out what kinds
of procedures might happen, a sort of pseudo-code.

with LLMs it's also useful for maintaining control over
sequence, you just tell the clanker to fill stuff in for
you if you so wish.

```ts offer to make the nonexistent block a new one under it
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
```

```ts register the reveal block command
vscode.commands.registerCommand(@{reveal block command}, revealBlock)
```

## the code blocks pane

``` blocks view id
notebook.markdown.blocks
```

``` sort command
"notebook.markdown.toggleBlocksSort"
```

```ts class BlockItem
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
    @{function BlockItem.point(notebookUri, cellIndex)}
  }
}
```

```ts function BlockItem.point(notebookUri, cellIndex)
this.notebookUri = notebookUri;
this.cellIndex = cellIndex;
this.command = {
  command: @{reveal cell command},
  title: "Go to block",
  arguments: [notebookUri.toString(), cellIndex]
};
```

```ts class BlocksTreeProvider
class BlocksTreeProvider implements vscode.TreeDataProvider<BlockItem> {
  private byAlpha = false;
  private emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private items = new Map<string, BlockItem>();

  toggleSort() {
    @{function BlocksTreeProvider.toggleSort()}
  }

  refresh() {
    @{function BlocksTreeProvider.refresh()}
  }

  getTreeItem(element: BlockItem): vscode.TreeItem {
    @{function BlocksTreeProvider.getTreeItem(element)}
  }

  getParent(): BlockItem | undefined {
    @{function BlocksTreeProvider.getParent()}
  }

  getChildren(): BlockItem[] {
    @{function BlocksTreeProvider.getChildren()}
  }

  itemFor(cell: vscode.NotebookCell | undefined): BlockItem | undefined {
    @{function BlocksTreeProvider.itemFor(cell)}
  }
}
```

```ts function BlocksTreeProvider.toggleSort()
this.byAlpha = !this.byAlpha;
this.emitter.fire();
```

```ts function BlocksTreeProvider.refresh()
this.emitter.fire();
```

```ts function BlocksTreeProvider.getTreeItem(element)
return element;
```

```ts function BlocksTreeProvider.getParent()
return undefined;
```

```ts function BlocksTreeProvider.getChildren()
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
```

```ts function BlocksTreeProvider.itemFor(cell)
if (!cell || cell.kind !== vscode.NotebookCellKind.Code) {
  return undefined;
}
const title = getCellTitle(cell);
if (!title) {
  return undefined;
}
this.getChildren(); // make sure the items match the notebook now
return this.items.get(`${cell.notebook.uri.toString()}#${title}`);
```

```ts instantiate blocksTreeProvider
const blocksTreeProvider = new BlocksTreeProvider();

const blocksView = vscode.window.createTreeView(
  "@{blocks view id}", {
    treeDataProvider: blocksTreeProvider
  }
);

context.subscriptions.push(blocksView);
```

```ts refresh the Code Blocks pane if it shows this notebook
if (editedNotebook === vscode.window.activeNotebookEditor?.notebook) {
  blocksTreeProvider.refresh();
}
```

```ts register the sort command
vscode.commands.registerCommand(@{sort command}, () =>
  blocksTreeProvider.toggleSort()
)
```

```json menu toggleBlocksSort in view/title
{
  "command": @{sort command},
  "when": "view == @{blocks view id}",
  "group": "navigation"
}
```

### following the cursor

FollowEnabled here is on by default; the user's choice is kept per workspace

```ts constants for the follow switch
let followEnabled = true;
```

workspaceState key and context key

``` follow key
slopunslop.follow
```

``` follow on command
"notebook.markdown.followOn"
```

``` follow off command
"notebook.markdown.followOff"
```

```ts function ignoreRejection(thenable)
Promise.resolve(thenable).then(undefined, () => undefined);
```

```ts function followCell(view, provider, cell)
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
```

```ts function selectedCell(editor)
const range = editor?.selections[0];
if (!editor || !range || range.start >= editor.notebook.cellCount) {
  return undefined;
}
return editor.notebook.cellAt(range.start);
```

```ts function setFollow(enabled)
followEnabled = enabled;
await context.workspaceState.update("@{follow key}", enabled);
await vscode.commands.executeCommand("setContext", "@{follow key}", enabled);
if (enabled) {
  // catch up at once
  followCell(
    blocksView,
    blocksTreeProvider,
    selectedCell(vscode.window.activeNotebookEditor)
  );
}
```

```ts connect the Code Blocks view to the cursor
const setFollow = async (enabled: boolean) => {
  @{function setFollow(enabled)}
};

followEnabled = context.workspaceState.get<boolean>("@{follow key}", true);

void vscode.commands.executeCommand("setContext", "@{follow key}", followEnabled);

context.subscriptions.push(
  vscode.commands.registerCommand(@{follow on command}, () => setFollow(true)),
  vscode.commands.registerCommand(@{follow off command}, () => setFollow(false))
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
```

```json menu followOff in view/title
{
  "command": @{follow off command},
  "when": "view == @{blocks view id} && @{follow key} != false",
  "group": "navigation@1"
}
```

```json menu followOn in view/title
{
  "command": @{follow on command},
  "when": "view == @{blocks view id} && @{follow key} == false",
  "group": "navigation@1"
}
```

## book editing commands

```ts function getLineIndentAt(text, offset)
const lineStart = text.lastIndexOf("\n", offset - 1) + 1;
const linePrefix = text.slice(lineStart, offset);
const indentMatch = /^[ \t]*/.exec(linePrefix);
if (indentMatch) {
  return indentMatch[0];
}
return "";
```

```ts function referenceLines(notebook, name)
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
```

```ts function referenceRanges(notebook, name)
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
```

```ts function mentions(notebook, name)
let mentionCount = 0;
for (const cell of notebook.getCells()) {
  mentionCount += cell.document.getText().split("\@{" + name + "}").length - 1;
}
return mentionCount;
```

```ts function getNamedCodeCells(notebook)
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
```

```ts function getFileRootCells(notebook)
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
```

```ts function requireActiveNotebook()
const notebook = vscode.window.activeNotebookEditor?.notebook;
if (!notebook) {
  vscode.window.showWarningMessage("Program Notebook: open a notebook first.");
  return undefined;
}
return notebook;
```

```ts function getErrorMessage(error)
if (error instanceof Error) {
  return error.message;
}
return String(error);
```

```ts function pluralize(count, singular)
if (count === 1) {
  return `${count} ${singular}`;
}
return `${count} ${singular}s`;
```

```ts function insertCodeCell(notebook, insertIndex, title, languageId, code)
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
```

```ts function replaceDocumentText(document, newText)
const workspaceEdit = new vscode.WorkspaceEdit();
workspaceEdit.replace(
  document.uri,
  new vscode.Range(0, 0, document.lineCount, 0),
  newText
);
return vscode.workspace.applyEdit(workspaceEdit);
```

```ts function validateNewBlockName(notebook, rawName, options)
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
```

### rename a block

```ts function findNamedCell(notebook, name)
for (const entry of getNamedCodeCells(notebook)) {
  if (entry.title === name) {
    return entry.cell;
  }
}
return undefined;
```

```ts function editCellTitle(cell)
const notebook = cell.notebook;
const plan = planRename(cell); // counts the mentions before the edit, not after
const currentTitle = plan.currentTitle;
const referenceLocations = currentTitle
  ? referenceRanges(notebook, currentTitle)
  : [];

@{prompt for renamed block title}
@{update references to renamed block}
@{update cell metadata with new title}
if (referenceLocations.length > 0) {
  vscode.window.showInformationMessage(`Program Notebook: ${plan.done}`);
}
```

```ts function planRename(cell)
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
```

```ts function otherMentions(count, title)
if (count <= 0) {
  return "";
}
return (
  ` ${pluralize(count, "other mention")} of ` +
  `\@{${title}} (prose or an escape) left as they are.`
);
```

```ts prompt for renamed block title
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
```

```ts update references to renamed block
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
```

```ts update cell metadata with new title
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
```

```ts register the edit title command
vscode.commands.registerCommand(@{edit title command}, editCellTitle)
```

### goto block

``` go to block command
"notebook.markdown.goToBlock"
```

```ts function goToBlock()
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
```

```ts register the go to block command
vscode.commands.registerCommand(@{go to block command}, goToBlock)
```

### tangle

``` tangle command
"notebook.markdown.tangle"
```

```ts function tangleNotebook()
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

@{pick and confirm tangle target folder}
@{write tangled root files to target folder}
@{report tangle outcome}
```

```ts pick and confirm tangle target folder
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
```

```ts write tangled root files to target folder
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
```

```ts report tangle outcome
if (failures.length > 0) {
  vscode.window.showErrorMessage(
    `Program Notebook: tangled ${writtenCount} file(s), failed ${failures.length}: ${failures.join(", ")}.`
  );
  return;
}

vscode.window.showInformationMessage(
  `Program Notebook: tangled ${pluralize(writtenCount, "file")} to ${targetDirectory}.`
);
```

```ts register the tangle command
vscode.commands.registerCommand(@{tangle command}, tangleNotebook)
```

### weave

``` weave command
"notebook.markdown.weave"
```

if `slopunslop.templateHtml` is empty, a built-in standalone HTML template with inline CSS and no scripts is used.

```ts constant DEFAULT_WEAVE_TEMPLATE
export const DEFAULT_WEAVE_TEMPLATE = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title><!-- TITLE --></title>
    <style>
      @{weave theme styles}
      @{weave layout and sidebar styles}
      @{weave content and code block styles}
      @{weave mobile drawer styles}
      @{weave print styles}
    </style>
  </head>
  <body>
    @{weave page body}
  </body>
</html>
`;
```

```css weave light theme tokens
color-scheme: light;
--bg: #ffffff;
--ink: #1d2430;
--muted: #55606e;
--rule: #d5dbe3;
--panel: #f5f7fa;
--head: #e6ecf3;
--accent: #1f5f99;
--ref-bg: #dcebf8;
```

```css weave dark theme tokens
color-scheme: dark;
--bg: #141820;
--ink: #e3e8f0;
--muted: #9aa5b5;
--rule: #333d4d;
--panel: #1b212c;
--head: #232b38;
--accent: #6eb4f7;
--ref-bg: #1f344d;
```

```css weave theme styles
:root {
  @{weave light theme tokens}
  --sidebar-width: 18rem;
  --serif: Georgia, "Times New Roman", serif;
  --sans: system-ui, -apple-system, sans-serif;
  --mono: ui-monospace, "Cascadia Mono", "Source Code Pro", Menlo, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root {
    @{weave dark theme tokens}
  }
}

:root:has(#theme-toggle:checked) {
  @{weave dark theme tokens}
}

@media (prefers-color-scheme: dark) {
  :root:has(#theme-toggle:checked) {
    @{weave light theme tokens}
  }
}
```

```css weave layout and sidebar styles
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
```

```css weave content and code block styles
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
```

```css weave mobile drawer styles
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
```

```css weave print styles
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
```

```html weave page body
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
```

```ts interface WeaveBlock
export interface WeaveBlock {
  kind: "prose" | "code";
  content: string;
  name: string;
  language: string;
}
```

```ts function escapeHtml(text)
return text
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;");
```

```ts function toHtmlId(name)
return name
  .replaceAll("_", "")
  .replaceAll(" ", "")
  .toLowerCase();
```

```ts function slugifyHeading(text, usedHeadingIds)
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
```

```ts function renderInlineMarkdown(rawText)
const placeholders: string[] = [];
@{inline markdown helper functions}

let text = rawText;
@{replace inline code spans and escape raw HTML}
@{render inline images and links}
@{render inline emphasis and restore placeholders}
return text;
```

```ts inline markdown helper functions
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
```

```ts replace inline code spans and escape raw HTML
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
```

```ts render inline images and links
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
```

```ts render inline emphasis and restore placeholders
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
```

```ts function splitTableRow(rowLine)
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
```

```ts function renderProseToHtml(markdown, usedHeadingIds)
const lines = markdown.replace(/\r\n/g, "\n").split("\n");
const output: string[] = [];
let lineIndex = 0;

@{markdown block classifier helpers}

@{consume nested markdown list}

while (lineIndex < lines.length) {
  const currentLine = lines[lineIndex];
  if (currentLine.trim().length === 0) {
    lineIndex += 1;
    continue;
  }

  @{parse markdown heading}

  if (isHorizontalRule(currentLine)) {
    output.push("<hr>");
    lineIndex += 1;
    continue;
  }

  @{parse markdown blockquote}

  @{parse markdown table}

  const listInfo = isListLine(currentLine);
  if (listInfo !== null) {
    output.push(consumeList(listInfo.indent, listInfo.ordered));
    continue;
  }

  @{parse markdown paragraph}
}

return output.join("\n");
```

```ts markdown block classifier helpers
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
```

```ts consume nested markdown list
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
```

```ts parse markdown heading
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
```

```ts parse markdown blockquote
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
```

```ts parse markdown table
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
```

```ts parse markdown paragraph
const paragraphLines: string[] = [];
while (lineIndex < lines.length && !isBlockStart(lineIndex)) {
  paragraphLines.push(lines[lineIndex].trim());
  lineIndex += 1;
}
if (paragraphLines.length > 0) {
  output.push(`<p>${renderInlineMarkdown(paragraphLines.join(" "))}</p>`);
}
```

```ts function renderCodeContent(rawContent)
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
```

```ts function weaveBlocks(blocks)
const referenceLists = new Map<string, Set<string>>();
const missingReferences: string[] = [];

@{register named code blocks for weaving}
@{collect back-references and missing references}

const usedHeadingIds = new Map<string, number>();
let generatedHtml = "";

@{render prose and code blocks to HTML}

return {
  html: generatedHtml,
  missingReferences
};
```

```ts register named code blocks for weaving
for (let index = 0; index < blocks.length; index++) {
  const block = blocks[index];
  if (block.kind === "code" && block.name.length > 0) {
    if (!referenceLists.has(block.name)) {
      referenceLists.set(block.name, new Set<string>());
    }
  }
}
```

```ts collect back-references and missing references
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
```

```ts render prose and code blocks to HTML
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
```

```ts function buildToc(weavedHtml)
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
```

```ts function buildBlockIndex(weavedHtml)
const codeBlockEntryPattern = /<header class="block-title"><a href="#(.*?)">(.*?)<\/a><\/header>/g;
let result = `<ul class="block-index">`;
let match: RegExpExecArray | null;
while ((match = codeBlockEntryPattern.exec(weavedHtml)) !== null) {
  result += `<li><a href="#${match[1]}">${match[2]}</a></li>`;
}
result += `</ul>`;
return result;
```

```ts function applyHtmlTemplate(weavedHtml, inputTemplate, title)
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
```

```ts function resolveTemplatePath(rawPath, notebook)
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
```

```ts function weaveNotebook()
const notebook = requireActiveNotebook();
if (!notebook) {
  return;
}

@{load custom weave template if configured}
@{pick weave output file}
@{write woven HTML and report status}
```

```ts load custom weave template if configured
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
```

```ts pick weave output file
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
```

```ts function weaveNotebookCells(cells, template, title)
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
```

```ts write woven HTML and report status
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
```

```ts register the weave command
vscode.commands.registerCommand(@{weave command}, weaveNotebook)
```

### merge block into caller

``` merge command
"notebook.markdown.mergeIntoCaller"
```

```ts function indentMultilineText(content, indent)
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
```

```ts function mergeIntoCaller(argument)
let cell: vscode.NotebookCell | undefined;
@{find the cell to merge}
const plan = planMerge(cell);
if ("problem" in plan) {
  vscode.window.showWarningMessage(`Program Notebook: ${plan.problem}`);
  return;
}
const notebook = plan.cell.notebook;
const callerDocument = plan.caller.document;

@{replace the reference with the code, then delete the block}
vscode.window.showInformationMessage(`Program Notebook: ${plan.done}`);
```

what gets merged where, or why it can't be:

```ts function planMerge(cell)
const title = cell ? getCellTitle(cell) : undefined;
if (!cell || cell.kind !== CellKind.Code || !title) {
  return { problem: "put the cursor in a named code block." };
}
if (title.startsWith("/")) {
  return {
    problem: `"${title}" is written to a file; it cannot be merged into another block.`
  };
}
@{find the one reference in ref, refs and callers}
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
```

```ts find the cell to merge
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
```

```ts find the one reference in ref, refs and callers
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
```

```ts replace the reference with the code, then delete the block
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
```

```json menu mergeIntoCaller in editor/context
{
  "command": @{merge command},
  "when": "resourceScheme == 'vscode-notebook-cell' && editorLangId != markdown",
  "group": "1_modification"
}
```

```json menu mergeIntoCaller in view/item/context
{
  "command": @{merge command},
  "when": "view == @{blocks view id}",
  "group": "1_modification"
}
```

```ts register the merge command
vscode.commands.registerCommand(@{merge command}, mergeIntoCaller)
```

### split selection into its own block

``` split command
"notebook.markdown.splitSelection"
```

``` split off command
"notebook.markdown.splitOff"
```

``` split menu condition
resourceScheme == 'vscode-notebook-cell' && editorHasSelection && editorLangId != markdown
```

```ts function getSelectedLineRange(selection)
const firstLine = selection.start.line;
let lastLine = selection.end.line;
// a selection ending at the start of a line does not include that line
if (selection.end.character === 0 && lastLine > firstLine) {
  lastLine -= 1;
}
return { firstLine, lastLine };
```

```ts function planSplit(text, range)
const textLines = text.split("\n");
@{find first and last, the lines of the selection}
@{cut the lines into indent and body}
return { first, last, indent, body };
```

```ts function splitSelection(resource, includeReference)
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
@{ask for the block name in title}
@{insert the new block and update the original selection}
```

```ts find first and last, the lines of the selection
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
```

```ts cut the lines into indent and body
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
```

```ts ask for the block name in title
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
```

```ts insert the new block and update the original selection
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
const replacement = includeReference ? `${plan.indent}\@{${title}}` : "";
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
```

```json menu splitSelection in editor/context
{
  "command": @{split command},
  "when": "@{split menu condition}",
  "group": "1_modification"
}
```

```json menu splitOff in editor/context
{
  "command": @{split off command},
  "when": "@{split menu condition}",
  "group": "1_modification"
}
```

```ts register the split command
vscode.commands.registerCommand(@{split command}, (resource?: vscode.Uri) => {
  return splitSelection(resource, true);
})
```

```ts register the split off command
vscode.commands.registerCommand(@{split off command}, (resource?: vscode.Uri) => {
  return splitSelection(resource, false);
})
```

## copy and paste blocks

vscode by default gets rid of metadata on paste. But the copy and paste functionality *is* overridable, and we sadly have to do that.

it's by far the easiest way to move around code blocks because dragging them far up and down isn't viable, and doing it from both outlines might not be the best UX or whatever.

### overriding cut and copy

now as to *why* it's not just a `isCut: bool` or whatever...
well it's valid, but I suppose it's lazier/easier to just
pass whatever to execute command.

```ts function copyCells(native)
return async () => {
  const editor = vscode.window.activeNotebookEditor;
  if (editor) {
    copiedTitles = editor.selections.flatMap((range) =>
      editor.notebook.getCells(range).map((cell) => getCellTitle(cell))
    );
  }
  await vscode.commands.executeCommand(native);
};
```

here's where it's copying those titles to:

```ts state for the titles on the clipboard
let copiedTitles: (string | undefined)[] = [];
let isPasting = false;
```

Plug this into the register commands...

```ts register copy command
vscode.commands.registerCommand(@{copy command}, copyCells("notebook.cell.copy"))
```

```ts register cut command
vscode.commands.registerCommand(@{cut command}, copyCells("notebook.cell.cut"))
```

``` copy command
"notebook.markdown.copyCells"
```

``` cut command
"notebook.markdown.cutCells"
```

### overriding paste

```ts function pasteCells()
isPasting = true;
try {
  await vscode.commands.executeCommand("notebook.cell.paste");
} finally {
  isPasting = false;
}
```

```ts register paste command
vscode.commands.registerCommand(@{paste command}, pasteCells)
```

``` paste command
"notebook.markdown.pasteCells"
```

That `executeCommand` then fires this `onDidChange..` event,
which *THEN* renames the just-pasted code blocks.

```ts retitle pasted cells
vscode.workspace.onDidChangeNotebookDocument((changeEvent) => {
  const added = @{which cells were just added};
  const titles = copiedTitles;

  // hopeful thinking here
  if (@{the amount of titles aren't the amount of cells that were added}) {
    return;
  }

  isPasting = false;
  @{actually perform the title edit}
})
```

Yeah. after a change event we start an automated metadata edit event:

```ts actually perform the title edit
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
```

We also check if we've just entered pasting mode here

```ts the amount of titles aren't the amount of cells that were added
!isPasting ||
added.length === 0 ||
added.length !== titles.length
```

```ts which cells were just added
changeEvent.contentChanges.flatMap((change) => change.addedCells)
```

Then it's just the keybindings really

```json contribute the clipboard keybindings
"keybindings": [
  {
    "command": @{copy command},
    "key": "ctrl+c",
    "mac": "cmd+c",
    "when": "@{clipboard keybinding condition}"
  },
  {
    "command": @{cut command},
    "key": "ctrl+x",
    "mac": "cmd+x",
    "when": "@{clipboard keybinding condition}"
  },
  {
    "command": @{paste command},
    "key": "ctrl+v",
    "mac": "cmd+v",
    "when": "@{clipboard keybinding condition}"
  }
],
```

``` clipboard keybinding condition
notebookEditorFocused && !inputFocus && notebookType == '@{notebook type}'
```

## language features inside a cell

```ts register the tangled language features
vscode.languages.registerHoverProvider(
  { notebookType: "@{notebook type}" },
  new TangledHoverProvider()
),
vscode.languages.registerDefinitionProvider(
  { notebookType: "@{notebook type}" },
  new TangledDefinitionProvider()
),
vscode.languages.registerCompletionItemProvider(
  { notebookType: "@{notebook type}" },
  new TangledCompletionProvider()
),
vscode.languages.registerSignatureHelpProvider(
  { notebookType: "@{notebook type}" },
  new TangledSignatureHelpProvider(),
  "(",
  ","
)
```

### resolving a cell position

```ts function resolveTangledPosition(document, position)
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
```

```ts function tangledDocFor(cell)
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
```

### hover

```ts class TangledHoverProvider
class TangledHoverProvider implements vscode.HoverProvider {
  async provideHover(document: vscode.TextDocument, position: vscode.Position) {
    @{function TangledHoverProvider.provideHover(document, position)}
  }
}
```

```ts function TangledHoverProvider.provideHover(document, position)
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
```

### definition

```ts class TangledDefinitionProvider
class TangledDefinitionProvider implements vscode.DefinitionProvider {
  async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    @{function TangledDefinitionProvider.provideDefinition(document, position)}
  }
}
```

```ts function TangledDefinitionProvider.provideDefinition(document, position)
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
```

```ts function locationInCell(uri, range, asked)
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
```

### completion

```ts class TangledCompletionProvider
class TangledCompletionProvider implements vscode.CompletionItemProvider {
  async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    @{function TangledCompletionProvider.provideCompletionItems(document, position)}
  }
}
```

```ts function TangledCompletionProvider.provideCompletionItems(document, position)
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
```

### signature help

```ts class TangledSignatureHelpProvider
class TangledSignatureHelpProvider implements vscode.SignatureHelpProvider {
  async provideSignatureHelp(
    document: vscode.TextDocument,
    position: vscode.Position
  ) {
    @{function TangledSignatureHelpProvider.provideSignatureHelp(document, position)}
  }
}
```

```ts function TangledSignatureHelpProvider.provideSignatureHelp(document, position)
const resolved = await resolveTangledPosition(document, position);
if (!resolved) {
  return undefined;
}
return vscode.commands.executeCommand<vscode.SignatureHelp>(
  "vscode.executeSignatureHelpProvider",
  resolved.tangled.uri,
  resolved.tangledPosition
);
```

### diagnostics

```ts map language server diagnostics to cells
const tangledDiagnostics =
  vscode.languages.createDiagnosticCollection(@{tangle scheme name});

context.subscriptions.push(
  tangledDiagnostics,
  vscode.languages.onDidChangeDiagnostics((diagnosticEvent) => {
    for (const uri of diagnosticEvent.uris) {
      if (uri.scheme === @{tangle scheme name}) {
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
```

```ts function syncFileDiagnostics(collection, fileUri, result)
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
@{map file diagnostics to cell diagnostics}
@{publish updated diagnostics for touched cells}
```

```ts map file diagnostics to cell diagnostics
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
```

```ts publish updated diagnostics for touched cells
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
```

```ts constant diagnosticsByFile
const diagnosticsByFile = new Map<
  string,
  Map<string, { uri: vscode.Uri; list: vscode.Diagnostic[] }>
>();
```

## files on disk

```ts function findFileRoot(cell)
if (fileRootCache.has(cell)) {
  return fileRootCache.get(cell);
}
const root = findFileRootUncached(cell);
fileRootCache.set(cell, root);
return root;
```

```ts constant fileRootCache
const fileRootCache = new Map<
  vscode.NotebookCell,
  vscode.NotebookCell | undefined
>();
```

walking up callers asks for the references of every block on the way, and each time that reads the whole notebook. `callersOf` is there so the bridge can hand over an index it made once instead.

```ts function findFileRootUncached(cell, callersOf)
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
```

```ts function syncTangleTree(notebook)
for (const entry of getFileRootCells(notebook)) {
  await writeRootFile(entry.cell);
}
await linkRustProjects();
```

```ts function writeRootFile(root)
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
```

If reading the target path fails, it is treated as a new file and written out.

```ts function persistRootFile(filePath, notebookUri, title, tangledText)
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
```

```ts function tangleDirFor(notebook)
const key = notebook.uri.toString();
let directory = tangleDirs.get(key);
if (!directory) {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "program-tangle-"));
  tangleDirs.set(key, directory);
}
return directory;
```

`rootFileCache` is keyed by `notebook+title`, and `rootFileOwners` is keyed by file URI string.

```ts tables of the scratch directories
const tangleDirs = new Map<string, string>();
const rootFileCache = new Map<string, TangleResult>();
const rootFileOwners = new Map<
  string,
  { notebookUri: string; title: string }
>();
```

Both maps use the same key as `rootFileCache`.

```ts tables of writes and last results
const rootFileWrites = new Map<string, Promise<void>>();
const rootFileLast = new Map<string, TangleResult>();
```

```ts function getLastTangleForFile(uri)
const owner = rootFileOwners.get(uri.toString());
if (!owner) {
  return undefined;
}
return rootFileLast.get(`${owner.notebookUri} ${owner.title}`);
```

```ts drop the cached files and roots of the edited notebook
const notebookPrefix = editedNotebook.uri.toString() + " ";
for (const cacheKey of [...rootFileCache.keys()]) {
  if (cacheKey.startsWith(notebookPrefix)) {
    rootFileCache.delete(cacheKey);
    rootFileWrites.delete(cacheKey);
  }
}

fileRootCache.clear();
```

```ts schedule a re-sync of the scratch directory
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
```

```ts constant resyncTimers
const resyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
```

```ts cancel the pending re-syncs
for (const timer of resyncTimers.values()) {
  clearTimeout(timer);
}
resyncTimers.clear();
```

```ts delete the scratch directories
for (const directory of tangleDirs.values()) {
  fs.rmSync(directory, { recursive: true, force: true });
}

tangleDirs.clear();
```

### dealing with rust

Rust is quite special ain't it, it wants a Cargo.toml.

```ts function linkRustProjects()
@{collect tangled Cargo manifests}
@{snapshot user linkedProjects setting}
@{discover workspace rust manifests and update setting}
```

Bails out when there are no workspace folders, since there are no workspace settings to write.

```ts collect tangled Cargo manifests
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
```

```ts snapshot user linkedProjects setting
if (savedOwn === null) {
  const existingProjects =
    raConfig().inspect<unknown[]>("linkedProjects")?.workspaceValue ?? [];
  const userProjects = existingProjects.filter(
    (projectPath) =>
      !(typeof projectPath === "string" && projectPath.includes(TANGLE_DIR_MARK))
  );
  savedOwn = userProjects.length > 0 ? userProjects : undefined;
}
```

discovered manifests are sorted because `findFiles` order is not stable and a changed order would rewrite the setting.

`linkedKey` is set before awaiting the settings update so concurrent requests do not re-enter.

```ts discover workspace rust manifests and update setting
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
```

`linkedFor` records the tangled manifests that `linkedKey` was computed for.

```ts state for the rust-analyzer link
const RA_ID = "rust-lang.rust-analyzer";
const TANGLE_DIR_MARK = "program-tangle-";
let linkedKey = "";
let linkedFor = "";
let savedOwn: unknown[] | undefined | null = null;
```

```ts function raConfig()
return vscode.workspace.getConfiguration("rust-analyzer");
```

```ts remove outdated rust-analyzer project dirs
ignoreRejection(dropStaleLinks());
```

```ts function dropStaleLinks()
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
```

```ts restore the rust-analyzer setting on deactivate
if (linkedKey && savedOwn !== null) {
  ignoreRejection(
    raConfig().update(
      "linkedProjects",
      savedOwn,
      vscode.ConfigurationTarget.Workspace
    )
  );
}
```

## virtual documents in memory

```ts register the tangled content provider
const tangledContentProvider = new TangledContentProvider();

context.subscriptions.push(
  vscode.workspace.registerTextDocumentContentProvider(
    @{tangle scheme name},
    tangledContentProvider
  )
);
```

```ts class TangledContentProvider
class TangledContentProvider implements vscode.TextDocumentContentProvider {
  private emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  invalidate(uri: vscode.Uri) {
    @{function TangledContentProvider.invalidate(uri)}
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    @{function TangledContentProvider.provideTextDocumentContent(uri)}
  }
}
```

```ts function TangledContentProvider.provideTextDocumentContent(uri)
return getTangle(uri)?.text ?? "";
```

```ts function TangledContentProvider.invalidate(uri)
tangleCache.delete(uri.toString());
this.emitter.fire(uri);
```

```ts drop the tangled documents of the edited notebook
for (const cell of editedNotebook.getCells()) {
  const uri = tangleUriFor(cell);
  if (uri) {
    tangledContentProvider.invalidate(uri);
  }
}
```

```ts function tangleUriFor(cell)
const title = getCellTitle(cell);
if (!title) {
  return undefined;
}
return vscode.Uri.from({
  scheme: @{tangle scheme name},
  path: `/tangled.${extensionFor(cell)}`,
  query: `notebook=${encodeURIComponent(cell.notebook.uri.toString())}&title=${encodeURIComponent(title)}`,
});
```

``` tangle scheme name
"program-tangled"
```

```ts function extensionFor(cell)
const language = cell.document.languageId;
return LANGUAGE_EXTENSIONS[language] ?? language;
```

```ts table of file extensions by language
const LANGUAGE_EXTENSIONS: Record<string, string> = {
  python: "py",
  typescript: "ts",
  typescriptreact: "tsx",
  javascript: "js",
  javascriptreact: "jsx",
  shellscript: "sh",
  rust: "rs",
};
```

```ts function getTangle(uri)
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
```

```ts function parseTangleQuery(uri)
const params = new URLSearchParams(uri.query);
const notebookUri = params.get("notebook");
const title = params.get("title");
if (!notebookUri || !title) {
  return undefined;
}
return { notebookUri, title };
```

```ts constants for the tangled documents
const tangleCache = new Map<string, TangleResult>();
```

## tangling in memory

```ts interface TangleResult
export interface TangleResult<C> {
  text: string;
  segments: TangleSegment<C>[];
}
```

```ts interface TangleSegment
export interface TangleSegment<C> {
  tangledStart: number;
  tangledEnd: number;
  cell: C;
  cellOffset: number;
}
```

### walking a cell

Tracks visited `ancestors` by title to prevent cycles.

```ts function tangleBlock(cell, ancestors)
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
    @{tangle the referenced block into inner, innerText and outerStart}
    @{map the segments of inner onto the indented text}
  } else {
    appendSegment(reference.fullMatch, reference.index);
  }
  lastIndex = reference.index + reference.length;
}

const remainder = content.slice(lastIndex);
appendSegment(remainder, lastIndex);
return { text, segments };
```

```ts tangle the referenced block into inner, innerText and outerStart
const inner = tangleBlock(referencedCell, ancestors);
const innerText = inner.text.trimEnd();
const outerStart = text.length;
text += indentMultilineText(innerText, indent);
```

```ts map the segments of inner onto the indented text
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
```

### walking the map

`offset < seg.cellOffset` was initially `<=` but it had to be split into two passes, because it was causing a bug where the notebook didn't recognize an inline `reference`, e.g. `@{ref};`.

the first pass matches an offset inside a segment

the second matches an offset right after a segment's last character (e.g. right before a `@{ref}`).

```ts function mapCellOffsetToTangled(segments, cell, offset)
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
```

```ts function rangeToCell(segments, document, range)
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
```

```ts function mapTangledOffsetToCell(segments, offset)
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
```

## the MCP server

because what's good for humans is good for the LLM too.

obviously

``` copy MCP setup command
"notebook.markdown.copyMcpSetup"
```

```ts the MCP server
const MCP_MAX_BODY = 1024 * 1024;

function mcpNotebook(wanted?: string): vscode.NotebookDocument {
  @{function mcpNotebook(wanted)}
}
function mcpCursor(wanted?: string): string {
  @{function mcpCursor(wanted)}
}
async function mcpCall(tool: string, args: any): Promise<string> {
  @{function mcpCall(tool, args)}
}
async function mcpReply(message: any): Promise<object> {
  @{function mcpReply(message)}
}
function startMcpServer(token: string, port: number): http.Server {
  @{function startMcpServer(token, port)}
}
```

the tools themselves are in the core. it can't change a notebook, so when a tool wants to, it says what the change is and the editor makes it:

```ts what the MCP tools do
const MCP_PROTOCOLS = ["2025-06-18", "2025-11-25"];

@{table of MCP tools}

export type McpOutcome<C> =
  | { reply: string }
  | { reply: string; insertAt: number; name: string; languageId: string; code: string }
  | { reply: string; replace: C; code: string };

function mcpCheckCode(code: unknown): string {
  @{function mcpCheckCode(code)}
}
export function mcpPick(openPaths: string[], wanted?: string): number {
  @{function mcpPick(openPaths, wanted)}
}
export function mcpDescribeCursor(
  cell: Cell,
  notebook: string,
  selection: { startLine: number; endLine: number; text: string } | null
): string {
  @{function mcpDescribeCursor(cell, notebook, selection)}
}
export function mcpRun<C extends Cell>(
  notebook: Notebook<C>,
  tool: string,
  args: any
): McpOutcome<C> {
  @{function mcpRun(notebook, tool, args)}
}
export function mcpAnswer(message: any): object | undefined {
  @{function mcpAnswer(message)}
}
export function mcpToolResult(id: unknown, text: string, isError: boolean): object {
  @{function mcpToolResult(id, text, isError)}
}
```

```ts table of MCP tools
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
  @{define get_cursor},
  @{define list_blocks},
  @{define read_block},
  @{define edit_block},
  @{define create_block}
];
```

```ts function mcpNotebook(wanted)
const openNotebooks = vscode.workspace.notebookDocuments.filter(
  (notebook) => notebook.notebookType === "@{notebook type}"
);
const openPaths = openNotebooks.map((notebook) => notebook.uri.fsPath);
return openNotebooks[mcpPick(openPaths, wanted)];
```

```ts function mcpPick(openPaths, wanted)
const matching = wanted
  ? openPaths.filter((openPath) => openPath === wanted)
  : openPaths;
if (matching.length === 1) {
  return openPaths.indexOf(matching[0]);
}
throw new Error(
  `Pass "notebook" as one of the open notebooks: ${JSON.stringify(openPaths)}`
);
```

```ts function mcpCheckCode(code)
if (typeof code !== "string") {
  throw new Error(`"code" must be a string`);
}
if (/^```/m.test(code)) {
  throw new Error("A line starting with ``` would break the notebook file");
}
return code;
```

```ts function mcpCursor(wanted)
@{resolve visible notebook and active code cell}
@{compute saved file line number of cursor cell}
@{compute cursor selection in saved file lines}

return mcpDescribeCursor(cell, notebook.uri.fsPath, selection);
```

```ts function mcpDescribeCursor(cell, notebook, selection)
return JSON.stringify({
  notebook,
  name: getCellTitle(cell),
  language: cell.document.languageId,
  selection,
  code: cell.document.getText()
});
```

```ts resolve visible notebook and active code cell
// typing to the AI takes focus away, so fall back to a visible notebook
const visibleEditors = vscode.window.visibleNotebookEditors.filter(
  (notebookEditor) => notebookEditor.notebook.notebookType === "@{notebook type}"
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
```

```ts compute saved file line number of cursor cell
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
```

```ts compute cursor selection in saved file lines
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
```

```ts define get_cursor
mcpTool(
  "get_cursor",
  'Get the block under the user\'s cursor and the selection, with line numbers in the .md file as it would be saved. Call this first when the user says "this" or "here". Editor selection notes for notebooks have cell-relative line numbers',
  {},
  []
)
```

```ts function mcpCall(tool, args)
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
```

```ts function mcpRun(notebook, tool, args)
if (tool === "list_blocks") {
  @{list the blocks for MCP}
}

const name = args.name;
if (typeof name !== "string" || !name.trim() || name !== name.trim()) {
  throw new Error(`"name" must be a non-empty, trimmed string`);
}

const cell = findNamedCell(notebook, name);

if (tool === "create_block") {
  @{create a block for MCP}
}

if (!cell) {
  throw new Error(`No block named "${name}"`);
}

if (tool === "read_block") {
  return { reply: cell.document.getText() };
}

if (tool === "edit_block") {
  @{edit a block for MCP}
}

throw new Error(`Unknown tool "${tool}"`);
```

```ts define read_block
mcpTool(
  "read_block",
  "Read the code of a named block",
  { name: mcpString },
  ["name"]
)
```

```ts list the blocks for MCP
const blockSummaries = getNamedCodeCells(notebook).map((entry) => ({
  name: entry.title,
  language: entry.cell.document.languageId
}));
return { reply: JSON.stringify(blockSummaries) };
```

```ts define list_blocks
mcpTool(
  "list_blocks",
  "List the named code blocks of an open notebook",
  {},
  []
)
```

```ts create a block for MCP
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
```

```ts define create_block
mcpTool(
  "create_block",
  "Create a named block below the block called `after`, or at the end. The notebook is left unsaved",
  { name: mcpString, code: mcpString, language: mcpString, after: mcpString },
  ["name", "code", "language"]
)
```

```ts edit a block for MCP
return {
  reply: `Edited "${name}"`,
  replace: cell,
  code: mcpCheckCode(args.code)
};
```

```ts define edit_block
mcpTool(
  "edit_block",
  "Replace the code of a named block. The notebook is left unsaved",
  { name: mcpString, code: mcpString },
  ["name", "code"]
)
```

```ts function mcpReply(message)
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
```

everything but `tools/call` has the same answer no matter what's open:

```ts function mcpAnswer(message)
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
```

```ts function mcpToolResult(id, text, isError)
const result: any = { content: [{ type: "text", text }] };
if (isError) {
  result.isError = true;
}
return { jsonrpc: "2.0", id, result };
```

```ts function startMcpServer(token, port)
const server = http.createServer((request, response) => {
  const send = (status: number, body?: object) => {
    response.writeHead(
      status,
      body ? { "Content-Type": "application/json" } : {}
    );
    response.end(body ? JSON.stringify(body) : undefined);
  };
  @{turn away unwanted MCP requests}
  @{read and answer an MCP message}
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
```

```ts turn away unwanted MCP requests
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
```

```ts read and answer an MCP message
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
```

MCP ports below 1024 (i.e. "privileged port") disables the MCP.

i.e. to disable it yourself, you can just set the port number to 0.

```ts register the MCP server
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
    @{generate and register mcpToken}
    const mcpServer = startMcpServer(mcpToken, mcpPort);
    context.subscriptions.push(
      { dispose: () => mcpServer.close() }
    );
    setupFunction = async() => { @{copy MCP setup function} };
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
    @{copy MCP setup command},
    setupFunction
  )
);
```

```ts generate and register mcpToken
const mcpToken =
  context.globalState.get<string>("mcpToken") ??
  crypto.randomBytes(24).toString("hex");

void context.globalState.update("mcpToken", mcpToken);
```

```ts copy MCP setup function
await vscode.env.clipboard.writeText(
  `claude mcp add --transport http slopunslop http://127.0.0.1:${mcpPort}/mcp --header "Authorization: Bearer ${mcpToken}"`
);
vscode.window.showInformationMessage(
  "Program Notebook: copied the Claude MCP setup command"
);
```

```json command copyMcpSetup
{
  "command": @{copy MCP setup command},
  "category": "Program Notebook",
  "title": "Copy Claude MCP Setup Command"
}
```

```json contribute the extension settings
"configuration": {
  "title": "Program Notebook",
  "properties": {
    "slopunslop.mcpPort": {
      "type": "number",
      "default": 47615,
      "description": "Port of the MCP server on 127.0.0.1. Reload the window after changing it. Anything below 1024 disables it."
    },
    "slopunslop.templateHtml": {
      "type": "string",
      "default": "",
      "description": "Path to a custom HTML template file for weaving. Must contain <!-- BODY -->. <!-- TITLE -->, <!-- TOC -->, and <!-- INDEX --> are optional. Leave empty to use the built-in template."
    }
  }
},
```

## the bridge

VS Code hands out cells. an editor that works on the `.md` itself only has its text, so this turns text into something the core accepts, and turns the core's plans back into edits on that text.

everything goes in and out as strings and numbers, because the other side is usually a different language. `openSource` gives back a handle, and every other function takes it. a handle never changes: new text, new handle. that's what makes it okay to remember things in it.

```ts the bridge
// tangled from docs/slopunslop.md
import * as core from "./core";

@{class SourceNotebook}
@{interface TextEdit}

export function openSource(source: string): SourceNotebook {
  return new SourceNotebook(source);
}
export function describe(notebook: SourceNotebook): string {
  @{function describe(notebook)}
}
export function completeName(
  notebook: SourceNotebook,
  linePrefix: string
): string | null {
  const completion = core.completeBlockName(notebook, linePrefix);
  return completion ? JSON.stringify(completion) : null;
}
@{showing a block inside its program}
@{plans as text edits}
export function tangleFiles(notebook: SourceNotebook): string {
  @{function tangleFiles(notebook)}
}
export function proseHtml(notebook: SourceNotebook): string {
  @{function proseHtml(notebook)}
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
@{the MCP tools over text}
```

```ts class SourceNotebook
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
    @{function SourceNotebook.callersOf(cell)}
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
    @{function SourceNotebook.tangledSize(cell)}
  }
}
```

one pass over the whole notebook instead of one pass per block:

```ts function SourceNotebook.callersOf(cell)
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
```

ten blocks that each use the next one ten times is a small file that tangles to gigabytes. JetBrains tangles as soon as a file is opened, so it has to be able to ask how big it would get first. this counts without building anything (indentation isn't counted, close enough):

```ts function SourceNotebook.tangledSize(cell)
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
```

### what's in the file

everything a UI wants to draw, in one go, so it doesn't have to come back here for every line it paints:

```ts function describe(notebook)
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
    references: isCode ? @{references of cell, in file offsets} : []
  };
});
return JSON.stringify(cells);
```

```ts references of cell, in file offsets
core
  .findBlockReferences(cell.at.text)
  .filter((reference) => !reference.escaped)
  .map((reference) => ({
    name: reference.name,
    start: cell.at.textStart + reference.index,
    end: cell.at.textStart + reference.index + reference.length,
    target: core.findNamedCell(notebook, reference.name)?.index ?? -1
  }))
```

### a block inside its program

JetBrains can treat a piece of a file as another language, and it can be told what text goes around and in between the pieces. so a fence gets shown to it as the whole tangled file, with only this block's characters being real. that's what makes `foo` in one block find `int foo` in another.

if a block is used more than once, the first use is the one that counts.

the catch is that every block then drags a whole copy of the program with it. `budget` is how many characters all the copies together may take. over that, blocks only get what they reference themselves, and `focused` (where the cursor is) is the only one that gets everything.

```ts showing a block inside its program
const MAX_CONTEXT = 2_000_000;

function contextFor(
  notebook: SourceNotebook,
  cell: SourceCell,
  budget: number,
  focused: boolean
): core.TangleResult<SourceCell> | undefined {
  @{function contextFor(notebook, cell, budget, focused)}
}
export function contextOf(
  notebook: SourceNotebook,
  index: number,
  budget: number,
  focused: boolean
): string | null {
  @{function contextOf(notebook, index, budget, focused)}
}
export function locate(
  notebook: SourceNotebook,
  index: number,
  budget: number,
  focused: boolean,
  tangledOffset: number
): number {
  @{function locate(notebook, index, budget, focused, tangledOffset)}
}
```

```ts function contextFor(notebook, cell, budget, focused)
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
```

a segment is a run of characters that came from one place, so the segments of this block are the real pieces and whatever is between them is filler. touching pieces are glued back together, tangle cuts at every line when there's an indent.

```ts function contextOf(notebook, index, budget, focused)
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
```

and the way back, for when go to definition lands in the filler:

```ts function locate(notebook, index, budget, focused, tangledOffset)
const context = contextFor(notebook, notebook.cells[index], budget, focused);
const found =
  context && core.mapTangledOffsetToCell(context.segments, tangledOffset);
return found ? found.cell.at.textStart + found.offset : -1;
```

### plans as text edits

```ts interface TextEdit
interface TextEdit {
  start: number;
  end: number;
  text: string;
}
```

all of these answer with either `problem`, or `edits` in file order. none of them overlap.

```ts plans as text edits
function answer(result: object): string {
  return JSON.stringify(result);
}
function inOrder(edits: TextEdit[]): TextEdit[] {
  return edits.sort((first, second) => first.start - second.start);
}
function replaceCode(cell: SourceCell, code: string): TextEdit {
  @{function replaceCode(cell, code)}
}
function insertFence(
  notebook: SourceNotebook,
  insertAt: number,
  name: string,
  languageId: string,
  code: string
): TextEdit {
  @{function insertFence(notebook, insertAt, name, languageId, code)}
}
function removal(notebook: SourceNotebook, cell: SourceCell): TextEdit {
  @{function removal(notebook, cell)}
}
export function checkName(
  notebook: SourceNotebook,
  name: string,
  index: number,
  emptyMessage: string
): string | null {
  @{function checkName(notebook, name, index, emptyMessage)}
}
export function createBlock(
  notebook: SourceNotebook,
  after: number,
  name: string
): string {
  @{function createBlock(notebook, after, name)}
}
export function rename(
  notebook: SourceNotebook,
  index: number,
  newName: string
): string {
  @{function rename(notebook, index, newName)}
}
export function merge(notebook: SourceNotebook, index: number): string {
  @{function merge(notebook, index)}
}
@{moving cells around}
export function split(
  notebook: SourceNotebook,
  index: number,
  from: number,
  to: number,
  name: string,
  includeReference: boolean
): string {
  @{function split(notebook, index, from, to, name, includeReference)}
}
```

an empty fence has no line of its own to put code on:

```ts function replaceCode(cell, code)
const at = cell.at;
const hasLine = at.textEnd < at.end - "```".length;
return {
  start: at.textStart,
  end: at.textEnd,
  text: hasLine || code === "" ? code : code + "\n"
};
```

```ts function insertFence(notebook, insertAt, name, languageId, code)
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
```

```ts function checkName(notebook, name, index, emptyMessage)
const cell = notebook.cells[index];
const problem = core.validateNewBlockName(notebook, name, {
  currentTitle: cell ? (cell.at.title ?? "") : undefined,
  currentCell: cell,
  emptyMessage: (cell && core.planRename(cell).emptyMessage) || emptyMessage
});
return problem ?? null;
```

```ts function createBlock(notebook, after, name)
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
```

```ts function rename(notebook, index, newName)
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
```

VS Code's notebook comes with buttons for adding, moving and deleting cells. an editor without notebooks needs those too. `caret` is where the cursor should end up.

```ts moving cells around
export function addCode(notebook: SourceNotebook, after: number): string {
  @{function addCode(notebook, after)}
}
export function addProse(notebook: SourceNotebook, after: number): string {
  @{function addProse(notebook, after)}
}
export function moveCell(
  notebook: SourceNotebook,
  index: number,
  by: number
): string {
  @{function moveCell(notebook, index, by)}
}
export function deleteCell(notebook: SourceNotebook, index: number): string {
  const cell = notebook.cells[index];
  return answer(
    cell ? { edits: [removal(notebook, cell)] } : { problem: "put the cursor in a cell." }
  );
}
```

a new block speaks the same language as the closest one above it:

```ts function addCode(notebook, after)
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
```

prose that doesn't have any text yet can't be written down in this format, so all this can do is make room for it:

```ts function addProse(notebook, after)
const cell = notebook.cells[after];
if (!cell) {
  return answer({ edits: [{ start: 0, end: 0, text: "\n\n" }], caret: 0 });
}
const { end } = cell.at;
return answer({ edits: [{ start: end, end, text: "\n\n" }], caret: end + 2 });
```

moving is trading places with the neighbor. what's between them stays where it is.

```ts function moveCell(notebook, index, by)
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
```

a cell's blank line goes away along with the cell:

```ts function removal(notebook, cell)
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
```

```ts function merge(notebook, index)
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
```

`from` and `to` are the selection, in file offsets. with an empty `name` it only says whether the selection can be split at all, so the editor can complain before it asks for a name.

```ts function split(notebook, index, from, to, name, includeReference)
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
@{offsets of the split lines in start and end}
return answer({
  edits: [
    { start, end, text: includeReference ? `${plan.indent}\@{${title}}` : "" },
    insertFence(notebook, index + 1, title, cell.at.languageId, plan.body)
  ]
});
```

```ts offsets of the split lines in start and end
const lines = text.split("\n");
const lengthOf = (count: number) =>
  lines.slice(0, count).reduce((sum, line) => sum + line.length + 1, 0);
const start = textStart + lengthOf(plan.first);
const end = textStart + lengthOf(plan.last + 1) - 1;
```

### prose

the same html that weaving makes, one piece per cell, with nothing for the code. a comment like `<!-- notebook -->` is a note to a program and not something to read.

```ts function proseHtml(notebook)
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
```

### tangle

```ts function tangleFiles(notebook)
return JSON.stringify(
  core.getFileRootCells(notebook).map(({ cell, title }) => ({
    title,
    text: notebook.tangle(cell).text
  }))
);
```

### MCP

same tools, but an edit comes back as text edits. errors are thrown on this side of the fence and shouldn't have to survive the trip, so they're turned into `error`.

```ts the MCP tools over text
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
  @{function mcpCursor(notebook, path, from, to)}
}
export function mcpRun(
  notebook: SourceNotebook,
  tool: string,
  args: string
): string {
  @{function mcpRun(notebook, tool, args) over text}
}
```

line numbers are easy here, the file is right there:

```ts function mcpCursor(notebook, path, from, to)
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
```

```ts function mcpRun(notebook, tool, args) over text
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
```

## The manifest

```json contribute the activity bar container and the Code Blocks view
"viewsContainers": {
  "activitybar": [
    @{the Program Notebook container}
  ]
},
"views": {
  "hello": [
    @{the Code Blocks view}
  ]
},
```

```json the Program Notebook container
{
  "id": "hello",
  "title": "Program Notebook",
  "icon": "$(smiley)"
}
```

```json the Code Blocks view
{
  "id": "@{blocks view id}",
  "name": "Code Blocks"
}
```

```json command toggleBlocksSort
{
  "command": @{sort command},
  "title": "Toggle Sort Order",
  "icon": "$(sort-precedence)"
}
```

```json command splitSelection
{
  "command": @{split command},
  "category": "Program Notebook",
  "title": "Split and Include"
}
```

```json command splitOff
{
  "command": @{split off command},
  "category": "Program Notebook",
  "title": "Split Off"
}
```

```json command followOff
{
  "command": @{follow off command},
  "title": "Code Blocks: Following the cursor (click to stop)",
  "icon": "$(eye)"
}
```

```json command followOn
{
  "command": @{follow on command},
  "title": "Code Blocks: Not following the cursor (click to follow)",
  "icon": "$(eye-closed)"
}
```

```json command goToBlock
{
  "command": @{go to block command},
  "category": "Program Notebook",
  "title": "Go to Block by Name"
}
```

```json command tangle
{
  "command": @{tangle command},
  "category": "Program Notebook",
  "title": "Tangle to Folder"
}
```

```json command weave
{
  "command": @{weave command},
  "category": "Program Notebook",
  "title": "Weave to File"
}
```

```json command mergeIntoCaller
{
  "command": @{merge command},
  "category": "Program Notebook",
  "title": "Merge Block into Caller"
}
```

```json contribute the notebook type
"notebooks": [
  {
    "type": "@{notebook type}",
    "displayName": "Notebook",
    "selector": [
      {
        "filenamePattern": "*.md"
      }
    ],
    "priority": "option"
  }
],
```

```json contribute the semantic token type and its color
"semanticTokenTypes": [
  @{blockRef semantic token type}
],
"configurationDefaults": {
  "editor.semanticTokenColorCustomizations": {
    "rules": {
      "blockRef": "#3794FF"
    }
  }
}
```

```json blockRef semantic token type
{
  "id": "blockRef",
  "description": "A \@{name} reference to a named block"
}
```

```json set the scripts and the dev dependencies
"scripts": {
  "compile": "tsc -p .",
  "watch": "tsc -watch -p ."
},
"devDependencies": {
  "@types/node": "^26.6.11",
  "@types/vscode": "^1.85.0",
  "typescript": "^5.4.0"
}
```

## files

```ts import what extension.ts needs from the core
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
```

```ts /src/core.ts
// tangled from docs/slopunslop.md. imports nothing on purpose: every editor runs this file
@{interface Cell}
@{interface ParsedCell}
@{type CellMetadata}
export function getCellTitle(
  cell: { readonly metadata?: { readonly [key: string]: any } }
): string | undefined {
  @{function getCellTitle(cell)}
}
export function getCellDisplayName(cell: Cell): string {
  @{function getCellDisplayName(cell)}
}
export function formatFenceLanguage(languageId: string): string {
  @{function formatFenceLanguage(languageId)}
}
export function pushMarkupCellIfNotEmpty(
  cells: ParsedCell[],
  source: string,
  from: number,
  to: number
): void {
  @{function pushMarkupCellIfNotEmpty(cells, source, from, to)}
}
export function parseCells(source: string): ParsedCell[] {
  @{function parseCells(source)}
}
export function serializeCells(cells: CellSource[]): string {
  @{function serializeCells(cells)}
}
@{patterns for references and escapes}
@{interface BlockReferenceMatch}
export function findBlockReferences(text: string): BlockReferenceMatch[] {
  @{function findBlockReferences(text)}
}
export function getNamedCodeCells<C extends Cell>(
  notebook: Notebook<C>
): Array<{ cell: C; title: string }> {
  @{function getNamedCodeCells(notebook)}
}
export function findNamedCell<C extends Cell>(
  notebook: Notebook<C>,
  name: string
): C | undefined {
  @{function findNamedCell(notebook, name)}
}
export function getFileRootCells<C extends Cell>(
  notebook: Notebook<C>
): Array<{ cell: C; title: string }> {
  @{function getFileRootCells(notebook)}
}
export function getLineIndentAt(text: string, offset: number): string {
  @{function getLineIndentAt(text, offset)}
}
export function referenceLines<C extends Cell>(
  notebook: Notebook<C>,
  name: string
): Array<{ cell: C; start: number; end: number; indent: string }> {
  @{function referenceLines(notebook, name)}
}
export function referencers<C extends Cell>(cell: C): C[] {
  @{function referencers(cell)}
}
export function mentions(notebook: Notebook<Cell>, name: string): number {
  @{function mentions(notebook, name)}
}
export function findFileRootUncached<C extends Cell>(
  cell: C,
  callersOf: (cell: C) => C[] = referencers
): C | undefined {
  @{function findFileRootUncached(cell, callersOf)}
}
@{interface TangleSegment}
@{interface TangleResult}
export function indentMultilineText(content: string, indent: string): string {
  @{function indentMultilineText(content, indent)}
}
export function tangleBlock<C extends Cell>(
  cell: C,
  ancestors: Set<string>
): TangleResult<C> {
  @{function tangleBlock(cell, ancestors)}
}
export function mapTangledOffsetToCell<C>(
  segments: TangleSegment<C>[],
  offset: number
): { cell: C; offset: number } | undefined {
  @{function mapTangledOffsetToCell(segments, offset)}
}
export function mapCellOffsetToTangled<C>(
  segments: TangleSegment<C>[],
  cell: C,
  offset: number
): number | undefined {
  @{function mapCellOffsetToTangled(segments, cell, offset)}
}
@{constant BLOCK_REF_TRIGGER}
export function completeBlockName(
  notebook: Notebook<Cell>,
  linePrefix: string
): { typed: string; names: string[] } | undefined {
  @{function completeBlockName(notebook, linePrefix)}
}
export function getErrorMessage(error: unknown): string {
  @{function getErrorMessage(error)}
}
export function pluralize(count: number, singular: string): string {
  @{function pluralize(count, singular)}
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
  @{function validateNewBlockName(notebook, rawName, options)}
}
function otherMentions(count: number, title: string): string {
  @{function otherMentions(count, title)}
}
export function planRename<C extends Cell>(cell: C) {
  @{function planRename(cell)}
}
export function planMerge<C extends Cell>(cell: C | undefined) {
  @{function planMerge(cell)}
}
export function getSelectedLineRange(selection: {
  start: { line: number };
  end: { line: number; character: number };
}): { firstLine: number; lastLine: number } {
  @{function getSelectedLineRange(selection)}
}
export function planSplit(
  text: string,
  range: { firstLine: number; lastLine: number }
) {
  @{function planSplit(text, range)}
}
@{constant DEFAULT_WEAVE_TEMPLATE}
@{interface WeaveBlock}
export function escapeHtml(text: string): string {
  @{function escapeHtml(text)}
}
export function toHtmlId(name: string): string {
  @{function toHtmlId(name)}
}
export function slugifyHeading(
  text: string,
  usedHeadingIds: Map<string, number>
): string {
  @{function slugifyHeading(text, usedHeadingIds)}
}
export function renderInlineMarkdown(rawText: string): string {
  @{function renderInlineMarkdown(rawText)}
}
export function splitTableRow(rowLine: string): string[] {
  @{function splitTableRow(rowLine)}
}
export function renderProseToHtml(
  markdown: string,
  usedHeadingIds: Map<string, number>
): string {
  @{function renderProseToHtml(markdown, usedHeadingIds)}
}
export function renderCodeContent(rawContent: string): string {
  @{function renderCodeContent(rawContent)}
}
export function weaveBlocks(blocks: WeaveBlock[]): {
  html: string;
  missingReferences: string[];
} {
  @{function weaveBlocks(blocks)}
}
export function buildToc(weavedHtml: string): string {
  @{function buildToc(weavedHtml)}
}
export function buildBlockIndex(weavedHtml: string): string {
  @{function buildBlockIndex(weavedHtml)}
}
export function applyHtmlTemplate(
  weavedHtml: string,
  inputTemplate: string,
  title: string
): string {
  @{function applyHtmlTemplate(weavedHtml, inputTemplate, title)}
}
export function weaveNotebookCells(
  cells: readonly Cell[],
  template: string,
  title: string
): { html: string; missing: string[] } {
  @{function weaveNotebookCells(cells, template, title)}
}
@{what the MCP tools do}
```

```ts /src/bridge.ts
@{the bridge}
```

```ts /src/extension.ts
import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as http from "http";
import * as crypto from "crypto";
@{import what extension.ts needs from the core}

@{class MarkdownNotebookSerializer}
@{class BlockRefLinkProvider}
@{constant fileRootCache}
function findFileRoot(
  cell: vscode.NotebookCell
): vscode.NotebookCell | undefined {
  @{function findFileRoot(cell)}
}
function rangeToCell(
  segments: TangleSegment[],
  document: vscode.TextDocument,
  range: vscode.Range
): vscode.Location | undefined {
  @{function rangeToCell(segments, document, range)}
}
@{constants for the tangled documents}
@{table of file extensions by language}
function extensionFor(cell: vscode.NotebookCell): string {
  @{function extensionFor(cell)}
}
function tangleUriFor(cell: vscode.NotebookCell): vscode.Uri | undefined {
  @{function tangleUriFor(cell)}
}
function parseTangleQuery(
  uri: vscode.Uri
): { notebookUri: string; title: string } | undefined {
  @{function parseTangleQuery(uri)}
}
function getTangle(uri: vscode.Uri): TangleResult | undefined {
  @{function getTangle(uri)}
}
@{class TangledContentProvider}
@{tables of the scratch directories}
function tangleDirFor(notebook: vscode.NotebookDocument): string {
  @{function tangleDirFor(notebook)}
}
@{tables of writes and last results}
async function persistRootFile(
  filePath: string,
  notebookUri: string,
  title: string,
  tangledText: string
): Promise<void> {
  @{function persistRootFile(filePath, notebookUri, title, tangledText)}
}
async function writeRootFile(
  root: vscode.NotebookCell
): Promise<{ fsPath: string; result: TangleResult }> {
  @{function writeRootFile(root)}
}
async function syncTangleTree(
  notebook: vscode.NotebookDocument
): Promise<void> {
  @{function syncTangleTree(notebook)}
}
@{state for the rust-analyzer link}
function raConfig(): vscode.WorkspaceConfiguration {
  @{function raConfig()}
}
async function dropStaleLinks(): Promise<void> {
  @{function dropStaleLinks()}
}
async function linkRustProjects(): Promise<void> {
  @{function linkRustProjects()}
}
async function tangledDocFor(
  cell: vscode.NotebookCell
): Promise<
  | { uri: vscode.Uri; document: vscode.TextDocument; segments: TangleSegment[] }
  | undefined
> {
  @{function tangledDocFor(cell)}
}
function findOwningCell(
  document: vscode.TextDocument
): vscode.NotebookCell | undefined {
  @{function findOwningCell(document)}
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
  @{function resolveTangledPosition(document, position)}
}
function getLastTangleForFile(uri: vscode.Uri): TangleResult | undefined {
  @{function getLastTangleForFile(uri)}
}
@{class TangledHoverProvider}
@{class TangledDefinitionProvider}
async function locationInCell(
  uri: vscode.Uri,
  range: vscode.Range,
  asked: {
    uri: vscode.Uri;
    document: vscode.TextDocument;
    segments: TangleSegment[];
  }
): Promise<vscode.Location | undefined> {
  @{function locationInCell(uri, range, asked)}
}
@{class TangledCompletionProvider}
@{class TangledSignatureHelpProvider}
@{class BlockRefCompletionProvider}
@{constant diagnosticsByFile}
async function syncFileDiagnostics(
  collection: vscode.DiagnosticCollection,
  fileUri: vscode.Uri,
  result: TangleResult
) {
  @{function syncFileDiagnostics(collection, fileUri, result)}
}
@{class BlockTitleSymbolProvider}
@{constants for semantic tokens}
@{class BlockRefSemanticTokensProvider}
function findNotebookByUri(
  notebookUriString: string
): vscode.NotebookDocument | undefined {
  @{function findNotebookByUri(notebookUriString)}
}
async function revealCellIndex(notebookUriString: string, index: number) {
  @{function revealCellIndex(notebookUriString, index)}
}
async function pickUsage(cell: vscode.NotebookCell) {
  @{function pickUsage(cell)}
}
async function revealBlock(notebookUriString: string, name: string, from: number) {
  @{function revealBlock(notebookUriString, name, from)}
}
@{class TitleStatusBarProvider}
@{class BlockItem}
@{class BlocksTreeProvider}
@{constants for the follow switch}
function ignoreRejection(thenable: Thenable<unknown>): void {
  @{function ignoreRejection(thenable)}
}
function followCell(
  view: vscode.TreeView<BlockItem>,
  provider: BlocksTreeProvider,
  cell: vscode.NotebookCell | undefined
) {
  @{function followCell(view, provider, cell)}
}
function selectedCell(
  editor: vscode.NotebookEditor | undefined
): vscode.NotebookCell | undefined {
  @{function selectedCell(editor)}
}
function referenceRanges(
  notebook: vscode.NotebookDocument,
  name: string
): Array<{ cell: vscode.NotebookCell; range: vscode.Range }> {
  @{function referenceRanges(notebook, name)}
}
function requireActiveNotebook(): vscode.NotebookDocument | undefined {
  @{function requireActiveNotebook()}
}
function insertCodeCell(
  notebook: vscode.NotebookDocument,
  insertIndex: number,
  title: string,
  languageId: string,
  code: string
): Thenable<boolean> {
  @{function insertCodeCell(notebook, insertIndex, title, languageId, code)}
}
function replaceDocumentText(
  document: vscode.TextDocument,
  newText: string
): Thenable<boolean> {
  @{function replaceDocumentText(document, newText)}
}
async function editCellTitle(cell: vscode.NotebookCell) {
  @{function editCellTitle(cell)}
}
async function goToBlock() {
  @{function goToBlock()}
}
async function tangleNotebook() {
  @{function tangleNotebook()}
}
function resolveTemplatePath(
  rawPath: string,
  notebook: vscode.NotebookDocument
): string {
  @{function resolveTemplatePath(rawPath, notebook)}
}
async function weaveNotebook() {
  @{function weaveNotebook()}
}
async function mergeIntoCaller(argument?: unknown) {
  @{function mergeIntoCaller(argument)}
}
async function splitSelection(resource?: vscode.Uri, includeReference = true) {
  @{function splitSelection(resource, includeReference)}
}
@{state for the titles on the clipboard}
function copyCells(native: string) {
  @{function copyCells(native)}
}
async function pasteCells() {
  @{function pasteCells()}
}
@{the MCP server}
export function activate(context: vscode.ExtensionContext) {
  @{function activate(context)}
}
@{constant resyncTimers}
export async function deactivate() {
  @{function deactivate()}
}
```

```json /package.json
{
  "name": "slopunslop",
  "displayName": "slopunslop",
  "version": "0.0.1",
  "publisher": "local",
  "repository": "/ramdisk/nail",
  "engines": {
    "vscode": "^1.85.0"
  },
  "main": "./out/extension.js",
  @{when does the extension activate?}
  "contributes": {
    @{contribute the activity bar container and the Code Blocks view}
    "menus": {
      "view/title": [
        @{menu toggleBlocksSort in view/title},
        @{menu followOff in view/title},
        @{menu followOn in view/title}
      ],
      "editor/context": [
        @{menu splitSelection in editor/context},
        @{menu splitOff in editor/context},
        @{menu mergeIntoCaller in editor/context}
      ],
      "view/item/context": [
        @{menu mergeIntoCaller in view/item/context}
      ]
    },
    "commands": [
      @{command toggleBlocksSort},
      @{command splitSelection},
      @{command splitOff},
      @{command followOff},
      @{command followOn},
      @{command goToBlock},
      @{command tangle},
      @{command weave},
      @{command mergeIntoCaller},
      @{command copyMcpSetup}
    ],
    @{contribute the notebook type}
    @{contribute the extension settings}
    @{contribute the clipboard keybindings}
    @{contribute the semantic token type and its color}
  },
  @{set the scripts and the dev dependencies}
}

```

```json /tsconfig.json
{
  "compilerOptions": {
    "module": "commonjs",
    "target": "ES2022",
    "outDir": "out",
    "rootDir": "src",
    "strict": true,
    "sourceMap": true
  }
}

```
