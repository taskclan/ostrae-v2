;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.ui.support-chat
  "The Zendesk messaging widget: the chat launcher in the bottom-right
  corner. It is the widget of the Taskclan site, so its colours, texts
  and answers are set in the Zendesk admin center and not here.

  Without `cf/zendesk-widget-key` nothing is requested from Zendesk."
  (:require
   [app.common.uri :as u]
   [app.config :as cf]
   [app.util.dom :as dom]
   [app.util.globals :refer [global]]
   [app.util.object :as obj]
   [app.util.timers :as ts]
   [beicon.v2.core :as rx]
   [rumext.v2 :as mf]))

(def ^:private snippet-id
  "Zendesk finds its own script, and the key in it, by this id."
  "ze-snippet")

(def ^:private snippet-uri
  "https://static.zdassets.com/ekr/snippet.js")

(def ^:private screens
  "Screens that show the launcher. Any other screen does not: it would
  cover the tools of the editor and the viewer, and the rest are either
  rendered without a user or left within a moment."
  #{:auth-login
    :auth-register
    :auth-register-success
    :auth-recovery-request
    :settings-profile
    :settings-password
    :settings-feedback
    :settings-options
    :settings-subscription
    :settings-integrations
    :settings-notifications
    :settings-shortcuts
    :dashboard-members
    :dashboard-invitations
    :dashboard-webhooks
    :dashboard-settings
    :dashboard-recent
    :dashboard-search
    :dashboard-fonts
    :dashboard-font-providers
    :dashboard-libraries
    :dashboard-files
    :dashboard-deleted})

(defn available?
  "True when `route` shows the launcher. The widget sends the address of
  the page to Zendesk, so a page with a token in it never does."
  [route]
  (let [params (get-in route [:params :query])]
    (and (contains? screens (get-in route [:data :name]))
         (not (contains? params :token))
         (not (contains? params :invitation-token)))))

;; The widget outlives the component: once loaded, its script can only be
;; told to hide. This is the state the script has to take when it loads.
(defonce ^:private visible* (atom false))

(defn- sync-visibility
  []
  (when-let [ze (obj/get global "zE")]
    (ze "messenger" (if @visible* "show" "hide"))))

(defn- load-snippet
  [widget-key]
  (let [script (dom/create-element "script")]
    (obj/set! script "id" snippet-id)
    (obj/set! script "async" true)
    (obj/set! script "src" (str snippet-uri "?" (u/map->query-string {:key widget-key})))
    (.addEventListener ^js script "load" sync-visibility)
    (dom/append-child! (dom/get-body) script)))

(mf/defc support-chat*
  "Shows the launcher on the screens that have room for it, and hides it
  on the others. The script loads once, when the browser is idle."
  [{:keys [route]}]
  (let [widget-key cf/zendesk-widget-key
        visible    (and (some? widget-key) (available? route))]
    (mf/with-effect [visible]
      (when visible
        (reset! visible* true)
        (sync-visibility)
        (fn []
          (reset! visible* false)
          (sync-visibility))))

    (mf/with-effect [visible widget-key]
      (when (and visible (nil? (dom/get-element snippet-id)))
        (let [pending (ts/schedule-on-idle #(load-snippet widget-key))]
          #(rx/dispose! pending))))

    nil))
