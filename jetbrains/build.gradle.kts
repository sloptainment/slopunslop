import org.jetbrains.intellij.platform.gradle.IntelliJPlatformType
import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
  kotlin("jvm") version "2.1.20"
  id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = "sloptainment"
version = "0.0.1"

repositories {
  mavenCentral()
  intellijPlatform { defaultRepositories() }
}

// Truffle needs a multi-release jar, and the IDE's class loader doesn't know about those. every IDE
// this runs on has Java 21 or later, so the Java 21 classes can simply be the only ones
val truffle by configurations.creating { isTransitive = false }
val flatTruffle by tasks.registering(Jar::class) {
  archiveFileName = "truffle-api-flat.jar"
  destinationDirectory = layout.buildDirectory.dir("truffle")
  duplicatesStrategy = DuplicatesStrategy.EXCLUDE
  val original = zipTree(truffle.elements.map { it.single() })
  for (version in listOf("21", "9")) {
    from(original) {
      include("META-INF/versions/$version/com/**")
      eachFile { path = path.removePrefix("META-INF/versions/$version/") }
    }
  }
  from(original) { exclude("META-INF/versions/**", "META-INF/MANIFEST.MF", "module-info.class") }
  includeEmptyDirs = false
}

dependencies {
  intellijPlatform {
    intellijIdeaCommunity("2025.1") // the oldest IDE this has to work in
    bundledPlugin("org.intellij.plugins.markdown")
    testBundledPlugin("com.intellij.java") // so the tests have a language with real resolve
    testFramework(TestFrameworkType.Platform)
    testFramework(TestFrameworkType.Plugin.Java)
  }
  // runs the TypeScript core
  truffle("org.graalvm.truffle:truffle-api:25.3.4.1")
  implementation("org.graalvm.polyglot:polyglot:25.3.4.1")
  implementation("org.graalvm.js:js-language:25.3.4.1") { exclude(module = "truffle-api") }
  implementation(files(flatTruffle))
  testImplementation("junit:junit:4.13.2")
}

kotlin { jvmToolchain(21) }

intellijPlatform {
  buildSearchableOptions = false
  pluginConfiguration {
    ideaVersion {
      sinceBuild = "251"
      untilBuild = provider { null }
    }
  }
  pluginVerification {
    ides {
      create(IntelliJPlatformType.IntellijIdeaCommunity, "2025.1")
      create(IntelliJPlatformType.IntellijIdeaUltimate, "2026.3.2")
      create(IntelliJPlatformType.RustRover, "2026.3.3")
      create(IntelliJPlatformType.WebStorm, "2026.3.2")
    }
  }
}

// the core is compiled by the VS Code half: npm install once, the rest happens here
val compileCore by tasks.registering(Exec::class) {
  val npm = if (System.getProperty("os.name").startsWith("Windows")) "npm.cmd" else "npm"
  workingDir = file("..")
  commandLine(npm, "run", "compile")
  inputs.files(fileTree("../src"), "../tsconfig.json")
  outputs.files("../out/core.js", "../out/bridge.js")
}

tasks.processResources {
  from(compileCore) { into("slopunslop") }
}

tasks.withType<Test>().configureEach {
  systemProperty("slopunslop.doc", file("../docs/slopunslop.md").path)
  // -Ppictures=folder to see what the notebook view looks like
  providers.gradleProperty("pictures").orNull?.let { systemProperty("slopunslop.pictures", it) }
}

// same plugin, built for the oldest IDE, running in a newer one: ./gradlew testLatest
intellijPlatformTesting.testIde.register("testLatest") {
  type = IntelliJPlatformType.IntellijIdeaUltimate
  version = "2026.3.2"
  testFramework(TestFrameworkType.Platform)
  testFramework(TestFrameworkType.Plugin.Java)
}
