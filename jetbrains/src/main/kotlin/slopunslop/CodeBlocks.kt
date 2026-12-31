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

class BlockRenderer : ColoredListCellRenderer<Cell>() {
  override fun customizeCellRenderer(list: JList<out Cell>, value: Cell, index: Int, selected: Boolean, hasFocus: Boolean) {
    val isFile = value.title?.startsWith("/") == true
    icon = if (isFile) AllIcons.FileTypes.Any_type else AllIcons.Nodes.Tag
    append(value.label)
    if (value.languageId != "plaintext") append("  ${value.languageId}", SimpleTextAttributes.GRAYED_ATTRIBUTES)
  }
}

class CodeBlocksFactory : ToolWindowFactory, DumbAware {
  override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
    val panel = CodeBlocksPanel(project)
    val content = ContentFactory.getInstance().createContent(panel, null, false)
    content.setDisposer(panel)
    toolWindow.contentManager.addContent(content)
  }
}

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

/** "used in ..." above every block. */
class UsedInProvider : DaemonBoundCodeVisionProvider {
  override val id = "slopunslop.usedIn"
  override val name = "slopunslop: used in"
  override val relativeOrderings: List<CodeVisionRelativeOrdering> = emptyList()
  override val defaultAnchor = CodeVisionAnchorKind.Default

  override fun computeForEditor(editor: Editor, file: PsiFile): List<Pair<TextRange, CodeVisionEntry>> {
    if (!Notebook.isMarkdown(file.virtualFile)) return emptyList()
    val notebook = Notebook.literate(file) ?: return emptyList()
    return notebook.cells.filter { it.usedIn.isNotEmpty() }.map { cell ->
      val callers = cell.usedIn.map { notebook.cells[it].label }
      val shown = callers.take(3).joinToString() + if (callers.size > 3) " and ${callers.size - 3} more" else ""
      val title = cell.title
      TextRange(cell.start, cell.start + 3) to
        ClickableTextCodeVisionEntry("used in $shown", id, { _, clicked -> goToCaller(clicked, title) })
    }
  }

  private fun goToCaller(editor: Editor, title: String?) {
    val project = editor.project ?: return
    val file = FileDocumentManager.getInstance().getFile(editor.document) ?: return
    val notebook = Notebook.of(editor.document)
    val cell = notebook.namedBlocks.find { it.value.title == title }?.value ?: return
    val callers = cell.usedIn.map { notebook.cells[it] }
    val single = callers.singleOrNull()
    if (single == null) return chooseBlock(project, editor, "Go to Where It Is Used", callers)
    reveal(project, file, single.references.find { it.name == title }?.start ?: single.landing)
  }
}
