plugins { id("com.android.application"); id("org.jetbrains.kotlin.android"); id("com.google.gms.google-services") }
android {
 namespace = "com.jazbelx.speedarrow.rider"
 compileSdk = 36
 defaultConfig { applicationId = "com.jazbelx.speedarrow.rider"; minSdk = 24; targetSdk = 35; versionCode = 2; versionName = "0.2.0" }
 compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
 kotlinOptions { jvmTarget = "17" }
}
dependencies {
 implementation(platform("com.google.firebase:firebase-bom:35.3.0"))
 implementation("com.google.firebase:firebase-messaging")
 implementation("androidx.core:core-ktx:1.17.0")
}
