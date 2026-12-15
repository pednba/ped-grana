import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Endereço do seu servidor (ex.: https://grana.exemplo.com:8443). Vem de -PpedServerUrl=…, de pedServerUrl em
// ~/.gradle/gradle.properties ou da variável PED_SERVER_URL. O app só abre páginas dessa origem.
val serverUrl = (findProperty("pedServerUrl") as String?) ?: System.getenv("PED_SERVER_URL")
    ?: throw GradleException("Defina o endereço do servidor: -PpedServerUrl=https://… ou PED_SERVER_URL")

// Assinatura: chave e senha ficam só na máquina de build (fora do repositório), criadas por
// scripts/build-android.sh. Sem elas, o release sai sem assinatura.
val signingFile = file(System.getenv("PED_ANDROID_SIGNING") ?: "${System.getProperty("user.home")}/.local/share/ped-grana-android/signing.properties")
val signing = Properties().apply { if (signingFile.exists()) signingFile.inputStream().use { load(it) } }

android {
    namespace = "com.pedconsultoria.grana"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.pedconsultoria.grana"
        minSdk = 29
        targetSdk = 36
        versionCode = ((findProperty("pedVersionCode") as String?) ?: "1").toInt()
        versionName = (findProperty("pedVersionName") as String?) ?: "0.2.1"
        buildConfigField("String", "SERVER_URL", "\"$serverUrl\"")
        // "apk" (download direto do servidor) ou "play" (Google Play: a loja atualiza; -PpedDistribution=play).
        buildConfigField("String", "DISTRIBUTION", "\"${(findProperty("pedDistribution") as String?) ?: "apk"}\"")
    }

    signingConfigs {
        if (signing.getProperty("storeFile") != null) {
            create("release") {
                storeFile = file(signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.work:work-runtime:2.9.1")
    testImplementation("junit:junit:4.13.2")
}
