package com.alnawras.pos;

import android.os.Handler;
import android.os.Looper;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.sunmi.peripheral.printer.InnerPrinterCallback;
import com.sunmi.peripheral.printer.InnerPrinterManager;
import com.sunmi.peripheral.printer.InnerResultCallback;
import com.sunmi.peripheral.printer.SunmiPrinterService;

import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Opens the cash drawer plugged into a SUNMI POS's own drawer port, through SUNMI's system service.
 * SUNMI's older library on purpose: the newer one (printerx) opens a drawer only through a printer it
 * found, and a POS without a built-in printer may have none. Nothing is printed, no printer is opened.
 */
@CapacitorPlugin(name = "CashDrawer")
public class CashDrawerPlugin extends Plugin {
    private static final int TIMEOUT_MS = 3000;

    private final Handler main = new Handler(Looper.getMainLooper());

    /** Resolves when the service says the drawer was opened; rejects on any other device, error or silence. */
    @PluginMethod
    public void open(PluginCall call) {
        Opening opening = new Opening(call);
        try {
            if (InnerPrinterManager.getInstance().bindService(getContext(), opening)) {
                main.postDelayed(() -> opening.finish("The cash drawer service did not answer"), TIMEOUT_MS);
            } else {
                opening.finish("This device has no cash drawer service");
            }
        } catch (Exception e) {
            opening.finish("The cash drawer service could not be reached");
        }
    }

    private class Opening extends InnerPrinterCallback {
        private final PluginCall call;
        private final AtomicBoolean done = new AtomicBoolean();

        Opening(PluginCall call) { this.call = call; }

        @Override
        protected void onConnected(SunmiPrinterService service) {
            new Thread(() -> {   // the call waits for the other app; the screen must not
                if (done.get()) return;
                try {
                    service.openDrawer(new InnerResultCallback() {
                        @Override public void onRunResult(boolean ok) { finish(ok ? null : "The cash drawer did not open"); }
                        @Override public void onReturnString(String result) { }
                        @Override public void onRaiseException(int code, String msg) { finish("Cash drawer: " + msg); }
                        @Override public void onPrintResult(int code, String msg) { }
                    });
                } catch (Exception e) {   // a model without a drawer port
                    finish("Cash drawer: " + e.getMessage());
                }
            }).start();
        }

        @Override
        protected void onDisconnected() { finish("The cash drawer service stopped"); }

        /** The first answer counts. error null = opened. */
        void finish(String error) {
            if (!done.compareAndSet(false, true)) return;
            try { InnerPrinterManager.getInstance().unBindService(getContext(), this); } catch (Exception ignored) { }
            if (error == null) call.resolve(); else call.reject(error);
        }
    }
}
