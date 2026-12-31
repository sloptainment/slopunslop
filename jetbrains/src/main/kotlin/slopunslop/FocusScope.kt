package slopunslop

import com.intellij.openapi.Disposable
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project

/** Lives as long as the project or the plugin, whichever goes first. */
@Service(Service.Level.PROJECT)
class FocusScope : Disposable {
  override fun dispose() = Unit

  companion object {
    fun of(project: Project): Disposable = project.service<FocusScope>()
  }
}
