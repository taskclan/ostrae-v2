;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.components.theme-toggle
  "Light / dark / system switch, as in the Taskclan consoles."
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.data :as d]
   [app.common.data.macros :as dm]
   [app.main.data.event :as-alias ev]
   [app.main.data.profile :as du]
   [app.main.store :as st]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [app.util.theme :as theme]
   [rumext.v2 :as mf]))

;; Lucide icons (ISC licence), the set the Taskclan consoles use.
(mf/defc sun-icon*
  []
  [:svg {:view-box "0 0 24 24" :aria-hidden "true"}
   [:circle {:cx "12" :cy "12" :r "4"}]
   [:path {:d "M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"}]])

(mf/defc moon-icon*
  []
  [:svg {:view-box "0 0 24 24" :aria-hidden "true"}
   [:path {:d "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"}]])

(mf/defc monitor-icon*
  []
  [:svg {:view-box "0 0 24 24" :aria-hidden "true"}
   [:rect {:width "20" :height "14" :x "2" :y "3" :rx "2"}]
   [:path {:d "M8 21h8M12 17v4"}]])

(def ^:private options
  [{:value "light"  :label "dashboard.select-ui-theme.light"  :icon sun-icon*}
   {:value "dark"   :label "dashboard.select-ui-theme.dark"   :icon moon-icon*}
   {:value "system" :label "dashboard.select-ui-theme.system" :icon monitor-icon*}])

(defn- current-preference
  "The profile's stored preference, with the legacy \"default\" value read
  as dark and an unset one as the app default."
  [profile]
  (let [value (:theme profile)]
    (if (= value "default") "dark" (d/nilv value theme/default))))

(mf/defc theme-toggle*
  [{:keys [profile class]}]
  (let [current (current-preference profile)

        on-click
        (mf/use-fn
         (fn [event]
           (dom/stop-propagation event)
           (let [value (dom/get-data (dom/get-current-target event) "value")]
             (st/emit! (with-meta (du/set-theme value)
                         {::ev/origin "theme-toggle"})))))]

    [:div {:role "radiogroup"
           :aria-label (tr "dashboard.theme-change")
           :class (dm/str class " " (stl/css :theme-toggle))
           :data-testid "theme-toggle"}
     (for [{:keys [value label icon]} options]
       (let [on?   (= value current)
             label (tr label)]
         [:button {:key value
                   :type "button"
                   :role "radio"
                   :aria-checked on?
                   :aria-label label
                   :title label
                   :data-value value
                   :class (stl/css-case :option true :option-on on?)
                   :on-click on-click}
          [:> icon]]))]))
