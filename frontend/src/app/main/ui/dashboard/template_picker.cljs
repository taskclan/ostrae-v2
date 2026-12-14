;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.dashboard.template-picker
  "Starting a new file from a template, on the dashboard: pick one of
  Ostrae's templates or the team's, and a new file opens with it placed."
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.data :as d]
   [app.common.uuid :as uuid]
   [app.main.data.common :as dcm]
   [app.main.data.dashboard :as dd]
   [app.main.data.helpers :as dsh]
   [app.main.data.modal :as modal]
   [app.main.data.workspace.templates :as dwtm]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.workspace.sidebar.template-gallery :as tg]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def ^:private team-templates-ref
  (l/derived :team-templates st/state))

(defn drafts-project-id
  "The team's Drafts project, where files started from the projects page go."
  [state]
  (->> (dsh/lookup-team-projects state (:current-team-id state))
       (vals)
       (d/seek :is-default)
       (:id)))

(defn- start-from
  "Creates a file named after the template in `project-id` and opens it,
  noting the template so the workspace places it."
  [project-id kind id name]
  (let [on-success
        (fn [{file-id :id data :data}]
          (st/emit! (dwtm/queue-template file-id kind id)
                    (dcm/go-to-workspace :file-id file-id :page-id (get-in data [:pages 0]))))]
    (st/emit! (dd/create-file (with-meta {:project-id project-id :name name}
                                {:on-success on-success})))))

(mf/defc template-picker-modal
  {::mf/register modal/components
   ::mf/register-as :template-picker}
  [{:keys [project-id]}]
  (let [project-id (or project-id (drafts-project-id @st/state))
        team-tmpls (mf/deref team-templates-ref)
        builtins*  (mf/use-state nil)
        builtins   @builtins*
        category*  (mf/use-state "all")
        category   @category*
        busy*      (mf/use-state false)
        busy       @busy*

        shown-builtins (tg/filter-templates builtins category)
        shown-team     (tg/filter-templates team-tmpls category)

        on-category
        (mf/use-fn #(reset! category* (dom/get-data (dom/get-current-target %) "category")))

        on-builtin
        (mf/use-fn
         (mf/deps builtins project-id)
         (fn [event]
           (let [id   (dom/get-data (dom/get-current-target event) "id")
                 name (:name (d/seek #(= id (:id %)) builtins))]
             (reset! busy* true)
             (modal/hide!)
             (start-from project-id :builtin id name))))

        on-team
        (mf/use-fn
         (mf/deps team-tmpls project-id)
         (fn [event]
           (let [id   (-> (dom/get-current-target event) (dom/get-data "id") uuid/uuid)
                 name (:name (d/seek #(= id (:id %)) team-tmpls))]
             (reset! busy* true)
             (modal/hide!)
             (start-from project-id :team id name))))

        on-blank
        (mf/use-fn
         (mf/deps project-id)
         (fn []
           (modal/hide!)
           (st/emit! (dd/create-file
                      (with-meta {:project-id project-id}
                        {:on-success (fn [{file-id :id data :data}]
                                       (st/emit! (dcm/go-to-workspace :file-id file-id
                                                                      :page-id (get-in data [:pages 0]))))})))))]

    (mf/with-effect []
      (st/emit! (dwtm/fetch-team-templates))
      (.then (dwtm/fetch-builtin-templates) #(reset! builtins* %)))

    [:div {:class (stl/css :modal-overlay)}
     [:div {:class (stl/css :modal-container) :role "dialog" :aria-labelledby "template-picker-title"}
      [:div {:class (stl/css :modal-header)}
       [:> text* {:as "h2" :id "template-picker-title" :typography "title-medium" :class (stl/css :modal-title)}
        "Start from a template"]
       [:> text* {:as "p" :typography "body-medium" :class (stl/css :modal-subtitle)}
        "Pick one and a new file opens with it, ready to edit."]
       [:> icon-button* {:variant "ghost"
                         :class (stl/css :modal-close)
                         :aria-label (tr "labels.close")
                         :icon i/close
                         :on-click modal/hide!}]]

      [:div {:class (stl/css :categories) :role "group" :aria-label "Kind"}
       (for [[id label] tg/categories]
         [:button {:key id
                   :type "button"
                   :class (stl/css-case :category true :category-active (= id category))
                   :aria-pressed (= id category)
                   :data-category id
                   :on-click on-category}
          [:> text* {:as "span" :typography "body-medium"} label]])]

      [:div {:class (stl/css :modal-body)}
       (when (seq shown-team)
         [:*
          [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)} "Your team"]
          [:div {:class (stl/css :grid)}
           (for [template shown-team]
             [:> tg/team-card* {:key (str (:id template))
                                :template template
                                :can-edit false
                                :on-use on-team}])]])

       [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)} "Ostrae templates"]
       (cond
         (nil? builtins)
         [:> text* {:as "div" :typography "body-medium" :class (stl/css :hint)} "Loading…"]

         (empty? shown-builtins)
         [:> text* {:as "div" :typography "body-medium" :class (stl/css :hint)}
          (if (empty? builtins)
            "Ostrae templates need the Kin MCP server, and it can't be reached right now."
            "None of this kind yet.")]

         :else
         [:div {:class (stl/css :grid)}
          (for [template shown-builtins]
            [:> tg/builtin-card* {:key (:id template)
                                  :template template
                                  :busy busy
                                  :on-use on-builtin}])])]

      [:div {:class (stl/css :modal-footer)}
       [:> text* {:as "span" :typography "body-small" :class (stl/css :hint)}
        "Ostrae templates are built by Kin, so it connects to the new file first."]
       [:> button* {:variant "secondary" :type "button" :on-click on-blank}
        "Blank file instead"]]]]))
