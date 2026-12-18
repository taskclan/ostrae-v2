;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.render-wasm.shape-images-test
  "The viewer draws one board at a time. Loading a page must not wait for the
  images of all its boards, and drawing a board loads only its own."
  (:require
   [app.common.render-wasm.serialize-shape :as serialize-shape]
   [app.common.render-wasm.wasm :as wasm]
   [app.main.render-viewer-wasm :as rwv]
   [app.render-wasm.api :as wasm.api]
   [cljs.test :as t :include-macros true]
   [cuerdas.core :as str]
   [frontend-tests.helpers.http :as http]
   [frontend-tests.helpers.mock :as mock]))

(defn- make-board
  [id image-ids & {:keys [links]}]
  {:id id
   :type :frame
   :fills (mapv (fn [image-id]
                  {:fill-opacity 1
                   :fill-image {:id image-id :width 10 :height 10 :mtype "image/png"}})
                image-ids)
   :interactions (mapv (fn [destination]
                         {:event-type :click
                          :action-type :navigate
                          :destination destination})
                       links)
   :shapes []})

(defn- fake-module
  [cached]
  #js {"HEAPU8"           (js/Uint8Array. 1024)
       "_alloc_bytes"     (fn [_size] 0)
       "_store_image_url" (fn [_ _ _ _] nil)
       "_set_view_end"    (fn [] nil)
       "_read_error_code" (fn [] 0)
       "_is_image_cached" (fn [_ _ _ _ _] (if cached 1 0))})

(defn- install-live-module
  [cached]
  (set! wasm/internal-module (fake-module cached))
  (set! wasm/context-initialized? true)
  (reset! wasm/context-lost? false)
  (reset! wasm/reloading? false))

(defn- restore-module
  [module context-initialized?]
  (set! wasm/internal-module module)
  (set! wasm/context-initialized? context-initialized?))

(defn- requested?
  [urls image-id]
  (boolean (some #(str/includes? % (str image-id)) urls)))

(t/deftest ^:async page-load-does-not-wait-for-images
  (let [module      wasm/internal-module
        initialized wasm/context-initialized?
        board       (make-board (random-uuid) [(random-uuid)])
        urls        (atom [])
        rendered    (atom 0)
        prev        (http/install-fetch-mock!
                     (fn [url _opts]
                       (swap! urls conj url)
                       (js/Promise. (fn [_ _]))))]
    (install-live-module false)
    (try
      (await
       (mock/with-mocks*
         {serialize-shape/serialize-shapes-batch (fn [shapes _opts] (vec shapes))}
         (wasm.api/set-objects {(:id board) board} #(swap! rendered inc) nil true true)
         (t/is (= 1 @rendered))
         (t/is (= [] @urls))))
      (finally
        (http/restore-fetch! prev)
        (restore-module module initialized)))))

(t/deftest ^:async images-of-the-given-shapes-are-requested-together
  (let [module      wasm/internal-module
        initialized wasm/context-initialized?
        image-a     (random-uuid)
        image-b     (random-uuid)
        board       (make-board (random-uuid) [image-a image-b])
        urls        (atom [])
        reject-all  (atom [])
        offline?    (atom false)
        prev        (http/install-fetch-mock!
                     (fn [url _opts]
                       (swap! urls conj url)
                       ;; Once offline every request fails, retries included.
                       (if @offline?
                         (js/Promise.reject (js/TypeError. "Failed to fetch"))
                         (js/Promise. (fn [_ reject] (swap! reject-all conj reject))))))]
    (install-live-module false)
    (try
      (let [ready (wasm.api/fetch-shape-images [board])]
        (t/is (= 2 (count @urls)) "the second image does not wait for the first")
        (t/is (requested? @urls image-a))
        (t/is (requested? @urls image-b))
        (reset! offline? true)
        (run! #(% (js/TypeError. "Failed to fetch")) @reject-all)
        (await ready)
        (t/is (= 2 (count (distinct @urls))) "a failed image does not block the board"))
      (finally
        (http/restore-fetch! prev)
        (restore-module module initialized)))))

(t/deftest ^:async stored-images-are-not-requested-again
  (let [module      wasm/internal-module
        initialized wasm/context-initialized?
        board       (make-board (random-uuid) [(random-uuid)])
        urls        (atom [])
        prev        (http/install-fetch-mock!
                     (fn [url _opts]
                       (swap! urls conj url)
                       (js/Promise.reject (js/TypeError. "Failed to fetch"))))]
    (install-live-module true)
    (try
      (await (wasm.api/fetch-shape-images [board]))
      (t/is (= [] @urls))
      (finally
        (http/restore-fetch! prev)
        (restore-module module initialized)))))

(t/deftest linked-images-are-those-of-the-boards-one-click-away
  (let [image-1 (random-uuid)
        image-2 (random-uuid)
        image-3 (random-uuid)
        id-1    (random-uuid)
        id-2    (random-uuid)
        id-3    (random-uuid)
        objects {id-1 (make-board id-1 [image-1] :links [id-2 (random-uuid)])
                 id-2 (make-board id-2 [image-2] :links [id-1 id-3])
                 id-3 (make-board id-3 [image-3])}]
    (t/is (= #{image-2} (rwv/get-linked-image-ids objects id-1)))
    (t/is (= #{image-1 image-3} (rwv/get-linked-image-ids objects id-2)))
    (t/is (= #{} (rwv/get-linked-image-ids objects id-3)))))
