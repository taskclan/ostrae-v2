;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns exporter-tests.export-video-test
  "The video export's pieces that run without a browser."
  (:require
   [app.common.uuid :as uuid]
   [app.handlers.export :as export]
   [app.handlers.export-video :as export-video]
   [cljs.test :as t :include-macros true]
   [cuerdas.core :as str]))

(t/deftest the-command-is-known
  (let [params (export/conform-params
                {:cmd :export-video
                 :file-id (uuid/next)
                 :page-id (uuid/next)
                 :name "Trip"
                 :options "{\"fps\":30}"})]
    (t/is (= :export-video (:cmd params)))))

(t/deftest the-page-is-the-video-route
  (let [file-id (uuid/next)
        page-id (uuid/next)
        uri     (str (export-video/render-uri {:file-id file-id
                                               :page-id page-id
                                               :name "Trip"
                                               :options "{\"fps\":30}"}))]
    (t/is (str/includes? uri "render.html?"))
    (t/is (str/includes? uri "route=video"))
    (t/is (str/includes? uri (str "file-id=" file-id)))
    (t/is (str/includes? uri (str "page-id=" page-id)))
    (t/is (str/includes? uri "options=%7B%22fps%22%3A30%7D"))))

(t/deftest progress-stops-short-of-the-end
  (t/is (= 0 (export-video/progress-done 0)))
  (t/is (= 42 (export-video/progress-done 0.425)))
  (t/is (= 99 (export-video/progress-done 1)))
  (t/is (= 0 (export-video/progress-done -3)))
  (t/is (= 0 (export-video/progress-done nil))))

(t/deftest the-result-names-the-media-object
  (let [media-id (uuid/next)
        prepared (export-video/prepare "token" {:file-id (uuid/next)
                                                :page-id (uuid/next)
                                                :name "Trip"})
        resource (:resource prepared)
        json     (js/JSON.stringify
                  #js {:media-id (str media-id)
                       :name "Trip.mp4"
                       :mtype "video/mp4"
                       :size 2048})
        result   (export-video/->resource resource json)]
    (t/is (= 100 (:total prepared)))
    (t/is (= "Trip.mp4" (:filename resource)))
    (t/is (= media-id (:media-id result)))
    (t/is (str/ends-with? (:uri result)
                          (str "assets/by-file-media-id/" media-id)))
    (t/is (= 2048 (:size result)))
    (t/is (thrown? js/Error
                   (export-video/->resource resource "{\"name\":\"x\"}")))))
