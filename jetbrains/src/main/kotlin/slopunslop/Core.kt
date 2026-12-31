package slopunslop

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import org.graalvm.polyglot.Context
import org.graalvm.polyglot.Engine
import org.graalvm.polyglot.Value
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** Runs the same core.js and bridge.js that the VS Code extension is built from. */
@Service(Service.Level.APP)
class Core : Disposable {
  // one JS context can be used from any thread, but only by one at a time
  private val lock = ReentrantLock()
  private var context: Context? = null
  private var bridge: Value? = null

  fun open(source: String): Value = lock.withLock { bridge().invokeMember("openSource", source) }

  fun call(function: String, vararg arguments: Any?): String? = lock.withLock {
    val result = bridge().invokeMember(function, *arguments)
    when {
      result.isNull -> null
      result.isString -> result.asString()
      else -> result.toString()
    }
  }

  private fun bridge(): Value {
    bridge?.let { return it }
    val thread = Thread.currentThread()
    val previousLoader = thread.contextClassLoader
    // GraalJS finds its parts through the context class loader
    thread.contextClassLoader = Core::class.java.classLoader
    try {
      val engine = Engine.newBuilder("js").option("engine.WarnInterpreterOnly", "false").build()
      // no host access is granted, so the scripts can compute and nothing else
      val created = Context.newBuilder("js").engine(engine).build()
      context = created
      val load = created.eval(
        "js",
        """
        (() => {
          const modules = {};
          return (name, source) => {
            const module = { exports: {} };
            modules["./" + name] = module;
            new Function("exports", "require", "module", source)(module.exports, (id) => modules[id].exports, module);
            return module.exports;
          };
        })()
        """.trimIndent(),
      )
      load.execute("core", script("core.js"))
      return load.execute("bridge", script("bridge.js")).also { bridge = it }
    } finally {
      thread.contextClassLoader = previousLoader
    }
  }

  private fun script(name: String): String =
    checkNotNull(Core::class.java.getResource("/slopunslop/$name")) { "$name is missing from the plugin" }.readText()

  override fun dispose() {
    lock.withLock {
      context?.engine?.close(true)
      context = null
      bridge = null
    }
  }

  companion object {
    val instance: Core get() = service()
    val gson = Gson()

    inline fun <reified T> parse(json: String): T = gson.fromJson(json, T::class.java)

    /** Reads the fields that only some answers have. */
    fun field(json: String, name: String): String? =
      JsonParser.parseString(json).asJsonObject.get(name)?.takeUnless { it.isJsonNull }?.asString
  }
}
