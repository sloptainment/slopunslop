package slopunslop

import com.intellij.openapi.components.BaseState
import com.intellij.openapi.components.RoamingType
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.SimplePersistentStateComponent
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindIntText
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel
import java.security.SecureRandom

const val DEFAULT_MCP_PORT = 47616 // one up from the VS Code extension, so both can run

@Service(Service.Level.APP)
@State(name = "slopunslop", storages = [Storage("slopunslop.xml")])
class Settings : SimplePersistentStateComponent<Settings.Options>(Options()) {
  class Options : BaseState() {
    var mcpPort by property(DEFAULT_MCP_PORT)
    var templateHtml by string("")
    var notebookFirst by property(false)
  }

  companion object {
    val instance: Settings get() = service()
  }
}

/** Apart from the settings, so that syncing those doesn't also hand out the key to this machine's notebooks. */
@Service(Service.Level.APP)
@State(name = "slopunslop.mcp", storages = [Storage("slopunslop.local.xml", roamingType = RoamingType.DISABLED)])
class McpToken : SimplePersistentStateComponent<McpToken.Saved>(Saved()) {
  class Saved : BaseState() {
    var token by string()
  }

  val value: String
    @Synchronized get() = state.token ?: ByteArray(24).also(SecureRandom()::nextBytes)
      .joinToString("") { "%02x".format(it) }
      .also { state.token = it }

  companion object {
    val instance: McpToken get() = service()
  }
}

class SettingsPage : BoundConfigurable("slopunslop") {
  override fun createPanel() = panel {
    val options = Settings.instance.state
    row {
      checkBox("Open literate files as a notebook").bindSelected(options::notebookFirst)
        .comment("Puts the Notebook tab first. Otherwise it's next to the normal editor.")
    }
    row("MCP port:") {
      intTextField(0..65535).bindIntText(options::mcpPort)
        .comment("On 127.0.0.1. Anything below 1024 turns the MCP server off.")
    }
    row("HTML template for weaving:") {
      textFieldWithBrowseButton(FileChooserDescriptorFactory.createSingleFileDescriptor())
        .bindText({ options.templateHtml.orEmpty() }, { options.templateHtml = it })
        .align(AlignX.FILL)
        .comment(
          "Must contain &lt;!-- BODY --&gt;. &lt;!-- TITLE --&gt;, &lt;!-- TOC --&gt; and &lt;!-- INDEX --&gt; are optional. " +
            "Relative paths start at the notebook. Empty uses the built-in template.",
        )
    }
  }

  override fun apply() {
    super.apply()
    McpServer.instance.restart()
  }
}
