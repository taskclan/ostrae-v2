;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.render-wasm.fetch-image-test
  "A stored image may be in the browser cache without the CORS header, left
  there by an SVG `<image>`. The renderer's request for it then fails, and
  must be sent again past the cache."
  (:require
   [app.render-wasm.api :as wasm.api]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.http :as http]))

(def ^:private url "http://localhost/assets/by-file-media-id/image")

(defn- fetch-image-blob
  []
  (@#'wasm.api/fetch-image-blob url))

(defn- cache-mode
  [opts]
  (some-> ^js opts .-cache))

(defn- image-response
  []
  (js/Response. "image-bytes" #js {:status 200}))

(t/deftest ^:async unusable-cached-copy-is-requested-past-the-cache
  (let [modes (atom [])
        prev  (http/install-fetch-mock!
               (fn [_url opts]
                 (swap! modes conj (cache-mode opts))
                 (if (= "reload" (cache-mode opts))
                   (js/Promise.resolve (image-response))
                   (js/Promise.reject (js/TypeError. "Failed to fetch")))))]
    (try
      (let [^js blob (await (fetch-image-blob))
            content  (await (.text blob))]
        (t/is (= "image-bytes" content))
        (t/is (= [nil "reload"] @modes)))
      (finally
        (http/restore-fetch! prev)))))

(t/deftest ^:async usable-image-is-requested-once
  (let [modes (atom [])
        prev  (http/install-fetch-mock!
               (fn [_url opts]
                 (swap! modes conj (cache-mode opts))
                 (js/Promise.resolve (image-response))))]
    (try
      (await (fetch-image-blob))
      (t/is (= [nil] @modes) "the cache stays in use")
      (finally
        (http/restore-fetch! prev)))))

(t/deftest ^:async unreachable-image-fails-after-one-retry
  (let [calls (atom 0)
        prev  (http/install-fetch-mock!
               (fn [_url _opts]
                 (swap! calls inc)
                 (js/Promise.reject (js/TypeError. "Failed to fetch"))))]
    (try
      (let [error (try
                    (await (fetch-image-blob))
                    nil
                    (catch :default cause cause))]
        (t/is (instance? js/TypeError error))
        (t/is (= 2 @calls)))
      (finally
        (http/restore-fetch! prev)))))
