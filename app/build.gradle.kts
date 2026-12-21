plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.agenthub.mobile"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.agenthub.mobile"
        minSdk = 23
        targetSdk = 35
        versionCode = 3
        versionName = "1.2.1"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}
