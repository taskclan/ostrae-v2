;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.ui.video-overlay-test
  (:require
   ["@penpot/video" :as video]
   [app.main.data.workspace.video :as dwv]
   [app.main.ui.workspace.video.overlay :as overlay]
   [cljs.test :as t :include-macros true]))

(def ^:private second-ticks (video/toTicks 1))

(def ^:private media-id "6a7bd2a2-4d6c-80b4-8007-3b6f2a8d1c09")

;; Opened media is only read for its picture size here.
(dwv/put-source media-id #js {:width 1280 :height 720})

(def ^:private media
  #js {:id media-id :name "a.mp4" :duration 6})

(defn- two-layers
  "A full-frame video on Video 1 and, over it, a half-size one on Video 2
  moved 200 px right."
  []
  (-> (video/emptyTimeline)
      (video/addVideoClip #js {:id "under" :media media})
      (video/addVideoClip #js {:id "over" :media media :trackId "video-2" :at 0})
      (video/updateClip "over" #js {:scale 0.5 :x 200})))

(t/deftest picks-the-top-clip-under-the-point
  (let [doc (two-layers)]
    ;; The half-size clip spans x 520..1160 about the centre moved right.
    (t/is (= "over" (overlay/get-clip-at doc second-ticks 840 360)))
    (t/is (= "under" (overlay/get-clip-at doc second-ticks 100 100)))))

(t/deftest skips-clips-on-locked-tracks
  (let [doc (video/setTrack (two-layers) "video-2" #js {:locked true})]
    (t/is (= "under" (overlay/get-clip-at doc second-ticks 840 360)))))

(t/deftest finds-nothing-where-nothing-plays
  (let [doc (two-layers)]
    (t/is (nil? (overlay/get-clip-at doc (* 10 second-ticks) 640 360)))))

(t/deftest follows-a-clip-s-rotation
  (let [doc (-> (video/emptyTimeline)
                (video/addVideoClip #js {:id "a" :media media})
                (video/updateClip "a" #js {:scale 0.25 :rotation 90}))]
    ;; 320x180 turned on end covers 90 px either side of x 640 and
    ;; 160 px either side of y 360.
    (t/is (= "a" (overlay/get-clip-at doc 0 640 500)))
    (t/is (nil? (overlay/get-clip-at doc 0 780 360)))))
