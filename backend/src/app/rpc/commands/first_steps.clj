;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.rpc.commands.first-steps
  "The first-steps checklist on the dashboard.

   Taskclan's engine keeps the checklist and each person's progress
   (`../onboarding`, beside the Nitrate API, see `images`). This backend
   tells it when the profile joined and whether they have made a file,
   and passes on what the checklist's buttons do. The checklist is
   optional: when the engine has none, or can't be reached, there is
   simply nothing to show."
  (:require
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.common.schema :as sm]
   [app.common.time :as ct]
   [app.config :as cf]
   [app.db :as db]
   [app.http.client :as http]
   [app.rpc :as-alias rpc]
   [app.rpc.commands.images :as images]
   [app.rpc.doc :as-alias doc]
   [app.util.services :as sv]))

(def ^:private timeout-ms 10000)

(def ^:private schema:sync-first-steps-params
  [:map {:title "SyncFirstStepsParams"}
   [:exported {:optional true} ::sm/boolean]
   [:flow {:optional true} [::sm/text {:max 60}]]
   [:action {:optional true}
    [:map
     [:type [:enum "seen" "skip" "hide" "show"]]
     [:step {:optional true} [::sm/text {:max 60}]]]]])

(def ^:private schema:first-steps
  [:map {:title "FirstSteps"}
   [:checklist {:doc "the engine's answer as JSON, for the widget; nil when there is none"}
    [:maybe ::sm/text]]])

(def ^:private sql:file-made
  "SELECT EXISTS (
     SELECT 1
       FROM file AS f
       JOIN project AS p ON (p.id = f.project_id)
      WHERE f.deleted_at IS NULL
        AND (p.team_id = ?
             OR EXISTS (SELECT 1
                          FROM file_profile_rel AS fpr
                         WHERE fpr.file_id = f.id
                           AND fpr.profile_id = ?
                           AND fpr.is_owner IS TRUE))) AS made")

(defn- get-facts
  "When the profile joined, and what it has done."
  [pool profile-id exported]
  (let [profile (db/get pool :profile {:id profile-id})
        made    (:made (db/exec-one! pool [sql:file-made (:default-team-id profile) profile-id]))]
    {:joined-at (ct/format-inst (:created-at profile) :iso)
     :did       (cond-> []
                  made     (conj "file_made")
                  exported (conj "design_exported"))}))

(defn- get-checklist
  "The engine's checklist for this profile as JSON, or nil."
  [cfg uri key profile-id params]
  (try
    (let [{:keys [status body]}
          (http/req cfg
                    {:method :post
                     :uri uri
                     :headers {"content-type" "application/json"
                               "accept" "application/json"
                               "x-shared-key" key
                               "x-profile-id" (str profile-id)}
                     :timeout timeout-ms
                     :body (json/encode params :key-fn json/write-camel-key)}
                    {:skip-ssrf-check? true})]
      (case (int status)
        200 (some-> (json/decode body) (get "onboarding") (json/encode))
        ;; Not linked to a Taskclan account: nobody to keep progress for.
        403 nil
        (l/wrn :hint "engine did not answer with a checklist" :status status)))
    (catch Exception cause
      (l/wrn :hint "engine could not be reached for a checklist" :cause cause))))

(sv/defmethod ::sync-first-steps
  "The calling profile's first-steps checklist, after telling the engine
   what they have done."
  {::rpc/auth true
   ::doc/added "2.18"
   ::sm/params schema:sync-first-steps-params
   ::sm/result schema:first-steps}
  [{:keys [::db/pool] :as cfg} {:keys [::rpc/profile-id exported flow action]}]
  (let [uri (images/engine-uri "onboarding")
        key (images/admin-console-key cfg)]
    {:checklist (when (and uri key (contains? cf/flags :admin-console))
                  (get-checklist cfg uri key profile-id
                                 (cond-> (get-facts pool profile-id exported)
                                   (and flow action) (assoc :flow flow :action action))))}))
