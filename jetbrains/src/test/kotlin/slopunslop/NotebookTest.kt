package slopunslop

import com.intellij.codeInsight.codeVision.ui.model.TextCodeVisionEntry
import com.intellij.codeInsight.navigation.actions.GotoDeclarationAction
import com.intellij.lang.annotation.HighlightSeverity
import com.intellij.lang.injection.InjectedLanguageManager
import com.intellij.psi.PsiFile
import com.intellij.psi.PsiManager
import com.intellij.testFramework.fixtures.LightJavaCodeInsightFixtureTestCase
import org.intellij.plugins.markdown.settings.MarkdownSettings
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.Future
import com.intellij.openapi.application.ApplicationManager
import com.intellij.testFramework.PlatformTestUtil

class NotebookTest : LightJavaCodeInsightFixtureTestCase() {
  private val program = """
    |# Program
    |
    |```java greet
    |String text = name() + twice;
    |System.out.println(text);
    |```
    |
    |```java name
    |return "soul";
    |```
    |
    |```java /Main.java
    |class Main {
    |  static String twice = "";
    |  static String name() {
    |    @{name}
    |  }
    |  static void main() {
    |    @{greet}
    |  }
    |}
    |```
    |""".trimMargin()

  override fun setUp() {
    super.setUp()
    // off by default in the Markdown plugin, and then every "no errors" test would pass
    MarkdownSettings.getInstance(project).showProblemsInCodeBlocks = true
  }

  private fun open(text: String) = myFixture.configureByText("book.md", text)
  private fun caretAt(marker: String, shift: Int = 0) =
    myFixture.editor.caretModel.moveToOffset(myFixture.file.text.indexOf(marker).also { assertTrue(marker, it >= 0) } + shift)

  private val injections get() = InjectedLanguageManager.getInstance(project)
  private fun injectedAt(marker: String): PsiFile? =
    injections.findInjectedElementAt(myFixture.file, myFixture.file.text.indexOf(marker))?.containingFile

  private fun tangled(text: String) = Core.parse<Array<TangledFile>>(Notebook.of(text).call("tangleFiles")!!)
  private fun apply(function: String, vararg arguments: Any?): Plan {
    val notebook = Notebook.of(myFixture.editor.document)
    val plan = notebook.plan(function, *arguments)
    if (plan.problem == null) assertTrue(applyEdits(project, myFixture.editor.document, notebook, plan.edits, "test"))
    return plan
  }

  fun testOwnSourceTangles() {
    val doc = Path.of(System.getProperty("slopunslop.doc"))
    val files = tangled(Files.readString(doc))
    assertTrue(files.any { it.title == "/src/core.ts" })
    for (file in files) assertEquals(file.title, Files.readString(doc.parent.parent.resolve(file.title.drop(1))), file.text)
  }

  fun testBlockIsShownAsTheWholeProgram() {
    open(program)
    val expected = tangled(program).single().text
    for (marker in listOf("String text", "return \"soul\"", "class Main", "static void main")) {
      assertEquals(marker, expected, injectedAt(marker)!!.text)
    }
  }

  fun testNoFalseErrors() {
    open(program)
    val problems = myFixture.doHighlighting(HighlightSeverity.WARNING)
    assertEquals(problems.toString(), 0, problems.count { it.severity >= HighlightSeverity.ERROR })
  }

  // the IDE itself only reports syntax errors for Java inside another file
  fun testSyntaxErrorIsShown() {
    open(program.replace("println(text);", "println(text;"))
    assertTrue(myFixture.doHighlighting(HighlightSeverity.ERROR).isNotEmpty())
  }

  fun testCodeBlocksPanel() {
    open(program)
    myFixture.openFileInEditor(myFixture.file.virtualFile)
    val panel = CodeBlocksPanel(project)
    com.intellij.openapi.util.Disposer.register(testRootDisposable, panel)
    val list = com.intellij.util.ui.UIUtil.findComponentOfType(panel, com.intellij.ui.components.JBList::class.java)!!
    fun shown() = (0 until list.model.size).map { (list.model.getElementAt(it) as Cell).label }
    PlatformTestUtil.waitWithEventsDispatching("no blocks", { shown() == listOf("greet", "name", "/Main.java") }, 10)
    myFixture.editor.caretModel.moveToOffset(program.indexOf("return"))
    assertEquals("name", (list.selectedValue as Cell).label)
    apply("rename", 2, "aaa")
    PlatformTestUtil.waitWithEventsDispatching("not refreshed", { shown() == listOf("greet", "aaa", "/Main.java") }, 10)
  }

  fun testControlLooseErrorsExistWithoutTheFilter() {
    open("```java /A.java\nclass A { void f() {\n1 +\n} }\n```\n")
    assertTrue(myFixture.doHighlighting(HighlightSeverity.ERROR).isNotEmpty())
  }

  fun testLooseBlockHasNoErrors() {
    open("```java a\nreturn @{b};\n```\n\n```java b\n1 +\n```\n")
    assertEquals(0, myFixture.doHighlighting(HighlightSeverity.ERROR).size)
  }

  fun testOrdinaryMarkdownIsLeftAlone() {
    open("# Readme\n\n```java title=x\nclass A { int a = \"\"; }\n```\n")
    assertNull(Notebook.literate(myFixture.file))
    assertEquals("class A { int a = \"\"; }", injectedAt("class A")!!.text)
  }

  private fun gotoOffset(marker: String, shift: Int): Int {
    caretAt(marker, shift)
    val targets = GotoDeclarationAction.findAllTargetElements(project, myFixture.editor, myFixture.caretOffset)
    return (targets.single() as NotebookPlace).offset
  }

  fun testGoToBlock() {
    open(program)
    assertEquals(program.indexOf("String text"), gotoOffset("@{greet}", 4))
  }

  fun testGoToDefinitionInAnotherBlock() {
    open(program)
    val host = myFixture.file
    fun target(marker: String, inside: Int): Int {
      val element = injections.findInjectedElementAt(host, program.indexOf(marker) + inside)!!
      val found = NotebookGotoHandler().getGotoDeclarationTargets(element, element.textOffset, myFixture.editor)!!
      return (found.single() as NotebookPlace).offset
    }
    assertEquals(program.indexOf("name() {"), target("name() +", 1))
    assertEquals(program.indexOf("twice = "), target("twice;", 1))
    assertEquals(program.indexOf("text = "), target("text);", 1))
  }

  fun testCompletionKnowsTheProgram() {
    open(program.replace("twice;", "twi;"))
    caretAt("twi;", 3)
    myFixture.completeBasic()
    assertTrue(myFixture.file.text.contains("name() + twice;"))
  }

  fun testBlockNameCompletion() {
    open(program.replace("@{greet}", "@{gr"))
    caretAt("@{gr", 4)
    myFixture.completeBasic()
    assertTrue(injections.getTopLevelFile(myFixture.file).text, injections.getTopLevelFile(myFixture.file).text.contains("    @{greet}\n"))
  }

  fun testBlockNameCompletionOffersAll() {
    open(program.replace("@{greet}", "@{}"))
    caretAt("@{}", 2)
    myFixture.completeBasic()
    assertContainsElements(myFixture.lookupElementStrings!!, "greet", "name", "/Main.java")
    assertFalse(myFixture.lookupElementStrings!!.contains("String"))
  }

  fun testMissingBlockCanBeCreated() {
    open(program.replace("@{greet}", "@{nope}"))
    assertTrue(myFixture.doHighlighting(HighlightSeverity.WEAK_WARNING).any { it.text == "@{nope}" })
    caretAt("@{nope}", 3)
    val editor = myFixture.editor
    CreateBlockFix("nope").invoke(project, editor, myFixture.file)
    assertTrue(editor.document.text.endsWith("}\n```\n\n```java nope\n\n```\n"))
    assertEquals(editor.document.text.length - 5, editor.caretModel.offset)
  }

  fun testRename() {
    open("uses @{name}\n\n$program")
    val index = Notebook.of(myFixture.editor.document).namedBlocks.single { it.value.title == "name" }.index
    val plan = apply("rename", index, "the name")
    val text = myFixture.editor.document.text
    assertTrue(text.contains("```java the name\n") && text.contains("    @{the name}\n") && text.contains("uses @{name}"))
    assertEquals("renamed the block and 1 reference. 1 other mention of @{name} (prose or an escape) left as they are.", plan.done)
    assertEquals("A block named \"greet\" already exists", apply("rename", index, "greet").problem)
    assertEquals("This block is used 1 time: it needs a name", apply("rename", index, " ").problem)
  }

  fun testMergeAndUndoSplit() {
    open(program)
    val before = tangled(program).single().text
    val index = Notebook.of(program).namedBlocks.single { it.value.title == "greet" }.index
    assertEquals("merged \"greet\" into \"/Main.java\".", apply("merge", index).done)
    val merged = myFixture.editor.document.text
    assertFalse(merged.contains("greet"))
    assertEquals(before, tangled(merged).single().text)

    val notebook = Notebook.of(merged)
    val from = merged.indexOf("    String text")
    val to = merged.indexOf("(text);\n") + "(text);\n".length
    val fileBlock = notebook.codeIndexAt(from)
    assertNull(apply("split", fileBlock, from, to, "greet", true).problem)
    val split = myFixture.editor.document.text
    assertTrue(split, split.endsWith("```\n\n```java greet\nString text = name() + twice;\nSystem.out.println(text);\n```\n"))
    assertEquals(before, tangled(split).single().text)
  }

  fun testMergeRefusals() {
    open(program)
    fun problem(title: String) = Notebook.of(program).let { it.plan("merge", it.namedBlocks.single { b -> b.value.title == title }.index).problem }
    assertEquals("\"/Main.java\" is written to a file; it cannot be merged into another block.", problem("/Main.java"))
    assertEquals("put the cursor in a named code block.", Notebook.of(program).plan("merge", -1).problem)
  }

  fun testUndoIsOneStep() {
    open(program)
    myFixture.openFileInEditor(myFixture.file.virtualFile)
    apply("merge", Notebook.of(program).namedBlocks.single { it.value.title == "name" }.index)
    val undo = com.intellij.openapi.command.undo.UndoManager.getInstance(project)
    val editor = com.intellij.openapi.fileEditor.FileEditorManager.getInstance(project).selectedEditor
    undo.undo(editor)
    assertEquals(program, myFixture.editor.document.text)
  }

  fun testUsedIn() {
    open(program)
    val entries = UsedInProvider().computeForEditor(myFixture.editor, myFixture.file)
    assertEquals(listOf("used in /Main.java", "used in /Main.java"), entries.map { (it.second as TextCodeVisionEntry).text })
  }

  fun testBigProgramIsWholeOnlyAtTheCursor() {
    // enough blocks that a full copy around each goes over the budget
    val filler = (1..150).joinToString("\n") { "```java part$it\n// ${"x".repeat(200)}\nint v$it;\n```\n" }
    val main = "```java /Big.java\nclass Big {\n" + (1..150).joinToString("") { "  @{part$it}\n" } + "}\n```\n"
    open(filler + "\n" + main)
    assertFalse(injectedAt("int v7;")!!.text.contains("class Big"))
    caretAt("int v7;")
    assertTrue(FocusTracker.moveFocus(myFixture.editor))
    PsiManager.getInstance(project).dropPsiCaches()
    assertTrue(injectedAt("int v7;")!!.text.contains("class Big"))
    assertFalse(injectedAt("int v8;")!!.text.contains("class Big"))
  }

  fun testBombIsNotTangled() {
    val levels = (0..11).joinToString("\n") { "```java b$it\n${"@{b${it + 1}}\n".repeat(10)}```\n" }
    open("```java /A.java\n@{b0}\n```\n$levels```java b12\nint xxxxxxxxxx;\n```\n")
    myFixture.doHighlighting()
  }

  fun testRenameInsideABlockIsVetoed() {
    open(program)
    val element = injections.findInjectedElementAt(myFixture.file, program.indexOf("text ="))!!.parent
    assertTrue(RenameAcrossBlocksVeto().value(element))
  }

  fun testTangleStaysInItsFolder() {
    val outer = Files.createTempDirectory("slopunslop")
    val target = Files.createDirectory(outer.resolve("in"))
    val (written, failures) = writeTangled(
      target,
      listOf(TangledFile("/a/b.c", "x"), TangledFile("/../out.c", "x"), TangledFile("//etc/slopunslop", "x"), TangledFile("/", "x")),
    )
    assertEquals(2, written)
    assertEquals(2, failures.size)
    assertTrue(Files.exists(target.resolve("a/b.c")) && Files.exists(target.resolve("etc/slopunslop")) && !Files.exists(outer.resolve("out.c")))
  }

  // ---- MCP, over real HTTP

  private fun post(body: String, vararg headers: String, path: String = "/mcp"): HttpResponse<String> {
    val request = HttpRequest.newBuilder(URI("http://127.0.0.1:${McpServer.instance.port}$path"))
      .POST(HttpRequest.BodyPublishers.ofString(body))
    if (headers.isNotEmpty()) request.headers(*headers)
    val answer: Future<HttpResponse<String>> = ApplicationManager.getApplication().executeOnPooledThread<HttpResponse<String>> {
      HttpClient.newHttpClient().send(request.build(), HttpResponse.BodyHandlers.ofString())
    }
    return PlatformTestUtil.waitForFuture(answer, 20_000)
  }

  private fun tool(name: String, arguments: String = "{}"): Pair<Boolean, String> {
    val body = """{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"$name","arguments":$arguments}}"""
    val response = post(body, "Authorization", "Bearer ${McpToken.instance.value}")
    assertEquals(200, response.statusCode())
    val json = com.google.gson.JsonParser.parseString(response.body()).asJsonObject
    assertEquals(7, json["id"].asInt)
    val result = json["result"].asJsonObject
    return !result.has("isError") to result["content"].asJsonArray[0].asJsonObject["text"].asString
  }

  fun testMcp() {
    open(program)
    caretAt("System.out", 3)
    McpServer.instance.start(project, 0)
    try {
      val auth = arrayOf("Authorization", "Bearer ${McpToken.instance.value}")
      assertEquals(401, post("{}").statusCode())
      assertEquals(401, post("{}", "Authorization", "Bearer nope").statusCode())
      assertEquals(403, post("{}", *auth, "Origin", "https://example.com").statusCode())
      assertEquals(404, post("{}", *auth, path = "/mcp/other").statusCode())
      assertEquals(400, post("nope", *auth).statusCode())
      assertEquals(202, post("""{"jsonrpc":"2.0","method":"notifications/initialized"}""", *auth).statusCode())
      assertEquals(413, post(" ".repeat(1024 * 1024 + 1), *auth).statusCode())
      assertTrue(post("""{"id":1,"method":"tools/list"}""", *auth).body().contains("create_block"))

      assertTrue(tool("list_blocks").second.contains(""""name":"/Main.java""""))
      assertEquals(true to "return \"soul\";", tool("read_block", """{"name":"name"}"""))
      val cursor = com.google.gson.JsonParser.parseString(tool("get_cursor").second).asJsonObject
      assertEquals("greet", cursor["name"].asString)
      assertEquals(5, cursor["selection"].asJsonObject["startLine"].asInt)

      assertEquals(true to "Edited \"name\"", tool("edit_block", """{"name":"name","code":"return \"x\";"}"""))
      assertEquals(true to "Created \"new\"", tool("create_block", """{"name":"new","code":"int a;","language":"java","after":"name"}"""))
      assertTrue(myFixture.editor.document.text.contains("```java name\nreturn \"x\";\n```\n\n```java new\nint a;\n```\n\n```java /Main"))
      assertFalse(tool("edit_block", """{"name":"nope","code":""}""").first)
      assertFalse(tool("edit_block", """{"name":"name","code":"```"}""").first)
      assertFalse(tool("create_block", """{"name":"/../x","code":"","language":"c"}""").first)
      assertFalse(tool("list_blocks", """{"notebook":"/nope.md"}""").first)
    } finally {
      McpServer.instance.stop()
    }
  }
}
