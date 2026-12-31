package com.alnawras.pos;

import android.app.Presentation;
import android.content.Context;
import android.graphics.Color;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Display;
import android.view.View;
import android.view.WindowManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/**
 * The cashier POS's second, customer-facing display. Android mirrors the cashier's screen on it;
 * from the first show() this puts our own customer-screen.html there instead, drawing the data the
 * app sends. Without a second display it does nothing.
 */
@CapacitorPlugin(name = "CustomerDisplay")
public class CustomerDisplayPlugin extends Plugin implements DisplayManager.DisplayListener {
    private static final int REOPEN_MS = 2000;
    private static final int RETRY_MS = 15_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable open = this::open;
    private DisplayManager displays;
    // Main thread only.
    private boolean started;
    private String data;
    private Screen screen;

    @Override
    public void load() {
        displays = (DisplayManager) getContext().getSystemService(Context.DISPLAY_SERVICE);
        displays.registerDisplayListener(this, main);
    }

    @PluginMethod
    public void show(PluginCall call) {
        String json = call.getString("data");
        if (json == null) { call.reject("Missing data"); return; }
        main.post(() -> {
            data = json;
            if (screen != null) screen.web.evaluateJavascript(script(), null); else open();
        });
        call.resolve();
    }

    /** 1 when the page drew it, 0 when our page is not there (still loading, or an error page). */
    private String script() {
        return "window.showCustomer ? (showCustomer(" + JSONObject.quote(data) + "), 1) : 0";
    }

    private void open() {
        String server = getBridge().getServerUrl();
        if (screen != null || !started || data == null || server == null) return;
        Display[] found = displays.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION);
        if (found.length == 0) return;
        try {
            screen = new Screen(found[0], Uri.withAppendedPath(Uri.parse(server), "customer-screen.html"));
            screen.show();
        } catch (Exception e) {   // display unplugged meanwhile, or the WebView is being updated
            if (screen != null) screen.web.destroy();   // a window that never showed sends no dismiss
            close();
        }
    }

    private void close() {
        Screen s = screen;
        screen = null;
        if (s != null) s.dismiss();
    }

    @Override public void onDisplayAdded(int id) { open(); }
    // The Presentation closes itself when its display is removed or changes size (see setOnDismissListener).
    @Override public void onDisplayRemoved(int id) { }
    @Override public void onDisplayChanged(int id) { }

    @Override protected void handleOnStart() { started = true; open(); }
    @Override protected void handleOnStop() { started = false; close(); }
    @Override
    protected void handleOnDestroy() {
        displays.unregisterDisplayListener(this);
        close();
    }

    private class Screen extends Presentation {
        final WebView web;
        private final Uri page;
        private final Runnable load = this::load;

        Screen(Display display, Uri page) {
            super(getActivity(), display);
            this.page = page;
            web = new WebView(getContext());
            // Keyboard and barcode scanner stay with the cashier, also when a customer touches this display.
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE);
            setOnDismissListener(d -> {
                web.removeCallbacks(load);
                web.destroy();
                if (screen == this) screen = null;
                main.removeCallbacks(open);
                main.postDelayed(open, REOPEN_MS);
            });
        }

        @Override
        protected void onCreate(Bundle state) {
            super.onCreate(state);
            WebSettings s = web.getSettings();
            s.setJavaScriptEnabled(true);
            s.setAllowFileAccess(false);
            s.setAllowContentAccess(false);
            web.setBackgroundColor(Color.BLACK);
            web.setVisibility(View.INVISIBLE);
            web.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    Uri to = request.getUrl();
                    return !(page.getScheme().equals(to.getScheme()) && page.getAuthority().equals(to.getAuthority()));
                }

                // Also called for an error page: that one stays hidden, and our page is tried again.
                @Override
                public void onPageFinished(WebView v, String url) {
                    web.evaluateJavascript(script(), drawn -> {
                        boolean ok = "1".equals(drawn);
                        web.setVisibility(ok ? View.VISIBLE : View.INVISIBLE);
                        web.removeCallbacks(load);
                        if (!ok) web.postDelayed(load, RETRY_MS);
                    });
                }

                // true: handled here, else Android closes the whole app.
                @Override
                public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                    dismiss();
                    return true;
                }
            });
            getWindow().getDecorView().setBackgroundColor(Color.BLACK);
            setContentView(web);
            load();
        }

        private void load() {
            if (screen == this) web.loadUrl(page.toString());
        }
    }
}
