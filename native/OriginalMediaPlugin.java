package com.arelsync.app;

import android.Manifest;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(
    name = "OriginalMedia",
    permissions = {
        @Permission(strings = { Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO }, alias = "media"),
        @Permission(strings = { Manifest.permission.READ_EXTERNAL_STORAGE }, alias = "legacy")
    }
)
public class OriginalMediaPlugin extends Plugin {

  private static final int DELETE_REQUEST_CODE = 4721;

  private boolean hasAccess() {
    return getPermissionState("media") == PermissionState.GRANTED
        || getPermissionState("legacy") == PermissionState.GRANTED;
  }

  @PluginMethod
  public void requestAccess(PluginCall call) {
    if (hasAccess()) { call.resolve(); return; }
    requestPermissionForAliases(new String[] { "media", "legacy" }, call, "accessCallback");
  }

  @PermissionCallback
  private void accessCallback(PluginCall call) {
    if (hasAccess()) call.resolve();
    else call.reject("Gallery access was not granted.");
  }

  @PluginMethod
  public void findOriginals(PluginCall call) {
    if (!hasAccess()) { call.reject("Gallery access is not granted."); return; }
    JSONArray results = new JSONArray();
    try {
      JSONArray files = call.getArray("files");
      ContentResolver resolver = getContext().getContentResolver();
      for (int i = 0; i < files.length(); i++) {
        JSONObject f = files.getJSONObject(i);
        String name = f.getString("name");
        long size = f.getLong("size");
        Uri hit = findUnique(resolver, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, name, size);
        if (hit == null) hit = findUnique(resolver, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, name, size);
        JSONObject row = new JSONObject();
        row.put("uri", hit == null ? JSONObject.NULL : hit.toString());
        results.put(row);
      }
    } catch (Exception e) {
      call.reject("Could not search the gallery: " + e.getMessage());
      return;
    }
    JSObject ret = new JSObject();
    ret.put("results", results);
    call.resolve(ret);
  }

  private Uri findUnique(ContentResolver resolver, Uri collection, String name, long size) {
    List<Uri> hits = new ArrayList<>();
    String[] projection = { MediaStore.MediaColumns._ID };
    String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND " + MediaStore.MediaColumns.SIZE + "=?";
    String[] args = { name, String.valueOf(size) };
    try (Cursor c = resolver.query(collection, projection, selection, args, null)) {
      if (c != null) {
        while (c.moveToNext()) hits.add(ContentUris.withAppendedId(collection, c.getLong(0)));
      }
    } catch (SecurityException e) {
      return null;
    }
    return hits.size() == 1 ? hits.get(0) : null;
  }

  @PluginMethod
  public void deleteOriginals(PluginCall call) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      call.reject("Deleting originals needs Android 11 or newer.");
      return;
    }
    List<Uri> uris = new ArrayList<>();
    try {
      JSONArray arr = call.getArray("uris");
      for (int i = 0; i < arr.length(); i++) uris.add(Uri.parse(arr.getString(i)));
    } catch (Exception e) {
      call.reject("Bad uri list.");
      return;
    }
    if (uris.isEmpty()) { call.resolve(); return; }
    try {
      PendingIntent pi = MediaStore.createDeleteRequest(getContext().getContentResolver(), uris);
      getActivity().startIntentSenderForResult(pi.getIntentSender(), DELETE_REQUEST_CODE, null, 0, 0, 0);
      call.resolve();
    } catch (Exception e) {
      call.reject("Could not start the delete request: " + e.getMessage());
    }
  }
}
