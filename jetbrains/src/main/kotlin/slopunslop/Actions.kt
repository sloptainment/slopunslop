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

private fun nameValidator(problem: (String) -> String?) = object : InputValidatorEx {
  override fun getErrorText(input: String) = problem(input)
  override fun checkInput(input: String) = problem(input) == null
}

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

private fun insideFence(editor: Editor): Boolean =
  editor.document.charsSequence.contains("```")

class GoToBlockAction : NotebookAction() {
  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    if (notebook.namedBlocks.isEmpty()) return notify(project, "this notebook has no named blocks.")
    chooseBlock(project, editor, "Go to Block", notebook.namedBlocks.map { it.value })
  }
}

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

class RenameBlockAction : NotebookAction() {
  override fun isAvailable(editor: Editor) = insideFence(editor)

  override fun perform(project: Project, editor: Editor, notebook: Notebook) {
    val index = notebook.codeIndexAt(editor.caretModel.offset)
    if (index < 0) return warn(project, "put the cursor in a code block.")
    renameBlock(project, editor.document, notebook, index)
  }
}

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

class SplitAndIncludeAction : SplitActionBase(true, "Split and Include")
class SplitOffAction : SplitActionBase(false, "Split Off")

class MergeIntoCallerAction : NotebookAction() {
  override fun isAvailable(editor: Editor) = insideFence(editor)

  override fun perform(project: Project, editor: Editor, notebook: Notebook) =
    mergeBlock(project, editor.document, notebook, notebook.codeIndexAt(editor.caretModel.offset))
}

fun mergeBlock(project: Project, document: Document, notebook: Notebook, index: Int) {
  carryOut(project, document, notebook, notebook.plan("merge", index), "Merge Block into Caller")
}

class TangledFile(val title: String = "", val text: String = "")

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

abstract class CellAction(
  private val function: String,
  private val label: String,
  private vararg val more: Any?,
) : NotebookAction() {
  override fun perform(project: Project, editor: Editor, notebook: Notebook) =
    changeCells(project, editor, function, notebook.indexBefore(editor.caretModel.offset), label, *more)
}

class AddCodeAction : CellAction("addCode", "Add Code Block Below")
class AddProseAction : CellAction("addProse", "Add Prose Below")
class MoveUpAction : CellAction("moveCell", "Move Cell Up", -1)
class MoveDownAction : CellAction("moveCell", "Move Cell Down", 1)
class DeleteCellAction : CellAction("deleteCell", "Delete Cell")
