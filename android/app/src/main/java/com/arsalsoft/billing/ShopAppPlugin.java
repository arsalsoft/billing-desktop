package com.arsalsoft.billing;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * What only Android can do for the phone app (src/phone/native.ts):
 *   builtInPass     the phone pass built into a shop APK (assets/shop-pass.json), or null
 *   downloadUpdate  an update APK from GitHub into the app's cache, with its SHA-512 (base64)
 *   installUpdate   Android's installer for it (the user taps Install)
 */
@CapacitorPlugin(name = "ShopApp")
public class ShopAppPlugin extends Plugin {

    private static final String UPDATE_HOST = "https://github.com/arsalsoft/billing-desktop/releases/download/";

    @PluginMethod
    public void builtInPass(PluginCall call) {
        JSObject ret = new JSObject();
        try (InputStream in = getContext().getAssets().open("shop-pass.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            ret.put("text", new String(out.toByteArray(), StandardCharsets.UTF_8));
        } catch (FileNotFoundException e) {
            ret.put("text", null); // the update APK carries no pass
        } catch (Exception e) {
            call.reject("The built-in phone pass could not be read.");
            return;
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void downloadUpdate(PluginCall call) {
        String url = call.getString("url", "");
        String fileName = call.getString("fileName", "");
        // only ArsalSoft's own release files, only the generic update APK
        if (!url.startsWith(UPDATE_HOST) || !fileName.matches("ArsalSoft-Billing-android-\\d+\\.\\d+\\.\\d+\\.apk")) {
            call.reject("Not an ArsalSoft update.");
            return;
        }
        getBridge().execute(() -> {
            File dir = new File(getContext().getCacheDir(), "updates");
            File part = new File(dir, fileName + ".part");
            File done = new File(dir, fileName);
            HttpURLConnection con = null;
            try {
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("no cache folder");
                File[] old = dir.listFiles();
                if (old != null) for (File f : old) if (!f.getName().equals(fileName)) f.delete();
                MessageDigest sha = MessageDigest.getInstance("SHA-512");
                long size = 0;
                URL at = new URL(url);
                for (int hop = 0; ; hop++) {
                    con = (HttpURLConnection) at.openConnection();
                    con.setInstanceFollowRedirects(false);
                    con.setConnectTimeout(20000);
                    con.setReadTimeout(60000);
                    int code = con.getResponseCode();
                    if (code >= 300 && code < 400 && hop < 5) {
                        String next = con.getHeaderField("Location");
                        con.disconnect();
                        at = new URL(at, next);
                        if (!"https".equals(at.getProtocol())) throw new Exception("not https");
                        continue;
                    }
                    if (code != 200) throw new Exception("HTTP " + code);
                    break;
                }
                try (InputStream in = con.getInputStream(); OutputStream out = new FileOutputStream(part)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        sha.update(buf, 0, n);
                        size += n;
                    }
                }
                if (done.exists()) done.delete();
                if (!part.renameTo(done)) throw new Exception("could not keep the file");
                JSObject ret = new JSObject();
                ret.put("path", done.getAbsolutePath());
                ret.put("sha512", Base64.encodeToString(sha.digest(), Base64.NO_WRAP));
                ret.put("size", size);
                call.resolve(ret);
            } catch (Exception e) {
                part.delete();
                call.reject("The update could not be downloaded.");
            } finally {
                if (con != null) con.disconnect();
            }
        });
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        String path = call.getString("path", "");
        File dir = new File(getContext().getCacheDir(), "updates");
        File apk = new File(path);
        JSObject ret = new JSObject();
        try {
            if (!apk.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator) || !apk.exists()) {
                call.reject("No update is ready.");
                return;
            }
        } catch (Exception e) {
            call.reject("No update is ready.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent ask = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(ask);
            ret.put("started", false);
            ret.put("needsPermission", true);
            call.resolve(ret);
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent install = new Intent(Intent.ACTION_VIEW);
        install.setDataAndType(uri, "application/vnd.android.package-archive");
        install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(install);
        ret.put("started", true);
        ret.put("needsPermission", false);
        call.resolve(ret);
    }
}
