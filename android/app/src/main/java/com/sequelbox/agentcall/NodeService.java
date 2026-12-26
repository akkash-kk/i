package com.sequelbox.agentcall;
import android.app.*;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.*;
import java.io.*;
import java.util.zip.*;

public class NodeService extends Service {
  static { System.loadLibrary("c++_shared"); System.loadLibrary("node"); System.loadLibrary("bridge"); }
  private static native void startNode(String dir);
  private static boolean started;

  @Override public IBinder onBind(Intent i) { return null; }

  @Override public int onStartCommand(Intent i, int flags, int id) {
    getSystemService(NotificationManager.class).createNotificationChannel(
        new NotificationChannel("line", "Phone line", NotificationManager.IMPORTANCE_LOW));
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    startForeground(1, new Notification.Builder(this, "line").setSmallIcon(android.R.drawable.sym_action_call)
        .setContentTitle("AgentCall is running").setContentText("Ready for calls").setContentIntent(open).setOngoing(true).build());
    if (!started) {
      started = true;
      // Keep CPU and Wi-Fi awake while the screen is locked.
      getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agentcall:cpu").acquire();
      ((WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE))
          .createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "agentcall:wifi").acquire();
      new Thread(null, () -> {
        try { File dir = new File(getFilesDir(), "app"); unpack(dir); startNode(dir.getAbsolutePath()); }
        catch (IOException e) { throw new RuntimeException(e); }
      }, "node", 8 * 1024 * 1024).start();
    }
    return START_STICKY;
  }

  // Overwrites code on each start; data/ and recordings/ are not in the zip, so they stay.
  private void unpack(File dir) throws IOException {
    try (ZipInputStream zip = new ZipInputStream(getAssets().open("server.zip"))) {
      byte[] buf = new byte[65536];
      for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
        File f = new File(dir, e.getName());
        if (!f.getCanonicalPath().startsWith(dir.getCanonicalPath() + File.separator)) continue;
        if (e.isDirectory()) { f.mkdirs(); continue; }
        f.getParentFile().mkdirs();
        try (OutputStream out = new FileOutputStream(f)) { for (int n; (n = zip.read(buf)) > 0; ) out.write(buf, 0, n); }
      }
    }
  }
}
