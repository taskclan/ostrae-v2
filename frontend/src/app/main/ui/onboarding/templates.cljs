;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.onboarding.templates
  (:require
   [app.main.data.modal :as modal]
   [app.main.ui.icons :as deprecated-icon]
   [app.util.i18n :as i18n :refer [tr]]
   [rumext.v2 :as mf]))

(mf/defc onboarding-templates-modal
  {::mf/wrap-props false
   ::mf/register modal/components
   ::mf/register-as :onboarding-templates}
  ;; NOTE: the project usually comes empty, it only comes fulfilled
  ;; when a user creates a new team just after signup.
  [_props]
  [:div.modal-overlay
   [:div.modal-container.onboarding-templates
    [:div.modal-header
     [:div.modal-close-button
      {:on-click modal/hide!
       :data-testid "close-templates-btn"} deprecated-icon/close]]

    [:div.modal-content
     [:h3 (tr "onboarding.templates.title")]
     [:p (tr "onboarding.templates.subtitle")]

     [:div.templates]]]])
