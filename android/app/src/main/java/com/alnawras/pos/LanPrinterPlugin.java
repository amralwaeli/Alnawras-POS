package com.alnawras.pos;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.hardware.usb.UsbConstants;
import android.hardware.usb.UsbDevice;
import android.hardware.usb.UsbDeviceConnection;
import android.hardware.usb.UsbEndpoint;
import android.hardware.usb.UsbInterface;
import android.hardware.usb.UsbManager;
import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.TreeSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * Sends raw ESC/POS bytes to a network (Ethernet/Wi-Fi) receipt printer on the
 * restaurant's own network, port 9100. A web page cannot open a TCP socket, so the
 * app does it here. Only private LAN IP addresses are accepted: the page must not be
 * able to make the tablet connect anywhere else.
 * A printer plugged into the tablet's USB port has the address "usb:vvvv:pppp" instead.
 */
@CapacitorPlugin(name = "LanPrinter")
public class LanPrinterPlugin extends Plugin {
    private static final int TIMEOUT_MS = 4000;
    private static final int MAX_BYTES = 2 * 1024 * 1024;

    /** Print station on: keep the app running in the background (PrintStationService). */
    @PluginMethod
    public void startStation(PluginCall call) {
        android.webkit.WebView w = getBridge().getWebView();
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            // The page's process keeps its priority while the app is behind another app.
            w.setRendererPriorityPolicy(android.webkit.WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
        // Android 13+: ask once to show the "print station is on" notification (the service runs either way).
        if (android.os.Build.VERSION.SDK_INT >= 33 && getContext().checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            getActivity().requestPermissions(new String[] { android.Manifest.permission.POST_NOTIFICATIONS }, 7101);
        }
        PrintStationService.start(getContext(), w);
        call.resolve();
    }

    @PluginMethod
    public void stopStation(PluginCall call) {
        PrintStationService.stop(getContext());
        call.resolve();
    }

    @PluginMethod
    public void print(PluginCall call) {
        String host = call.getString("host");
        int port = call.getInt("port", 9100);
        String data = call.getString("data");
        if (host == null || data == null) { call.reject("Missing printer address or ticket"); return; }
        final boolean usb = host.matches("^usb:[0-9a-f]{4}:[0-9a-f]{4}$");
        if (!usb && !isPrivateLan(host.trim())) { call.reject("Printer address must be a local network IP, e.g. 192.168.1.50"); return; }
        if (!usb && (port < 1 || port > 65535)) { call.reject("Invalid printer port"); return; }
        final byte[] bytes;
        try { bytes = Base64.decode(data, Base64.DEFAULT); } catch (IllegalArgumentException e) { call.reject("Invalid ticket data"); return; }
        if (bytes.length > MAX_BYTES) { call.reject("Ticket too large"); return; }

        if (usb) {
            new Thread(() -> {
                String error;
                try { error = sendUsb(host, bytes); } catch (Exception e) { error = USB_NOT_OPENED; }   // e.g. unplugged meanwhile
                if (error == null) call.resolve(); else call.reject(error);
            }).start();
            return;
        }

        new Thread(() -> {
            try (Socket socket = new Socket()) {
                socket.connect(new InetSocketAddress(host.trim(), port), TIMEOUT_MS);
                socket.setSoTimeout(TIMEOUT_MS);
                OutputStream out = socket.getOutputStream();
                out.write(bytes);
                out.flush();
                call.resolve();
            } catch (Exception e) {
                call.reject("Printer " + host + " is not reachable. Check it is on and on the same network.");
            }
        }).start();
    }

    private static final String USB_NOT_OPENED = "Could not open the USB printer. Unplug it, plug it in again, then print.";
    private static final long USB_ASK_GAP_MS = 30_000;
    private static final Object USB_LOCK = new Object();   // one USB job at a time
    private static long usbAskedAt = -USB_ASK_GAP_MS;

    /** Sends a ticket to a printer in the USB port. Returns null when sent, else the message for the user. */
    private String sendUsb(String address, byte[] bytes) {
        synchronized (USB_LOCK) {
            UsbManager usb = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
            UsbDevice device = null;
            if (usb != null) for (UsbDevice d : usb.getDeviceList().values()) {
                if (address.equals(usbAddress(d)) && usbInterface(d) != null) { device = d; break; }
            }
            if (device == null) return "USB printer is not plugged in. Check its cable and power.";
            if (!usb.hasPermission(device)) {
                // Not waited for: the page gives up after 10 s, and the ticket would then print late. The print
                // station tries again every few seconds, so the question is not repeated each time.
                long now = SystemClock.elapsedRealtime();
                if (now - usbAskedAt >= USB_ASK_GAP_MS) {
                    usbAskedAt = now;
                    Intent answer = new Intent("com.alnawras.pos.USB_PERMISSION").setPackage(getContext().getPackageName());
                    // Mutable: Android adds the answer to it. Nothing listens; the next print checks the permission again.
                    int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
                    usb.requestPermission(device, PendingIntent.getBroadcast(getContext(), 0, answer, flags));
                }
                return "Tap OK to allow the USB printer, then print again";
            }
            if (bytes.length == 0) return null;   // the page only asks whether the printer is there

            UsbInterface iface = usbInterface(device);
            UsbEndpoint out = bulkOut(iface);
            UsbDeviceConnection conn = usb.openDevice(device);
            if (conn == null) return USB_NOT_OPENED;
            try {
                if (!conn.claimInterface(iface, true)) return USB_NOT_OPENED;
                // Setting 0 is already on, and some cheap printers refuse to be told so.
                if (iface.getAlternateSetting() != 0 && !conn.setInterface(iface)) return USB_NOT_OPENED;
                for (int sent = 0; sent < bytes.length; ) {
                    int n = conn.bulkTransfer(out, bytes, sent, Math.min(4096, bytes.length - sent), TIMEOUT_MS);
                    if (n <= 0) return "USB printer did not take the ticket. Check paper and power.";
                    sent += n;
                }
                return null;
            } finally {
                conn.releaseInterface(iface);
                conn.close();
            }
        }
    }

    /** Printers plugged into the USB port (no permission needed): { printers: [{ address, name }] }. */
    @PluginMethod
    public void listUsb(PluginCall call) {
        UsbManager usb = (UsbManager) getContext().getSystemService(Context.USB_SERVICE);
        JSArray printers = new JSArray();
        if (usb != null) for (UsbDevice d : usb.getDeviceList().values()) {
            if (usbInterface(d) == null) continue;
            String name = d.getProductName();
            if (name == null || name.trim().isEmpty()) name = d.getManufacturerName();
            if (name == null || name.trim().isEmpty()) name = "USB printer";
            JSObject p = new JSObject();
            p.put("address", usbAddress(d));
            p.put("name", name.trim());
            printers.put(p);
        }
        JSObject res = new JSObject();
        res.put("printers", printers);
        call.resolve(res);
    }

    // shortcut: two printers of the same model on one tablet share this address (the first one prints); add the USB port when someone needs both.
    private static String usbAddress(UsbDevice d) {
        return String.format(Locale.ROOT, "usb:%04x:%04x", d.getVendorId(), d.getProductId());
    }

    /** The first printer interface that takes data, or null (not a printer). Alternate settings are in this list too. */
    private static UsbInterface usbInterface(UsbDevice d) {
        for (int i = 0; i < d.getInterfaceCount(); i++) {
            UsbInterface f = d.getInterface(i);
            if (f.getInterfaceClass() == UsbConstants.USB_CLASS_PRINTER && bulkOut(f) != null) return f;
        }
        return null;
    }

    private static UsbEndpoint bulkOut(UsbInterface f) {
        for (int i = 0; i < f.getEndpointCount(); i++) {
            UsbEndpoint e = f.getEndpoint(i);
            if (e.getType() == UsbConstants.USB_ENDPOINT_XFER_BULK && e.getDirection() == UsbConstants.USB_DIR_OUT) return e;
        }
        return null;
    }

    private static final int SCAN_TIMEOUT_MS = 500;

    /**
     * Finds receipt printers on the tablet's own local network(s): every address of the
     * tablet's subnet (at most the /24 around it) that accepts a connection on port 9100.
     * Resolves { printers: [{ ip, port }], networks: ["192.168.1.0/24"] }.
     */
    @PluginMethod
    public void discover(PluginCall call) {
        new Thread(() -> {
            List<String> self = new ArrayList<>();
            TreeSet<Long> hosts = new TreeSet<>();
            TreeSet<String> networks = new TreeSet<>();
            try {
                for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!ni.isUp() || ni.isLoopback()) continue;
                    for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                        InetAddress addr = ia.getAddress();
                        if (!(addr instanceof Inet4Address) || !isPrivateLan(addr.getHostAddress())) continue;
                        self.add(addr.getHostAddress());
                        int prefix = Math.max(24, Math.min(30, ia.getNetworkPrefixLength()));
                        long ip = toLong(addr.getHostAddress());
                        long mask = (0xFFFFFFFFL << (32 - prefix)) & 0xFFFFFFFFL;
                        long net = ip & mask, bcast = net | (~mask & 0xFFFFFFFFL);
                        networks.add(toIp(net) + "/" + prefix);
                        for (long h = net + 1; h < bcast; h++) hosts.add(h);
                    }
                }
            } catch (Exception e) {
                call.reject("Could not read this tablet's network");
                return;
            }

            List<String> found = Collections.synchronizedList(new ArrayList<>());
            ExecutorService pool = Executors.newFixedThreadPool(64);
            for (long h : hosts) {
                String ip = toIp(h);
                if (self.contains(ip)) continue;
                pool.execute(() -> {
                    try (Socket s = new Socket()) {
                        s.connect(new InetSocketAddress(ip, 9100), SCAN_TIMEOUT_MS);
                        found.add(ip);
                    } catch (Exception ignored) { }
                });
            }
            pool.shutdown();
            try { pool.awaitTermination(30, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }

            List<String> sorted = new ArrayList<>(found);
            sorted.sort((a, b) -> Long.compare(toLong(a), toLong(b)));
            JSArray printers = new JSArray();
            for (String ip : sorted) {
                JSObject p = new JSObject();
                p.put("ip", ip);
                p.put("port", 9100);
                printers.put(p);
            }
            JSObject res = new JSObject();
            res.put("printers", printers);
            res.put("networks", new JSArray(networks));
            call.resolve(res);
        }).start();
    }

    static long toLong(String ip) {
        long v = 0;
        for (String part : ip.split("\\.")) v = (v << 8) | Integer.parseInt(part);
        return v;
    }

    static String toIp(long v) {
        return ((v >> 24) & 255) + "." + ((v >> 16) & 255) + "." + ((v >> 8) & 255) + "." + (v & 255);
    }

    /** IPv4 literals in 10/8, 172.16/12, 192.168/16 or 169.254/16 only (no host names). */
    static boolean isPrivateLan(String host) {
        if (!host.matches("^\\d{1,3}(\\.\\d{1,3}){3}$")) return false;
        String[] p = host.split("\\.");
        int a = Integer.parseInt(p[0]), b = Integer.parseInt(p[1]);
        for (String part : p) if (Integer.parseInt(part) > 255) return false;
        return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) || (a == 169 && b == 254);
    }
}
