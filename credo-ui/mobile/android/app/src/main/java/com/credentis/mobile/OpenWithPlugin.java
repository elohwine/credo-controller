package com.credentis.mobile;

import android.content.Intent;
import android.net.Uri;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;

/**
 * Writes a file the app already has into the cache and opens Android's chooser, so Word, Copilot,
 * Drive and the other installed apps are offered. The pages stay in the app; this is the extra step.
 */
@CapacitorPlugin(name = "OpenWith")
public class OpenWithPlugin extends Plugin {
    @PluginMethod
    public void open(PluginCall call) {
        String filename = call.getString("filename", "file");
        String mediaType = call.getString("mediaType", "application/octet-stream");
        String dataBase64 = call.getString("dataBase64");
        if (dataBase64 == null || dataBase64.trim().isEmpty()) {
            call.reject("The file is empty");
            return;
        }
        try {
            byte[] bytes = Base64.decode(dataBase64, Base64.DEFAULT);
            String safe = filename == null ? "file" : filename.replaceAll("[^A-Za-z0-9._-]", "_");
            if (safe.isEmpty() || safe.equals(".") || safe.equals("..")) safe = "file";
            if (safe.length() > 80) safe = safe.substring(safe.length() - 80);
            File file = new File(getContext().getCacheDir(), safe);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent view = new Intent(Intent.ACTION_VIEW);
            view.setDataAndType(uri, mediaType == null || mediaType.trim().isEmpty() ? "application/octet-stream" : mediaType);
            view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(view, "Open with another app");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage() == null ? "The file could not be opened" : error.getMessage());
        }
    }
}
