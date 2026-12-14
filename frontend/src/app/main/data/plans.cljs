;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.data.plans
  "Plans on the Subscription page. A person's plan is the plan of their
  Taskclan personal workspace, bought in Ostrae; an organization's plan
  is its workspace's, managed in Business Center. The backend asks the
  Taskclan engine for both."
  (:require
   [app.common.data.macros :as dm]
   [app.main.repo :as rp]
   [app.util.i18n :refer [tr]]))

(def sales-email "sales@ostrae.ai")

(defn fetch-plans
  []
  (rp/cmd! :get-plans {}))

(defn change-plan
  "Asks for `plan`. With `confirm`, a subscriber's switch at the price
  shown (`proration-date` from its preview) happens now."
  ([plan] (change-plan plan nil))
  ([plan {:keys [confirm proration-date]}]
   (rp/cmd! :change-plan (cond-> {:plan plan}
                           (true? confirm)        (assoc :confirm true)
                           (some? proration-date) (assoc :proration-date proration-date)))))

(defn preview-plan-change
  [plan]
  (rp/cmd! :preview-plan-change {:plan plan}))

(defn fetch-billing-portal
  []
  (rp/cmd! :get-billing-portal {}))

(defn plan-card
  "The catalog entry for `plan-id`, or nil."
  [plans plan-id]
  (some #(when (= plan-id (:id %)) %) plans))

(defn plan-name
  "The display name of `plan-id`, from the catalog when it is there."
  [plans plan-id]
  (or (:name (plan-card plans plan-id))
      (case plan-id
        "kin_business" "Kin for Business"
        "free"         "Free"
        plan-id)))

(defn format-usd
  "Whole dollars without cents, otherwise two decimals: 41 → $41, 4.5 → $4.50."
  [amount]
  (when (number? amount)
    (let [negative? (neg? amount)
          amount    (js/Math.abs amount)
          text      (if (== amount (js/Math.round amount))
                      (str (js/Math.round amount))
                      (.toFixed amount 2))]
      (dm/str (when negative? "-") "$" text))))

(defn direction
  "How `plan-id` compares with `current-id` in the catalog order:
  :upgrade, :downgrade or :current."
  [plans current-id plan-id]
  (let [rank (fn [id] (or (some (fn [[i p]] (when (= id (:id p)) i))
                                (map-indexed vector plans))
                          -1))
        a    (rank current-id)
        b    (rank plan-id)]
    (cond
      (= a b) :current
      (> b a) :upgrade
      :else   :downgrade)))

(defn refusal-message
  "What to tell the person when a plan request was refused. `error` is
  the data of the backend error."
  [{:keys [code reason]}]
  (if (= code :plan-change-refused)
    (case reason
      :payment-failed  (tr "subscription.plans.error.payment-failed")
      :past-due        (tr "subscription.plans.error.past-due")
      :not-switchable  (tr "subscription.plans.error.not-switchable")
      :no-subscription (tr "subscription.plans.error.no-subscription")
      (tr "subscription.plans.error.refused"))
    (tr "subscription.plans.error.unavailable")))

(defn return-toast
  "The message for coming back from Checkout or the billing portal:
  `?plan=success|cancel` on the Subscription page."
  [plan-param]
  (case plan-param
    "success" [:success (tr "subscription.plans.checkout-success")]
    "cancel"  [:info (tr "subscription.plans.checkout-cancelled")]
    nil))
