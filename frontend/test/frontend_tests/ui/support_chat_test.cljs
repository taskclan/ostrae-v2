;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.support-chat-test
  "When the Zendesk widget is requested, shown and hidden. The documents
  come from jsdom, which does not fetch scripts, so nothing here reaches
  Zendesk: its `zE` function is a recorder."
  (:require
   ["jsdom" :refer [JSDOM]]
   ["react-dom" :as rd]
   ["react-dom/client" :as rdc]
   [app.config :as cf]
   [app.main.ui.support-chat :as support-chat]
   [app.util.dom :as dom]
   [app.util.timers :as ts]
   [beicon.v2.core :as rx]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.mock :as mock]
   [rumext.v2 :as mf]))

(def ^:private widget-key "test-widget-key")

(defn- make-route
  ([screen]
   (make-route screen {}))
  ([screen query]
   {:data {:name screen}
    :params {:query query}}))

(defn- next-immediate
  "Resolves after the tasks React's scheduler queued with `setImmediate`
  so far have run."
  []
  (js/Promise. (fn [resolve] (js/setImmediate resolve))))

(defn- ^:async with-chat
  "Runs `f` with functions that drive a mounted `support-chat*`:

  - `:render` renders it with a route.
  - `:idle` runs the work left for when the browser is idle.
  - `:script` returns the script element of the snippet, if any.
  - `:load` does what the snippet does when it loads: installs `zE` and
    fires the load event of its script.
  - `:calls` returns the `zE` calls so far, as vectors."
  [widget-key f]
  (let [window    (.-window (JSDOM. "<!doctype html><div id=\"root\"></div>"))
        document  (.-document window)
        root      (rdc/createRoot (.getElementById document "root"))
        calls     (volatile! [])
        idle      (volatile! [])
        previous  (.-window js/globalThis)
        script    #(.getElementById document "ze-snippet")
        render    (fn [route]
                    (rd/flushSync
                     #(.render root (mf/element support-chat/support-chat*
                                                #js {:route route}))))]
    (set! (.-window js/globalThis) window)
    (try
      (with-redefs [cf/zendesk-widget-key widget-key
                    dom/create-element    (mock/stub (fn [tag] (.createElement document tag)))
                    dom/get-body          (fn [] (.-body document))
                    dom/get-element       (fn [id] (.getElementById document id))
                    ts/schedule-on-idle   (mock/stub
                                           (fn [task]
                                             (vswap! idle conj task)
                                             (reify rx/IDisposable
                                               (-dispose [_]
                                                 (vswap! idle #(filterv (complement #{task}) %))))))]
        (f {:render render
            :script script
            :idle   (fn []
                      (let [tasks @idle]
                        (vreset! idle [])
                        (run! #(%) tasks)))
            :load   (fn []
                      (set! (.-zE js/globalThis)
                            (fn [& args] (vswap! calls conj (vec args))))
                      (.dispatchEvent (script) (new (.-Event window) "load")))
            :calls  (fn [] @calls)})
        (rd/flushSync #(.unmount root)))
      (await (next-immediate))
      (finally
        (js-delete js/globalThis "zE")
        (set! (.-window js/globalThis) previous)
        (.close window)))))

(t/deftest ^:async requests-the-snippet-of-the-configured-widget-when-idle
  (await
   (with-chat widget-key
     (fn [{:keys [render idle script]}]
       (render (make-route :auth-login))
       (t/is (nil? (script)))
       (idle)
       (t/is (= "https://static.zdassets.com/ekr/snippet.js?key=test-widget-key"
                (.-src (script))))))))

(t/deftest ^:async requests-nothing-without-a-widget-key
  (await
   (with-chat nil
     (fn [{:keys [render idle script]}]
       (render (make-route :auth-login))
       (idle)
       (t/is (nil? (script)))))))

(t/deftest ^:async requests-nothing-when-the-first-screen-is-the-workspace
  (await
   (with-chat widget-key
     (fn [{:keys [render idle script]}]
       (render (make-route :workspace))
       (idle)
       (t/is (nil? (script)))))))

(t/deftest ^:async requests-nothing-when-the-user-leaves-before-the-browser-is-idle
  (await
   (with-chat widget-key
     (fn [{:keys [render idle script]}]
       (render (make-route :dashboard-recent))
       (render (make-route :workspace))
       (idle)
       (t/is (nil? (script)))))))

(t/deftest ^:async hides-in-the-workspace-and-comes-back-in-the-dashboard
  (await
   (with-chat widget-key
     (fn [{:keys [render idle load calls]}]
       (render (make-route :dashboard-recent))
       (idle)
       (load)
       (t/is (= ["messenger" "show"] (peek (calls))))
       (render (make-route :workspace))
       (t/is (= ["messenger" "hide"] (peek (calls))))
       (render (make-route :dashboard-files))
       (t/is (= ["messenger" "show"] (peek (calls))))))))

(t/deftest ^:async stays-hidden-when-the-script-loads-after-the-user-left
  (await
   (with-chat widget-key
     (fn [{:keys [render idle load calls]}]
       (render (make-route :dashboard-recent))
       (idle)
       (render (make-route :workspace))
       (load)
       (t/is (= [["messenger" "hide"]] (calls)))))))

(t/deftest ^:async requests-the-snippet-once-for-the-life-of-the-page
  (await
   (with-chat widget-key
     (fn [{:keys [render idle load script]}]
       (render (make-route :auth-login))
       (idle)
       (load)
       (let [first-script (script)]
         (render (make-route :workspace))
         (render (make-route :dashboard-recent))
         (idle)
         (t/is (identical? first-script (script)))
         (t/is (= 1 (.-length (.querySelectorAll (.-ownerDocument first-script)
                                                 "#ze-snippet")))))))))

(t/deftest available-in-the-login-the-dashboard-and-the-settings
  (t/is (support-chat/available? (make-route :auth-login)))
  (t/is (support-chat/available? (make-route :dashboard-recent {:team-id "1"})))
  (t/is (support-chat/available? (make-route :settings-profile))))

(t/deftest not-available-where-it-would-cover-the-work
  (t/is (not (support-chat/available? (make-route :workspace))))
  (t/is (not (support-chat/available? (make-route :viewer)))))

(t/deftest not-available-in-the-screens-rendered-without-a-user
  (t/is (not (support-chat/available? (make-route :frame-preview))))
  (t/is (not (support-chat/available? (make-route :render-sprite)))))

(t/deftest not-available-without-a-route
  (t/is (not (support-chat/available? nil))))

(t/deftest not-available-when-the-address-carries-a-token
  (t/is (not (support-chat/available? (make-route :auth-recovery {:token "secret"}))))
  (t/is (not (support-chat/available? (make-route :auth-login {:token "secret"}))))
  (t/is (not (support-chat/available? (make-route :auth-register {:invitation-token "secret"})))))
