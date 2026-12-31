;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.dashboard.first-steps
  "The shared Taskclan checklist (taskclan/onboarding, built into
  `resources/onboarding`): a web component loaded from its own file, so
  nothing in it goes through our build. Without one the dashboard is as
  it was."
  (:require
   [app.common.data.macros :as dm]
   [app.config :as cf]
   [app.main.data.first-steps :as dfs]
   [app.util.modules :as mod]
   [rumext.v2 :as mf]))

(def ^:private app-key "ostrae")

(defn- load-checklist
  []
  (-> (mod/import (dm/str (cf/resolve-href "js/onboarding/onboarding.js")))
      (.then (fn [^js module]
               (.configure module app-key
                           #js {:source (dfs/make-source)
                                :onProblem #(js/console.warn "[first steps]" %)})))
      (.catch (fn [cause]
                (js/console.warn "[first steps]" (ex-message cause))))))

(mf/defc first-steps*
  "The checklist or, with a place, nothing to see: only that place's tour,
  when someone comes from the checklist for it."
  [{:keys [place]}]
  (let [enabled (dfs/enabled?)]
    (mf/with-effect [enabled]
      (when enabled
        (load-checklist)
        nil))
    ;; Each tag has its own literal props: anything worked out at run time
    ;; would reach React as a Clojure map.
    (when enabled
      (if (some? place)
        [:> "taskclan-onboarding" {:app app-key :place place}]
        [:> "taskclan-onboarding" {:app app-key :style {:display "block" :margin "16px"}}]))))
