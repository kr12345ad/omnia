package io.omnia.mobile.dev;

import android.content.pm.ApplicationInfo;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Apply postSplashScreenTheme before the window is created. Without
        // this the launch theme's window background can survive behind the
        // WebView as a cropped/tiled strip.
        SplashScreen.installSplashScreen(this);
        // WebView remote debugging is dev-only. Release builds keep it off so
        // page contents are never inspectable on a user device.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        // Capacitor 8 draws edge to edge on Android 15+, but enabling it here
        // keeps the same layout and SystemBars behavior on older releases.
        EdgeToEdge.enable(this);
        registerPlugin(LocalNetworkPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (LocalNetworkPlugin.handleDirectPermissionResult(requestCode, grantResults)) return;
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }
}
