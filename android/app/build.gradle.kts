import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// The private signing key stays outside the project. The file names it:
// storeFile, storePassword, keyAlias, keyPassword.
val signing = File(System.getProperty("user.home"), ".android/mothtune-signing.properties")

android {
    namespace = "io.github.medinstead.mothtune"
    compileSdk { version = release(37) }
    defaultConfig {
        applicationId = "io.github.medinstead.mothtune"
        minSdk = 30
        targetSdk = 36
        versionCode = 5
        versionName = "0.4.2"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }
    buildFeatures { compose = true }
    if (signing.exists()) signingConfigs.create("release") {
        val p = Properties().apply { signing.inputStream().use { load(it) } }
        storeFile = file(p.getProperty("storeFile"))
        storePassword = p.getProperty("storePassword")
        keyAlias = p.getProperty("keyAlias")
        keyPassword = p.getProperty("keyPassword")
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Updates only install over an app signed with the same key, so back it up.
            // Without it the build falls back to this computer's debug key.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.09.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
}
