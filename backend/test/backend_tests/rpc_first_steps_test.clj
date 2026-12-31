;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns backend-tests.rpc-first-steps-test
  (:require
   [app.common.json :as json]
   [app.config :as cf]
   [app.http.client :as http]
   [app.nitrate :as nitrate]
   [app.rpc :as-alias rpc]
   [app.rpc.commands.images :as images]
   [backend-tests.helpers :as th]
   [clojure.test :as t]))

(t/use-fixtures :once (t/compose-fixtures
                       (partial th/init-config [:enable-admin-console])
                       th/init-system))

(t/use-fixtures :each th/database-reset)

(def ^:private checklist
  {"flow"     {"key" "first-design" "title" "Make your first design" "tours" {"new-look" []}}
   "progress" {"done" ["file"] "skipped" [] "hidden" false}})

(defn- create-profile
  [n]
  (with-redefs [nitrate/call (constantly nil)]
    (th/create-profile* n {:is-active true})))

(defn- sync-first-steps
  "Calls the RPC against a fake engine that runs `answer`; returns the
   outcome and the requests the engine saw."
  [profile params answer & {:keys [key] :or {key "shared-key"}}]
  (let [requests (atom [])
        real-get @#'cf/get]
    (with-redefs [cf/get (fn
                           ([k] (if (= k :admin-console-uri) "https://engine.test/api/ostrae-v2/nitrate/" (real-get k)))
                           ([k default] (if (= k :admin-console-uri) "https://engine.test/api/ostrae-v2/nitrate/" (real-get k default))))
                  images/admin-console-key (constantly key)
                  http/req (fn [_ request _]
                             (swap! requests conj request)
                             (answer))]
      {:out  (th/command! (merge {::th/type :sync-first-steps ::rpc/profile-id (:id profile)} params))
       :sent (mapv #(json/decode (:body %) :key-fn keyword) @requests)
       :requests @requests})))

(defn- found
  []
  {:status 200 :body (json/encode {"onboarding" checklist})})

(t/deftest passes-the-engine-checklist-on-unchanged
  (let [profile (create-profile 1)
        {:keys [out sent requests]} (sync-first-steps profile {} found)]
    (t/is (th/success? out))
    (t/is (= checklist (json/decode (get-in out [:result :checklist]))))
    (t/is (= "https://engine.test/api/ostrae-v2/onboarding" (str (:uri (first requests)))))
    (t/is (= "shared-key" (get-in (first requests) [:headers "x-shared-key"])))
    (t/is (= (str (:id profile)) (get-in (first requests) [:headers "x-profile-id"])))
    (t/is (= #{:joinedAt :did} (set (keys (first sent)))))
    (t/is (re-matches #"\d{4}-\d\d-\d\dT[\d:.]+Z" (:joinedAt (first sent))))
    (t/is (= [] (:did (first sent))))))

(t/deftest reports-a-file-the-profile-made
  (let [profile (create-profile 1)
        _       (th/create-file* 1 {:profile-id (:id profile) :project-id (:default-project-id profile)})
        {:keys [sent]} (sync-first-steps profile {} found)]
    (t/is (= ["file_made"] (:did (first sent))))))

(t/deftest does-not-report-a-file-someone-else-made
  (let [profile (create-profile 1)
        other   (create-profile 2)
        _       (th/create-file* 1 {:profile-id (:id other) :project-id (:default-project-id other)})
        {:keys [sent]} (sync-first-steps profile {} found)]
    (t/is (= [] (:did (first sent))))))

(t/deftest reports-an-export-and-a-button
  (let [profile (create-profile 1)
        {:keys [sent]} (sync-first-steps profile {:exported true :flow "first-design" :action {:type "seen" :step "look"}} found)]
    (t/is (= {:did ["design_exported"] :flow "first-design" :action {:type "seen" :step "look"}}
             (dissoc (first sent) :joinedAt)))))

(t/deftest has-nothing-to-show-when-the-engine-has-no-checklist
  (let [{:keys [out]} (sync-first-steps (create-profile 1) {} (constantly {:status 200 :body (json/encode {"onboarding" nil})}))]
    (t/is (= {:checklist nil} (:result out)))))

(t/deftest has-nothing-to-show-for-an-unlinked-profile
  (let [{:keys [out]} (sync-first-steps (create-profile 1) {} (constantly {:status 403 :body "{}"}))]
    (t/is (= {:checklist nil} (:result out)))))

(t/deftest has-nothing-to-show-when-the-engine-fails
  (let [{:keys [out]} (sync-first-steps (create-profile 1) {} (constantly {:status 500 :body "oops"}))]
    (t/is (= {:checklist nil} (:result out)))))

(t/deftest has-nothing-to-show-when-the-engine-is-unreachable
  (let [{:keys [out]} (sync-first-steps (create-profile 1) {} #(throw (java.io.IOException. "down")))]
    (t/is (= {:checklist nil} (:result out)))))

(t/deftest asks-nobody-without-the-admin-console
  (let [{:keys [out requests]} (sync-first-steps (create-profile 1) {} found :key nil)]
    (t/is (= {:checklist nil} (:result out)))
    (t/is (empty? requests))))
