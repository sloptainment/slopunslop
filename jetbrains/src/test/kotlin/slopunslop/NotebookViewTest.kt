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
    |  @{greet}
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
      listOf("String text = name();", "", "System.out.println(text);", "// no title", "class Main {", "  @{greet}", "}"),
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
  private val text = "# Hi\n\n```java a\nint a;\n```\n\n```java /A.java\nclass A {\n  @{a}\n}\n```\n"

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
    assertEquals(text.indexOf("@{a}"), notebook.editor.caretModel.offset)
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
