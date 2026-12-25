plugins { id("com.android.application"); id("org.jetbrains.kotlin.android"); id("com.google.gms.google-services") }
val riderMapboxToken = providers.gradleProperty("SPEED_ARROW_MAPBOX_TOKEN")
 .orElse(providers.environmentVariable("SPEED_ARROW_MAPBOX_TOKEN"))
 .getOrElse("")
 .replace("\\", "\\\\").replace("\"", "\\\"")
val repoRoot = rootProject.projectDir.parentFile

android {
 namespace = "com.jazbelx.speedarrow.rider"
 compileSdk = 35
 defaultConfig {
  applicationId = "com.jazbelx.speedarrow.rider"
  minSdk = 24; targetSdk = 35; versionCode = 8; versionName = "0.5.3"
  buildConfigField("String", "MAPBOX_PUBLIC_TOKEN", "\"$riderMapboxToken\"")
 }
 compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
 kotlinOptions { jvmTarget = "17" }
 buildFeatures { buildConfig = true }
}
dependencies {
 implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
 implementation("com.google.firebase:firebase-messaging")
 implementation("androidx.core:core-ktx:1.16.0")
 implementation("androidx.webkit:webkit:1.14.0")
}

tasks.register<Copy>("packageRiderPortal") {
 from(repoRoot.resolve("rider.html")) { rename { "rider.html" } }
 from(repoRoot.resolve("src")) {
  include("rider-portal.js", "supabase-client.js", "push-client.js", "live-map.js", "styles.css")
  into("src")
 }
 from(repoRoot.resolve("assets/icon.svg"))
 from(repoRoot.resolve("assets/speed-arrow-logo.svg")) { into("assets") }
 into(layout.projectDirectory.dir("src/main/assets"))
}

tasks.named("preBuild").configure { dependsOn("packageRiderPortal") }
