;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.rpc.commands.templates
  "Team templates: boards a team saved to start new designs from. A
  template keeps the board as the workspace clipboard encodes it, so
  using one is a paste into the open file."
  (:require
   [app.common.schema :as sm]
   [app.common.uuid :as uuid]
   [app.db :as db]
   [app.loggers.audit :as-alias audit]
   [app.rpc :as-alias rpc]
   [app.rpc.commands.teams :as teams]
   [app.rpc.doc :as-alias doc]
   [app.rpc.helpers :as rph]
   [app.util.services :as sv])
  (:import
   java.nio.charset.StandardCharsets))

(set! *warn-on-reflection* true)

(def ^:private max-data-length
  "Encoded board size cap. Images travel inlined, so allow a few photos."
  (* 20 1024 1024))

(def ^:private max-thumbnail-length
  (* 512 1024))

(def valid-categories
  #{"flyer" "poster" "invitation" "social" "banner" "card" "stationery"
    "presentation" "other"})

(defn- decode-data
  [^bytes data]
  (String. data StandardCharsets/UTF_8))

(defn- encode-data
  ^bytes [^String data]
  (.getBytes data StandardCharsets/UTF_8))

;; --- QUERY: Get team templates

(def ^:private sql:get-team-templates
  "SELECT id, team_id, profile_id, created_at, name, category,
          width, height, thumbnail
     FROM team_template
    WHERE team_id = ?
    ORDER BY created_at DESC")

(def ^:private schema:get-team-templates
  [:map {:title "get-team-templates"}
   [:team-id ::sm/uuid]])

(sv/defmethod ::get-team-templates
  "List the templates of a team, without their board data."
  {::doc/added "2.20"
   ::sm/params schema:get-team-templates}
  [{:keys [::db/pool] :as cfg} {:keys [::rpc/profile-id team-id]}]
  (teams/check-read-permissions! cfg profile-id team-id)
  (db/exec! pool [sql:get-team-templates team-id]))

;; --- QUERY: Get team template

(def ^:private schema:get-team-template
  [:map {:title "get-team-template"}
   [:id ::sm/uuid]])

(sv/defmethod ::get-team-template
  "Return one template with its board data, ready to paste."
  {::doc/added "2.20"
   ::sm/params schema:get-team-template}
  [{:keys [::db/pool] :as cfg} {:keys [::rpc/profile-id id]}]
  (let [template (db/get pool :team-template {:id id})]
    (teams/check-read-permissions! cfg profile-id (:team-id template))
    (update template :data decode-data)))

;; --- MUTATION: Create team template

(def ^:private schema:create-team-template
  [:map {:title "create-team-template"}
   [:team-id ::sm/uuid]
   [:name [::sm/text {:max 250}]]
   [:category [::sm/one-of {:format "string"} valid-categories]]
   [:width [::sm/number {:min 1}]]
   [:height [::sm/number {:min 1}]]
   [:thumbnail {:optional true} [:maybe [::sm/text {:max max-thumbnail-length}]]]
   [:data [::sm/text {:max max-data-length}]]])

(sv/defmethod ::create-team-template
  "Save a board, encoded as the workspace clipboard does, as a team
  template."
  {::doc/added "2.20"
   ::sm/params schema:create-team-template}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id team-id name category width height thumbnail data]}]
  (teams/check-edition-permissions! cfg profile-id team-id)
  (let [template (db/insert! pool :team-template
                             {:id (uuid/next)
                              :team-id team-id
                              :profile-id profile-id
                              :name name
                              :category category
                              :width width
                              :height height
                              :thumbnail thumbnail
                              :data (encode-data data)})]
    (rph/with-meta (dissoc template :data)
      {::audit/props {:team-id team-id}})))

;; --- MUTATION: Delete team template

(def ^:private schema:delete-team-template
  [:map {:title "delete-team-template"}
   [:id ::sm/uuid]])

(sv/defmethod ::delete-team-template
  {::doc/added "2.20"
   ::sm/params schema:delete-team-template
   ::db/transaction true}
  [{:keys [::db/conn] :as cfg} {:keys [::rpc/profile-id id]}]
  (let [template (db/get conn :team-template {:id id}
                         {::db/columns [:id :team-id]})]
    (teams/check-edition-permissions! cfg profile-id (:team-id template))
    (db/delete! conn :team-template {:id id})
    (rph/with-meta (rph/wrap)
      {::audit/props {:team-id (:team-id template)}})))
