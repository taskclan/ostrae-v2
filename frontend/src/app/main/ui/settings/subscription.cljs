;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.settings.subscription
  "The Subscription page. A person buys their own plan here: it is the
  plan of their Taskclan personal workspace. An organization's plan is
  its workspace's: shown here, managed in Business Center."
  (:require-macros [app.main.style :as stl])
  (:require
   [app.common.data.macros :as dm]
   [app.common.time :as ct]
   [app.main.data.event :as ev]
   [app.main.data.modal :as modal]
   [app.main.data.nitrate :as dnt]
   [app.main.data.notifications :as ntf]
   [app.main.data.plans :as dpl]
   [app.main.refs :as refs]
   [app.main.router :as rt]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.foundations.assets.icon :refer [icon*]]
   [app.main.ui.ds.product.loader :refer [loader*]]
   [app.util.dom :as dom]
   [app.util.i18n :as i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [rumext.v2 :as mf]))

;; --- Plan card

(defn- plan-limits
  "The lines under a plan: what it holds."
  [{:keys [max-members monthly-spend-usd included-usd]}]
  (cond-> []
    (some? max-members)
    (conj (tr "subscription.plans.members" max-members))

    (nil? max-members)
    (conj (tr "subscription.plans.members-unlimited"))

    (and (number? included-usd) (pos? included-usd))
    (conj (tr "subscription.plans.included-usage" (dpl/format-usd included-usd)))

    (some? monthly-spend-usd)
    (conj (tr "subscription.plans.usage-limit" (dpl/format-usd monthly-spend-usd)))))

(mf/defc plan-price*
  [{:keys [plan]}]
  (let [price (:monthly-usd plan)]
    [:div {:class (stl/css :plan-price)}
     (if (some? price)
       [:*
        [:span {:class (stl/css :plan-price-value)} (dpl/format-usd price)]
        [:span {:class (stl/css :plan-price-period)} (tr "subscription.plans.per-month")]]
       [:span {:class (stl/css :plan-price-value)} (tr "subscription.plans.custom-price")])]))

(mf/defc plan-card*
  [{:keys [plan current badge children]}]
  [:article {:class (stl/css-case :plan-card true
                                  :plan-card-current current)
             :data-testid (dm/str "plan-" (:id plan))}
   [:header {:class (stl/css :plan-card-header)}
    [:div {:class (stl/css :plan-card-title-row)}
     [:h4 {:class (stl/css :plan-card-title)} (:name plan)]
     (when badge
       [:span {:class (stl/css :plan-badge)} badge])]
    [:> plan-price* {:plan plan}]]
   [:p {:class (stl/css :plan-blurb)} (:blurb plan)]
   [:ul {:class (stl/css :plan-limits)}
    (for [line (plan-limits plan)]
      [:li {:key line :class (stl/css :plan-limit)}
       [:> icon* {:icon-id "tick" :size "s" :class (stl/css :plan-limit-icon)}]
       line])]
   (when children
     [:div {:class (stl/css :plan-card-actions)} children])])

;; --- Organizations

(defn- role-label
  [role]
  (case role
    "owner"    (tr "subscription.plans.role.owner")
    "admin"    (tr "subscription.plans.role.admin")
    "deployer" (tr "subscription.plans.role.deployer")
    "viewer"   (tr "subscription.plans.role.viewer")
    (tr "subscription.plans.role.developer")))

(mf/defc organization-row*
  [{:keys [organization plans billing-url]}]
  [:li {:class (stl/css :organization-row)
        :data-testid "subscription-organization"}
   [:div {:class (stl/css :organization-info)}
    [:span {:class (stl/css :organization-name)} (:name organization)]
    [:span {:class (stl/css :organization-plan)}
     (tr "subscription.plans.organization-plan"
         (dpl/plan-name plans (:plan organization))
         (role-label (:role organization)))]]
   (if (:can-manage-billing organization)
     [:> button* {:variant "secondary"
                  :type "button"
                  :on-click #(dom/open-new-window billing-url)}
      (tr "subscription.plans.manage-in-business-center")
      [:> icon* {:icon-id "open-link" :size "s" :class (stl/css :button-icon)}]]
     [:span {:class (stl/css :organization-note)}
      (tr "subscription.plans.ask-an-admin")])])

;; --- Page

(defn- go-to
  [href]
  (st/emit! (rt/nav-raw :href href)))

(mf/defc subscription-page*
  [{:keys [profile]}]
  (let [route       (mf/deref refs/route)
        plan-param  (-> route :params :query :plan)

        data*       (mf/use-state nil)
        data        (deref data*)
        failed*     (mf/use-state false)
        failed?     (deref failed*)
        busy*       (mf/use-state nil)
        busy        (deref busy*)

        plans       (:plans data)
        current-id  (-> data :personal :plan)
        current     (dpl/plan-card plans current-id)

        load
        (mf/use-fn
         (fn []
           (reset! failed* false)
           (->> (dpl/fetch-plans)
                (rx/subs! #(reset! data* %)
                          (fn [_]
                            (reset! failed* true))))))

        on-error
        (mf/use-fn
         (fn [cause]
           (reset! busy* nil)
           (st/emit! (ntf/error (dpl/refusal-message (ex-data cause))))))

        on-done
        (mf/use-fn
         (mf/deps load)
         (fn [plan-id]
           (reset! busy* nil)
           (st/emit! (ntf/success (tr "subscription.plans.changed" (dpl/plan-name plans plan-id))))
           (load)))

        confirm-change
        (mf/use-fn
         (mf/deps on-done on-error)
         (fn [plan-id proration-date]
           (reset! busy* plan-id)
           (->> (dpl/change-plan plan-id {:confirm true :proration-date proration-date})
                (rx/subs! (fn [{:keys [checkout-url portal-url]}]
                            (cond
                              checkout-url (go-to checkout-url)
                              portal-url   (go-to portal-url)
                              :else        (on-done plan-id)))
                          on-error))))

        ask-to-confirm
        (mf/use-fn
         (mf/deps plans confirm-change)
         (fn [plan-id {:keys [due-now-usd new-monthly-usd renews-at proration-date]}]
           (reset! busy* nil)
           (let [card    (dpl/plan-card plans plan-id)
                 monthly (or new-monthly-usd (:monthly-usd card))]
             (st/emit!
              (modal/show
               {:type :confirm
                :title (tr "subscription.plans.confirm.title" (:name card))
                :message (dm/str
                          (tr "subscription.plans.confirm.monthly" (dpl/format-usd monthly))
                          (when (some? due-now-usd)
                            (dm/str " "
                                    (if (neg? due-now-usd)
                                      (tr "subscription.plans.confirm.credit" (dpl/format-usd (- due-now-usd)))
                                      (tr "subscription.plans.confirm.due-now" (dpl/format-usd due-now-usd)))))
                          (when renews-at
                            (dm/str " " (tr "subscription.plans.confirm.renews"
                                            (ct/format-inst (ct/inst renews-at) "d MMMM, yyyy")))))
                :accept-label (tr "subscription.plans.confirm.accept" (:name card))
                :accept-style :primary
                :on-accept #(confirm-change plan-id proration-date)})))))

        ;; Asks for the plan without a confirmed price: the answer says
        ;; where to go next, or that a price has to be shown first.
        request-change
        (mf/use-fn
         (mf/deps ask-to-confirm on-done on-error)
         (fn [plan-id]
           (reset! busy* plan-id)
           (->> (dpl/change-plan plan-id)
                (rx/subs! (fn [{:keys [checkout-url portal-url needs-confirm contact-sales ok]}]
                            (cond
                              checkout-url  (go-to checkout-url)
                              portal-url    (go-to portal-url)
                              needs-confirm (ask-to-confirm plan-id {})
                              contact-sales (do (reset! busy* nil)
                                                (dom/open-new-window (dm/str "mailto:" dpl/sales-email)))
                              ok            (on-done plan-id)
                              :else         (reset! busy* nil)))
                          on-error))))

        on-choose
        (mf/use-fn
         (mf/deps current-id request-change ask-to-confirm on-error)
         (fn [plan-id]
           (st/emit! (ev/event {::ev/name "choose-plan"
                                ::ev/origin "settings:subscription"
                                :plan plan-id
                                :current-plan current-id}))
           (cond
             (= plan-id "enterprise")
             (dom/open-new-window (dm/str "mailto:" dpl/sales-email "?subject=Ostrae%20Enterprise"))

             ;; Moving between paid plans: show what it costs now first.
             (and (not= current-id "free") (not= plan-id "free"))
             (do
               (reset! busy* plan-id)
               (->> (dpl/preview-plan-change plan-id)
                    (rx/subs! (fn [{:keys [preview]}]
                                (ask-to-confirm plan-id preview))
                              (fn [cause]
                                ;; No subscription to switch (a plan set by
                                ;; hand, or billed through Taskclan billing):
                                ;; ask for it, and the answer says how.
                                (if (= :no-subscription (:reason (ex-data cause)))
                                  (request-change plan-id)
                                  (on-error cause))))))

             :else
             (request-change plan-id))))

        on-manage-billing
        (mf/use-fn
         (mf/deps on-error)
         (fn []
           (reset! busy* :portal)
           (->> (dpl/fetch-billing-portal)
                (rx/subs! (fn [{:keys [portal-url]}] (go-to portal-url))
                          on-error))))

        on-create-organization
        (mf/use-fn #(dnt/show-create-organization "settings:subscription"))

        member-since
        (some-> (:created-at profile) (ct/format-inst "d MMMM, yyyy"))]

    (mf/with-effect []
      (load))

    ;; Back from Checkout or the billing portal.
    (mf/with-effect [plan-param]
      (when-let [[level message] (dpl/return-toast plan-param)]
        (st/emit! (if (= level :success) (ntf/success message) (ntf/info message))
                  (rt/nav :settings-subscription {} {::rt/replace true}))))

    [:section {:class (stl/css :subscription-section)
               :aria-labelledby "subscription-section-title"}
     [:div {:class (stl/css :subscription-content)}
      [:h2 {:id "subscription-section-title" :class (stl/css :title-section)}
       (tr "subscription.labels")]

      (cond
        failed?
        [:div {:class (stl/css :load-error)}
         [:p (tr "subscription.plans.error.load")]
         [:> button* {:variant "secondary" :type "button" :on-click load}
          (tr "labels.retry")]]

        (nil? data)
        [:div {:class (stl/css :loading)}
         [:> loader* {:title (tr "labels.loading") :overlay false}]]

        :else
        [:*
         ;; Your plan
         [:div {:class (stl/css :plan-section)}
          [:h3 {:class (stl/css :plan-section-title)} (tr "subscription.plans.your-plan")]
          [:p {:class (stl/css :plan-section-text)} (tr "subscription.plans.your-plan-info")]
          (when current
            [:> plan-card* {:plan current
                            :current true
                            :badge (tr "subscription.plans.current")}
             (when (not= current-id "free")
               [:> button* {:variant "secondary"
                            :type "button"
                            :disabled (some? busy)
                            :on-click on-manage-billing}
                (if (= busy :portal)
                  (tr "subscription.plans.working")
                  (tr "subscription.plans.manage-billing"))])])
          (when member-since
            [:div {:class (stl/css :membership)}
             [:> icon* {:icon-id "user" :size "m" :class (stl/css :membership-icon)}]
             [:span {:class (stl/css :membership-date)}
              (tr "subscription.plans.member-since" member-since)]])]

         ;; Other plans
         [:div {:class (stl/css :plan-section)}
          [:h3 {:class (stl/css :plan-section-title)} (tr "subscription.plans.change-plan")]
          [:div {:class (stl/css :plan-grid)}
           (for [plan  plans
                 :let  [plan-id   (:id plan)
                        direction (dpl/direction plans current-id plan-id)]
                 :when (not= direction :current)]
             [:> plan-card* {:key plan-id :plan plan}
              [:> button* {:variant (if (and (= direction :upgrade) (:self-serve plan)) "primary" "secondary")
                           :type "button"
                           :disabled (some? busy)
                           :on-click #(on-choose plan-id)}
               (cond
                 (= busy plan-id)         (tr "subscription.plans.working")
                 (not (:self-serve plan)) (tr "subscription.plans.contact-sales")
                 (= direction :upgrade)   (tr "subscription.plans.upgrade-to" (:name plan))
                 :else                    (tr "subscription.plans.switch-to" (:name plan)))]])]]

         ;; Organizations
         [:div {:class (stl/css :plan-section)}
          [:h3 {:class (stl/css :plan-section-title)} (tr "subscription.plans.organizations")]
          [:p {:class (stl/css :plan-section-text)} (tr "subscription.plans.organizations-info")]
          (if (seq (:organizations data))
            [:ul {:class (stl/css :organization-list)}
             (for [organization (:organizations data)]
               [:> organization-row* {:key (dm/str (:id organization))
                                      :organization organization
                                      :plans plans
                                      :billing-url (:business-center-billing-url data)}])]
            [:div {:class (stl/css :organization-empty)}
             [:span (tr "subscription.plans.no-organizations")]
             [:> button* {:variant "secondary"
                          :type "button"
                          :on-click on-create-organization}
              (tr "subscription.plans.create-organization")]])]])]]))
