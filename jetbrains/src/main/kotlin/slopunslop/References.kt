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

val BLOCK_REFERENCE: TextAttributesKey = TextAttributesKey.createTextAttributesKey("SLOPUNSLOP_REFERENCE")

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
