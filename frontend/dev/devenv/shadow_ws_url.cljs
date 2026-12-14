(ns devenv.shadow-ws-url
  "Dev-only shadow-cljs preload (see `:devtools :preloads` under `:dev` in
  shadow-cljs.edn; the `dev` source path is not part of release builds).

  `SHADOW_SERVER_URL` is compiled in as a fixed `:devtools-url`, so the
  live-reload websocket always used `wss://localhost:3449`, even when the
  page was loaded over `http://localhost:3450`. Re-point it at the origin
  of the page before the devtools client connects, so the websocket uses
  the same scheme, host and port as the page (`remote-relay` is proxied
  there by Caddy and nginx)."
  (:require
   [shadow.cljs.devtools.client.env :as env]))

(let [location js/goog.global.location
      origin   (when location (.-origin location))]
  (when (and (seq env/devtools-url)
             (string? origin)
             (re-matches #"https?://.+" origin))
    (set! env/devtools-url origin)))
