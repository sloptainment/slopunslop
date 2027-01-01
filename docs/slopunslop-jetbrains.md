<!-- notebook -->

# slopunslop for JetBrains IDEs

the other half of [slopunslop](slopunslop.md). same format, same core, different editor. works in IntelliJ, WebStorm, RustRover, CLion and so on, from 2025.1 up.

**nothing in here knows how to tangle.** parsing, references, tangling, weaving, planning a split or merge, and the MCP tools are all in `/src/core.ts`, and this runs the compiled js. if you want to change what a command *does*, that's in `slopunslop.md`. this one is for how it shows up in the IDE.

tangle this one from the repo's root, same as the other. everything ends up in `jetbrains/`.

## what's different from VS Code

VS Code has notebooks, JetBrains has no public way to make one. so this starts from the other end: it's the normal Markdown editor, and it learns what blocks are. the notebook is a second tab that draws over the same text, see "the notebook view".

in exchange:

* saving never rewrites your file, because it never turned into cells to begin with
* every command is a single undo
* a block is shown to the IDE as part of the whole program, so there are no temp folders and nothing edits your project settings
* Shift+F6 on a block's title or on a reference renames both

and the not so good parts:

* **the IDE has to know the language.** blocks in one it doesn't know are plain text. some, like Java, only report syntax errors for code inside another file
* problems in blocks are hidden by default. that's the Markdown plugin's setting ("show problems in code fences"), and it applies to every fence
* renaming a *variable* inside a block is turned off if the block is part of something bigger, because the IDE would miss its uses in other blocks and not tell you
* a file block can't see the *other* files of the notebook unless you've tangled them into the project
* JetBrains saves by itself whenever it feels like it, so an MCP edit won't stay unsaved like it does in VS Code. undo still works

## how to build

you need node and a JDK, 21 or newer.

``` how to build
npm install
make jetbrains
```

the plugin is the zip in `jetbrains/build/distributions`. install it with Settings > Plugins > the gear > Install Plugin from Disk.

`./gradlew test` runs the tests on the oldest supported IDE, `./gradlew testLatest` runs the same plugin in a recent one, `./gradlew verifyPlugin` has JetBrains' own checker look at it.

## running the core

a js engine inside the plugin (GraalJS), so nobody needs node to *use* it. it makes the download 30 MB, which is what not writing everything twice costs.

reading a 5000 line notebook takes about a tenth of a second. the very first one takes a few seconds because the engine has to start.

```kotlin class Core
/** Runs the same core.js and bridge.js that the VS Code extension is built from. */
@Service(Service.Level.APP)
class Core : Disposable {
  // one JS context can be used from any thread, but only by one at a time
  private val lock = ReentrantLock()
  private var context: Context? = null
  private var bridge: Value? = null

  fun open(source: String): Value = lock.withLock { bridge().invokeMember("openSource", source) }

  fun call(function: String, vararg arguments: Any?): String? = lock.withLock {
    val result = bridge().invokeMember(function, *arguments)
    when {
      result.isNull -> null
      result.isString -> result.asString()
      else -> result.toString()
    }
  }

  private fun bridge(): Value {
    bridge?.let { return it }
    val thread = Thread.currentThread()
    val previousLoader = thread.contextClassLoader
    // GraalJS finds its parts through the context class loader
    thread.contextClassLoader = Core::class.java.classLoader
    try {
      val engine = Engine.newBuilder("js").option("engine.WarnInterpreterOnly", "false").build()
      // no host access is granted, so the scripts can compute and nothing else
      val created = Context.newBuilder("js").engine(engine).build()
      context = created
      val load = created.eval(
        "js",
        """
        (() => {
          const modules = {};
          return (name, source) => {
            const module = { exports: {} };
            modules["./" + name] = module;
            new Function("exports", "require", "module", source)(module.exports, (id) => modules[id].exports, module);
            return module.exports;
          };
        })()
        """.trimIndent(),
      )
      load.execute("core", script("core.js"))
      return load.execute("bridge", script("bridge.js")).also { bridge = it }
    } finally {
      thread.contextClassLoader = previousLoader
    }
  }

  private fun script(name: String): String =
    checkNotNull(Core::class.java.getResource("/slopunslop/$name")) { "$name is missing from the plugin" }.readText()

  override fun dispose() {
    lock.withLock {
      context?.engine?.close(true)
      context = null
      bridge = null
    }
  }

  companion object {
    val instance: Core get() = service()
    val gson = Gson()

    inline fun <reified T> parse(json: String): T = gson.fromJson(json, T::class.java)

    /** Reads the fields that only some answers have. */
    fun field(json: String, name: String): String? =
      JsonParser.parseString(json).asJsonObject.get(name)?.takeUnless { it.isJsonNull }?.asString
  }
}
```

`describe` in the bridge gives everything about a file at once. these are its answers, the names have to match the ones over there:

```kotlin class Reference
class Reference(val name: String = "", val start: Int = 0, val end: Int = 0, val target: Int = -1)
```

```kotlin class Cell
class Cell(
  val code: Boolean = false,
  val title: String? = null,
  val label: String = "",
  val languageId: String = "",
  val start: Int = 0,
  val end: Int = 0,
  val textStart: Int = 0,
  val textEnd: Int = 0,
  val usedIn: List<Int> = emptyList(),
  val references: List<Reference> = emptyList(),
)
```

```kotlin class TextEdit
class TextEdit(val start: Int = 0, val end: Int = 0, val text: String = "")
```

```kotlin class Plan
/** What a planned change looks like: a reason why not, or edits in file order. */
class Plan(
  val problem: String? = null,
  val edits: List<TextEdit> = emptyList(),
  val done: String? = null,
  val caret: Int = -1,
)
```

```kotlin class Piece
class Piece(val prefix: String = "", val start: Int = 0, val end: Int = 0)
class BlockContext(val pieces: List<Piece> = emptyList(), val suffix: String = "", val whole: Boolean = false)
```

```kotlin class Notebook
/** One version of a .md file, as the core sees it. Never changes: new text, new notebook. */
class Notebook private constructor(val text: String) {
  private val handle: Value = Core.instance.open(text)
  val cells: List<Cell> = Core.parse<Array<Cell>>(call("describe")!!).toList()

  val namedBlocks: List<IndexedValue<Cell>> = cells.withIndex().filter { it.value.code && it.value.title != null }

  /**
   * Plenty of ordinary READMEs have something after the language of a fence. Things that happen
   * on their own only happen once a file block or a working reference shows up.
   */
  val isLiterate: Boolean =
    namedBlocks.any { it.value.title!!.startsWith("/") } || cells.any { cell -> cell.references.any { it.target >= 0 } }

  fun indexAt(offset: Int): Int = cells.indexOfFirst { it.start <= offset && offset <= it.end }
  /** The cell at [offset], or the last one before it. */
  fun indexBefore(offset: Int): Int = cells.indexOfLast { it.start <= offset }
  fun codeIndexAt(offset: Int): Int = indexAt(offset).takeIf { it >= 0 && cells[it].code } ?: -1

  fun usedIn(cell: Cell): String {
    val callers = cell.usedIn.map { cells[it].label }
    return "used in " + callers.take(3).joinToString() + if (callers.size > 3) " and ${callers.size - 3} more" else ""
  }

  fun referenceAt(offset: Int): Reference? =
    cells.getOrNull(indexAt(offset))?.references?.find { it.start <= offset && offset <= it.end }

  fun call(function: String, vararg arguments: Any?): String? = Core.instance.call(function, handle, *arguments)
  fun plan(function: String, vararg arguments: Any?): Plan = Core.parse(call(function, *arguments)!!)

  fun context(index: Int, focused: Boolean): BlockContext? =
    call("contextOf", index, CONTEXT_BUDGET, focused)?.let { Core.parse<BlockContext>(it) }

  /** From an offset in the text that [context] describes to one in the file, or -1. */
  fun locate(index: Int, focused: Boolean, tangledOffset: Int): Int =
    call("locate", index, CONTEXT_BUDGET, focused, tangledOffset)!!.toInt()

  companion object {
    private const val CONTEXT_BUDGET = 4_000_000
    private const val KEPT = 6
    private val CACHED = Key.create<Pair<Long, Notebook?>>("slopunslop.notebook")
    private val maybe = Regex("""@\{|^```\S*[ \t]+/""", RegexOption.MULTILINE)

    // documents and PSI ask for the same text separately
    private val recent = object : LinkedHashMap<String, Notebook>(16, 0.75f, true) {
      override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Notebook>) = size > KEPT
    }

    fun of(text: String): Notebook {
      synchronized(recent) { recent[text]?.let { return it } }
      val notebook = Notebook(text)
      return synchronized(recent) { recent.getOrPut(text) { notebook } }
    }

    fun of(document: Document): Notebook = of(document.immutableCharSequence.toString())

    /** Cheap, and right about every file that says no. */
    fun mayBeLiterate(text: CharSequence): Boolean = maybe.containsMatchIn(text)

    /** The notebook in [file] if it is a literate program, without starting the JS engine for other files. */
    fun literate(file: PsiFile): Notebook? {
      val stamp = file.modificationStamp
      file.getUserData(CACHED)?.let { (cachedStamp, notebook) -> if (cachedStamp == stamp) return notebook }
      val text = file.viewProvider.contents
      val notebook = if (mayBeLiterate(text)) of(text.toString()).takeIf { it.isLiterate } else null
      file.putUserData(CACHED, stamp to notebook)
      return notebook
    }

    fun isMarkdown(file: VirtualFile?): Boolean =
      file != null && FileTypeRegistry.getInstance().isFileOfType(file, MarkdownFileType.INSTANCE)

    fun isMarkdown(document: Document): Boolean = isMarkdown(FileDocumentManager.getInstance().getFile(document))
  }
}
```

## changing the file

the core says what to change, this does it. if the text isn't what the plan was made for anymore, nothing happens.

```kotlin function applyEdits(project, document, notebook, edits, name)
/** Applies [edits], which were planned for [notebook], as one undo step. False if nothing was changed. */
fun applyEdits(project: Project, document: Document, notebook: Notebook, edits: List<TextEdit>, name: String): Boolean {
  val file = FileDocumentManager.getInstance().getFile(document)
  if (file != null && ReadonlyStatusHandler.getInstance(project).ensureFilesWritable(listOf(file)).hasReadonlyFiles()) {
    return false
  }
  if (!document.immutableCharSequence.contentEquals(notebook.text)) return false
  WriteCommandAction.writeCommandAction(project).withName(name).withGroupId(null).run<RuntimeException> {
    for (edit in edits.asReversed()) document.replaceString(edit.start, edit.end, edit.text)
    PsiDocumentManager.getInstance(project).commitDocument(document)
  }
  return true
}
```

```kotlin function carryOut(project, document, notebook, plan, name)
/** Runs a plan and says how it went. */
fun carryOut(project: Project, document: Document, notebook: Notebook, plan: Plan, name: String): Boolean {
  if (plan.problem != null) {
    warn(project, plan.problem)
    return false
  }
  if (!applyEdits(project, document, notebook, plan.edits, name)) {
    warn(project, "the notebook changed or cannot be written to. Nothing was changed.")
    return false
  }
  if (!plan.done.isNullOrEmpty()) notify(project, plan.done)
  return true
}
```

```kotlin function notify(project, message, type)
fun notify(project: Project?, message: String, type: NotificationType = NotificationType.INFORMATION) {
  NotificationGroupManager.getInstance().getNotificationGroup("slopunslop")
    .createNotification(message.replace("&", "&amp;").replace("<", "&lt;"), type)
    .notify(project)
}
```

```kotlin function warn(project, message)
fun warn(project: Project?, message: String) = notify(project, message, NotificationType.WARNING)
```

```kotlin function reveal(project, file, offset)
fun reveal(project: Project, file: VirtualFile, offset: Int) {
  // the IDE would go to the first tab of the file, whichever one you're looking at
  (FileEditorManager.getInstance(project).getSelectedEditor(file) as? NotebookEditor)?.let { return it.reveal(offset) }
  val editor = FileEditorManager.getInstance(project).openTextEditor(OpenFileDescriptor(project, file, offset), true)
  editor?.scrollingModel?.scrollToCaret(ScrollType.CENTER_UP)
}
```

```kotlin val Cell.landing
/** Where the cursor should land for a block: its code, or the fence when that is empty. */
val Cell.landing: Int get() = if (textEnd > textStart) textStart else start
```

```kotlin function hostOf(editor)
/** The editor of the .md file, also when [editor] is the IDE's view of a single block. */
fun hostOf(editor: Editor): Editor = if (editor is EditorWindow) editor.delegate else editor
```

## code in a block

this is the good part. JetBrains can treat a piece of a file as another language ("language injection"), and it can be told about text that goes around and between the pieces without being in the file. so every block is shown as the *entire tangled file*, where only the block's own characters are real:

* completion, hover and parameter hints see the whole program
* a syntax error is only one if it's still there after tangling
* the `\@{references}` aren't part of the code, they've already been replaced

```kotlin class BlockInjector
/** Shows a block to the IDE as the whole tangled file, with only the block's own characters being real. */
class BlockInjector : MultiHostInjector, DumbAware {
  override fun elementsToInjectIn(): List<Class<out PsiElement>> = listOf(MarkdownCodeFence::class.java)

  override fun getLanguagesToInject(registrar: MultiHostRegistrar, host: PsiElement) {
    if (host !is MarkdownCodeFence || !host.isValidHost) return
    if (!MarkdownSettings.getInstance(host.project).areInjectionsEnabled) return
    val block = blockOf(host) ?: return
    val language = languageFor(block.notebook.cells[block.index].languageId) ?: return
    val context = block.notebook.context(block.index, block.focused) ?: return
    val base = host.textRange.startOffset
    registrar.startInjecting(language)
    context.pieces.forEachIndexed { number, piece ->
      val suffix = if (number == context.pieces.lastIndex) context.suffix else null
      registrar.addPlace(piece.prefix, suffix, host, TextRange(piece.start - base, piece.end - base))
    }
    registrar.doneInjecting()
  }
}
```

```kotlin class BlockInFile
/** Where a block that is being shown as code came from. */
class BlockInFile(val notebook: Notebook, val index: Int, val focused: Boolean, val fence: MarkdownCodeFence)
```

```kotlin function blockOf(fence)
private fun blockOf(fence: MarkdownCodeFence): BlockInFile? {
  val file = fence.containingFile ?: return null
  val notebook = Notebook.literate(file) ?: return null
  val start = fence.textRange.startOffset
  // fences inside lists and quotes are Markdown to us, not blocks
  val index = notebook.cells.indexOfFirst { it.code && it.start == start }
  if (index < 0) return null
  val focused = file.originalFile.virtualFile?.getUserData(FOCUSED_BLOCK) == index
  return BlockInFile(notebook, index, focused, fence)
}
```

```kotlin function blockShownIn(injected)
/** The block that [injected] shows, if this plugin put it there. */
fun blockShownIn(injected: PsiFile): BlockInFile? =
  (InjectedLanguageManager.getInstance(injected.project).getInjectionHost(injected) as? MarkdownCodeFence)?.let(::blockOf)
```

```kotlin function languageFor(id)
fun languageFor(id: String): Language? {
  val wanted = id.lowercase()
  val byId = Language.getRegisteredLanguages().find { it.id.equals(wanted, ignoreCase = true) }
  val types = FileTypeManager.getInstance()
  val language = byId
    ?: (types.getFileTypeByExtension(wanted) as? LanguageFileType)?.language
    ?: aliases[wanted]?.let { (types.getFileTypeByExtension(it) as? LanguageFileType)?.language }
    ?: return null
  return language.takeIf {
    LanguageUtil.isInjectableLanguage(it) && LanguageParserDefinitions.INSTANCE.forLanguage(it) != null
  }
}
```

```kotlin val aliases
// ids people write after ``` that are neither a language id nor a file extension here
private val aliases = mapOf(
  "shellscript" to "sh", "shell" to "sh", "bash" to "sh", "zsh" to "sh",
  "typescriptreact" to "tsx", "javascriptreact" to "jsx",
  "rust" to "rs", "python" to "py", "ruby" to "rb", "golang" to "go", "csharp" to "cs", "c++" to "cpp",
  "makefile" to "mk", "jsonc" to "json",
)
```

### loose blocks

a block that no file uses has nothing around it, and half a function on its own is full of errors.

```kotlin class LooseBlockFilter
/** A block out of context is full of errors that are not there in the program. */
class LooseBlockFilter : HighlightInfoFilter {
  override fun accept(info: HighlightInfo, file: PsiFile?): Boolean {
    if (file == null || info.severity < HighlightSeverity.WEAK_WARNING) return true
    val block = blockShownIn(file) ?: return true
    return block.notebook.context(block.index, block.focused)?.whole ?: true
  }
}
```

### renaming inside a block

```kotlin class RenameAcrossBlocksVeto
/**
 * Renaming something inside a block would only reach the uses in that block, and leave the ones in
 * other blocks behind without a word. Better not at all.
 */
class RenameAcrossBlocksVeto : Condition<PsiElement> {
  override fun value(element: PsiElement): Boolean {
    val file = element.containingFile ?: return false
    val block = blockShownIn(file) ?: return false
    val context = block.notebook.context(block.index, block.focused) ?: return false
    return context.pieces.size > 1 || context.pieces.any { it.prefix.isNotBlank() } || context.suffix.isNotBlank()
  }
}
```

### big programs

a copy of the program around every block is fine until the program is big and has 300 blocks. past a limit (see `contextFor` in the bridge) only the block with the cursor in it gets everything, so something has to keep track of where that is.

```kotlin class FocusTracker
/**
 * In a program too big to show in full around every block, keeps it in full around the one with the cursor.
 * Also what notices the first notebook, and gets the MCP server going.
 */
class FocusTracker : EditorFactoryListener {
  override fun editorCreated(event: EditorFactoryEvent) {
    val editor = event.editor
    if (editor.editorKind != EditorKind.MAIN_EDITOR || editor.project == null) return
    if (!Notebook.isMarkdown(editor.document)) return
    if (Notebook.mayBeLiterate(editor.document.immutableCharSequence) && !ApplicationManager.getApplication().isUnitTestMode) {
      McpServer.instance.start(editor.project)
    }
    editor.caretModel.addCaretListener(object : CaretListener {
      override fun caretPositionChanged(event: CaretEvent) = later(editor)
    })
  }

  private fun later(editor: Editor) {
    val project = editor.project ?: return
    ReadAction.nonBlocking<Boolean> { !editor.isDisposed && moveFocus(editor) }
      .expireWith(FocusScope.of(project))
      .coalesceBy(CARET, editor)
      .finishOnUiThread(ModalityState.nonModal()) { moved -> if (moved) PsiManager.getInstance(project).dropPsiCaches() }
      .submit { task -> AppExecutorUtil.getAppScheduledExecutorService().schedule(task, 250, TimeUnit.MILLISECONDS) }
  }

  companion object {
    private val CARET = Key.create<Unit>("slopunslop.caret")

    /** True if what the IDE knows about the blocks is out of date now. */
    fun moveFocus(editor: Editor): Boolean {
      val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return false
      if (!Notebook.mayBeLiterate(editor.document.immutableCharSequence)) return false
      val notebook = Notebook.of(editor.document)
      if (!notebook.isLiterate) return false
      val index = notebook.codeIndexAt(editor.caretModel.offset)
      if (index < 0 || file.getUserData(FOCUSED_BLOCK) == index) return false
      file.putUserData(FOCUSED_BLOCK, index)
      // only when seeing more of the program changes anything
      return notebook.context(index, false)?.whole == false && notebook.context(index, true)?.whole == true
    }
  }
}
```

```kotlin val FOCUSED_BLOCK
/** The block with the cursor in it, by where it starts. Only big programs care, see [Notebook.context]. */
val FOCUSED_BLOCK: Key<Int> = Key.create("slopunslop.focused")
```

```kotlin class FocusScope
/** Lives as long as the project or the plugin, whichever goes first. */
@Service(Service.Level.PROJECT)
class FocusScope : Disposable {
  override fun dispose() = Unit

  companion object {
    fun of(project: Project): Disposable = project.service<FocusScope>()
  }
}
```

## references

### colors and missing blocks

```kotlin class ReferenceAnnotator
class ReferenceAnnotator : Annotator, DumbAware {
  override fun annotate(element: PsiElement, holder: AnnotationHolder) {
    if (element !is MarkdownCodeFence) return
    val notebook = Notebook.literate(element.containingFile) ?: return
    val start = element.textRange.startOffset
    val index = notebook.cells.indexOfFirst { it.code && it.start == start }
    if (index < 0) return
    for (reference in notebook.cells[index].references) {
      val range = TextRange(reference.start, reference.end)
      holder.newSilentAnnotation(HighlightSeverity.INFORMATION).range(range).textAttributes(BLOCK_REFERENCE).create()
      if (reference.target < 0) {
        holder.newAnnotation(HighlightSeverity.WEAK_WARNING, "No block named \"${reference.name}\"")
          .range(range).withFix(CreateBlockFix(reference.name)).create()
      }
    }
  }
}
```

```kotlin val BLOCK_REFERENCE
val BLOCK_REFERENCE: TextAttributesKey = TextAttributesKey.createTextAttributesKey("SLOPUNSLOP_REFERENCE")
```

```kotlin class CreateBlockFix
class CreateBlockFix(private val name: String) : IntentionAction, DumbAware {
  override fun getText() = "Create block \"$name\" below this one"
  override fun getFamilyName() = "Create block"
  override fun startInWriteAction() = false
  override fun isAvailable(project: Project, editor: Editor?, file: PsiFile?) = true

  override fun invoke(project: Project, editor: Editor?, file: PsiFile?) {
    val host = hostOf(editor ?: return)
    val notebook = Notebook.of(host.document)
    val index = notebook.codeIndexAt(host.caretModel.offset)
    if (index < 0) return
    if (carryOut(project, host.document, notebook, notebook.plan("createBlock", index, name), text)) {
      Notebook.of(host.document).cells.getOrNull(index + 1)?.let { host.caretModel.moveToOffset(it.textStart) }
    }
  }
}
```

### go to

two things: from a reference to its block, and from a use of something to where it's defined, when that's in another block.

```kotlin class NotebookGotoHandler
class NotebookGotoHandler : GotoDeclarationHandler, DumbAware {
  override fun getGotoDeclarationTargets(element: PsiElement?, offset: Int, editor: Editor): Array<PsiElement>? {
    val file = element?.containingFile ?: return null
    val injections = InjectedLanguageManager.getInstance(file.project)
    return if (injections.isInjectedFragment(file)) insideBlock(file, element, offset) else reference(file, offset)
  }

  private fun reference(file: PsiFile, offset: Int): Array<PsiElement>? {
    val notebook = Notebook.literate(file) ?: return null
    val target = notebook.cells.getOrNull(notebook.referenceAt(offset)?.target ?: return null) ?: return null
    return arrayOf(NotebookPlace(file.project, file.virtualFile ?: return null, target.landing, target.label))
  }

  /**
   * The definition may be in a part of the program that another block wrote. The IDE only knows
   * that part as filler, so the core has to say where it really is.
   */
  private fun insideBlock(file: PsiFile, element: PsiElement, offset: Int): Array<PsiElement>? {
    val block = blockShownIn(file) ?: return null
    val markdown = block.fence.containingFile.originalFile.virtualFile ?: return null
    val at = if (element.textRange.containsOffset(offset)) offset else element.textRange.startOffset
    val reference = file.findReferenceAt(at) ?: return null
    val resolved =
      if (reference is PsiPolyVariantReference) reference.multiResolve(false).mapNotNull { it.element }
      else listOfNotNull(reference.resolve())
    if (resolved.none { it.containingFile == file }) return null
    return resolved.map { target ->
      if (target.containingFile != file) return@map target
      val place = block.notebook.locate(block.index, block.focused, target.textOffset)
      if (place < 0) return@map target
      NotebookPlace(file.project, markdown, place, block.notebook.cells[block.notebook.indexAt(place)].label)
    }.toTypedArray()
  }
}
```

```kotlin class NotebookPlace
/** A place in a notebook to jump to. */
class NotebookPlace(
  private val project: Project,
  private val file: VirtualFile,
  val offset: Int,
  private val label: String,
) : FakePsiElement() {
  override fun getParent(): PsiElement? = PsiManager.getInstance(project).findFile(file)
  override fun getContainingFile(): PsiFile? = PsiManager.getInstance(project).findFile(file)
  override fun getProject() = project
  override fun getManager(): PsiManager = PsiManager.getInstance(project)
  override fun getName() = label
  override fun getPresentableText() = label
  override fun getTextOffset() = offset
  override fun isValid() = file.isValid
  override fun canNavigate() = true
  override fun canNavigateToSource() = true
  override fun navigate(requestFocus: Boolean) = reveal(project, file, offset)
  override fun isEquivalentTo(another: PsiElement?) = another is NotebookPlace && another.offset == offset && another.file == file
  override fun equals(other: Any?) = other is NotebookPlace && other.offset == offset && other.file == file
  override fun hashCode() = 31 * file.hashCode() + offset
}
```

### completion

```kotlin class BlockNameCompletion
class BlockNameCompletion : CompletionContributor(), DumbAware {
  override fun fillCompletionVariants(parameters: CompletionParameters, result: CompletionResultSet) {
    val editor = hostOf(parameters.editor)
    val document = editor.document
    if (!Notebook.isMarkdown(document)) return
    val offset = editor.caretModel.offset
    val line = document.getText(TextRange(document.getLineStartOffset(document.getLineNumber(offset)), offset))
    if (!line.contains("@{")) return
    val notebook = Notebook.of(document)
    if (notebook.codeIndexAt(offset) < 0) return
    val json = notebook.call("completeName", line) ?: return
    val completion = Core.parse<Completion>(json)
    val matching = result.withPrefixMatcher(completion.typed)
    for (name in completion.names) {
      matching.addElement(
        LookupElementBuilder.create(name).withIcon(AllIcons.Nodes.Tag).withInsertHandler { context, _ ->
          // whatever editor this ran in, the text around it is the same
          val text = context.document.charsSequence
          val end = context.tailOffset
          if (end < text.length && text[end] == '}') context.editor.caretModel.moveToOffset(end + 1)
          else {
            context.document.insertString(end, "}")
            context.editor.caretModel.moveToOffset(end + 1)
          }
        },
      )
    }
    result.stopHere()
  }

  class Completion(val typed: String = "", val names: List<String> = emptyList())
}
```

```kotlin class ReferenceTypedHandler
class ReferenceTypedHandler : TypedHandlerDelegate(), DumbAware {
  override fun checkAutoPopup(charTyped: Char, project: Project, editor: Editor, file: PsiFile): Result {
    if (charTyped != '{') return Result.CONTINUE
    val offset = editor.caretModel.offset
    if (offset < 1 || editor.document.charsSequence[offset - 1] != '@') return Result.CONTINUE
    val host = hostOf(editor)
    if (!Notebook.isMarkdown(host.document)) return Result.CONTINUE
    AutoPopupController.getInstance(project).scheduleAutoPopup(host)
    return Result.STOP
  }
}
```

### used in

```kotlin class UsedInProvider
/** "used in ..." above every block. */
class UsedInProvider : DaemonBoundCodeVisionProvider {
  override val id = "slopunslop.usedIn"
  override val name = "slopunslop: used in"
  override val relativeOrderings: List<CodeVisionRelativeOrdering> = emptyList()
  override val defaultAnchor = CodeVisionAnchorKind.Default

  override fun computeForEditor(editor: Editor, file: PsiFile): List<Pair<TextRange, CodeVisionEntry>> {
    if (!Notebook.isMarkdown(file.virtualFile)) return emptyList()
    if (NotebookView.of(editor) != null) return emptyList() // the headers say it already
    val notebook = Notebook.literate(file) ?: return emptyList()
    return notebook.cells.filter { it.usedIn.isNotEmpty() }.map { cell ->
      val title = cell.title
      TextRange(cell.start, cell.start + 3) to
        ClickableTextCodeVisionEntry(notebook.usedIn(cell), id, { _, clicked -> goToCaller(clicked, title) })
    }
  }

}
```

```kotlin function goToCaller(editor, title)
fun goToCaller(editor: Editor, title: String?) {
  val project = editor.project ?: return
  val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return
  val notebook = Notebook.of(editor.document)
  val cell = notebook.namedBlocks.find { it.value.title == title }?.value ?: return
  val callers = cell.usedIn.map { notebook.cells[it] }
  val single = callers.singleOrNull() ?: return chooseBlock(project, editor, "Go to Where It Is Used", callers)
  reveal(project, file, single.references.find { it.name == title }?.start ?: single.landing)
}
```

## the notebook view

literate files get a "Notebook" tab next to the normal editor (at the bottom, or on top, depending on the IDE). there's a setting to have it come first. for a file that doesn't look like a notebook yet there's Tools > Program Notebook > Open as Notebook.

it's *not* a list of little editors. it's one normal text editor for the whole file, and everything that isn't code is folded away behind a picture:

* prose is folded into rendered prose
* the opening fence is folded into a bar with the title, what it's used in, and buttons
* the closing fence is folded into a gap

because the code is still the editor's own, everything that works in the editor works in here. completion, go to, undo, multiple cursors, Vim mode if you're into that.

**whatever the cursor is in isn't folded.** click on prose to edit it, click somewhere else and it's rendered again. that also means you can't ever type into something hidden.

things to know:

* two pieces of prose next to each other are one piece, that's how the file format works. so moving a block down past prose and up again may not get you what you had
* images are only shown if they're files near the notebook, never from the web
* html in prose is shown as text, same as when weaving

### the tab

```kotlin class NotebookEditorProvider
/** The "Notebook" tab. */
class NotebookEditorProvider : FileEditorProvider, DumbAware {
  private val plain get() = TextEditorProvider.getInstance()

  override fun accept(project: Project, file: VirtualFile): Boolean {
    if (!Notebook.isMarkdown(file) || !plain.accept(project, file)) return false
    if (file.getUserData(WANTED) == true) return true
    val open = FileDocumentManager.getInstance().getCachedDocument(file)
    return Notebook.mayBeLiterate(open?.immutableCharSequence ?: LoadTextUtil.loadText(file))
  }

  override fun createEditor(project: Project, file: VirtualFile): FileEditor =
    NotebookEditor(project, file, plain.createEditor(project, file) as TextEditor)

  override fun readState(sourceElement: Element, project: Project, file: VirtualFile) =
    plain.readState(sourceElement, project, file)

  override fun writeState(state: FileEditorState, project: Project, targetElement: Element) =
    plain.writeState(state, project, targetElement)

  override fun getEditorTypeId() = EDITOR_TYPE

  // the first tab is the one a file opens with, and where the IDE jumps to
  override fun getPolicy() =
    if (Settings.instance.state.notebookFirst) FileEditorPolicy.PLACE_BEFORE_DEFAULT_EDITOR
    else FileEditorPolicy.PLACE_AFTER_DEFAULT_EDITOR
}
```

```kotlin class NotebookEditor
/** A normal text editor for the same document as the other tab, with a [NotebookView] laid over it. */
class NotebookEditor(
  private val project: Project,
  private val file: VirtualFile,
  private val plain: TextEditor,
) : TextEditor by plain {
  val view = NotebookView(project, file, plain.editor as EditorEx, plain)

  fun reveal(offset: Int) {
    plain.editor.selectionModel.removeSelection()
    plain.editor.caretModel.moveToOffset(offset)
    plain.editor.scrollingModel.scrollToCaret(ScrollType.CENTER)
    plain.editor.contentComponent.requestFocusInWindow()
  }

  override fun getName() = "Notebook"
  override fun getFile() = file

  // `by` leaves out whatever has a default in Java
  override fun getEditor(): Editor = plain.editor
  override fun getBackgroundHighlighter(): BackgroundEditorHighlighter? = plain.backgroundHighlighter
  override fun getState(level: FileEditorStateLevel): FileEditorState = plain.getState(level)
  override fun setState(state: FileEditorState, exactState: Boolean) = plain.setState(state, exactState)
  override fun getCurrentLocation(): FileEditorLocation? = plain.currentLocation
  override fun getStructureViewBuilder(): StructureViewBuilder? = plain.structureViewBuilder
  override fun canNavigateTo(navigatable: Navigatable) = plain.canNavigateTo(navigatable)
  override fun navigateTo(navigatable: Navigatable) = plain.navigateTo(navigatable)
  override fun dispose() = Disposer.dispose(plain)
}
```

```kotlin class OpenAsNotebookAction
/** Goes to the tab, and gives one to files that don't look like a notebook yet. */
class OpenAsNotebookAction : NotebookAction() {
  override fun isAvailable(editor: Editor) = NotebookView.of(editor) == null

  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return
    val manager = FileEditorManager.getInstance(project)
    if (manager.getAllEditors(file).none { it is NotebookEditor }) {
      file.putUserData(WANTED, true)
      manager.closeFile(file)
      manager.openFile(file, true)
    }
    manager.setSelectedEditor(file, EDITOR_TYPE)
  }
}
```

```kotlin val EDITOR_TYPE
private const val EDITOR_TYPE = "slopunslop.notebook"
private val WANTED: Key<Boolean> = Key.create("slopunslop.wanted")
```



### what to draw

parsing and rendering happen in the background. what comes out is lines to fold, and what to put there.

```kotlin function draw(notebook)
fun draw(notebook: Notebook): Drawing {
  val text = notebook.text
  fun lineStart(offset: Int) = text.lastIndexOf('\n', offset - 1) + 1
  fun lineEnd(offset: Int) = text.indexOf('\n', offset).let { if (it < 0) text.length else it }
  val parts = mutableListOf<Part>()
  notebook.cells.forEachIndexed { index, cell ->
    // the blank lines after a cell belong to it, the gap between cells is drawn
    val next = notebook.cells.getOrNull(index + 1)?.start
    val end = max(lineEnd(cell.end), if (next == null) text.length else lineStart(next) - 1)
    if (!cell.code) {
      parts += Part(Part.Kind.PROSE, index, lineStart(cell.start), end)
    } else {
      parts += Part(Part.Kind.HEADER, index, cell.start, lineEnd(cell.start))
      parts += Part(Part.Kind.FOOTER, index, lineStart(cell.end), end)
    }
  }
  val html: List<String> = Core.gson.fromJson(notebook.call("proseHtml"), object : TypeToken<List<String>>() {}.type)
  return Drawing(notebook, html, parts)
}
```

```kotlin class Part
/** One stretch of whole lines that the view draws in its own way. */
class Part(val kind: Kind, val index: Int, val start: Int, val end: Int) {
  enum class Kind { PROSE, HEADER, FOOTER }

  fun holds(offset: Int) = offset in start..end
}
```

```kotlin class Drawing
/** What there is to draw, worked out away from the UI thread. */
class Drawing(val notebook: Notebook, val html: List<String>, val parts: List<Part>)
```

### folding it

```kotlin class NotebookView
/**
 * Makes a text editor look like a notebook. The text stays what it is: prose and fences are folded
 * away behind a picture, the code between them is the editor's own. The part with the cursor in it is
 * never folded, so nobody can type into something they don't see.
 */
class NotebookView(
  private val project: Project,
  private val file: VirtualFile,
  val editor: EditorEx,
  parent: Disposable,
) : Disposable {
  private var drawing: Drawing? = null
  private val backgrounds = mutableListOf<RangeHighlighter>()
  private var cursorCounts = false // not before somebody has put it somewhere
  private var pressed = false
  private var rightClick = false
  private var width = 0

  init {
    Disposer.register(parent, this)
    editor.putUserData(VIEW, this)
    editor.settings.apply {
      isAutoCodeFoldingEnabled = false // the Markdown plugin's own folds would cross these
      isFoldingOutlineShown = false
      isRightMarginShown = false
      isUseSoftWraps = true
    }
    hideTint()
    ApplicationManager.getApplication().messageBus.connect(this)
      .subscribe(EditorColorsManager.TOPIC, EditorColorsListener { startOver() })
    editor.document.addDocumentListener(object : DocumentListener {
      override fun documentChanged(event: DocumentEvent) = redraw(120)
    }, this)
    editor.caretModel.addCaretListener(object : CaretListener {
      override fun caretPositionChanged(event: CaretEvent) {
        if (rightClick) return
        cursorCounts = true
        arrangeSoon()
      }
    }, this)
    editor.scrollingModel.addVisibleAreaListener({ event ->
      if (event.newRectangle.width != width) arrangeSoon()
    }, this)
    val mouse = Mouse()
    editor.addEditorMouseListener(mouse, this)
    editor.addEditorMouseMotionListener(mouse, this)
    redraw(0)
  }

  /** The IDE has a tint for "code of another language", which is all of it here. */
  private fun hideTint() = editor.colorsScheme.setAttributes(
    EditorColors.createInjectedLanguageFragmentKey(MarkdownLanguage.INSTANCE), TextAttributes(),
  )

  /** Another theme: all the pictures have the wrong colors now. */
  private fun startOver() {
    if (editor.isDisposed) return
    hideTint()
    backgrounds.forEach(RangeHighlighter::dispose)
    backgrounds.clear()
    editor.foldingModel.runBatchFoldingOperation { regions().forEach(editor.foldingModel::removeFoldRegion) }
    arrange()
  }

  private fun redraw(delay: Long) {
    ReadAction.nonBlocking<Drawing> { draw(Notebook.of(editor.document)) }
      .expireWith(this)
      .coalesceBy(this)
      .finishOnUiThread(ModalityState.any()) { show(it) }
      .submit { task -> AppExecutorUtil.getAppScheduledExecutorService().schedule(task, delay, TimeUnit.MILLISECONDS) }
  }

  fun show(fresh: Drawing) {
    drawing = fresh
    arrange()
  }

  private var arranging = false
  private fun arrangeSoon() {
    if (arranging) return
    arranging = true
    ApplicationManager.getApplication().invokeLater({
      arranging = false
      if (!editor.isDisposed) arrange()
    }, ModalityState.any())
  }

  private fun regions(): List<CustomFoldRegion> =
    editor.foldingModel.allFoldRegions.filterIsInstance<CustomFoldRegion>().filter { it.renderer is PartRenderer }

  /** Folds what should be folded and nothing else. Does nothing if the text has moved on, another drawing is on its way then. */
  fun arrange() {
    val current = drawing ?: return
    if (pressed || editor.document.isInBulkUpdate) return
    if (!editor.document.immutableCharSequence.contentEquals(current.notebook.text)) return
    val visible = editor.scrollingModel.visibleArea.width
    val resized = visible != width
    width = visible

    val caret = editor.caretModel.offset
    val selection = editor.selectionModel
    val open = { part: Part ->
      cursorCounts && (part.holds(caret) ||
        selection.hasSelection() && part.start < selection.selectionEnd && selection.selectionStart < part.end)
    }
    val wanted = current.parts.filterNot(open).associateBy { it.kind to it.start }.toMutableMap()
    val model = editor.foldingModel
    val stale = mutableListOf<CustomFoldRegion>()
    for (region in regions()) {
      val renderer = region.renderer as PartRenderer
      val part = wanted[renderer.kind to region.startOffset]
      if (part == null || part.end != region.endOffset || !region.isValid) stale += region
      else {
        wanted.remove(renderer.kind to region.startOffset)
        if (renderer.take(current, part) || resized) region.update()
      }
    }
    if (stale.isNotEmpty() || wanted.isNotEmpty()) {
      model.runBatchFoldingOperation({
        stale.forEach(model::removeFoldRegion)
        model.allFoldRegions.filter { it !is CustomFoldRegion }.forEach(model::removeFoldRegion)
        for (part in wanted.values) {
          val renderer = if (part.kind == Part.Kind.PROSE) ProseRenderer(this) else FenceRenderer(this, part.kind)
          renderer.take(current, part)
          val document = editor.document
          model.addCustomLinesFolding(document.getLineNumber(part.start), document.getLineNumber(part.end), renderer)
        }
      }, true, true)
    }
    paintBackgrounds(current.notebook)
  }

  private fun paintBackgrounds(notebook: Notebook) {
    val ranges = notebook.cells.filter { it.code }.map { it.start to it.end }
    if (backgrounds.map { it.startOffset to it.endOffset } == ranges && backgrounds.all { it.isValid }) return
    backgrounds.forEach(RangeHighlighter::dispose)
    backgrounds.clear()
    val attributes = TextAttributes().apply {
      backgroundColor = codeColor
      foregroundColor = foreground // the Markdown plugin colors all of a fence like a string
    }
    ranges.mapTo(backgrounds) { (start, end) ->
      editor.markupModel.addRangeHighlighter(
        start, end, HighlighterLayer.CARET_ROW - 1, attributes, HighlighterTargetArea.LINES_IN_RANGE,
      )
    }
  }

  val background: Color get() = editor.colorsScheme.defaultBackground
  val foreground: Color get() = editor.colorsScheme.defaultForeground
  val codeColor: Color get() = ColorUtil.mix(background, foreground, 0.04)
  val headerColor: Color get() = ColorUtil.mix(background, foreground, 0.09)
  val mutedColor: Color get() = ColorUtil.mix(background, foreground, 0.55)
  val linkColor: Color get() = JBUI.CurrentTheme.Link.Foreground.ENABLED
  val fullWidth: Int get() = max(width, JBUI.scale(200))
  val proseWidth: Int get() = min(fullWidth - JBUI.scale(24), JBUI.scale(900))

  /** The cell a region is about, going by where it is now. */
  private fun indexOf(region: CustomFoldRegion): Int = Notebook.of(editor.document).indexBefore(
    if ((region.renderer as PartRenderer).kind == Part.Kind.PROSE) region.endOffset else region.startOffset,
  )

  fun change(region: CustomFoldRegion, function: String, name: String, vararg more: Any?) {
    if (region.isValid) changeCells(project, editor, function, indexOf(region), name, *more)
  }

  fun rename(region: CustomFoldRegion) {
    if (region.isValid) renameBlock(project, editor.document, Notebook.of(editor.document), indexOf(region))
  }

  fun goToCaller(region: CustomFoldRegion) {
    if (region.isValid) goToCaller(editor, Notebook.of(editor.document).cells[indexOf(region)].title)
  }

  fun menu(region: CustomFoldRegion): ActionGroup {
    fun item(text: String, icon: Icon?, run: () -> Unit) = object : DumbAwareAction(text, null, icon) {
      override fun getActionUpdateThread() = ActionUpdateThread.BGT
      override fun actionPerformed(event: AnActionEvent) = run()
    }
    val group = DefaultActionGroup()
    val kind = (region.renderer as PartRenderer).kind
    group.add(item(if (kind == Part.Kind.PROSE) "Edit" else "Edit Fence", AllIcons.Actions.Edit) { edit(region) })
    if (kind != Part.Kind.PROSE) {
      group.add(item("Rename Block…", null) { rename(region) })
      group.add(item("Merge Block into Caller", null) {
        if (region.isValid) mergeBlock(project, editor.document, Notebook.of(editor.document), indexOf(region))
      })
    }
    group.add(Separator.getInstance())
    group.add(item("Add Code Block Below", AllIcons.General.Add) { change(region, "addCode", "Add Code Block Below") })
    group.add(item("Add Prose Below", null) { change(region, "addProse", "Add Prose Below") })
    group.add(item("Move Up", AllIcons.Actions.MoveUp) { change(region, "moveCell", "Move Cell Up", -1) })
    group.add(item("Move Down", AllIcons.Actions.MoveDown) { change(region, "moveCell", "Move Cell Down", 1) })
    group.add(item("Delete", AllIcons.Actions.GC) { change(region, "deleteCell", "Delete Cell") })
    return group
  }

  private fun edit(region: CustomFoldRegion) {
    if (!region.isValid) return
    cursorCounts = true
    editor.caretModel.moveToOffset(region.startOffset)
    editor.contentComponent.requestFocusInWindow()
    arrangeSoon()
  }

  /** Links in prose: the web, a heading or block in here, or a file next to this one. */
  fun follow(link: String) {
    if (link.startsWith("https://") || link.startsWith("http://")) return BrowserUtil.browse(link)
    if (link.startsWith("#")) {
      val current = drawing ?: return
      val id = link.drop(1)
      val cell = current.html.indexOfFirst { it.contains("id=\"$id\"") }.takeIf { it >= 0 }
        ?: current.notebook.cells.indexOfFirst { it.title?.replace(Regex("[_ ]"), "")?.lowercase() == id }
      current.notebook.cells.getOrNull(cell)?.let { reveal(project, file, if (it.code) it.landing else it.start) }
      return
    }
    val target = VfsUtilCore.findRelativeFile(link.substringBefore('#'), file.parent) ?: return
    if (!target.isDirectory) FileEditorManager.getInstance(project).openFile(target, true)
  }

  /** Images have to be near the notebook. A file from somewhere else shouldn't get to load things over the network. */
  fun image(path: String): Image? {
    if (path.contains(':') || path.startsWith("/") || path.startsWith("\\")) return null
    val target = file.parent?.let { VfsUtilCore.findRelativeFile(path, it) } ?: return null
    if (!target.isInLocalFileSystem || target.length > 20_000_000) return null
    return try {
      val image = target.inputStream.use(ImageIO::read) ?: return null
      if (image.width <= proseWidth) image
      else image.getScaledInstance(proseWidth, max(1, image.height * proseWidth / image.width), Image.SCALE_SMOOTH)
    } catch (_: IOException) {
      null
    }
  }

  private inner class Mouse : EditorMouseListener, EditorMouseMotionListener {
    private fun hit(event: EditorMouseEvent): Pair<CustomFoldRegion, Point>? {
      val region = event.collapsedFoldRegion as? CustomFoldRegion ?: return null
      if (region.renderer !is PartRenderer) return null
      val corner = region.location ?: return null
      return region to Point(event.mouseEvent.x - corner.x, event.mouseEvent.y - corner.y)
    }

    override fun mousePressed(event: EditorMouseEvent) {
      val found = hit(event)
      if (!SwingUtilities.isLeftMouseButton(event.mouseEvent)) {
        rightClick = found != null // the menu is about the picture, it doesn't need to turn into text for that
        return
      }
      val (region, point) = found ?: run { pressed = true; return }
      val spot = (region.renderer as PartRenderer).spotAt(point)
      if (spot == null) {
        pressed = true
        return
      }
      event.consume()
      ApplicationManager.getApplication().invokeLater { spot.run(region) }
    }

    override fun mouseReleased(event: EditorMouseEvent) {
      rightClick = false
      if (pressed) {
        pressed = false
        arrangeSoon()
      }
    }

    override fun mouseMoved(event: EditorMouseEvent) {
      val spot = hit(event)?.let { (region, point) -> (region.renderer as PartRenderer).spotAt(point) }
      editor.setCustomCursor(this@NotebookView, if (spot != null) Cursor.getPredefinedCursor(Cursor.HAND_CURSOR) else null)
      editor.contentComponent.toolTipText = spot?.tip
    }
  }

  override fun dispose() {
    editor.putUserData(VIEW, null)
  }

  companion object {
    private val VIEW: Key<NotebookView> = Key.create("slopunslop.view")
    fun of(editor: Editor): NotebookView? = hostOf(editor).getUserData(VIEW)
  }
}
```

### the pictures

```kotlin class PartRenderer
abstract class PartRenderer(protected val view: NotebookView, val kind: Part.Kind) : CustomFoldRegionRenderer {
  /** True if this changes the picture. */
  abstract fun take(drawing: Drawing, part: Part): Boolean
  abstract fun spotAt(point: Point): Spot?
  override fun calcWidthInPixels(region: CustomFoldRegion) = view.fullWidth
  override fun getContextMenuGroup(region: CustomFoldRegion): ActionGroup? = view.menu(region)
}
```

```kotlin class Spot
/** Somewhere in a picture that does something when clicked. */
class Spot(val area: Rectangle, val tip: String?, val run: (CustomFoldRegion) -> Unit)
```

```kotlin class ProseRenderer
class ProseRenderer(view: NotebookView) : PartRenderer(view, Part.Kind.PROSE) {
  private var html = ""
  private var pane: JEditorPane? = null
  private var paneWidth = 0
  private val inset get() = JBUI.scale(8)

  override fun take(drawing: Drawing, part: Part): Boolean {
    val fresh = drawing.html[part.index]
    if (fresh == html) return false
    html = fresh
    pane = null
    return true
  }

  private fun pane(): JEditorPane {
    val width = view.proseWidth
    pane?.let { if (paneWidth == width) return it }
    paneWidth = width
    return JEditorPane().apply {
      val kit = HTMLEditorKitBuilder().withWordWrapViewFactory().build()
      val font = StartupUiUtil.labelFont
      val size = max(font.size, view.editor.colorsScheme.editorFontSize)
      val code = view.editor.colorsScheme.getFont(EditorFontType.PLAIN)
      fun hex(color: Color) = "#" + ColorUtil.toHex(color)
      for (rule in listOf(
        "body { font-family: '${font.family}'; font-size: ${size}pt; color: ${hex(view.foreground)}; margin: 0 }",
        "p, ul, ol, blockquote, table { margin-top: 4; margin-bottom: 6 }",
        "ul, ol { margin-left: 24 }",
        // the IDE's own style sheet leaves these out
        "strong, th, h1, h2, h3, h4, h5, h6 { font-weight: bold }",
        "em { font-style: italic }",
        "del { text-decoration: line-through }",
        "h1 { font-size: ${size * 17 / 10}pt; margin: 6 0 6 0 }",
        "h2 { font-size: ${size * 14 / 10}pt; margin: 6 0 4 0 }",
        "h3, h4, h5, h6 { font-size: ${size * 12 / 10}pt; margin: 4 0 4 0 }",
        "code { font-family: '${code.family}'; font-size: ${size * 95 / 100}pt; background-color: ${hex(view.headerColor)} }",
        "a { color: ${hex(view.linkColor)} }",
        "blockquote { color: ${hex(view.mutedColor)}; margin-left: 16 }",
      )) kit.styleSheet.addRule(rule)
      editorKit = kit
      isEditable = false
      isOpaque = false
      border = null
      val document = kit.createDefaultDocument() as HTMLDocument
      document.putProperty("imageCache", LocalImages(view))
      // only has to be a URL that relative ones can be put on, nothing is ever loaded from it
      document.base = URL("file:/")
      this.document = document
      text = "<html><body>${html.replace("<table>", "<table border=\"1\" cellspacing=\"0\" cellpadding=\"4\">")}</body></html>"
      setSize(width, Short.MAX_VALUE.toInt())
      setSize(width, preferredSize.height)
      pane = this
    }
  }

  override fun calcHeightInPixels(region: CustomFoldRegion) =
    if (html.isBlank()) 0 else pane().preferredSize.height + 2 * inset

  override fun paint(region: CustomFoldRegion, g: Graphics2D, targetRegion: Rectangle2D, textAttributes: TextAttributes) {
    if (html.isBlank()) return
    val local = g.create() as Graphics2D
    try {
      GraphicsUtil.setupAAPainting(local)
      local.translate(targetRegion.x + inset, targetRegion.y + inset)
      pane().paint(local)
    } finally {
      local.dispose()
    }
  }

  override fun spotAt(point: Point): Spot? {
    val pane = pane?.takeIf { html.contains("<a ") } ?: return null
    val at = Point(point.x - inset, point.y - inset)
    val position = pane.viewToModel2D(at)
    if (position < 0) return null
    val element = (pane.document as HTMLDocument).getCharacterElement(position)
    val link = (element.attributes.getAttribute(HTML.Tag.A) as? AttributeSet)?.getAttribute(HTML.Attribute.HREF) as? String ?: return null
    // the nearest character can still be far away from the mouse
    val near = pane.modelToView2D(position)?.bounds?.apply { grow(JBUI.scale(12), 0) } ?: return null
    return if (near.contains(at)) Spot(near, link) { view.follow(link) } else null
  }
}
```

```kotlin class LocalImages
/** Swing asks this for every image, and doesn't go looking anywhere else when there's an answer. */
private class LocalImages(private val view: NotebookView) : Dictionary<URL, Image>() {
  private val nothing = UIUtil.createImage(null as java.awt.Component?, 1, 1, java.awt.image.BufferedImage.TYPE_INT_ARGB)
  private val loaded = HashMap<URL, Image>()
  override fun get(key: Any?): Image {
    val url = key as? URL ?: return nothing
    return loaded.getOrPut(url) { (if (url.protocol == "file" && url.host.isNullOrEmpty()) view.image(url.path.trimStart('/')) else null) ?: nothing }
  }

  override fun put(key: URL, value: Image): Image? = loaded.put(key, value)
  override fun remove(key: Any?): Image? = loaded.remove(key)
  override fun size() = loaded.size
  override fun isEmpty() = loaded.isEmpty()
  override fun keys(): Enumeration<URL> = Collections.enumeration(loaded.keys)
  override fun elements(): Enumeration<Image> = Collections.enumeration(loaded.values)
}
```

```kotlin class FenceRenderer
/** The bar on top of a block with its name and buttons, or the bit of space below it. */
class FenceRenderer(view: NotebookView, kind: Part.Kind) : PartRenderer(view, kind) {
  private var cell = Cell()
  private var usedIn = ""

  override fun take(drawing: Drawing, part: Part): Boolean {
    val fresh = drawing.notebook.cells[part.index]
    val used = if (fresh.usedIn.isEmpty()) "" else drawing.notebook.usedIn(fresh)
    val changed = fresh.title != cell.title || fresh.languageId != cell.languageId || used != usedIn
    cell = fresh
    usedIn = used
    return changed
  }

  private val height get() = view.editor.lineHeight + JBUI.scale(8)
  private val titleFont get() = view.editor.colorsScheme.getFont(EditorFontType.BOLD)
  private val smallFont get() = StartupUiUtil.labelFont.deriveFont(Font.PLAIN, StartupUiUtil.labelFont.size2D - 1)

  override fun calcHeightInPixels(region: CustomFoldRegion) =
    if (kind == Part.Kind.HEADER) height else view.editor.lineHeight

  private class Button(val icon: Icon, val tip: String, val run: NotebookView.(CustomFoldRegion) -> Unit)

  private val buttons = listOf(
    Button(AllIcons.General.Add, "Add code block below") { change(it, "addCode", "Add Code Block Below") },
    Button(AllIcons.Actions.EditSource, "Add prose below") { change(it, "addProse", "Add Prose Below") },
    Button(AllIcons.Actions.MoveUp, "Move up") { change(it, "moveCell", "Move Cell Up", -1) },
    Button(AllIcons.Actions.MoveDown, "Move down") { change(it, "moveCell", "Move Cell Down", 1) },
    Button(AllIcons.Actions.GC, "Delete") { change(it, "deleteCell", "Delete Cell") },
  )

  private val title get() = cell.title ?: "Set title…"

  /** Where everything is: name, language, "used in", then the buttons from the right. */
  private inner class Layout {
    private val component = view.editor.contentComponent
    val iconX = JBUI.scale(8)
    val titleX = iconX + JBUI.scale(22)
    private val titleWidth = component.getFontMetrics(titleFont).stringWidth(title)
    val languageX = titleX + titleWidth + JBUI.scale(12)
    val language = cell.languageId.takeIf { it != "plaintext" }.orEmpty()
    private val small = component.getFontMetrics(smallFont)
    val usedX = languageX + if (language.isEmpty()) 0 else small.stringWidth(language) + JBUI.scale(12)
    val step = JBUI.scale(24)
    val buttonsX = view.fullWidth - JBUI.scale(24) - step * buttons.size
    val buttonsShown = buttonsX > titleX + JBUI.scale(40)
    val titleArea = Rectangle(iconX, 0, languageX - iconX - JBUI.scale(6), height)
    val usedArea = Rectangle(usedX, 0, if (usedIn.isEmpty()) 0 else small.stringWidth(usedIn), height)
    fun buttonArea(number: Int) = Rectangle(buttonsX + number * step, 0, step, height)
  }

  override fun paint(region: CustomFoldRegion, g: Graphics2D, targetRegion: Rectangle2D, textAttributes: TextAttributes) {
    val local = g.create() as Graphics2D
    try {
      GraphicsUtil.setupAAPainting(local)
      local.translate(targetRegion.x, targetRegion.y)
      if (kind == Part.Kind.HEADER) paintHeader(local) else {
        // the highlighter behind the code colors this line too, so the gap has to be put back
        local.color = view.background
        val edge = JBUI.scale(4)
        local.fillRect(0, edge, targetRegion.width.toInt() + JBUI.scale(2000), targetRegion.height.toInt() - edge)
      }
    } finally {
      local.dispose()
    }
  }

  private fun paintHeader(g: Graphics2D) {
    val layout = Layout()
    val component = view.editor.contentComponent
    g.color = view.headerColor
    g.fillRect(0, 0, view.fullWidth + JBUI.scale(2000), height)
    val icon = if (cell.title?.startsWith("/") == true) AllIcons.FileTypes.Any_type else AllIcons.Nodes.Tag
    icon.paintIcon(component, g, layout.iconX, (height - icon.iconHeight) / 2)
    fun write(text: String, x: Int, font: Font, color: Color) {
      g.font = font
      g.color = color
      val metrics = g.getFontMetrics(font)
      g.drawString(text, x, (height - metrics.height) / 2 + metrics.ascent)
    }
    val everything = g.clip
    if (layout.buttonsShown) g.clipRect(0, 0, layout.buttonsX - JBUI.scale(6), height)
    write(title, layout.titleX, titleFont, if (cell.title == null) view.mutedColor else view.foreground)
    write(layout.language, layout.languageX, smallFont, view.mutedColor)
    write(usedIn, layout.usedX, smallFont, view.linkColor)
    g.clip = everything
    if (layout.buttonsShown) buttons.forEachIndexed { number, button ->
      val area = layout.buttonArea(number)
      button.icon.paintIcon(component, g, area.x + (area.width - button.icon.iconWidth) / 2, (height - button.icon.iconHeight) / 2)
    }
  }

  override fun spotAt(point: Point): Spot? {
    if (kind != Part.Kind.HEADER) return null
    val layout = Layout()
    if (layout.buttonsShown) {
      buttons.forEachIndexed { number, button ->
        val area = layout.buttonArea(number)
        if (area.contains(point)) return Spot(area, button.tip) { button.run(view, it) }
      }
      if (point.x >= layout.buttonsX) return null
    }
    if (layout.titleArea.contains(point)) return Spot(layout.titleArea, "Rename") { view.rename(it) }
    if (layout.usedArea.contains(point)) return Spot(layout.usedArea, "Go to where it is used") { view.goToCaller(it) }
    return null
  }
}
```

## the commands

they're all in Tools > Program Notebook, and in the editor's right click menu.

```kotlin class NotebookAction
/** Something to do with the notebook in the current editor. */
abstract class NotebookAction : DumbAwareAction() {
  override fun getActionUpdateThread() = ActionUpdateThread.BGT

  override fun update(event: AnActionEvent) {
    val editor = event.getData(CommonDataKeys.HOST_EDITOR)
    event.presentation.isEnabledAndVisible =
      event.project != null && editor != null && Notebook.isMarkdown(editor.document) && isAvailable(editor)
  }

  open fun isAvailable(editor: Editor) = true

  override fun actionPerformed(event: AnActionEvent) {
    val editor = event.getData(CommonDataKeys.HOST_EDITOR) ?: return
    perform(event.project ?: return, editor, Notebook.of(editor.document))
  }

  abstract fun perform(project: Project, editor: Editor, notebook: Notebook)
}
```

```kotlin function insideFence(editor)
private fun insideFence(editor: Editor): Boolean =
  editor.document.charsSequence.contains("```")
```

```kotlin function nameValidator(problem)
private fun nameValidator(problem: (String) -> String?) = object : InputValidatorEx {
  override fun getErrorText(input: String) = problem(input)
  override fun checkInput(input: String) = problem(input) == null
}
```

### go to block

```kotlin class GoToBlockAction
class GoToBlockAction : NotebookAction() {
  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    if (notebook.namedBlocks.isEmpty()) return notify(project, "this notebook has no named blocks.")
    chooseBlock(project, editor, "Go to Block", notebook.namedBlocks.map { it.value })
  }
}
```

```kotlin function chooseBlock(project, editor, title, blocks)
fun chooseBlock(project: Project, editor: Editor, title: String, blocks: List<Cell>) {
  val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return
  JBPopupFactory.getInstance().createPopupChooserBuilder(blocks)
    .setTitle(title)
    .setRenderer(BlockRenderer())
    .setNamerForFiltering { it.label }
    .setItemChosenCallback { reveal(project, file, it.landing) }
    .createPopup()
    .showInBestPositionFor(editor)
}
```

### rename

```kotlin class RenameBlockAction
class RenameBlockAction : NotebookAction() {
  override fun isAvailable(editor: Editor) = insideFence(editor)

  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    val index = notebook.codeIndexAt(editor.caretModel.offset)
    if (index < 0) return warn(project, "put the cursor in a code block.")
    renameBlock(project, editor.document, notebook, index)
  }
}
```

```kotlin function renameBlock(project, document, notebook, index)
fun renameBlock(project: Project, document: Document, notebook: Notebook, index: Int) {
  val current = notebook.cells[index].title.orEmpty()
  val uses = notebook.cells.sumOf { cell -> cell.references.count { current != "" && it.name == current } }
  val prompt = if (uses > 0) "Block title (renames $uses ${if (uses == 1) "reference" else "references"}):" else "Block title:"
  val name = Messages.showInputDialog(
    project, prompt, "Rename Block", null, current,
    nameValidator { notebook.call("checkName", it, index, "") },
  ) ?: return
  if (name.trim() != current) {
    carryOut(project, document, notebook, notebook.plan("rename", index, name), "Rename Block")
  }
}
```

```kotlin class BlockRenameHandler
/** Shift+F6 on the title of a block or on a reference to one. */
class BlockRenameHandler : RenameHandler {
  private fun blockAt(context: DataContext): Triple<Editor, Notebook, Int>? {
    val editor = CommonDataKeys.HOST_EDITOR.getData(context) ?: return null
    val document = editor.document
    if (!Notebook.isMarkdown(document) || !Notebook.mayBeLiterate(document.immutableCharSequence)) return null
    val notebook = Notebook.of(document)
    val offset = editor.caretModel.offset
    val index = notebook.codeIndexAt(offset)
    if (index < 0) return null
    val reference = notebook.referenceAt(offset)
    if (reference != null) return if (reference.target >= 0) Triple(editor, notebook, reference.target) else null
    val cell = notebook.cells[index]
    return if (offset < cell.textStart && cell.title != null) Triple(editor, notebook, index) else null
  }

  override fun isAvailableOnDataContext(dataContext: DataContext) = blockAt(dataContext) != null

  override fun invoke(project: Project, editor: Editor?, file: PsiFile?, dataContext: DataContext) {
    val (host, notebook, index) = blockAt(dataContext) ?: return
    renameBlock(project, host.document, notebook, index)
  }

  override fun invoke(project: Project, elements: Array<out PsiElement>, dataContext: DataContext?) = Unit
}
```

### split

```kotlin class SplitActionBase
abstract class SplitActionBase(private val includeReference: Boolean, private val label: String) : NotebookAction() {
  override fun isAvailable(editor: Editor) = editor.selectionModel.hasSelection() && insideFence(editor)

  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    val from = editor.selectionModel.selectionStart
    val to = editor.selectionModel.selectionEnd
    val index = notebook.codeIndexAt(from)
    notebook.plan("split", index, from, to, "", includeReference).problem?.let { return warn(project, it) }
    val name = Messages.showInputDialog(
      project, "Name of the new block:", label, null, "",
      nameValidator { notebook.call("checkName", it, -1, "The name is empty") },
    ) ?: return
    val plan = notebook.plan("split", index, from, to, name, includeReference)
    if (carryOut(project, editor.document, notebook, plan, label)) editor.selectionModel.removeSelection()
  }
}
```

```kotlin class SplitAndIncludeAction
class SplitAndIncludeAction : SplitActionBase(true, "Split and Include")
class SplitOffAction : SplitActionBase(false, "Split Off")
```

### cells

mostly for the notebook view, but they work in the normal editor too.

```kotlin class CellAction
abstract class CellAction(
  private val function: String,
  private val label: String,
  private vararg val more: Any?,
) : NotebookAction() {
  override fun perform(project: Project, editor: Editor, notebook: Notebook) =
    changeCells(project, editor, function, notebook.indexBefore(editor.caretModel.offset), label, *more)
}
```

```kotlin class AddCodeAction
class AddCodeAction : CellAction("addCode", "Add Code Block Below")
class AddProseAction : CellAction("addProse", "Add Prose Below")
class MoveUpAction : CellAction("moveCell", "Move Cell Up", -1)
class MoveDownAction : CellAction("moveCell", "Move Cell Down", 1)
class DeleteCellAction : CellAction("deleteCell", "Delete Cell")
```

```kotlin function changeCells(project, editor, function, index, name, more)
/** Adding, moving and deleting cells: [function] is one of the bridge's, and says where the cursor goes. */
fun changeCells(project: Project, editor: Editor, function: String, index: Int, name: String, vararg more: Any?) {
  val notebook = Notebook.of(editor.document)
  val plan = notebook.plan(function, index, *more)
  if (!carryOut(project, editor.document, notebook, plan, name) || plan.caret < 0) return
  editor.selectionModel.removeSelection()
  val moved = Notebook.of(editor.document).let { it.cells.getOrNull(it.indexAt(plan.caret)) }
  // in the code and not on its fence, so that a notebook view can go on hiding that
  val caret = if (function == "moveCell" && moved?.code == true) moved.landing else plan.caret
  editor.caretModel.moveToOffset(caret)
  editor.scrollingModel.scrollToCaret(ScrollType.MAKE_VISIBLE)
  editor.contentComponent.requestFocusInWindow()
}
```

### merge

```kotlin class MergeIntoCallerAction
class MergeIntoCallerAction : NotebookAction() {
  override fun isAvailable(editor: Editor) = insideFence(editor)

  override fun perform(project: Project, editor: Editor, notebook: Notebook) =
    mergeBlock(project, editor.document, notebook, notebook.codeIndexAt(editor.caretModel.offset))
}
```

```kotlin function mergeBlock(project, document, notebook, index)
fun mergeBlock(project: Project, document: Document, notebook: Notebook, index: Int) {
  carryOut(project, document, notebook, notebook.plan("merge", index), "Merge Block into Caller")
}
```

### tangle

```kotlin class TangleAction
class TangleAction : NotebookAction() {
  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    if (notebook.namedBlocks.none { it.value.title!!.startsWith("/") }) {
      return notify(project, "this notebook has no file blocks starting with /.")
    }
    val file = FileDocumentManager.getInstance().getFile(editor.document)
    val folder = FileChooser.chooseFile(
      FileChooserDescriptorFactory.createSingleFolderDescriptor().withTitle("Tangle to Folder"), project, file?.parent,
    ) ?: return
    val answer = Messages.showOkCancelDialog(
      project, "Tangle to ${folder.presentableUrl}? Files with the same names are overwritten.",
      "Tangle to Folder", "Tangle", Messages.getCancelButton(), Messages.getQuestionIcon(),
    )
    if (answer != Messages.OK) return
    // an unsaved copy of an output file would fight with the one on disk
    FileDocumentManager.getInstance().saveAllDocuments()
    ApplicationManager.getApplication().executeOnPooledThread {
      val files = Core.parse<Array<TangledFile>>(notebook.call("tangleFiles")!!).toList()
      val (written, failures) = writeTangled(folder.toNioPath(), files)
      folder.refresh(true, true)
      val count = "$written ${if (written == 1) "file" else "files"}"
      if (failures.isEmpty()) notify(project, "tangled $count to ${folder.presentableUrl}.")
      else warn(project, "tangled $count, failed ${failures.size}: ${failures.joinToString()}.")
    }
  }
}
```

```kotlin function writeTangled(target, files)
/** Writes [files] below [target], and never outside of it. Returns how many were written and what went wrong. */
fun writeTangled(target: Path, files: List<TangledFile>): Pair<Int, List<String>> {
  val root = target.toAbsolutePath().normalize()
  var written = 0
  val failures = mutableListOf<String>()
  for (file in files) {
    try {
      // the title starts with a slash, and may start with more than one
      val output = root.resolve(file.title.trimStart('/', '\\')).normalize()
      if (output == root || !output.startsWith(root)) {
        failures += "${file.title} (outside target folder)"
        continue
      }
      Files.createDirectories(output.parent)
      Files.writeString(output, file.text)
      written++
    } catch (error: IOException) {
      failures += "${file.title} (${error.message})"
    } catch (error: InvalidPathException) {
      failures += "${file.title} (${error.message})"
    }
  }
  return written to failures
}
```

```kotlin class TangledFile
class TangledFile(val title: String = "", val text: String = "")
```

### weave

```kotlin class WeaveAction
class WeaveAction : NotebookAction() {
  private class Woven(val html: String = "", val missing: List<String> = emptyList())

  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return
    val template = try {
      readTemplate(file)
    } catch (error: IOException) {
      return warn(project, "could not read the template: ${error.message}")
    } catch (error: InvalidPathException) {
      return warn(project, "could not read the template: ${error.message}")
    }
    if (template.isNotEmpty() && "<!-- BODY -->" !in template) {
      return warn(project, "the template is missing <!-- BODY -->.")
    }
    val destination = FileChooserFactory.getInstance()
      .createSaveFileDialog(FileSaverDescriptor("Weave to File", "", "html", "htm"), project)
      .save(file.parent, file.nameWithoutExtension + ".html")?.file ?: return
    ApplicationManager.getApplication().executeOnPooledThread {
      val woven = Core.parse<Woven>(notebook.call("weave", template, file.name)!!)
      try {
        Files.writeString(destination.toPath(), woven.html)
      } catch (error: IOException) {
        return@executeOnPooledThread warn(project, "could not write \"$destination\": ${error.message}")
      }
      LocalFileSystem.getInstance().refreshAndFindFileByIoFile(destination)
      if (woven.missing.isEmpty()) notify(project, "wove to $destination.")
      else warn(project, "wove to $destination, with missing block reference(s): ${woven.missing.joinToString()}.")
    }
  }

  private fun readTemplate(notebook: VirtualFile): String {
    val setting = Settings.instance.state.templateHtml.orEmpty().trim()
    if (setting.isEmpty()) return ""
    val home = System.getProperty("user.home")
    val expanded = if (setting == "~" || setting.startsWith("~/") || setting.startsWith("~\\")) home + setting.drop(1) else setting
    val path = Path.of(expanded)
    // relative paths start at the notebook
    val base = notebook.parent?.fileSystem?.getNioPath(notebook.parent)
    return Files.readString(if (path.isAbsolute || base == null) path else base.resolve(path))
  }
}
```

## the code blocks pane

```kotlin class CodeBlocksFactory
class CodeBlocksFactory : ToolWindowFactory, DumbAware {
  override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
    val panel = CodeBlocksPanel(project)
    val content = ContentFactory.getInstance().createContent(panel, null, false)
    content.setDisposer(panel)
    toolWindow.contentManager.addContent(content)
  }
}
```

```kotlin class CodeBlocksPanel
class CodeBlocksPanel(private val project: Project) : SimpleToolWindowPanel(true, true), Disposable {
  private val model = CollectionListModel<Cell>()
  private val list = JBList(model)
  private val settings = PropertiesComponent.getInstance(project)
  private var notebook: Notebook? = null
  private var editor: Editor? = null

  private var sorted: Boolean
    get() = settings.getBoolean("slopunslop.sorted", false)
    set(value) = settings.setValue("slopunslop.sorted", value, false)
  private var following: Boolean
    get() = settings.getBoolean("slopunslop.follow", true)
    set(value) = settings.setValue("slopunslop.follow", value, true)

  init {
    list.cellRenderer = BlockRenderer()
    list.selectionMode = ListSelectionModel.SINGLE_SELECTION
    list.emptyText.text = "No named blocks in this file"
    TreeUIHelper.getInstance().installListSpeedSearch(list) { it.label }
    list.addMouseListener(object : MouseAdapter() {
      override fun mouseClicked(event: MouseEvent) {
        if (!SwingUtilities.isLeftMouseButton(event)) return
        val index = list.locationToIndex(event.point)
        if (index >= 0 && list.getCellBounds(index, index).contains(event.point)) open()
      }
    })
    list.addKeyListener(object : KeyAdapter() {
      override fun keyPressed(event: KeyEvent) {
        if (event.keyCode == KeyEvent.VK_ENTER) open()
      }
    })
    val menu = DefaultActionGroup(RenameSelected(), MergeSelected())
    PopupHandler.installPopupMenu(list, menu, "SlopunslopBlocks")
    setContent(ScrollPaneFactory.createScrollPane(list, true))
    val bar = ActionManager.getInstance().createActionToolbar("SlopunslopBlocks", DefaultActionGroup(Sort(), Follow()), true)
    bar.targetComponent = list
    toolbar = bar.component

    project.messageBus.connect(this).subscribe(
      FileEditorManagerListener.FILE_EDITOR_MANAGER,
      object : FileEditorManagerListener {
        override fun selectionChanged(event: FileEditorManagerEvent) = refresh(0)
      },
    )
    val events = EditorFactory.getInstance().eventMulticaster
    events.addDocumentListener(object : DocumentListener {
      override fun documentChanged(event: DocumentEvent) {
        if (event.document == editor?.document) refresh(300)
      }
    }, this)
    events.addCaretListener(object : CaretListener {
      override fun caretPositionChanged(event: CaretEvent) {
        if (event.editor == editor) follow()
      }
    }, this)
    refresh(0)
  }

  private fun refresh(delay: Long) {
    val current = FileEditorManager.getInstance(project).selectedTextEditor?.takeIf { Notebook.isMarkdown(it.document) }
    editor = current
    if (current == null) return show(null)
    ReadAction.nonBlocking<Notebook> { Notebook.of(current.document) }
      .expireWith(this)
      .coalesceBy(this)
      .finishOnUiThread(ModalityState.any()) { if (editor == current) show(it) }
      .submit { task -> AppExecutorUtil.getAppScheduledExecutorService().schedule(task, delay, TimeUnit.MILLISECONDS) }
  }

  private fun show(shown: Notebook?) {
    notebook = shown
    val blocks = shown?.namedBlocks.orEmpty().map { it.value }
    val selected = list.selectedValue?.label
    model.replaceAll(if (sorted) blocks.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.label }) else blocks)
    if (following) follow() else list.selectedIndex = model.items.indexOfFirst { it.label == selected }
  }

  private fun follow() {
    if (!following) return
    val current = notebook ?: return
    // while typing, the offsets are a moment old. close enough until the refresh
    val cell = current.cells.getOrNull(current.codeIndexAt(editor?.caretModel?.offset ?: return)) ?: return
    val index = model.items.indexOfFirst { it === cell }
    if (index >= 0 && index != list.selectedIndex) {
      list.selectedIndex = index
      list.ensureIndexIsVisible(index)
    }
  }

  private fun open() {
    val file = FileDocumentManager.getInstance().getFile(editor?.document ?: return) ?: return
    reveal(project, file, (list.selectedValue ?: return).landing)
  }

  override fun dispose() = Unit

  private abstract inner class OnSelected(text: String) : DumbAwareAction(text) {
    override fun getActionUpdateThread() = ActionUpdateThread.EDT
    override fun update(event: AnActionEvent) {
      event.presentation.isEnabled = list.selectedValue != null
    }

    override fun actionPerformed(event: AnActionEvent) {
      val document = editor?.document ?: return
      val title = list.selectedValue?.title ?: return
      val fresh = Notebook.of(document)
      val index = fresh.namedBlocks.find { it.value.title == title }?.index ?: return
      run(document, fresh, index)
    }

    abstract fun run(document: Document, notebook: Notebook, index: Int)
  }

  private inner class RenameSelected : OnSelected("Rename Block…") {
    override fun run(document: Document, notebook: Notebook, index: Int) =
      renameBlock(project, document, notebook, index)
  }

  private inner class MergeSelected : OnSelected("Merge Block into Caller") {
    override fun run(document: Document, notebook: Notebook, index: Int) =
      mergeBlock(project, document, notebook, index)
  }

  private inner class Sort : DumbAwareToggleAction("Sort Alphabetically", null, AllIcons.ObjectBrowser.Sorted) {
    override fun getActionUpdateThread() = ActionUpdateThread.EDT
    override fun isSelected(event: AnActionEvent) = sorted
    override fun setSelected(event: AnActionEvent, state: Boolean) {
      sorted = state
      show(notebook)
    }
  }

  private inner class Follow : DumbAwareToggleAction("Follow the Cursor", null, AllIcons.General.Locate) {
    override fun getActionUpdateThread() = ActionUpdateThread.EDT
    override fun isSelected(event: AnActionEvent) = following
    override fun setSelected(event: AnActionEvent, state: Boolean) {
      following = state
      follow()
    }
  }
}
```

```kotlin class BlockRenderer
class BlockRenderer : ColoredListCellRenderer<Cell>() {
  override fun customizeCellRenderer(list: JList<out Cell>, value: Cell, index: Int, selected: Boolean, hasFocus: Boolean) {
    val isFile = value.title?.startsWith("/") == true
    icon = if (isFile) AllIcons.FileTypes.Any_type else AllIcons.Nodes.Tag
    append(value.label)
    if (value.languageId != "plaintext") append("  ${value.languageId}", SimpleTextAttributes.GRAYED_ATTRIBUTES)
  }
}
```

## the MCP server

only the http part and finding the right file. see the MCP chapter in `slopunslop.md` for the tools.

the port is one higher than VS Code's, so you can have both open.

```kotlin class McpServer
/** Lets an AI client work on the named blocks of open notebooks. What the tools do is up to the core. */
@Service(Service.Level.APP)
class McpServer : Disposable {
  private var server: HttpServer? = null
  private var threads: ExecutorService? = null
  private var complained = false

  val port: Int? get() = server?.address?.port

  @Synchronized
  fun start(project: Project? = null, wanted: Int = Settings.instance.state.mcpPort) {
    if (server != null || wanted != 0 && wanted < 1024) return
    try {
      val created = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), wanted), 0)
      created.createContext("/", ::answer)
      threads = Executors.newFixedThreadPool(2) { Thread(it, "slopunslop MCP").apply { isDaemon = true } }
      created.executor = threads
      created.start()
      server = created
    } catch (error: IOException) {
      // another IDE may have the port. it gets another try with the next notebook, but no second balloon
      if (!complained) warn(project, "the MCP server did not start: ${error.message}")
      complained = true
    }
  }

  @Synchronized
  fun stop() {
    server?.stop(0)
    threads?.shutdownNow()
    server = null
    threads = null
  }

  fun restart() {
    if (server?.address?.port == Settings.instance.state.mcpPort) return
    stop()
    complained = false
    if (Settings.instance.state.mcpPort >= 1024) start()
  }

  override fun dispose() = stop()

  private fun answer(exchange: HttpExchange) = exchange.use {
    try {
      val (status, body) = respond(exchange)
      val bytes = body?.toByteArray()
      if (bytes != null) exchange.responseHeaders.add("Content-Type", "application/json")
      exchange.sendResponseHeaders(status, bytes?.size?.toLong() ?: -1)
      if (bytes != null) exchange.responseBody.write(bytes)
    } catch (error: IOException) {
      logger<McpServer>().debug(error) // the client hung up
    } catch (error: Exception) {
      logger<McpServer>().warn(error)
      exchange.sendResponseHeaders(500, -1)
    }
  }

  private fun respond(exchange: HttpExchange): Pair<Int, String?> {
    val headers = exchange.requestHeaders
    if (headers.containsKey("Origin")) return 403 to null // a web page
    val given = headers.getFirst("Authorization").orEmpty().toByteArray()
    if (!MessageDigest.isEqual(given, "Bearer ${McpToken.instance.value}".toByteArray())) return 401 to null
    if (exchange.requestURI.path != "/mcp") return 404 to null
    if (exchange.requestMethod != "POST") return 405 to null
    val body = exchange.requestBody.readNBytes(MAX_BODY + 1)
    if (body.size > MAX_BODY) return 413 to null
    val message = try {
      JsonParser.parseString(body.toString(Charsets.UTF_8)) as? JsonObject ?: return 400 to null
    } catch (_: JsonParseException) {
      return 400 to null
    }
    // notifications and responses need no answer
    if (!message.has("id") || !message.has("method")) return 202 to null
    Core.instance.call("mcpAnswer", message.toString())?.let { return 200 to it }
    val outcome = callTool(message.get("params") as? JsonObject ?: JsonObject())
    val text = outcome.error ?: outcome.reply
    return 200 to Core.instance.call("mcpToolResult", message.get("id").toString(), text, outcome.error != null)
  }

  private class Outcome(val reply: String = "", val error: String? = null, val edits: List<TextEdit> = emptyList(), val index: Int = -1)
  private class Open(val project: Project, val document: Document, val path: String, val editor: Editor?)

  private fun callTool(params: JsonObject): Outcome {
    val tool = params.get("name")?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()
    val args = params.get("arguments") as? JsonObject ?: JsonObject()
    var outcome = Outcome(error = "The IDE is shutting down")
    // a dialog in the IDE holds this up until it's closed, on purpose
    ApplicationManager.getApplication().invokeAndWait({ outcome = run(tool, args) }, ModalityState.nonModal())
    return outcome
  }

  private fun run(tool: String, args: JsonObject): Outcome {
    val wanted = args.get("notebook")?.takeIf { it.isJsonPrimitive }?.asString
    val all = openNotebooks()
    // like with one visible notebook in VS Code: "here" is clear enough without a path
    val shown = all.filter { it.editor != null }
    val candidates = if (tool == "get_cursor" && wanted == null && shown.isNotEmpty()) activeFirst(shown) else all
    val pick = Core.parse<Outcome>(Core.instance.call("mcpPick", Core.gson.toJson(candidates.map { it.path }), wanted)!!)
    if (pick.error != null) return pick
    val open = candidates[pick.index]
    val notebook = Notebook.of(open.document)
    if (tool == "get_cursor") {
      val editor = open.editor ?: return Outcome(error = "That notebook is not visible")
      val selection = editor.selectionModel
      val from = if (selection.hasSelection()) selection.selectionStart else editor.caretModel.offset
      val to = if (selection.hasSelection()) selection.selectionEnd else from
      return Core.parse(notebook.call("mcpCursor", open.path, from, to)!!)
    }
    val outcome = Core.parse<Outcome>(notebook.call("mcpRun", tool, args.toString())!!)
    if (outcome.error != null || outcome.edits.isEmpty()) return outcome
    val applied = applyEdits(open.project, open.document, notebook, outcome.edits, "MCP: $tool")
    return if (applied) outcome else Outcome(error = "The IDE rejected the edit")
  }

  private fun activeFirst(shown: List<Open>): List<Open> {
    val active = shown.find { WindowManager.getInstance().getFrame(it.project)?.isActive == true }
    return if (active != null) listOf(active) else shown
  }

  /** Every open notebook once. The editor is there if it's the one on screen. */
  private fun openNotebooks(): List<Open> = ProjectManager.getInstance().openProjects.flatMap { project ->
    val manager = FileEditorManager.getInstance(project)
    val selected = manager.selectedTextEditor
    manager.openFiles.filter { Notebook.isMarkdown(it) }.mapNotNull { file ->
      val document = FileDocumentManager.getInstance().getDocument(file) ?: return@mapNotNull null
      val editor = selected?.takeIf { it.document == document }
        ?: (manager.getSelectedEditor(file) as? TextEditor)?.editor?.takeIf { file in manager.selectedFiles }
      Open(project, document, file.presentableUrl, editor)
    }
  }.distinctBy { it.path }

  companion object {
    private const val MAX_BODY = 1024 * 1024
    val instance: McpServer get() = service()
  }
}
```

```kotlin class CopyMcpSetupAction
class CopyMcpSetupAction : DumbAwareAction() {
  override fun getActionUpdateThread() = ActionUpdateThread.BGT

  override fun actionPerformed(event: AnActionEvent) {
    val port = Settings.instance.state.mcpPort
    if (port < 1024) return notify(event.project, "MCP is off. Set its port to 1024 or higher to turn it on.")
    CopyPasteManager.getInstance().setContents(
      StringSelection(
        "claude mcp add --transport http slopunslop-jetbrains http://127.0.0.1:$port/mcp " +
          "--header \"Authorization: Bearer ${McpToken.instance.value}\"",
      ),
    )
    notify(event.project, "copied the Claude MCP setup command")
  }
}
```

## settings

```kotlin val DEFAULT_MCP_PORT
const val DEFAULT_MCP_PORT = 47616 // one up from the VS Code extension, so both can run
```

```kotlin class Settings
@Service(Service.Level.APP)
@State(name = "slopunslop", storages = [Storage("slopunslop.xml")])
class Settings : SimplePersistentStateComponent<Settings.Options>(Options()) {
  class Options : BaseState() {
    var mcpPort by property(DEFAULT_MCP_PORT)
    var templateHtml by string("")
    var notebookFirst by property(false)
  }

  companion object {
    val instance: Settings get() = service()
  }
}
```

```kotlin class McpToken
/** Apart from the settings, so that syncing those doesn't also hand out the key to this machine's notebooks. */
@Service(Service.Level.APP)
@State(name = "slopunslop.mcp", storages = [Storage("slopunslop.local.xml", roamingType = RoamingType.DISABLED)])
class McpToken : SimplePersistentStateComponent<McpToken.Saved>(Saved()) {
  class Saved : BaseState() {
    var token by string()
  }

  val value: String
    @Synchronized get() = state.token ?: ByteArray(24).also(SecureRandom()::nextBytes)
      .joinToString("") { "%02x".format(it) }
      .also { state.token = it }

  companion object {
    val instance: McpToken get() = service()
  }
}
```

```kotlin class SettingsPage
class SettingsPage : BoundConfigurable("slopunslop") {
  override fun createPanel() = panel {
    val options = Settings.instance.state
    row {
      checkBox("Open literate files as a notebook").bindSelected(options::notebookFirst)
        .comment("Puts the Notebook tab first. Otherwise it's next to the normal editor.")
    }
    row("MCP port:") {
      intTextField(0..65535).bindIntText(options::mcpPort)
        .comment("On 127.0.0.1. Anything below 1024 turns the MCP server off.")
    }
    row("HTML template for weaving:") {
      textFieldWithBrowseButton(FileChooserDescriptorFactory.createSingleFileDescriptor())
        .bindText({ options.templateHtml.orEmpty() }, { options.templateHtml = it })
        .align(AlignX.FILL)
        .comment(
          "Must contain &lt;!-- BODY --&gt;. &lt;!-- TITLE --&gt;, &lt;!-- TOC --&gt; and &lt;!-- INDEX --&gt; are optional. " +
            "Relative paths start at the notebook. Empty uses the built-in template.",
        )
    }
  }

  override fun apply() {
    super.apply()
    McpServer.instance.restart()
  }
}
```

## files

```kotlin /jetbrains/src/main/kotlin/slopunslop/Core.kt
package slopunslop

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import org.graalvm.polyglot.Context
import org.graalvm.polyglot.Engine
import org.graalvm.polyglot.Value
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

@{class Core}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Notebook.kt
package slopunslop

import com.intellij.openapi.editor.Document
import com.intellij.openapi.util.Key
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiFile
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.FileTypeRegistry
import org.graalvm.polyglot.Value
import org.intellij.plugins.markdown.lang.MarkdownFileType

@{class Reference}

@{class Cell}

@{class TextEdit}

@{class Plan}

@{class Piece}

@{class Notebook}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Edits.kt
package slopunslop

import com.intellij.injected.editor.EditorWindow
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.ScrollType
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.ReadonlyStatusHandler
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiDocumentManager

@{function notify(project, message, type)}

@{function warn(project, message)}

@{function applyEdits(project, document, notebook, edits, name)}

@{function carryOut(project, document, notebook, plan, name)}

@{function reveal(project, file, offset)}

@{val Cell.landing}

@{function hostOf(editor)}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Injection.kt
package slopunslop

import com.intellij.codeInsight.daemon.impl.HighlightInfo
import com.intellij.codeInsight.daemon.impl.HighlightInfoFilter
import com.intellij.lang.Language
import com.intellij.lang.LanguageParserDefinitions
import com.intellij.lang.LanguageUtil
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.lang.injection.MultiHostInjector
import com.intellij.lang.injection.MultiHostRegistrar
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.fileTypes.LanguageFileType
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.util.Condition
import com.intellij.openapi.util.Key
import com.intellij.openapi.util.TextRange
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import org.intellij.plugins.markdown.lang.psi.impl.MarkdownCodeFence
import org.intellij.plugins.markdown.settings.MarkdownSettings

@{class BlockInFile}

@{val FOCUSED_BLOCK}

@{function blockOf(fence)}

@{function blockShownIn(injected)}

@{class BlockInjector}

@{val aliases}

@{function languageFor(id)}

@{class LooseBlockFilter}

@{class RenameAcrossBlocksVeto}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Focus.kt
package slopunslop

import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.EditorKind
import com.intellij.openapi.editor.event.CaretEvent
import com.intellij.openapi.editor.event.CaretListener
import com.intellij.openapi.editor.event.EditorFactoryEvent
import com.intellij.openapi.editor.event.EditorFactoryListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.util.Key
import com.intellij.psi.PsiManager
import com.intellij.util.concurrency.AppExecutorUtil
import java.util.concurrent.TimeUnit

@{class FocusTracker}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/FocusScope.kt
package slopunslop

import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project

@{class FocusScope}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/References.kt
package slopunslop

import com.intellij.codeInsight.AutoPopupController
import com.intellij.codeInsight.completion.CompletionContributor
import com.intellij.codeInsight.completion.CompletionParameters
import com.intellij.codeInsight.completion.CompletionResultSet
import com.intellij.codeInsight.editorActions.TypedHandlerDelegate
import com.intellij.codeInsight.intention.IntentionAction
import com.intellij.codeInsight.lookup.LookupElementBuilder
import com.intellij.codeInsight.navigation.actions.GotoDeclarationHandler
import com.intellij.icons.AllIcons
import com.intellij.lang.annotation.AnnotationHolder
import com.intellij.lang.annotation.Annotator
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.colors.TextAttributesKey
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiElement
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiManager
import com.intellij.psi.PsiPolyVariantReference
import com.intellij.psi.impl.FakePsiElement
import com.intellij.refactoring.rename.RenameHandler
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.actionSystem.DataContext
import org.intellij.plugins.markdown.lang.psi.impl.MarkdownCodeFence

@{val BLOCK_REFERENCE}

@{class ReferenceAnnotator}

@{class CreateBlockFix}

@{class NotebookPlace}

@{class NotebookGotoHandler}

@{class BlockNameCompletion}

@{class ReferenceTypedHandler}

@{class BlockRenameHandler}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Actions.kt
package slopunslop

import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.CommonDataKeys
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.ScrollType
import com.intellij.openapi.fileChooser.FileChooser
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.fileChooser.FileChooserFactory
import com.intellij.openapi.fileChooser.FileSaverDescriptor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.InputValidatorEx
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.ui.popup.JBPopupFactory
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.vfs.VirtualFile
import java.io.IOException
import java.nio.file.Files
import java.nio.file.InvalidPathException
import java.nio.file.Path

@{function nameValidator(problem)}

@{class NotebookAction}

@{function insideFence(editor)}

@{class GoToBlockAction}

@{function chooseBlock(project, editor, title, blocks)}

@{class RenameBlockAction}

@{function renameBlock(project, document, notebook, index)}

@{class SplitActionBase}

@{class SplitAndIncludeAction}

@{class MergeIntoCallerAction}

@{function mergeBlock(project, document, notebook, index)}

@{class TangledFile}

@{function writeTangled(target, files)}

@{class TangleAction}

@{class WeaveAction}

@{function changeCells(project, editor, function, index, name, more)}

@{class CellAction}

@{class AddCodeAction}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/CodeBlocks.kt
package slopunslop

import com.intellij.codeInsight.codeVision.CodeVisionAnchorKind
import com.intellij.codeInsight.codeVision.CodeVisionEntry
import com.intellij.codeInsight.codeVision.CodeVisionRelativeOrdering
import com.intellij.codeInsight.codeVision.ui.model.ClickableTextCodeVisionEntry
import com.intellij.codeInsight.hints.codeVision.DaemonBoundCodeVisionProvider
import com.intellij.icons.AllIcons
import com.intellij.ide.util.PropertiesComponent
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.EditorFactory
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.event.CaretEvent
import com.intellij.openapi.editor.event.CaretListener
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorManagerEvent
import com.intellij.openapi.fileEditor.FileEditorManagerListener
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.DumbAwareToggleAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.openapi.util.TextRange
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.psi.PsiFile
import com.intellij.ui.CollectionListModel
import com.intellij.ui.ColoredListCellRenderer
import com.intellij.ui.PopupHandler
import com.intellij.ui.ScrollPaneFactory
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.TreeUIHelper
import com.intellij.ui.components.JBList
import com.intellij.ui.content.ContentFactory
import com.intellij.util.concurrency.AppExecutorUtil
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import java.util.concurrent.TimeUnit
import javax.swing.JList
import javax.swing.ListSelectionModel
import javax.swing.SwingUtilities

@{class BlockRenderer}

@{class CodeBlocksFactory}

@{class CodeBlocksPanel}

@{class UsedInProvider}

@{function goToCaller(editor, title)}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Mcp.kt
package slopunslop

import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.TextEditor
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.wm.WindowManager
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.awt.datatransfer.StringSelection
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

@{class McpServer}

@{class CopyMcpSetupAction}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/Settings.kt
package slopunslop

import com.intellij.openapi.components.BaseState
import com.intellij.openapi.components.RoamingType
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.SimplePersistentStateComponent
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindIntText
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import java.security.SecureRandom

@{val DEFAULT_MCP_PORT}

@{class Settings}

@{class McpToken}

@{class SettingsPage}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/NotebookEditor.kt
package slopunslop

import com.intellij.codeHighlighting.BackgroundEditorHighlighter
import com.intellij.ide.structureView.StructureViewBuilder
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.ScrollType
import com.intellij.openapi.editor.ex.EditorEx
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditor
import com.intellij.openapi.fileEditor.FileEditorLocation
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.FileEditorPolicy
import com.intellij.openapi.fileEditor.FileEditorProvider
import com.intellij.openapi.fileEditor.FileEditorState
import com.intellij.openapi.fileEditor.FileEditorStateLevel
import com.intellij.openapi.fileEditor.TextEditor
import com.intellij.openapi.fileEditor.impl.LoadTextUtil
import com.intellij.openapi.fileEditor.impl.text.TextEditorProvider
import com.intellij.openapi.project.DumbAware
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.Key
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.pom.Navigatable
import org.jdom.Element

@{val EDITOR_TYPE}

@{class NotebookEditorProvider}

@{class NotebookEditor}

@{class OpenAsNotebookAction}

```

```kotlin /jetbrains/src/main/kotlin/slopunslop/NotebookView.kt
package slopunslop

import com.google.gson.reflect.TypeToken
import com.intellij.icons.AllIcons
import com.intellij.ide.BrowserUtil
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionGroup
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.actionSystem.Separator
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.application.ReadAction
import com.intellij.openapi.editor.CustomFoldRegion
import com.intellij.openapi.editor.CustomFoldRegionRenderer
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.editor.colors.EditorColors
import com.intellij.openapi.editor.colors.EditorColorsListener
import com.intellij.openapi.editor.colors.EditorColorsManager
import com.intellij.openapi.editor.colors.EditorFontType
import com.intellij.openapi.editor.event.CaretEvent
import com.intellij.openapi.editor.event.CaretListener
import com.intellij.openapi.editor.event.DocumentEvent
import com.intellij.openapi.editor.event.DocumentListener
import com.intellij.openapi.editor.event.EditorMouseEvent
import com.intellij.openapi.editor.event.EditorMouseListener
import com.intellij.openapi.editor.event.EditorMouseMotionListener
import com.intellij.openapi.editor.ex.EditorEx
import com.intellij.openapi.editor.markup.HighlighterLayer
import com.intellij.openapi.editor.markup.HighlighterTargetArea
import com.intellij.openapi.editor.markup.RangeHighlighter
import com.intellij.openapi.editor.markup.TextAttributes
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.util.Key
import com.intellij.openapi.vfs.VfsUtilCore
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.ui.ColorUtil
import com.intellij.util.concurrency.AppExecutorUtil
import com.intellij.util.ui.GraphicsUtil
import com.intellij.util.ui.HTMLEditorKitBuilder
import com.intellij.util.ui.JBUI
import com.intellij.util.ui.StartupUiUtil
import com.intellij.util.ui.UIUtil
import java.awt.Color
import java.awt.Cursor
import java.awt.Font
import java.awt.Graphics2D
import java.awt.Image
import java.awt.Point
import java.awt.Rectangle
import java.awt.geom.Rectangle2D
import java.io.IOException
import java.net.URL
import java.util.Collections
import java.util.Dictionary
import java.util.Enumeration
import java.util.concurrent.TimeUnit
import javax.imageio.ImageIO
import javax.swing.Icon
import javax.swing.JEditorPane
import javax.swing.SwingUtilities
import javax.swing.text.AttributeSet
import javax.swing.text.html.HTML
import javax.swing.text.html.HTMLDocument
import org.intellij.plugins.markdown.lang.MarkdownLanguage
import kotlin.math.max
import kotlin.math.min

@{class Part}

@{class Drawing}

@{function draw(notebook)}

@{class NotebookView}

@{class Spot}

@{class PartRenderer}

@{class ProseRenderer}

@{class LocalImages}

@{class FenceRenderer}

```

### the manifest

```xml /jetbrains/src/main/resources/META-INF/plugin.xml
<idea-plugin>
  <id>sloptainment.slopunslop</id>
  <name>slopunslop</name>
  <vendor url="https://github.com/sloptainment/slopunslop">sloptainment</vendor>
  <description><![CDATA[
    <p>Literate programming in Markdown files. Fenced code with a name is a block, <code>\@{name}</code> puts a
    block inside another one, and a block named <code>/like/this.c</code> is a file.</p>
    <ul>
      <li>A notebook view: rendered prose, and real editing in the code</li>
      <li>Code in a block is understood as part of the program it ends up in</li>
      <li>Go to, complete, rename and create blocks</li>
      <li>Split a selection into its own block, or merge a block back into its caller</li>
      <li>Tangle to a folder, weave to an HTML file</li>
      <li>An MCP server for working on blocks with an AI client</li>
    </ul>
  ]]></description>

  <depends>com.intellij.modules.platform</depends>
  <depends>com.intellij.modules.lang</depends>
  <depends>org.intellij.plugins.markdown</depends>

  <extensions defaultExtensionNs="com.intellij">
    <notificationGroup id="slopunslop" displayType="BALLOON"/>
    <fileEditorProvider implementation="slopunslop.NotebookEditorProvider"/>
    <editorFactoryListener implementation="slopunslop.FocusTracker"/>
    <applicationConfigurable parentId="tools" id="slopunslop" displayName="slopunslop" instance="slopunslop.SettingsPage"/>
    <toolWindow id="Code Blocks" anchor="left" secondary="true" icon="AllIcons.Nodes.Tag"
                factoryClass="slopunslop.CodeBlocksFactory"/>

    <multiHostInjector implementation="slopunslop.BlockInjector" order="first"/>
    <daemon.highlightInfoFilter implementation="slopunslop.LooseBlockFilter"/>
    <vetoRenameCondition implementation="slopunslop.RenameAcrossBlocksVeto"/>

    <additionalTextAttributes scheme="Default" file="colors/Default.xml"/>
    <additionalTextAttributes scheme="Darcula" file="colors/Darcula.xml"/>
    <annotator language="Markdown" implementationClass="slopunslop.ReferenceAnnotator"/>
    <gotoDeclarationHandler implementation="slopunslop.NotebookGotoHandler" order="first"/>
    <completion.contributor language="any" implementationClass="slopunslop.BlockNameCompletion" order="first"/>
    <typedHandler implementation="slopunslop.ReferenceTypedHandler"/>
    <renameHandler implementation="slopunslop.BlockRenameHandler" order="first"/>
    <codeInsight.daemonBoundCodeVisionProvider implementation="slopunslop.UsedInProvider"/>
  </extensions>

  <actions>
    <group id="slopunslop" text="Program Notebook" popup="true">
      <add-to-group group-id="ToolsMenu" anchor="last"/>
      <add-to-group group-id="EditorPopupMenu" anchor="last"/>
      <action id="slopunslop.openAsNotebook" class="slopunslop.OpenAsNotebookAction" text="Open as Notebook"/>
      <action id="slopunslop.goToBlock" class="slopunslop.GoToBlockAction" text="Go to Block…"/>
      <action id="slopunslop.rename" class="slopunslop.RenameBlockAction" text="Rename Block…"/>
      <separator/>
      <action id="slopunslop.split" class="slopunslop.SplitAndIncludeAction" text="Split and Include…"/>
      <action id="slopunslop.splitOff" class="slopunslop.SplitOffAction" text="Split Off…"/>
      <action id="slopunslop.merge" class="slopunslop.MergeIntoCallerAction" text="Merge Block into Caller"/>
      <separator/>
      <action id="slopunslop.addCode" class="slopunslop.AddCodeAction" text="Add Code Block Below"/>
      <action id="slopunslop.addProse" class="slopunslop.AddProseAction" text="Add Prose Below"/>
      <action id="slopunslop.moveUp" class="slopunslop.MoveUpAction" text="Move Cell Up"/>
      <action id="slopunslop.moveDown" class="slopunslop.MoveDownAction" text="Move Cell Down"/>
      <action id="slopunslop.deleteCell" class="slopunslop.DeleteCellAction" text="Delete Cell"/>
      <separator/>
      <action id="slopunslop.tangle" class="slopunslop.TangleAction" text="Tangle to Folder…"/>
      <action id="slopunslop.weave" class="slopunslop.WeaveAction" text="Weave to File…"/>
      <separator/>
      <action id="slopunslop.copyMcpSetup" class="slopunslop.CopyMcpSetupAction" text="Copy Claude MCP Setup Command"/>
    </group>
  </actions>
</idea-plugin>

```

```xml /jetbrains/src/main/resources/colors/Default.xml
<?xml version="1.0"?>
<list>
  <option name="SLOPUNSLOP_REFERENCE"><value><option name="FOREGROUND" value="0F6CBD"/></value></option>
</list>

```

```xml /jetbrains/src/main/resources/colors/Darcula.xml
<?xml version="1.0"?>
<list>
  <option name="SLOPUNSLOP_REFERENCE"><value><option name="FOREGROUND" value="3794FF"/></value></option>
</list>

```

### the build

```kotlin /jetbrains/build.gradle.kts
import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
  kotlin("jvm") version "2.1.20"
  id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "sloptainment"
version = "0.0.1"

repositories {
  mavenCentral()
  intellijPlatform { defaultRepositories() }
}

// Truffle needs a multi-release jar, and the IDE's class loader doesn't know about those. every IDE
// this runs on has Java 21 or later, so the Java 21 classes can simply be the only ones
val truffle by configurations.creating { isTransitive = false }
val flatTruffle by tasks.registering(Jar::class) {
  archiveFileName = "truffle-api-flat.jar"
  destinationDirectory = layout.buildDirectory.dir("truffle")
  duplicatesStrategy = DuplicatesStrategy.EXCLUDE
  val original = zipTree(truffle.elements.map { it.single() })
  for (version in listOf("21", "9")) {
    from(original) {
      include("META-INF/versions/$version/com/**")
      eachFile { path = path.removePrefix("META-INF/versions/$version/") }
    }
  }
  from(original) { exclude("META-INF/versions/**", "META-INF/MANIFEST.MF", "module-info.class") }
  includeEmptyDirs = false
}

dependencies {
  intellijPlatform {
    intellijIdeaCommunity("2025.1") // the oldest IDE this has to work in
    bundledPlugin("org.intellij.plugins.markdown")
    testBundledPlugin("com.intellij.java") // so the tests have a language with real resolve
    testFramework(TestFrameworkType.Platform)
    testFramework(TestFrameworkType.Plugin.Java)
  }
  // runs the TypeScript core
  truffle("org.graalvm.truffle:truffle-api:25.3.4.1")
  implementation("org.graalvm.polyglot:polyglot:25.3.4.1")
  implementation("org.graalvm.js:js-language:25.3.4.1") { exclude(module = "truffle-api") }
  implementation(files(flatTruffle))
  testImplementation("junit:junit:4.13.2")
}

kotlin { jvmToolchain(21) }

intellijPlatform {
  buildSearchableOptions = false
  pluginConfiguration {
    ideaVersion {
      sinceBuild = "251"
      untilBuild = provider { null }
    }
  }
  pluginVerification {
    ides {
      create(IntelliJPlatformType.IntellijIdeaCommunity, "2025.1")
      create(IntelliJPlatformType.IntellijIdeaUltimate, "2026.3.2")
      create(IntelliJPlatformType.RustRover, "2026.3.3")
      create(IntelliJPlatformType.WebStorm, "2026.3.2")
    }
  }
}

// the core is compiled by the VS Code half: npm install once, the rest happens here
val compileCore by tasks.registering(Exec::class) {
  val npm = if (System.getProperty("os.name").startsWith("Windows")) "npm.cmd" else "npm"
  workingDir = file("..")
  commandLine(npm, "run", "compile")
  inputs.files(fileTree("../src"), "../tsconfig.json")
  outputs.files("../out/core.js", "../out/bridge.js")
}

tasks.processResources {
  from(compileCore) { into("slopunslop") }
}

tasks.withType<Test>().configureEach {
  systemProperty("slopunslop.doc", file("../docs/slopunslop.md").path)
  // -Ppictures=folder to see what the notebook view looks like
  providers.gradleProperty("pictures").orNull?.let { systemProperty("slopunslop.pictures", it) }
}

// same plugin, built for the oldest IDE, running in a newer one: ./gradlew testLatest
intellijPlatformTesting.testIde.register("testLatest") {
  type = IntelliJPlatformType.IntellijIdeaUltimate
  version = "2026.3.2"
  testFramework(TestFrameworkType.Platform)
  testFramework(TestFrameworkType.Plugin.Java)
}

```

```kotlin /jetbrains/settings.gradle.kts
rootProject.name = "slopunslop-jetbrains"

```

```properties /jetbrains/gradle.properties
kotlin.stdlib.default.dependency=false
org.gradle.jvmargs=-Xmx3g
org.gradle.caching=true

```

```gitignore /jetbrains/.gitignore
.gradle/
.intellijPlatform/
.kotlin/
build/

```

### the tests

these run in a real IDE without a window. the first one is the important one: this repo's own `slopunslop.md` has to tangle to exactly the files that are checked in.

```kotlin /jetbrains/src/test/kotlin/slopunslop/NotebookTest.kt
package slopunslop

import com.intellij.codeInsight.codeVision.ui.model.TextCodeVisionEntry
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiManager
import com.intellij.testFramework.fixtures.LightJavaCodeInsightFixtureTestCase
import org.intellij.plugins.markdown.settings.MarkdownSettings
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.Future
import com.intellij.openapi.application.ApplicationManager
import com.intellij.testFramework.PlatformTestUtil

class NotebookTest : LightJavaCodeInsightFixtureTestCase() {
  private val program = """
    |# Program
    |
    |```java greet
    |String text = name() + twice;
    |System.out.println(text);
    |```
    |
    |```java name
    |return "soul";
    |```
    |
    |```java /Main.java
    |class Main {
    |  static String twice = "";
    |  static String name() {
    |    \@{name}
    |  }
    |  static void main() {
    |    \@{greet}
    |  }
    |}
    |```
    |""".trimMargin()

  override fun setUp() {
    super.setUp()
    // off by default in the Markdown plugin, and then every "no errors" test would pass
    MarkdownSettings.getInstance(project).showProblemsInCodeBlocks = true
  }

  private fun open(text: String) = myFixture.configureByText("book.md", text)
  private fun caretAt(marker: String, shift: Int = 0) =
    myFixture.editor.caretModel.moveToOffset(myFixture.file.text.indexOf(marker).also { assertTrue(marker, it >= 0) } + shift)

  private val injections get() = InjectedLanguageManager.getInstance(project)
  private fun injectedAt(marker: String): PsiFile? =
    injections.findInjectedElementAt(myFixture.file, myFixture.file.text.indexOf(marker))?.containingFile

  private fun tangled(text: String) = Core.parse<Array<TangledFile>>(Notebook.of(text).call("tangleFiles")!!)
  private fun apply(function: String, vararg arguments: Any?): Plan {
    val notebook = Notebook.of(myFixture.editor.document)
    val plan = notebook.plan(function, *arguments)
    if (plan.problem == null) assertTrue(applyEdits(project, myFixture.editor.document, notebook, plan.edits, "test"))
    return plan
  }

  fun testOwnSourceTangles() {
    val doc = Path.of(System.getProperty("slopunslop.doc"))
    val files = tangled(Files.readString(doc))
    assertTrue(files.any { it.title == "/src/core.ts" })
    for (file in files) assertEquals(file.title, Files.readString(doc.parent.parent.resolve(file.title.drop(1))), file.text)
  }

  fun testBlockIsShownAsTheWholeProgram() {
    open(program)
    val expected = tangled(program).single().text
    for (marker in listOf("String text", "return \"soul\"", "class Main", "static void main")) {
      assertEquals(marker, expected, injectedAt(marker)!!.text)
    }
  }

  fun testNoFalseErrors() {
    open(program)
    val problems = myFixture.doHighlighting(HighlightSeverity.WARNING)
    assertEquals(problems.toString(), 0, problems.count { it.severity >= HighlightSeverity.ERROR })
  }

  // the IDE itself only reports syntax errors for Java inside another file
  fun testSyntaxErrorIsShown() {
    open(program.replace("println(text);", "println(text;"))
    assertTrue(myFixture.doHighlighting(HighlightSeverity.ERROR).isNotEmpty())
  }

  fun testCodeBlocksPanel() {
    open(program)
    myFixture.openFileInEditor(myFixture.file.virtualFile)
    val panel = CodeBlocksPanel(project)
    com.intellij.openapi.util.Disposer.register(testRootDisposable, panel)
    val list = com.intellij.util.ui.UIUtil.findComponentOfType(panel, com.intellij.ui.components.JBList::class.java)!!
    fun shown() = (0 until list.model.size).map { (list.model.getElementAt(it) as Cell).label }
    PlatformTestUtil.waitWithEventsDispatching("no blocks", { shown() == listOf("greet", "name", "/Main.java") }, 10)
    myFixture.editor.caretModel.moveToOffset(program.indexOf("return"))
    assertEquals("name", (list.selectedValue as Cell).label)
    apply("rename", 2, "aaa")
    PlatformTestUtil.waitWithEventsDispatching("not refreshed", { shown() == listOf("greet", "aaa", "/Main.java") }, 10)
  }

  fun testControlLooseErrorsExistWithoutTheFilter() {
    open("```java /A.java\nclass A { void f() {\n1 +\n} }\n```\n")
    assertTrue(myFixture.doHighlighting(HighlightSeverity.ERROR).isNotEmpty())
  }

  fun testLooseBlockHasNoErrors() {
    open("```java a\nreturn \@{b};\n```\n\n```java b\n1 +\n```\n")
    assertEquals(0, myFixture.doHighlighting(HighlightSeverity.ERROR).size)
  }

  fun testOrdinaryMarkdownIsLeftAlone() {
    open("# Readme\n\n```java title=x\nclass A { int a = \"\"; }\n```\n")
    assertNull(Notebook.literate(myFixture.file))
    assertEquals("class A { int a = \"\"; }", injectedAt("class A")!!.text)
  }

  private fun gotoOffset(marker: String, shift: Int): Int {
    caretAt(marker, shift)
    val targets = GotoDeclarationAction.findAllTargetElements(project, myFixture.editor, myFixture.caretOffset)
    return (targets.single() as NotebookPlace).offset
  }

  fun testGoToBlock() {
    open(program)
    assertEquals(program.indexOf("String text"), gotoOffset("\@{greet}", 4))
  }

  fun testGoToDefinitionInAnotherBlock() {
    open(program)
    val host = myFixture.file
    fun target(marker: String, inside: Int): Int {
      val element = injections.findInjectedElementAt(host, program.indexOf(marker) + inside)!!
      val found = NotebookGotoHandler().getGotoDeclarationTargets(element, element.textOffset, myFixture.editor)!!
      return (found.single() as NotebookPlace).offset
    }
    assertEquals(program.indexOf("name() {"), target("name() +", 1))
    assertEquals(program.indexOf("twice = "), target("twice;", 1))
    assertEquals(program.indexOf("text = "), target("text);", 1))
  }

  fun testCompletionKnowsTheProgram() {
    open(program.replace("twice;", "twi;"))
    caretAt("twi;", 3)
    myFixture.completeBasic()
    assertTrue(myFixture.file.text.contains("name() + twice;"))
  }

  fun testBlockNameCompletion() {
    open(program.replace("\@{greet}", "@{gr"))
    caretAt("@{gr", 4)
    myFixture.completeBasic()
    assertTrue(injections.getTopLevelFile(myFixture.file).text, injections.getTopLevelFile(myFixture.file).text.contains("    \@{greet}\n"))
  }

  fun testBlockNameCompletionOffersAll() {
    open(program.replace("\@{greet}", "@{}"))
    caretAt("@{}", 2)
    myFixture.completeBasic()
    assertContainsElements(myFixture.lookupElementStrings!!, "greet", "name", "/Main.java")
    assertFalse(myFixture.lookupElementStrings!!.contains("String"))
  }

  fun testMissingBlockCanBeCreated() {
    open(program.replace("\@{greet}", "\@{nope}"))
    assertTrue(myFixture.doHighlighting(HighlightSeverity.WEAK_WARNING).any { it.text == "\@{nope}" })
    caretAt("\@{nope}", 3)
    val editor = myFixture.editor
    CreateBlockFix("nope").invoke(project, editor, myFixture.file)
    assertTrue(editor.document.text.endsWith("}\n```\n\n```java nope\n\n```\n"))
    assertEquals(editor.document.text.length - 5, editor.caretModel.offset)
  }

  fun testRename() {
    open("uses \@{name}\n\n$program")
    val index = Notebook.of(myFixture.editor.document).namedBlocks.single { it.value.title == "name" }.index
    val plan = apply("rename", index, "the name")
    val text = myFixture.editor.document.text
    assertTrue(text.contains("```java the name\n") && text.contains("    \@{the name}\n") && text.contains("uses \@{name}"))
    assertEquals("renamed the block and 1 reference. 1 other mention of \@{name} (prose or an escape) left as they are.", plan.done)
    assertEquals("A block named \"greet\" already exists", apply("rename", index, "greet").problem)
    assertEquals("This block is used 1 time: it needs a name", apply("rename", index, " ").problem)
  }

  fun testMergeAndUndoSplit() {
    open(program)
    val before = tangled(program).single().text
    val index = Notebook.of(program).namedBlocks.single { it.value.title == "greet" }.index
    assertEquals("merged \"greet\" into \"/Main.java\".", apply("merge", index).done)
    val merged = myFixture.editor.document.text
    assertFalse(merged.contains("greet"))
    assertEquals(before, tangled(merged).single().text)

    val notebook = Notebook.of(merged)
    val from = merged.indexOf("    String text")
    val to = merged.indexOf("(text);\n") + "(text);\n".length
    val fileBlock = notebook.codeIndexAt(from)
    assertNull(apply("split", fileBlock, from, to, "greet", true).problem)
    val split = myFixture.editor.document.text
    assertTrue(split, split.endsWith("```\n\n```java greet\nString text = name() + twice;\nSystem.out.println(text);\n```\n"))
    assertEquals(before, tangled(split).single().text)
  }

  fun testMergeRefusals() {
    open(program)
    fun problem(title: String) = Notebook.of(program).let { it.plan("merge", it.namedBlocks.single { b -> b.value.title == title }.index).problem }
    assertEquals("\"/Main.java\" is written to a file; it cannot be merged into another block.", problem("/Main.java"))
    assertEquals("put the cursor in a named code block.", Notebook.of(program).plan("merge", -1).problem)
  }

  fun testUndoIsOneStep() {
    open(program)
    myFixture.openFileInEditor(myFixture.file.virtualFile)
    apply("merge", Notebook.of(program).namedBlocks.single { it.value.title == "name" }.index)
    val undo = com.intellij.openapi.command.undo.UndoManager.getInstance(project)
    val editor = com.intellij.openapi.fileEditor.FileEditorManager.getInstance(project).selectedEditor
    undo.undo(editor)
    assertEquals(program, myFixture.editor.document.text)
  }

  fun testUsedIn() {
    open(program)
    val entries = UsedInProvider().computeForEditor(myFixture.editor, myFixture.file)
    assertEquals(listOf("used in /Main.java", "used in /Main.java"), entries.map { (it.second as TextCodeVisionEntry).text })
  }

  fun testBigProgramIsWholeOnlyAtTheCursor() {
    // enough blocks that a full copy around each goes over the budget
    val filler = (1..150).joinToString("\n") { "```java part$it\n// ${"x".repeat(200)}\nint v$it;\n```\n" }
    val main = "```java /Big.java\nclass Big {\n" + (1..150).joinToString("") { "  \@{part$it}\n" } + "}\n```\n"
    open(filler + "\n" + main)
    assertFalse(injectedAt("int v7;")!!.text.contains("class Big"))
    caretAt("int v7;")
    assertTrue(FocusTracker.moveFocus(myFixture.editor))
    PsiManager.getInstance(project).dropPsiCaches()
    assertTrue(injectedAt("int v7;")!!.text.contains("class Big"))
    assertFalse(injectedAt("int v8;")!!.text.contains("class Big"))
  }

  fun testBombIsNotTangled() {
    val levels = (0..11).joinToString("\n") { "```java b$it\n${"\@{b${it + 1}}\n".repeat(10)}```\n" }
    open("```java /A.java\n\@{b0}\n```\n$levels```java b12\nint xxxxxxxxxx;\n```\n")
    myFixture.doHighlighting()
  }

  fun testRenameInsideABlockIsVetoed() {
    open(program)
    val element = injections.findInjectedElementAt(myFixture.file, program.indexOf("text ="))!!.parent
    assertTrue(RenameAcrossBlocksVeto().value(element))
  }

  fun testTangleStaysInItsFolder() {
    val outer = Files.createTempDirectory("slopunslop")
    val target = Files.createDirectory(outer.resolve("in"))
    val (written, failures) = writeTangled(
      target,
      listOf(TangledFile("/a/b.c", "x"), TangledFile("/../out.c", "x"), TangledFile("//etc/slopunslop", "x"), TangledFile("/", "x")),
    )
    assertEquals(2, written)
    assertEquals(2, failures.size)
    assertTrue(Files.exists(target.resolve("a/b.c")) && Files.exists(target.resolve("etc/slopunslop")) && !Files.exists(outer.resolve("out.c")))
  }

  // ---- MCP, over real HTTP

  private fun post(body: String, vararg headers: String, path: String = "/mcp"): HttpResponse<String> {
    val request = HttpRequest.newBuilder(URI("http://127.0.0.1:${McpServer.instance.port}$path"))
      .POST(HttpRequest.BodyPublishers.ofString(body))
    if (headers.isNotEmpty()) request.headers(*headers)
    val answer: Future<HttpResponse<String>> = ApplicationManager.getApplication().executeOnPooledThread<HttpResponse<String>> {
      HttpClient.newHttpClient().send(request.build(), HttpResponse.BodyHandlers.ofString())
    }
    return PlatformTestUtil.waitForFuture(answer, 20_000)
  }

  private fun tool(name: String, arguments: String = "{}"): Pair<Boolean, String> {
    val body = """{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"$name","arguments":$arguments}}"""
    val response = post(body, "Authorization", "Bearer ${McpToken.instance.value}")
    assertEquals(200, response.statusCode())
    val json = com.google.gson.JsonParser.parseString(response.body()).asJsonObject
    assertEquals(7, json["id"].asInt)
    val result = json["result"].asJsonObject
    return !result.has("isError") to result["content"].asJsonArray[0].asJsonObject["text"].asString
  }

  fun testMcp() {
    open(program)
    caretAt("System.out", 3)
    McpServer.instance.start(project, 0)
    try {
      val auth = arrayOf("Authorization", "Bearer ${McpToken.instance.value}")
      assertEquals(401, post("{}").statusCode())
      assertEquals(401, post("{}", "Authorization", "Bearer nope").statusCode())
      assertEquals(403, post("{}", *auth, "Origin", "https://example.com").statusCode())
      assertEquals(404, post("{}", *auth, path = "/mcp/other").statusCode())
      assertEquals(400, post("nope", *auth).statusCode())
      assertEquals(202, post("""{"jsonrpc":"2.0","method":"notifications/initialized"}""", *auth).statusCode())
      assertEquals(413, post(" ".repeat(1024 * 1024 + 1), *auth).statusCode())
      assertTrue(post("""{"id":1,"method":"tools/list"}""", *auth).body().contains("create_block"))

      assertTrue(tool("list_blocks").second.contains(""""name":"/Main.java""""))
      assertEquals(true to "return \"soul\";", tool("read_block", """{"name":"name"}"""))
      val cursor = com.google.gson.JsonParser.parseString(tool("get_cursor").second).asJsonObject
      assertEquals("greet", cursor["name"].asString)
      assertEquals(5, cursor["selection"].asJsonObject["startLine"].asInt)

      assertEquals(true to "Edited \"name\"", tool("edit_block", """{"name":"name","code":"return \"x\";"}"""))
      assertEquals(true to "Created \"new\"", tool("create_block", """{"name":"new","code":"int a;","language":"java","after":"name"}"""))
      assertTrue(myFixture.editor.document.text.contains("```java name\nreturn \"x\";\n```\n\n```java new\nint a;\n```\n\n```java /Main"))
      assertFalse(tool("edit_block", """{"name":"nope","code":""}""").first)
      assertFalse(tool("edit_block", """{"name":"name","code":"```"}""").first)
      assertFalse(tool("create_block", """{"name":"/../x","code":"","language":"c"}""").first)
      assertFalse(tool("list_blocks", """{"notebook":"/nope.md"}""").first)
    } finally {
      McpServer.instance.stop()
    }
  }
}

```

and the notebook view. `./gradlew test -Ppictures=/some/folder` also saves what it looks like.

```kotlin /jetbrains/src/test/kotlin/slopunslop/NotebookViewTest.kt
package slopunslop

import com.intellij.openapi.command.WriteCommandAction
import com.intellij.openapi.editor.CustomFoldRegion
import com.intellij.openapi.editor.ex.EditorEx
import com.intellij.openapi.util.Disposer
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.testFramework.FileEditorManagerTestCase
import com.intellij.testFramework.PlatformTestUtil
import com.intellij.testFramework.fixtures.LightJavaCodeInsightFixtureTestCase
import com.intellij.testFramework.fixtures.impl.CodeInsightTestFixtureImpl
import com.intellij.psi.PsiManager
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.editor.colors.EditorColorsManager
import java.awt.Font
import java.awt.Point
import java.awt.image.BufferedImage
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import javax.imageio.ImageIO
import javax.swing.UIManager

class NotebookViewTest : LightJavaCodeInsightFixtureTestCase() {
  private val text = """
    |# Greeter
    |
    |Says **hello**, see [the site](https://example.com) and `name`.
    |
    |- one
    |- two
    |
    |```java greet
    |String text = name();
    |
    |System.out.println(text);
    |```
    |
    |Some more prose.
    |
    |```java
    |// no title
    |```
    |
    |```java /Main.java
    |class Main {
    |  \@{greet}
    |}
    |```
    |""".trimMargin()

  override fun setUp() {
    if (System.getProperty("slopunslop.pictures") != null) {
      UIManager.put("Label.font", Font("Inter", Font.PLAIN, 13))
    }
    super.setUp()
  }

  private lateinit var notebook: NotebookEditor
  private val editor get() = notebook.editor as EditorEx

  private fun open(content: String, width: Int = 900, height: Int = 760) {
    if (::notebook.isInitialized) Disposer.dispose(notebook)
    val file = myFixture.addFileToProject("n${System.nanoTime()}.md", content).virtualFile
    val provider = NotebookEditorProvider()
    assertTrue(provider.accept(project, file))
    notebook = provider.createEditor(project, file) as NotebookEditor
    editor.component.setSize(width, height)
    layOut(editor.component)
    settle()
  }

  override fun tearDown() {
    try {
      if (::notebook.isInitialized) Disposer.dispose(notebook)
    } catch (error: Throwable) {
      addSuppressedException(error)
    } finally {
      super.tearDown()
    }
  }

  private fun layOut(component: java.awt.Component) {
    component.doLayout()
    (component as? java.awt.Container)?.components?.forEach(::layOut)
  }

  /** What the background thread and the event queue would do. */
  private fun settle() {
    PlatformTestUtil.dispatchAllInvocationEventsInIdeEventQueue()
    notebook.view.show(draw(Notebook.of(editor.document)))
  }

  private fun parts() = editor.foldingModel.allFoldRegions.filterIsInstance<CustomFoldRegion>()
    .filter { it.isValid }.sortedBy { it.startOffset }
  private fun folded() = parts().map { (it.renderer as PartRenderer).kind.name.first() }.joinToString("")
  private fun caretAt(marker: String) {
    editor.caretModel.moveToOffset(editor.document.text.indexOf(marker).also { assertTrue(marker, it >= 0) })
    settle()
  }

  private fun type(typed: String) {
    WriteCommandAction.runWriteCommandAction(project) {
      editor.document.insertString(editor.caretModel.offset, typed)
      editor.caretModel.moveToOffset(editor.caretModel.offset + typed.length)
    }
    settle()
  }

  private fun picture(name: String) {
    val folder = System.getProperty("slopunslop.pictures") ?: return
    CodeInsightTestFixtureImpl.instantiateAndRun(PsiManager.getInstance(project).findFile(notebook.file)!!, editor, IntArray(0), false)
    val image = BufferedImage(editor.component.width, editor.component.height, BufferedImage.TYPE_INT_RGB)
    val g = image.createGraphics()
    editor.component.printAll(g)
    g.dispose()
    ImageIO.write(image, "png", File(folder, "$name.png").apply { parentFile.mkdirs() })
  }

  fun testEverythingButCodeIsFolded() {
    open(text)
    assertEquals("PHFPHFHF", folded())
    val visible = text.lines().indices.filter { line ->
      val start = editor.document.getLineStartOffset(line)
      parts().none { start in it.startOffset..it.endOffset }
    }.map { text.lines()[it] }
    assertEquals(
      listOf("String text = name();", "", "System.out.println(text);", "// no title", "class Main {", "  \@{greet}", "}"),
      visible,
    )
    picture("notebook")
  }

  fun testPartWithTheCursorIsText() {
    open(text)
    caretAt("two")
    assertEquals("HFPHFHF", folded())
    picture("editing")
    caretAt("println")
    assertEquals("PHFPHFHF", folded())
    caretAt("```java greet")
    assertEquals("PFPHFHF", folded())
  }

  fun testTypingKeepsTheRestFolded() {
    open(text)
    caretAt("println")
    val before = parts()
    type("new line\n")
    assertEquals("PHFPHFHF", folded())
    assertEquals(before, parts()) // the same ones, nothing was rebuilt
    caretAt("Some more")
    type("```c\nx\n```\n\n")
    caretAt("println")
    assertEquals("PHFHFPHFHF", folded())
  }

  fun testViewNeverChangesTheText() {
    open(text)
    for (offset in 0..editor.document.textLength step 7) {
      editor.caretModel.moveToOffset(offset)
      settle()
    }
    assertEquals(text, editor.document.text)
  }

  private fun click(marker: String, tip: String): Unit {
    val region = parts().first { it.startOffset == editor.document.text.indexOf(marker) }
    val renderer = region.renderer as PartRenderer
    val spot = (0 until region.widthInPixels step 3).firstNotNullOf { x ->
      renderer.spotAt(Point(x, region.heightInPixels / 2))?.takeIf { it.tip == tip }
    }
    spot.run(region)
    settle()
  }

  fun testButtons() {
    open(text)
    click("```java greet", "Move down")
    assertTrue(editor.document.text.contains("- two\n\nSome more prose.\n\n```java greet\n"))
    assertEquals(editor.document.text.indexOf("String text"), editor.caretModel.offset)
    assertEquals("PHFHFHF", folded())
    // two prose cells next to each other are one, so this is not the way back
    click("```java greet", "Move up")
    assertTrue(editor.document.text.startsWith("```java greet\n"))
    open(text)
    click("```java\n// no", "Move down")
    click("```java\n// no", "Move up")
    assertEquals(text, editor.document.text)

    click("```java greet", "Add code block below")
    assertTrue(editor.document.text.contains("(text);\n```\n\n```java\n\n```\n\nSome"))
    type("int a;")
    assertTrue(editor.document.text.contains("```java\nint a;\n```"))
    assertEquals("PHFHFPHFHF", folded())

    click("```java /Main.java", "Add prose below")
    type("the end")
    assertEquals(Notebook.of(editor.document).cells.last().title, null)
    assertTrue(editor.document.text.trimEnd().endsWith("```\n\nthe end"))

    click("```java\n// no", "Delete")
    assertFalse(editor.document.text.contains("no title"))
  }

  fun testLinks() {
    open(text)
    val region = parts().first()
    val renderer = region.renderer as PartRenderer
    val tips = buildSet {
      for (y in 0 until region.heightInPixels step 4) for (x in 0 until 700 step 4) renderer.spotAt(Point(x, y))?.tip?.let(::add)
    }
    assertEquals(setOf("https://example.com"), tips)
  }

  fun testThemeChange() {
    open(text)
    caretAt("println")
    val before = parts()
    ApplicationManager.getApplication().messageBus.syncPublisher(EditorColorsManager.TOPIC).globalSchemeChange(null)
    settle()
    assertEquals("PHFPHFHF", folded())
    assertTrue(parts().none { it in before })
  }

  fun testImagesStayLocal() {
    open(text)
    for (path in listOf("//host/share/x.png", "/etc/x.png", "file:/x.png", "http://h/x.png", "\\\\h\\x.png", "nope.png")) {
      assertNull(path, notebook.view.image(path))
    }
  }

  fun testPlainReadmeHasNoTabUntilAsked() {
    val file = myFixture.addFileToProject("plain.md", "# Hi\n\n```sh\nls\n```\n").virtualFile
    assertFalse(NotebookEditorProvider().accept(project, file))
  }

  fun testBigNotebook() {
    val doc = Files.readString(Path.of(System.getProperty("slopunslop.doc")))
    open(doc)
    val drawing = draw(Notebook.of(doc))
    assertEquals(drawing.parts.size, parts().size)
    fun time(what: String, run: () -> Unit) = System.nanoTime().let { run(); println("$what ${(System.nanoTime() - it) / 1_000_000} ms") }
    time("first") { editor.foldingModel.runBatchFoldingOperation { parts().forEach(editor.foldingModel::removeFoldRegion) }; notebook.view.arrange() }
    time("nothing new") { notebook.view.arrange() }
    time("draw") { draw(Notebook.of("$doc ")) }
    editor.caretModel.moveToOffset(doc.indexOf("const parts = cells.map"))
    editor.scrollingModel.scrollToCaret(com.intellij.openapi.editor.ScrollType.CENTER)
    time("arrange after moving") { settle() }
    picture("big")
  }
}

/** With the IDE's real tabs, which the other tests do without. */
class NotebookTabTest : FileEditorManagerTestCase() {
  private val text = "# Hi\n\n```java a\nint a;\n```\n\n```java /A.java\nclass A {\n  \@{a}\n}\n```\n"

  private fun selected(file: VirtualFile) = manager!!.getSelectedEditor(file)

  fun testJumpsStayInTheNotebook() {
    val file = myFixture.addFileToProject("tab.md", text).virtualFile
    manager!!.openFile(file, true)
    assertEquals(listOf(false, true), manager!!.getAllEditors(file).map { it is NotebookEditor })
    assertFalse(selected(file) is NotebookEditor)
    manager!!.setSelectedEditor(file, "slopunslop.notebook")
    val notebook = selected(file) as NotebookEditor
    assertSame(notebook.editor, manager!!.selectedTextEditor)

    goToCaller(notebook.editor, "a")
    assertSame(notebook, selected(file))
    assertEquals(text.indexOf("\@{a}"), notebook.editor.caretModel.offset)
    NotebookPlace(project, file, text.indexOf("int a"), "a").navigate(true)
    assertSame(notebook, selected(file))
    assertEquals(text.indexOf("int a"), notebook.editor.caretModel.offset)
    manager!!.closeFile(file) // the framework complains about editors that aren't released
  }

  fun testNotebookFirst() {
    val file = myFixture.addFileToProject("first.md", text).virtualFile
    Settings.instance.state.notebookFirst = true
    try {
      manager!!.openFile(file, true)
      assertTrue(selected(file) is NotebookEditor)
    } finally {
      Settings.instance.state.notebookFirst = false
      manager!!.closeFile(file)
    }
  }

  fun testOpenAsNotebook() {
    val file = myFixture.addFileToProject("plain.md", "# Hi\n").virtualFile
    manager!!.openFile(file, true)
    assertTrue(manager!!.getAllEditors(file).none { it is NotebookEditor })
    val editor = manager!!.selectedTextEditor!!
    OpenAsNotebookAction().perform(project, editor, Notebook.of(editor.document))
    assertTrue(selected(file) is NotebookEditor)
    manager!!.closeFile(file)
  }
}

```
