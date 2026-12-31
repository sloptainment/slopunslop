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

fun notify(project: Project?, message: String, type: NotificationType = NotificationType.INFORMATION) {
  NotificationGroupManager.getInstance().getNotificationGroup("slopunslop")
    .createNotification(message.replace("&", "&amp;").replace("<", "&lt;"), type)
    .notify(project)
}

fun warn(project: Project?, message: String) = notify(project, message, NotificationType.WARNING)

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

fun reveal(project: Project, file: VirtualFile, offset: Int) {
  // the IDE would go to the first tab of the file, whichever one you're looking at
  (FileEditorManager.getInstance(project).getSelectedEditor(file) as? NotebookEditor)?.let { return it.reveal(offset) }
  val editor = FileEditorManager.getInstance(project).openTextEditor(OpenFileDescriptor(project, file, offset), true)
  editor?.scrollingModel?.scrollToCaret(ScrollType.CENTER_UP)
}

/** Where the cursor should land for a block: its code, or the fence when that is empty. */
val Cell.landing: Int get() = if (textEnd > textStart) textStart else start

/** The editor of the .md file, also when [editor] is the IDE's view of a single block. */
fun hostOf(editor: Editor): Editor = if (editor is EditorWindow) editor.delegate else editor
