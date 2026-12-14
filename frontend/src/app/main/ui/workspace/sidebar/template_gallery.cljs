;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.workspace.sidebar.template-gallery
  "Templates in the Kin panel: Ostrae's built-in starters (placed by the
  Kin MCP server in the open file) and the boards the team saved. Picking
  one adds it to the page as editable layers."
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.data :as d]
   [app.common.uuid :as uuid]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.templates :as dwtm]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.util.dom :as dom]
   [cuerdas.core :as str]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def categories
  "Gallery filters, in the order people reach for them."
  [["all" "All"]
   ["flyer" "Flyers"]
   ["poster" "Posters"]
   ["invitation" "Invitations"]
   ["social" "Social"]
   ["banner" "Banners"]
   ["card" "Cards"]
   ["stationery" "Stationery"]
   ["presentation" "Slides"]
   ["other" "Other"]])

(defn category-label
  [id]
  (or (some (fn [[cid label]] (when (= cid id) label)) categories) id))

(defn filter-templates
  "Templates in `category` (\"all\" keeps every one)."
  [templates category]
  (if (= "all" category)
    (vec templates)
    (filterv #(= category (:category %)) templates)))

(defn template-size
  [{:keys [width height]}]
  (str (d/check-num (js/Math.round width) 0) " × " (d/check-num (js/Math.round height) 0)))

(defn- uuid-data
  "The template id on the clicked element."
  [event]
  (-> (dom/get-current-target event) (dom/get-data "id") uuid/uuid))

(def ^:private team-templates-ref
  (l/derived :team-templates st/state))

(def ^:private template-board-ref
  (l/derived dwtm/template-board st/state))

(mf/defc builtin-card*
  [{:keys [template busy on-use]}]
  (let [{:keys [id name style width height palette description]} template
        portrait? (> height width)]
    [:button {:type "button"
              :class (stl/css :card)
              :title description
              :disabled busy
              :data-id id
              :on-click on-use}
     [:div {:class (stl/css :preview)}
      [:div {:class (stl/css-case :swatch true :swatch-portrait portrait?)
             :style {:aspect-ratio (str width " / " height)}}
       (for [[idx color] (map-indexed vector palette)]
         [:span {:key idx
                 :class (stl/css :swatch-band)
                 :style {:background-color color
                         :flex-grow (if (zero? idx) 3 1)}}])]]
     [:> text* {:as "span" :typography "body-medium" :class (stl/css :card-name)} name]
     [:> text* {:as "span" :typography "body-small" :class (stl/css :card-meta)}
      (str style " · " (template-size template))]]))

(mf/defc team-card*
  [{:keys [template can-edit on-use on-delete]}]
  (let [{:keys [id name thumbnail category]} template]
    [:div {:class (stl/css :card-wrapper)}
     [:button {:type "button"
               :class (stl/css :card)
               :data-id id
               :on-click on-use}
      [:div {:class (stl/css :preview)}
       (if thumbnail
         [:img {:class (stl/css :thumbnail) :src thumbnail :alt "" :loading "lazy"}]
         [:div {:class (stl/css :thumbnail-empty)}])]
      [:> text* {:as "span" :typography "body-medium" :class (stl/css :card-name)} name]
      [:> text* {:as "span" :typography "body-small" :class (stl/css :card-meta)}
       (str (category-label category) " · " (template-size template))]]
     (when can-edit
       [:> icon-button* {:variant "ghost"
                         :class (stl/css :card-delete)
                         :aria-label (str "Delete " name)
                         :icon i/delete
                         :data-id id
                         :on-click on-delete}])]))

(mf/defc save-form*
  {::mf/private true}
  [{:keys [board on-close]}]
  (let [name*     (mf/use-state (or (:name board) ""))
        name      @name*
        category* (mf/use-state "flyer")
        category  @category*
        saving*   (mf/use-state false)
        saving    @saving*

        on-save
        (mf/use-fn
         (mf/deps name category on-close)
         (fn [event]
           (dom/prevent-default event)
           (when-not (str/blank? name)
             (reset! saving* true)
             (st/emit! (dwtm/save-selection-as-template
                        {:name (str/trim name)
                         :category category
                         :on-done (fn [template]
                                    (reset! saving* false)
                                    (when template (on-close)))})))))]
    [:form {:class (stl/css :save-form) :on-submit on-save}
     [:> text* {:as "div" :typography "body-small" :class (stl/css :hint)}
      "Save the selected board so anyone in your team can start from it."]
     [:label {:class (stl/css :field-label)}
      [:> text* {:as "span" :typography "body-small"} "Name"]
      [:input {:class (stl/css :input)
               :type "text"
               :value name
               :max-length 250
               :auto-focus true
               :on-change #(reset! name* (dom/get-target-val %))}]]
     [:label {:class (stl/css :field-label)}
      [:> text* {:as "span" :typography "body-small"} "Kind"]
      [:select {:class (stl/css :input)
                :value category
                :on-change #(reset! category* (dom/get-target-val %))}
       (for [[id label] (rest categories)]
         [:option {:key id :value id} label])]]
     [:div {:class (stl/css :form-actions)}
      [:> button* {:variant "secondary" :type "button" :on-click on-close} "Cancel"]
      [:> button* {:variant "primary" :type "submit" :disabled (or saving (str/blank? name))}
       (if saving "Saving…" "Save template")]]]))

(mf/defc template-gallery*
  [{:keys [connected]}]
  (let [mcp-state   (mf/deref refs/mcp)
        team        (mf/deref refs/team)
        ;; The backend checks this too; here it only hides what can't work.
        can-edit    (true? (get-in team [:permissions :can-edit]))
        board       (mf/deref template-board-ref)
        team-tmpls  (mf/deref team-templates-ref)

        builtins*   (mf/use-state nil)
        builtins    @builtins*
        category*   (mf/use-state "all")
        category    @category*
        busy*       (mf/use-state false)
        busy        @busy*
        saving*     (mf/use-state false)
        saving      @saving*

        shown-builtins (filter-templates builtins category)
        shown-team     (filter-templates team-tmpls category)

        on-category
        (mf/use-fn
         #(reset! category* (dom/get-data (dom/get-current-target %) "category")))

        on-use-builtin
        (mf/use-fn
         (mf/deps connected mcp-state)
         (fn [event]
           (let [id (dom/get-data (dom/get-current-target event) "id")]
             (if-not connected
               (st/emit! (ntf/warn "Connect Kin to this file to use Ostrae templates."))
               (do
                 (reset! busy* true)
                 (-> (dwtm/place-builtin-template id (:token mcp-state) (:session-id mcp-state))
                     (.then (fn [error]
                              (reset! busy* false)
                              (when error (st/emit! (ntf/error error)))))))))))

        on-use-team
        (mf/use-fn
         #(st/emit! (dwtm/use-team-template (uuid-data %))))

        on-delete-team
        (mf/use-fn
         (fn [event]
           (dom/stop-propagation event)
           (st/emit! (dwtm/delete-team-template (uuid-data event)))))

        on-open-save  (mf/use-fn #(reset! saving* true))
        on-close-save (mf/use-fn #(reset! saving* false))]

    (mf/with-effect []
      (st/emit! (dwtm/fetch-team-templates))
      (.then (dwtm/fetch-builtin-templates) #(reset! builtins* %)))

    [:div {:class (stl/css :gallery)}
     (when can-edit
       (if saving
         [:> save-form* {:board board :on-close on-close-save}]
         [:div {:class (stl/css :save-row)}
          [:> button* {:variant "secondary"
                       :type "button"
                       :class (stl/css :save-button)
                       :icon i/add
                       :disabled (nil? board)
                       :title (when (nil? board) "Select one board first")
                       :on-click on-open-save}
           "Save selection as template"]]))

     [:div {:class (stl/css :categories) :role "group" :aria-label "Kind"}
      (for [[id label] categories]
        [:button {:key id
                  :type "button"
                  :class (stl/css-case :category true :category-active (= id category))
                  :aria-pressed (= id category)
                  :data-category id
                  :on-click on-category}
         [:> text* {:as "span" :typography "body-small"} label]])]

     (when (seq shown-team)
       [:*
        [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)}
         "Your team"]
        [:div {:class (stl/css :grid)}
         (for [template shown-team]
           [:> team-card* {:key (str (:id template))
                           :template template
                           :can-edit can-edit
                           :on-use on-use-team
                           :on-delete on-delete-team}])]])

     [:> text* {:as "div" :typography "headline-small" :class (stl/css :section-title)}
      "Ostrae templates"]
     (cond
       (nil? builtins)
       [:> text* {:as "div" :typography "body-small" :class (stl/css :hint)} "Loading…"]

       (empty? shown-builtins)
       [:> text* {:as "div" :typography "body-small" :class (stl/css :hint)}
        (if (empty? builtins)
          "Templates aren't available on this server."
          "None of this kind yet. Ask Kin to design one.")]

       :else
       [:div {:class (stl/css :grid)}
        (for [template shown-builtins]
          [:> builtin-card* {:key (:id template)
                             :template template
                             :busy busy
                             :on-use on-use-builtin}])])]))
