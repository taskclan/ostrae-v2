;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.nitrate-test
  (:require
   [app.common.json :as json]
   [app.config :as cf]
   [app.http.client :as http]
   [app.nitrate]
   [app.rpc :as-alias rpc]
   [app.setup :as-alias setup]
   [clojure.test :as t]))

(def ^:private generate-nitrate-uri
  (ns-resolve 'app.nitrate 'generate-nitrate-uri))

(t/deftest generate-nitrate-uri-test
  (binding [cf/config (assoc cf/config
                             :admin-console-uri
                             "http://ac.example/admin-console")]
    (doseq [[label segments expected]
            [["single segment"
              ["api/connectivity"]
              "http://ac.example/admin-console/api/connectivity"]
             ["resource identifier as the final segment"
              ["api/teams/" "team-id"]
              "http://ac.example/admin-console/api/teams/team-id"]
             ["nested team membership path"
              ["api/teams/" "team-id/" "users/" "profile-id"]
              "http://ac.example/admin-console/api/teams/team-id/users/profile-id"]
             ["nested organization membership path"
              ["api/organizations/" "organization-id/" "members/" "profile-id"]
              "http://ac.example/admin-console/api/organizations/organization-id/members/profile-id"]
             ["organization action path"
              ["api/organizations/" "organization-id/" "add-team"]
              "http://ac.example/admin-console/api/organizations/organization-id/add-team"]
             ["user action path"
              ["api/users/" "profile-id/" "cleanup-after-deletion"]
              "http://ac.example/admin-console/api/users/profile-id/cleanup-after-deletion"]
             ["team action path"
              ["api/teams/" "team-id/" "sso"]
              "http://ac.example/admin-console/api/teams/team-id/sso"]]]
      (t/testing label
        (t/is (= expected (apply generate-nitrate-uri segments)))))))

(def ^:private create-organization-api
  (ns-resolve 'app.nitrate 'create-organization-api))

(defn- create-organization
  "Calls `create-organization-api` with Nitrate answering as `answer`
  does; the result or exception, and the requests sent."
  [answer]
  (let [sent (atom [])]
    (binding [cf/config (assoc cf/config :admin-console-uri "http://ac.example/admin-console")]
      (with-redefs [http/req (fn [_ request _]
                               (swap! sent conj request)
                               (answer))]
        {:result (try
                   (create-organization-api {::setup/shared-keys {:admin-console "key"}}
                                            {::rpc/profile-id #uuid "c0000000-0000-4000-8000-000000000001"
                                             :name "Studio North"})
                   (catch Exception cause cause))
         :sent @sent}))))

(t/deftest create-organization-sends-the-name-for-the-acting-profile
  (let [org {:id "a0000000-0000-4000-8000-00000000000a"
             :name "Studio North"
             :slug "studio-north"
             :ownerId "c0000000-0000-4000-8000-000000000001"
             :avatarBgUrl "http://localhost:3449/x.png"}
        {:keys [result sent]} (create-organization
                               (constantly {:status 200 :body (json/encode org)}))
        request (first sent)]
    (t/is (= #uuid "a0000000-0000-4000-8000-00000000000a" (:id result)))
    (t/is (= "http://ac.example/admin-console/api/organizations" (:uri request)))
    (t/is (= "c0000000-0000-4000-8000-000000000001" (get-in request [:headers "x-profile-id"])))
    (t/is (= {:name "Studio North"} (json/decode (:body request) :key-fn keyword)))))

(t/deftest create-organization-is-sent-once
  (t/testing "a refusal raises with its status"
    (let [{:keys [result sent]} (create-organization (constantly {:status 409 :body "{}"}))]
      (t/is (= 1 (count sent)))
      (t/is (= {:type :nitrate-http-error :status 409}
               (select-keys (ex-data result) [:type :status])))))
  (t/testing "a lost connection is not sent again"
    (let [{:keys [result sent]} (create-organization
                                 #(throw (java.net.ConnectException. "refused")))]
      (t/is (= 1 (count sent)))
      (t/is (= :nitrate-unavailable (:type (ex-data result)))))))
