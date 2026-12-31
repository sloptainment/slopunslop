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
