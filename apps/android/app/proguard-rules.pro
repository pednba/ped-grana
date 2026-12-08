# A ponte JS é chamada por reflexão pela WebView.
-keepclassmembers class com.pedconsultoria.grana.PedBridge {
    @android.webkit.JavascriptInterface <methods>;
}
