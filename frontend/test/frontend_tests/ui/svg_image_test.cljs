;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.svg-image-test
  "Under `muc/cors-images` an SVG image is requested with CORS, so the WASM
  renderer can reuse the cached copy, and without CORS if that fails."
  (:require
   ["jsdom" :refer [JSDOM]]
   ["react" :as react]
   ["react-dom/client" :as rdc]
   ["react-dom/server" :as rds]
   [app.common.types.shape :as cts]
   [app.main.ui.context :as muc]
   [app.main.ui.shapes.fills :as fills]
   [app.main.ui.shapes.svg-image :refer [svg-image*]]
   [cljs.test :as t :include-macros true]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(def ^:private href "http://localhost/assets/by-file-media-id/image")

(defn- image-element
  []
  (mf/html
   [:& (mf/provider muc/cors-images) {:value true}
    [:svg [:> svg-image* {:href href :width 10 :height 10}]]]))

(defn- ^:async with-mounted-image
  "Mounts the image in a jsdom document and calls `test-fn` with a function
  that returns the current `<image>` node."
  [test-fn]
  (let [dom          (JSDOM. "<!doctype html><html><body><div id='root'></div></body></html>")
        window       (.-window dom)
        document     (.-document window)
        container    (.getElementById document "root")
        old-window   (.-window js/globalThis)
        old-document (.-document js/globalThis)
        old-act      (.-IS_REACT_ACT_ENVIRONMENT js/globalThis)]
    (set! (.-window js/globalThis) window)
    (set! (.-document js/globalThis) document)
    (set! (.-IS_REACT_ACT_ENVIRONMENT js/globalThis) true)
    (try
      (let [root (rdc/createRoot container)]
        (try
          (await (react/act #(.render root (image-element))))
          (await (test-fn window #(.querySelector container "image")))
          (finally
            (await (react/act #(.unmount root))))))
      (finally
        (.close window)
        (set! (.-window js/globalThis) old-window)
        (set! (.-document js/globalThis) old-document)
        (set! (.-IS_REACT_ACT_ENVIRONMENT js/globalThis) old-act)))))

(t/deftest ^:async image-is-requested-with-cors
  (await
   (with-mounted-image
     (fn [_window get-image]
       (let [^js image (get-image)]
         (t/is (= "anonymous" (.getAttribute image "crossorigin")))
         (t/is (= href (.getAttribute image "href"))))))))

(t/deftest ^:async failed-cors-image-is-requested-again-without-cors
  (await
   (with-mounted-image
     (^:async fn [^js window get-image]
       (let [^js failed (get-image)
             event      (new (.-Event window) "error")]
         (await (react/act (fn [] (.dispatchEvent failed event) js/undefined)))
         (let [^js image (get-image)]
           (t/is (not (identical? failed image)) "a new element starts a new request")
           (t/is (false? (.hasAttribute image "crossorigin")))
           (t/is (= href (.getAttribute image "href")))))))))

(t/deftest markup-outside-the-viewer-has-no-cors-attribute
  (let [shape  (cts/setup-shape {:type :rect :x 0 :y 0 :width 100 :height 100
                                 :fills [{:fill-image {:id (random-uuid)}
                                          :fill-opacity 1}]})
        markup (rds/renderToStaticMarkup
                (mf/element fills/internal-fills #js {:shape shape :render-id "test"}))]
    (t/is (str/includes? markup "<image"))
    (t/is (not (str/includes? (str/lower markup) "crossorigin")))))
