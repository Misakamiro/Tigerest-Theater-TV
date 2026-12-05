plugins { id("com.android.application") version "8.13.2" }

android {
    namespace = "top.tigerest.preview"
    compileSdk = 36
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("fixture"))
    sourceSets["main"].java.srcDir("../tv-catalog/src/main/java")
    defaultConfig {
        applicationId = "top.tigerest.preview.homegrid"
        minSdk = 30
        targetSdk = 30
        versionCode = 1
        versionName = "1.0-preview"
    }
}
