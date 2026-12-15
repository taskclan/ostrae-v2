;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.components.button-link
  (:require-macros [app.main.style :as stl])
  (:require
   [app.util.keyboard :as kbd]
   [rumext.v2 :as mf]))

(mf/defc button-link*
  [{:keys [on-click icon label class ^boolean disabled ^boolean loading]}]
  (let [on-click    (when-not disabled on-click)
        on-key-down (mf/use-fn
                     (mf/deps on-click)
                     (fn [event]
                       (when (kbd/enter? event)
                         (when (fn? on-click)
                           (on-click event)))))]
    [:a
     {:class [class  (stl/css :button)]
      :tab-index (if disabled "-1" "0")
      :aria-disabled (when disabled true)
      :aria-busy (when loading true)
      :on-click on-click
      :on-key-down on-key-down}
     icon
     label]))
