#!/usr/bin/env python3
"""Headless probe for the in-page control bar (js/control-bar.js, #24).

Loads a blank page in Firefox (Playwright), stubs the extension API
(storage with onChanged, runtime.sendMessage logging), forces the bar's shadow
root open, injects the real rxjs/defaults.js/control-bar.js and measures:
bar width/margins, minimized width, speed display, +/- messages, display
following external storage changes and voice switches, listener leaks after
hide(). Missing elements (older builds) are reported as n/a.

Usage:  python3 tools/hltest/bar_probe.py [--width 360] [--browser chromium] [--json]
"""

import argparse, json, os

from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

STUB = """
window.__store = {};
window.__ls = [];
window.__sent = [];
window.chrome = {
  storage: {local: {
    get: function(keys, cb) {
      var out = {};
      var list = keys == null ? Object.keys(window.__store) : (typeof keys == 'string' ? [keys] : keys);
      list.forEach(function(k) { if (k in window.__store) out[k] = window.__store[k]; });
      if (cb) { cb(out); return; }
      return Promise.resolve(out);
    },
    set: function(obj, cb) {
      var changes = {};
      for (var k in obj) { changes[k] = {oldValue: window.__store[k], newValue: obj[k]}; window.__store[k] = obj[k]; }
      setTimeout(function() { window.__ls.slice().forEach(function(l) { l(changes); }); }, 0);
      if (cb) { cb(); return; }
      return Promise.resolve();
    },
    remove: function(keys, cb) { if (cb) cb(); return Promise.resolve(); },
    onChanged: {
      addListener: function(l) { window.__ls.push(l); },
      removeListener: function(l) { var i = window.__ls.indexOf(l); if (i >= 0) window.__ls.splice(i, 1); }
    }
  }},
  runtime: {
    sendMessage: function(msg, cb) {
      window.__sent.push(msg);
      var res = msg && msg.method == 'getPlaybackState' ? {state: 'PLAYING'} : null;
      if (cb) { setTimeout(function() { cb(res); }, 0); return; }
      return Promise.resolve(res);
    },
    getURL: function(p) { return p; },
    lastError: null
  },
  i18n: {getMessage: function() { return ''; }}
};
var __attach = Element.prototype.attachShadow;
Element.prototype.attachShadow = function(init) { return __attach.call(this, Object.assign({}, init, {mode: 'open'})); };
"""

ROOT_JS = "document.querySelector('spotlight-reader-bar').shadowRoot"


def read(*parts):
    with open(os.path.join(ROOT, *parts), encoding="utf-8") as f:
        return f.read()


def bar_rect(page):
    return page.evaluate("""() => {
      var r = %s.querySelector('.bar').getBoundingClientRect();
      return {width: Math.round(r.width), left: Math.round(r.left), right: Math.round(innerWidth - r.right)};
    }""" % ROOT_JS)


def rate_text(page):
    return page.evaluate("() => { var e = %s.querySelector('.rate'); return e ? e.textContent : null }" % ROOT_JS)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--width", type=int, default=1280)
    ap.add_argument("--browser", default="firefox", choices=["firefox", "chromium"])
    ap.add_argument("--json", action="store_true", help="print only the JSON line")
    args = ap.parse_args()

    res = {"viewport": args.width}
    with sync_playwright() as p:
        browser = getattr(p, args.browser).launch(headless=True)
        page = browser.new_page(viewport={"width": args.width, "height": 800})
        page.on("pageerror", lambda e: print("  [pageerror] %s" % e))
        page.set_content("<html><body><p>x</p></body></html>")
        page.add_script_tag(content=STUB)
        for f in ("js/rxjs.umd.min.js", "js/defaults.js", "js/control-bar.js"):
            page.add_script_tag(content=read(*f.split("/")))
        page.evaluate("raControlBar.show()")
        page.wait_for_timeout(500)

        r = bar_rect(page)
        res["K1_width"] = r["width"]
        res["K2_margin_left"], res["K2_margin_right"] = r["left"], r["right"]
        res["K4_rate"] = rate_text(page)

        # K5: +/- send adjustRate
        has_rate = page.evaluate("() => !!%s.querySelector('button.faster')" % ROOT_JS)
        if has_rate:
            page.evaluate("() => { %s.querySelector('button.faster').click(); %s.querySelector('button.slower').click() }"
                          % (ROOT_JS, ROOT_JS))
            page.wait_for_timeout(100)
            sent = page.evaluate("() => window.__sent.filter(m => m.method == 'adjustRate').slice(-2).map(m => m.args)")
            res["K5_sent"] = sent
        else:
            res["K5_sent"] = None

        # K6: display follows external change
        if res["K4_rate"] is not None:
            ms = page.evaluate("""() => new Promise(function(done) {
              var t0 = performance.now();
              chrome.storage.local.set({rate: 1.5});
              var iv = setInterval(function() {
                var e = %s.querySelector('.rate');
                if (e && e.textContent == '1.5×') { clearInterval(iv); done(Math.round(performance.now() - t0)); }
                else if (performance.now() - t0 > 3000) { clearInterval(iv); done(null); }
              }, 50);
            })""" % ROOT_JS)
            res["K6_follow_ms"] = ms
            # K7: voice switch
            page.evaluate("() => chrome.storage.local.set({rateX: 0.8})")
            page.wait_for_timeout(50)
            page.evaluate("() => chrome.storage.local.set({voiceName: 'X'})")
            page.wait_for_timeout(300)
            res["K7_rate_after_voice"] = rate_text(page)
        else:
            res["K6_follow_ms"] = res["K7_rate_after_voice"] = None

        # K3: minimized width (minimize = last .full button)
        page.evaluate("() => { var b = %s.querySelectorAll('button.full'); b[b.length - 1].click() }" % ROOT_JS)
        page.wait_for_timeout(100)
        res["K3_min_width"] = bar_rect(page)["width"]

        # K8: listeners after hide()
        res["K8_listeners_shown"] = page.evaluate("window.__ls.length")
        page.evaluate("raControlBar.hide()")
        page.wait_for_timeout(100)
        res["K8_listeners"] = page.evaluate("window.__ls.length")
        browser.close()

    if args.json:
        print(json.dumps(res, ensure_ascii=False))
        return
    print(json.dumps(res, ensure_ascii=False))
    na = lambda v: "n/a" if v is None else v
    print("K1 bar width            %s px (viewport %d)" % (res["K1_width"], args.width))
    print("K2 margin left/right    %s / %s px" % (res["K2_margin_left"], res["K2_margin_right"]))
    print("K3 minimized width      %s px" % res["K3_min_width"])
    print("K4 rate display         %s" % na(res["K4_rate"]))
    print("K5 +/- sent             %s" % na(res["K5_sent"]))
    k6 = res["K6_follow_ms"]
    print("K6 follows ext. change  %s" % ("n/a" if res["K4_rate"] is None else ("no (timeout)" if k6 is None else "%s ms" % k6)))
    print("K7 after voice switch   %s" % na(res["K7_rate_after_voice"]))
    print("K8 listeners shown/hidden %s / %s" % (res["K8_listeners_shown"], res["K8_listeners"]))


if __name__ == "__main__":
    main()
