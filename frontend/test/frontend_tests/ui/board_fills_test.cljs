;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.board-fills-test
  "Chromium draws a large image blurry inside an SVG pattern, so view mode
  draws the image fills of a board as plain images. Exported markup keeps the
  pattern."
  (:require
   ["react-dom/server" :as rds]
   [app.common.types.shape :as cts]
   [app.main.ui.context :as muc]
   [app.main.ui.shapes.frame :as frame]
   [cljs.test :as t :include-macros true]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(def ^:private image-fill
  {:fill-opacity 1
   :fill-image {:id (random-uuid)
                :width 2880
                :height 15760
                :mtype "image/jpeg"
                :keep-aspect-ratio true}})

(defn- render-board
  [direct? attrs]
  (let [shape (cts/setup-shape (merge {:type :frame :name "Home" :x 100 :y 50 :width 1440 :height 7880}
                                      attrs))]
    (rds/renderToStaticMarkup
     (mf/html
      [:& (mf/provider muc/direct-image-fills) {:value direct?}
       [:& (mf/provider muc/render-id) {:value "render-1"}
        [:& frame/frame-container {:shape shape}]]]))))

(t/deftest view-mode-draws-the-image-without-a-pattern
  (let [markup (render-board true {:fills [image-fill]})]
    (t/is (not (str/includes? markup "url(#fill-")))
    (t/is (str/includes? markup "<image"))
    (t/is (str/includes? markup (str (get-in image-fill [:fill-image :id]))))
    (t/is (str/includes? markup "x=\"100\" y=\"50\" width=\"1440\" height=\"7880\""))
    (t/is (str/includes? markup "clip-path=\"url(#frame-clip-"))))

(t/deftest fills-keep-their-order
  (let [markup (render-board true {:fills [image-fill {:fill-color "#ff0000" :fill-opacity 1}]})]
    (t/is (< (str/index-of markup "#ff0000") (str/index-of markup "<image"))
          "the first fill is drawn last, on top")))

(t/deftest other-boards-keep-the-pattern
  (t/is (str/includes? (render-board false {:fills [image-fill]}) "url(#fill-")
        "outside view mode")
  (t/is (str/includes? (render-board true {:fills [image-fill] :show-content true}) "url(#fill-")
        "nothing clips the image to the board")
  (t/is (not (str/includes? (render-board true {:fills [{:fill-color "#ff0000" :fill-opacity 1}]}) "<image"))))
