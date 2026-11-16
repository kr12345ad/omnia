package io.omnia.mobile.dev;

import android.content.pm.PackageManager;
import androidx.core.app.ActivityCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Android 17 gates LAN sockets behind a runtime local-network grant. The
 * WebView cannot prompt for it, so the setup flow asks through this tiny
 * bridge before it opens the WebRTC signaling request.
 */
@CapacitorPlugin(
    name = "LocalNetwork",
    permissions = {
        @Permission(
            alias = "localNetwork",
            strings = { LocalNetworkPlugin.PERMISSION }
        )
    }
)
public class LocalNetworkPlugin extends Plugin {

    static final String PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK";
    private static final String ALIAS = "localNetwork";
    private static final int DIRECT_REQUEST_CODE = 0x4c4e;

    private static LocalNetworkPlugin active;
    private PluginCall pendingCall;

    @Override
    public void load() {
        super.load();
        active = this;
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        if (active == this) active = null;
    }

    @PluginMethod
    public void request(PluginCall call) {
        // Older Android releases do not define this permission at all. Asking
        // for an unknown permission returns denied, which would incorrectly
        // block a connection that the OS would allow.
        if (!isPermissionDefined()) {
            resolve(call, true);
            return;
        }

        PermissionState state = getPermissionState(ALIAS);
        if (state == PermissionState.GRANTED) {
            resolve(call, true);
            return;
        }
        if (state == PermissionState.DENIED) {
            resolve(call, false);
            return;
        }

        if (hasPermissionAlias()) {
            requestPermissionForAlias(ALIAS, call, "permissionCallback");
            return;
        }

        // Fallback for a Capacitor build that does not surface the annotation
        // permissions. MainActivity routes this request code back to us.
        if (pendingCall != null) {
            call.reject("A local network permission request is already in progress.");
            return;
        }
        pendingCall = call;
        ActivityCompat.requestPermissions(getActivity(), new String[] { PERMISSION }, DIRECT_REQUEST_CODE);
    }

    @PermissionCallback
    private void permissionCallback(PluginCall call) {
        resolve(call, getPermissionState(ALIAS) == PermissionState.GRANTED);
    }

    static boolean handleDirectPermissionResult(int requestCode, int[] grantResults) {
        LocalNetworkPlugin plugin = active;
        if (plugin == null || requestCode != DIRECT_REQUEST_CODE) return false;

        PluginCall call = plugin.pendingCall;
        plugin.pendingCall = null;
        if (call == null) return false;

        plugin.resolve(call, grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED);
        return true;
    }

    private boolean hasPermissionAlias() {
        if (getPluginHandle().getPluginAnnotation() == null) return false;
        for (Permission permission : getPluginHandle().getPluginAnnotation().permissions()) {
            if (ALIAS.equals(permission.alias()) && permission.strings().length > 0) return true;
        }
        return false;
    }

    private boolean isPermissionDefined() {
        try {
            getContext().getPackageManager().getPermissionInfo(PERMISSION, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        }
    }

    private void resolve(PluginCall call, boolean granted) {
        JSObject result = new JSObject();
        result.put("granted", granted);
        call.resolve(result);
    }
}
