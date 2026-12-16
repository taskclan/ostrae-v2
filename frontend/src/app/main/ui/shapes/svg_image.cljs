;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.shapes.svg-image
  (:require
   [app.main.ui.context :as muc]
   [app.util.object :as obj]
   [rumext.v2 :as mf]))

(mf/defc svg-image*
  "An SVG `<image>`. Under the `muc/cors-images` context it requests its
  `href` with CORS, so the copy the browser caches also serves the WASM
  renderer. If that request fails (the browser already holds a copy without
  the CORS header, or the server sends none) it loads the image without
  CORS."
  {::mf/wrap-props false}
  [props]
  (let [href         (unchecked-get props "href")
        cors-images  (mf/use-ctx muc/cors-images)
        failed-href* (mf/use-state nil)
        cors         (and ^boolean cors-images
                          (not= href (deref failed-href*)))

        on-error
        (mf/use-fn
         (mf/deps href)
         #(reset! failed-href* href))]

    (if ^boolean cors
      ;; The key makes the fallback a new element, so the browser requests
      ;; the image again.
      [:> :image (-> (obj/clone props)
                     (obj/set! "key" "cors")
                     (obj/set! "crossOrigin" "anonymous")
                     (obj/set! "onError" on-error))]
      [:> :image props])))
