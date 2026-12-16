;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.render-wasm.viewer-canvas-test
  "The renderer caps its surface size, so the viewer draws large boards in
  sections and keeps the visible canvas within the limits of the browser."
  (:require
   [app.main.render-viewer-wasm :as rwv]
   [cljs.test :as t :include-macros true]))

(def ^:private max-section-side 4096)

(defn- covered?
  "True when the sections leave no pixel of a side of `length` out."
  [starts length]
  (and (= 0 (first starts))
       (every? (fn [[a b]] (< a b (+ a max-section-side))) (partition 2 1 starts))
       (>= (+ (last starts) max-section-side) length)))

(t/deftest board-of-an-app-screen-is-one-section
  (let [size {:base-width 390 :base-height 844}]
    (t/is (= {:width 780 :height 1688 :zoom 1}
             (rwv/get-canvas-dimensions 1 size 2)))
    (t/is (= [{:x 0 :y 0}] (rwv/get-canvas-sections 780 1688)))
    (t/is (= [{:x 0 :y 0}] (rwv/get-canvas-sections 4096 4096)))))

(t/deftest long-web-page-keeps-its-resolution
  (let [size {:base-width 1440 :base-height 7880}]
    (t/is (= {:width 2880 :height 15760 :zoom 1}
             (rwv/get-canvas-dimensions 1 size 2)))))

(t/deftest sections-cover-the-canvas
  (doseq [[width height] [[2880 15760] [4097 4097] [4100 8190] [16384 4096] [1 16384]]]
    (let [sections (rwv/get-canvas-sections width height)]
      (t/is (= sections (distinct sections)))
      (t/is (covered? (distinct (map :x sections)) width))
      (t/is (covered? (distinct (map :y sections)) height))
      (t/is (every? #(and (< (:x %) width) (< (:y %) height)) sections)))))

(t/deftest canvas-stays-within-the-browser-limits
  (doseq [[w h dpr] [[1440 7880 3] [1440 30000 2] [9000 9000 2] [20000 100 1]]]
    (let [scale 1
          {:keys [width height zoom]}
          (rwv/get-canvas-dimensions scale {:base-width w :base-height h} dpr)]
      (t/is (<= width 16384))
      (t/is (<= height 16384))
      (t/is (<= (* width height) (* 1.001 8192 8192)))
      (t/is (< (abs (- height (* h zoom dpr))) 1) "the renderer fills the canvas"))))
