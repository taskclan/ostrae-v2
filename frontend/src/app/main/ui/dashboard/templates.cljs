;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.dashboard.templates
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.data :as d]
   [app.common.data.macros :as dm]
   [app.common.uri :as u]
   [app.config :as cf]
   [app.main.data.common :as dcm]
   [app.main.data.dashboard :as dd]
   [app.main.data.event :as ev]
   [app.main.data.modal :as modal]
   [app.main.data.project :as dpj]
   [app.main.data.team :as dtm]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [app.main.ui.ds.foundations.assets.icon :refer [icon*] :as i]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.heading :refer [heading*]]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.util.dom :as dom]
   [app.util.dom.normalize-wheel :as nw]
   [app.util.i18n :refer [tr]]
   [app.util.keyboard :as kbd]
   [app.util.storage :as storage]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def builtin-templates
  (l/derived :builtin-templates st/state))

(defn- remove-onboarding-templates
  "Leaves out the templates that only the onboarding uses."
  [templates]
  (filterv #(and (not= (:id %) "welcome")
                 (not= (:id %) "tutorial-for-beginners"))
           templates))

(defn- import-template!
  [template team-id project-id default-project-id section]
  (letfn [(on-finish []
            (st/emit!
             (dd/fetch-recent-files team-id)
             ;; Also refreshes the project's file count, which the files
             ;; page compares with the files it has.
             (dpj/fetch-files (or project-id default-project-id))
             ;; The template arrives as a shared file, which the libraries
             ;; page lists.
             (dtm/fetch-shared-files team-id)
             (ev/event {::ev/name "import-template-finish"
                        ::ev/origin "dashboard"
                        :template (:name template)
                        :section section})

             (when-not (some? project-id)
               (dcm/go-to-dashboard-recent
                :team-id team-id
                :project-id default-project-id))))]

    (st/emit!
     (ev/event {::ev/name "import-template-launch"
                ::ev/origin "dashboard"
                :template (:name template)
                :section section})

     (modal/show
      {:type :import
       :project-id (or project-id default-project-id)
       :files []
       :template template
       :on-finish-import on-finish}))))

(mf/defc title*
  {::mf/private true}
  [{:keys [on-click is-collapsed]}]
  (let [on-key-down
        (mf/use-fn
         (mf/deps on-click)
         (fn [event]
           (when (kbd/enter? event)
             (dom/stop-propagation event)
             (dom/prevent-default event)
             (on-click event))))]

    [:div {:class (stl/css :title)}
     [:button {:tab-index "0"
               :class (stl/css :title-btn)
               :aria-expanded (not is-collapsed)
               :on-click on-click
               :on-key-down on-key-down}
      [:span {:class (stl/css :title-text)}
       (tr "dashboard.libraries-and-templates")]
      (if ^boolean is-collapsed
        [:span {:class (stl/css :title-icon-container)}
         [:span {:class (stl/css :title-icon-text)} (tr "labels.show")]
         [:span {:class (stl/css :title-icon :title-icon-collapsed)}
          [:> icon* {:icon-id i/arrow
                     :class (stl/css :arrow-icon)}]]]
        [:span {:class (stl/css :title-icon-container)}
         [:span {:class (stl/css :title-icon-text)} (tr "labels.hide")]
         [:span {:class (stl/css :title-icon)}
          [:> icon* {:icon-id i/arrow
                     :class (stl/css :arrow-icon)}]]])]]))

(mf/defc card-item*
  [{:keys [item index is-visible collapsed on-import]}]
  (let [id     (dm/str "card-container-" index)
        href   (u/join cf/public-uri (dm/str "images/thumbnails/template-" (:id item) ".jpg"))
        hover? (mf/use-state false)

        on-click
        (mf/use-fn
         (mf/deps on-import)
         (fn [event]
           (on-import item event)))]

    [:div {:class (stl/css :card-container)
           :id id
           :data-index index}
     ;; Importing the template is an action: a button, which already
     ;; handles Enter and Space.
     [:button {:type "button"
               :class (stl/css :template-card)
               :tab-index (if (or (not is-visible) collapsed) "-1" "0")
               :on-click on-click
               :on-mouse-down dom/prevent-default
               :on-mouse-enter #(reset! hover? true)
               :on-mouse-leave #(reset! hover? false)
               :on-focus #(reset! hover? true)
               :on-blur #(reset! hover? false)}
      [:div {:class (stl/css :img-container)}
       [:img {:src (dm/str href)
              :alt (:name item)
              :loading "lazy"
              :decoding "async"}]]
      [:div {:class (stl/css :card-name)}
       [:span {:class (stl/css :card-text)}
        (if @hover?
          (tr "dashboard.template.add-to-project")
          (:name item))]
       [:> icon* {:icon-id i/add
                  :class (stl/css :download-icon)}]]]]))

(mf/defc library-catalog*
  "All the built-in libraries, for the libraries page. The team's own
  libraries are the files it shares, so a new team has none to list."
  [{:keys [team-id default-project-id]}]
  (let [templates (mf/deref builtin-templates)
        templates (mf/with-memo [templates]
                    (remove-onboarding-templates templates))

        on-import
        (mf/use-fn
         (mf/deps team-id default-project-id)
         (fn [template _event]
           ;; Naming the project keeps the user on the libraries page when
           ;; the import ends.
           (import-template! template team-id default-project-id default-project-id
                             "dashboard-libraries")))]

    (mf/with-effect []
      (st/emit! (dd/fetch-builtin-templates)))

    (when (seq templates)
      [:section {:class (stl/css :library-catalog)
                 :aria-labelledby "library-catalog-title"
                 :data-testid "library-catalog"}
       [:> heading* {:level 2
                     :id "library-catalog-title"
                     :typography t/title-medium
                     :class (stl/css :library-catalog-title)}
        (tr "dashboard.libraries-and-templates")]
       [:> text* {:as "p"
                  :typography t/body-medium
                  :class (stl/css :library-catalog-description)}
        (tr "dashboard.libraries-and-templates.description")]
       [:div {:class (stl/css :library-catalog-grid)}
        (for [[index item] (d/enumerate templates)]
          [:> card-item* {:key (:id item)
                          :item item
                          :index index
                          :is-visible true
                          :collapsed false
                          :on-import on-import}])]])))

(mf/defc templates-section*
  [{:keys [default-project-id profile project-id team-id]}]
  (let [templates   (mf/deref builtin-templates)
        templates   (mf/with-memo [templates]
                      (remove-onboarding-templates templates))

        route       (mf/deref refs/route)
        route-name  (get-in route [:data :name])
        section     (if (= route-name :dashboard-files)
                      (if (= project-id default-project-id)
                        "dashboard-drafts"
                        "dashboard-project")
                      (name route-name))

        collapsed*  (mf/use-state
                     #(get storage/global ::collapsed))
        collapsed   (deref collapsed*)



        can-move    (mf/use-state {:left false :right true})

        content-ref (mf/use-ref)

        on-toggle-collapse
        (mf/use-fn
         (fn [_event]
           (swap! collapsed* not)))

        on-wheel
        (mf/use-fn
         (fn [^js event]
           (let [event* (nw/normalize-wheel event)
                 deltaY (.-spinY event*)
                 deltaX (.-spinX event*)
                 node (mf/ref-val content-ref)]
             (when (> (abs deltaY) (abs deltaX))
               (.scrollBy node #js {:left (* 300 deltaY) :mode "smooth"})))))

        on-scroll
        (mf/use-fn
         (fn [e]
           (let [scroll           (dom/get-target-scroll e)
                 scroll-left      (:scroll-left scroll)
                 scroll-available (- (:scroll-width scroll) scroll-left)
                 client-rect      (dom/get-client-size (dom/get-target e))
                 client-width     (unchecked-get client-rect "width")]

             (reset! can-move {:left (> scroll-left 0)
                               :right (> scroll-available client-width)}))))

        on-move-left
        (mf/use-fn
         (fn [event]
           (if (kbd/right-arrow? event)
             (dom/scroll-by! (mf/ref-val content-ref) 300 0)
             (dom/scroll-by! (mf/ref-val content-ref) -300 0))))

        on-move-right
        (mf/use-fn
         (fn [event]
           (if (kbd/left-arrow? event)
             (dom/scroll-by! (mf/ref-val content-ref) -300 0)
             (dom/scroll-by! (mf/ref-val content-ref) 300 0))))

        on-import-template
        (mf/use-fn
         (mf/deps default-project-id project-id section templates team-id)
         (fn [template _event]
           (import-template! template team-id project-id default-project-id section)))]

    (mf/with-effect [templates]
      (let [content (mf/ref-val content-ref)]
        (when (and (some? content) (some? templates))
          (dom/scroll-to content #js {:behavior "instant" :left 0 :top 0})
          (dom/dispatch-event content (dom/event "scroll")))))

    (mf/with-effect [profile collapsed]
      (swap! storage/global assoc ::collapsed collapsed)

      (when (and profile (not collapsed))
        (st/emit! (dd/fetch-builtin-templates))))

    [:div {:class (stl/css-case :dashboard-templates-section true
                                :collapsed collapsed)}
     [:> title* {:on-click on-toggle-collapse
                 :is-collapsed collapsed}]

     [:p {:class (stl/css :content-description)}
      (tr "dashboard.libraries-and-templates.description")]

     [:div {:class (stl/css :content)
            :on-scroll on-scroll
            :on-wheel on-wheel
            :ref content-ref}

      (for [index (range (count templates))]
        [:> card-item*
         {:on-import on-import-template
          :item (nth templates index)
          :index index
          :key index
          :is-visible true
          :collapsed collapsed}])]

     (when (:left @can-move)
       [:button {:class (stl/css :move-button :move-left)
                 :tab-index (if ^boolean collapsed "-1" "0")
                 :on-click on-move-left
                 :on-key-down on-move-left
                 :aria-label (tr "labels.previous")}
        [:> icon* {:icon-id i/arrow
                   :class (stl/css :arrow-icon)}]])

     (when (:right @can-move)
       [:button {:class (stl/css :move-button :move-right)
                 :tab-index (if collapsed "-1" "0")
                 :on-click on-move-right
                 :on-key-down  on-move-right
                 :aria-label (tr "labels.next")}
        [:> icon* {:icon-id i/arrow
                   :class (stl/css :arrow-icon)}]])]))
