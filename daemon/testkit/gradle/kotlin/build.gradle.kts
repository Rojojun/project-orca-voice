plugins { kotlin("jvm") version "2.2.21" }
repositories { mavenCentral() }
dependencies { testImplementation(kotlin("test")) }
tasks.test { useJUnitPlatform(); testLogging { events("passed", "failed", "skipped") } }
