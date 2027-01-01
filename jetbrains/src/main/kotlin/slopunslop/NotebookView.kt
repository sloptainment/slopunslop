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

/** One stretch of whole lines that the view draws in its own way. */
class Part(val kind: Kind, val index: Int, val start: Int, val end: Int) {
  enum class Kind { PROSE, HEADER, FOOTER }

  fun holds(offset: Int) = offset in start..end
}

/** What there is to draw, worked out away from the UI thread. */
class Drawing(val notebook: Notebook, val html: List<String>, val parts: List<Part>)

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

/** Somewhere in a picture that does something when clicked. */
class Spot(val area: Rectangle, val tip: String?, val run: (CustomFoldRegion) -> Unit)

abstract class PartRenderer(protected val view: NotebookView, val kind: Part.Kind) : CustomFoldRegionRenderer {
  /** True if this changes the picture. */
  abstract fun take(drawing: Drawing, part: Part): Boolean
  abstract fun spotAt(point: Point): Spot?
  override fun calcWidthInPixels(region: CustomFoldRegion) = view.fullWidth
  override fun getContextMenuGroup(region: CustomFoldRegion): ActionGroup? = view.menu(region)
}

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
