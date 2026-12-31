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

private const val EDITOR_TYPE = "slopunslop.notebook"
private val WANTED: Key<Boolean> = Key.create("slopunslop.wanted")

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
