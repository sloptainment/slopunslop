package slopunslop

import com.google.gson.JsonObject
import com.google.gson.JsonParseException
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.application.ModalityState
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.logger
import com.intellij.openapi.editor.Document
import com.intellij.openapi.editor.Editor
import com.intellij.openapi.fileEditor.FileDocumentManager
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.TextEditor
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.project.DumbAwareAction
import com.intellij.openapi.project.Project
import com.intellij.openapi.project.ProjectManager
import com.intellij.openapi.wm.WindowManager
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.awt.datatransfer.StringSelection
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** Lets an AI client work on the named blocks of open notebooks. What the tools do is up to the core. */
@Service(Service.Level.APP)
class McpServer : Disposable {
  private var server: HttpServer? = null
  private var threads: ExecutorService? = null
  private var complained = false

  val port: Int? get() = server?.address?.port

  @Synchronized
  fun start(project: Project? = null, wanted: Int = Settings.instance.state.mcpPort) {
    if (server != null || wanted != 0 && wanted < 1024) return
    try {
      val created = HttpServer.create(InetSocketAddress(InetAddress.getByName("127.0.0.1"), wanted), 0)
      created.createContext("/", ::answer)
      threads = Executors.newFixedThreadPool(2) { Thread(it, "slopunslop MCP").apply { isDaemon = true } }
      created.executor = threads
      created.start()
      server = created
    } catch (error: IOException) {
      // another IDE may have the port. it gets another try with the next notebook, but no second balloon
      if (!complained) warn(project, "the MCP server did not start: ${error.message}")
      complained = true
    }
  }

  @Synchronized
  fun stop() {
    server?.stop(0)
    threads?.shutdownNow()
    server = null
    threads = null
  }

  fun restart() {
    if (server?.address?.port == Settings.instance.state.mcpPort) return
    stop()
    complained = false
    if (Settings.instance.state.mcpPort >= 1024) start()
  }

  override fun dispose() = stop()

  private fun answer(exchange: HttpExchange) = exchange.use {
    try {
      val (status, body) = respond(exchange)
      val bytes = body?.toByteArray()
      if (bytes != null) exchange.responseHeaders.add("Content-Type", "application/json")
      exchange.sendResponseHeaders(status, bytes?.size?.toLong() ?: -1)
      if (bytes != null) exchange.responseBody.write(bytes)
    } catch (error: IOException) {
      logger<McpServer>().debug(error) // the client hung up
    } catch (error: Exception) {
      logger<McpServer>().warn(error)
      exchange.sendResponseHeaders(500, -1)
    }
  }

  private fun respond(exchange: HttpExchange): Pair<Int, String?> {
    val headers = exchange.requestHeaders
    if (headers.containsKey("Origin")) return 403 to null // a web page
    val given = headers.getFirst("Authorization").orEmpty().toByteArray()
    if (!MessageDigest.isEqual(given, "Bearer ${McpToken.instance.value}".toByteArray())) return 401 to null
    if (exchange.requestURI.path != "/mcp") return 404 to null
    if (exchange.requestMethod != "POST") return 405 to null
    val body = exchange.requestBody.readNBytes(MAX_BODY + 1)
    if (body.size > MAX_BODY) return 413 to null
    val message = try {
      JsonParser.parseString(body.toString(Charsets.UTF_8)) as? JsonObject ?: return 400 to null
    } catch (_: JsonParseException) {
      return 400 to null
    }
    // notifications and responses need no answer
    if (!message.has("id") || !message.has("method")) return 202 to null
    Core.instance.call("mcpAnswer", message.toString())?.let { return 200 to it }
    val outcome = callTool(message.get("params") as? JsonObject ?: JsonObject())
    val text = outcome.error ?: outcome.reply
    return 200 to Core.instance.call("mcpToolResult", message.get("id").toString(), text, outcome.error != null)
  }

  private class Outcome(val reply: String = "", val error: String? = null, val edits: List<TextEdit> = emptyList(), val index: Int = -1)
  private class Open(val project: Project, val document: Document, val path: String, val editor: Editor?)

  private fun callTool(params: JsonObject): Outcome {
    val tool = params.get("name")?.takeIf { it.isJsonPrimitive }?.asString.orEmpty()
    val args = params.get("arguments") as? JsonObject ?: JsonObject()
    var outcome = Outcome(error = "The IDE is shutting down")
    // a dialog in the IDE holds this up until it's closed, on purpose
    ApplicationManager.getApplication().invokeAndWait({ outcome = run(tool, args) }, ModalityState.nonModal())
    return outcome
  }

  private fun run(tool: String, args: JsonObject): Outcome {
    val wanted = args.get("notebook")?.takeIf { it.isJsonPrimitive }?.asString
    val all = openNotebooks()
    // like with one visible notebook in VS Code: "here" is clear enough without a path
    val shown = all.filter { it.editor != null }
    val candidates = if (tool == "get_cursor" && wanted == null && shown.isNotEmpty()) activeFirst(shown) else all
    val pick = Core.parse<Outcome>(Core.instance.call("mcpPick", Core.gson.toJson(candidates.map { it.path }), wanted)!!)
    if (pick.error != null) return pick
    val open = candidates[pick.index]
    val notebook = Notebook.of(open.document)
    if (tool == "get_cursor") {
      val editor = open.editor ?: return Outcome(error = "That notebook is not visible")
      val selection = editor.selectionModel
      val from = if (selection.hasSelection()) selection.selectionStart else editor.caretModel.offset
      val to = if (selection.hasSelection()) selection.selectionEnd else from
      return Core.parse(notebook.call("mcpCursor", open.path, from, to)!!)
    }
    val outcome = Core.parse<Outcome>(notebook.call("mcpRun", tool, args.toString())!!)
    if (outcome.error != null || outcome.edits.isEmpty()) return outcome
    val applied = applyEdits(open.project, open.document, notebook, outcome.edits, "MCP: $tool")
    return if (applied) outcome else Outcome(error = "The IDE rejected the edit")
  }

  private fun activeFirst(shown: List<Open>): List<Open> {
    val active = shown.find { WindowManager.getInstance().getFrame(it.project)?.isActive == true }
    return if (active != null) listOf(active) else shown
  }

  /** Every open notebook once. The editor is there if it's the one on screen. */
  private fun openNotebooks(): List<Open> = ProjectManager.getInstance().openProjects.flatMap { project ->
    val manager = FileEditorManager.getInstance(project)
    val selected = manager.selectedTextEditor
    manager.openFiles.filter { Notebook.isMarkdown(it) }.mapNotNull { file ->
      val document = FileDocumentManager.getInstance().getDocument(file) ?: return@mapNotNull null
      val editor = selected?.takeIf { it.document == document }
        ?: (manager.getSelectedEditor(file) as? TextEditor)?.editor?.takeIf { file in manager.selectedFiles }
      Open(project, document, file.presentableUrl, editor)
    }
  }.distinctBy { it.path }

  companion object {
    private const val MAX_BODY = 1024 * 1024
    val instance: McpServer get() = service()
  }
}

class CopyMcpSetupAction : DumbAwareAction() {
  override fun getActionUpdateThread() = ActionUpdateThread.BGT

  override fun actionPerformed(event: AnActionEvent) {
    val port = Settings.instance.state.mcpPort
    if (port < 1024) return notify(event.project, "MCP is off. Set its port to 1024 or higher to turn it on.")
    CopyPasteManager.getInstance().setContents(
      StringSelection(
        "claude mcp add --transport http slopunslop-jetbrains http://127.0.0.1:$port/mcp " +
          "--header \"Authorization: Bearer ${McpToken.instance.value}\"",
      ),
    )
    notify(event.project, "copied the Claude MCP setup command")
  }
}
