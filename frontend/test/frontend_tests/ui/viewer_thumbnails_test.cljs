;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.viewer-thumbnails-test
  "Each thumbnail of the viewer's panel downloads the images of its board, so
  the panel must not draw them while it stays closed."
  (:require
   ["react-dom/server" :as rds]
   [app.main.ui.viewer.thumbnails :as thumbnails]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.mock :as mock]
   [rumext.v2 :as mf]))

(defn- count-drawn-thumbnails
  [show]
  (let [drawn  (atom 0)
        frames [{:id (random-uuid) :name "Board 1"}
                {:id (random-uuid) :name "Board 2"}]]
    ;; The content and summary need a DOM, only the items matter here.
    (with-redefs [thumbnails/thumbnail-item*     (mock/stub (fn [_props] (swap! drawn inc) nil))
                  thumbnails/thumbnails-content* (mock/stub (fn [props] (unchecked-get props "children")))
                  thumbnails/thumbnails-summary* (mock/stub (constantly nil))]
      (rds/renderToStaticMarkup
       (mf/element thumbnails/thumbnails-panel*
                   #js {:frames frames
                        :page {:id (random-uuid) :objects {}}
                        :index 0
                        :show show})))
    @drawn))

(t/deftest closed-panel-draws-no-thumbnails
  (t/is (= 0 (count-drawn-thumbnails false))))

(t/deftest open-panel-draws-every-thumbnail
  (t/is (= 2 (count-drawn-thumbnails true))))
