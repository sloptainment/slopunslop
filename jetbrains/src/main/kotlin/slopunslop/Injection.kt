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

/** Where a block that is being shown as code came from. */
class BlockInFile(val notebook: Notebook, val index: Int, val focused: Boolean, val fence: MarkdownCodeFence)

/** The block with the cursor in it, by where it starts. Only big programs care, see [Notebook.context]. */
val FOCUSED_BLOCK: Key<Int> = Key.create("slopunslop.focused")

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

/** The block that [injected] shows, if this plugin put it there. */
fun blockShownIn(injected: PsiFile): BlockInFile? =
  (InjectedLanguageManager.getInstance(injected.project).getInjectionHost(injected) as? MarkdownCodeFence)?.let(::blockOf)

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

// ids people write after ``` that are neither a language id nor a file extension here
private val aliases = mapOf(
  "shellscript" to "sh", "shell" to "sh", "bash" to "sh", "zsh" to "sh",
  "typescriptreact" to "tsx", "javascriptreact" to "jsx",
  "rust" to "rs", "python" to "py", "ruby" to "rb", "golang" to "go", "csharp" to "cs", "c++" to "cpp",
  "makefile" to "mk", "jsonc" to "json",
)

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

/** A block out of context is full of errors that are not there in the program. */
class LooseBlockFilter : HighlightInfoFilter {
  override fun accept(info: HighlightInfo, file: PsiFile?): Boolean {
    if (file == null || info.severity < HighlightSeverity.WEAK_WARNING) return true
    val block = blockShownIn(file) ?: return true
    return block.notebook.context(block.index, block.focused)?.whole ?: true
  }
}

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
