package slopunslop

import com.intellij.openapi.editor.Document
import com.intellij.openapi.util.Key
import com.intellij.openapi.vfs.VirtualFile
import com.intellij.psi.PsiFile
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileTypes.FileTypeRegistry
import org.graalvm.polyglot.Value
import org.intellij.plugins.markdown.lang.MarkdownFileType

class Reference(val name: String = "", val start: Int = 0, val end: Int = 0, val target: Int = -1)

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

class TextEdit(val start: Int = 0, val end: Int = 0, val text: String = "")

/** What a planned change looks like: a reason why not, or edits in file order. */
class Plan(
  val problem: String? = null,
  val edits: List<TextEdit> = emptyList(),
  val done: String? = null,
  val caret: Int = -1,
)

class Piece(val prefix: String = "", val start: Int = 0, val end: Int = 0)
class BlockContext(val pieces: List<Piece> = emptyList(), val suffix: String = "", val whole: Boolean = false)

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
