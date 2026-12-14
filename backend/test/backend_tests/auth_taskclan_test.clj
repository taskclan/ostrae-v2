;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns backend-tests.auth-taskclan-test
  (:require
   [app.auth.taskclan :as taskclan]
   [app.common.flags :as flags]
   [app.common.json :as json]
   [app.config :as cf]
   [app.http.client :as http]
   [app.setup :as-alias setup]
   [backend-tests.helpers :as th]
   [clojure.test :as t]))

(t/use-fixtures :once th/state-init)
(t/use-fixtures :each th/database-reset)

(def ^:private engine-uri "http://engine.test:9120")
(def ^:private shared-key "test-shared-key")
(def ^:private password "Taskclan-secret-1")

(def ^:private engine-cfg
  {::setup/shared-keys {:admin-console shared-key}})

(def ^:private taskclan-config
  (assoc cf/config
         :taskclan-password-auth true
         :taskclan-engine-uri engine-uri))

(defn- engine-reply
  [status body]
  (fn [_ _ _]
    {:status status
     :body   (json/encode body)}))

;; ---- fetch-identity

(t/deftest fetch-identity-sends-credentials-with-the-shared-key
  (let [seen (atom nil)]
    (with-redefs [cf/config taskclan-config
                  http/req  (fn [_ request opts]
                              (reset! seen {:request request :opts opts})
                              {:status 200
                               :body   (json/encode {:id "u-1"
                                                     :email "ada@example.com"
                                                     :name "Ada Lovelace"})})]
      (let [out (taskclan/fetch-identity engine-cfg "ada@example.com" password)
            {:keys [request opts]} @seen]
        (t/is (= {:id "u-1" :email "ada@example.com" :fullname "Ada Lovelace"} out))
        (t/is (= :post (:method request)))
        (t/is (= "http://engine.test:9120/api/ostrae-v2/auth/password" (:uri request)))
        (t/is (= shared-key (get-in request [:headers "x-shared-key"])))
        (t/is (= :http1.1 (:version request)))
        (t/is (= {:email "ada@example.com" :password password}
                 (json/decode (:body request) :key-fn keyword)))
        (t/is (true? (:skip-ssrf-check? opts)))))))

(t/deftest fetch-identity-falls-back-to-the-email-without-a-name
  (with-redefs [cf/config taskclan-config
                http/req  (engine-reply 200 {:id "u-1" :email "ada@example.com"})]
    (t/is (= "ada@example.com"
             (:fullname (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

(t/deftest fetch-identity-wrong-credentials
  (with-redefs [cf/config taskclan-config
                http/req  (engine-reply 401 {:error "invalid_credentials"})]
    (let [out (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" "nope"))]
      (t/is (th/ex-of-type? (:error out) :validation))
      (t/is (th/ex-of-code? (:error out) :wrong-credentials)))))

(t/deftest fetch-identity-rate-limited
  (with-redefs [cf/config taskclan-config
                http/req  (engine-reply 429 {:error "too_many_attempts" :retryAfter 42})]
    (let [out (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" "nope"))]
      (t/is (th/ex-of-type? (:error out) :rate-limit))
      (t/is (th/ex-of-code? (:error out) :account-locked))
      (t/is (= 42 (:ttl (ex-data (:error out))))))))

(t/deftest fetch-identity-unavailable-cases
  (let [unavailable? (fn [out]
                       (and (th/ex-of-type? (:error out) :restriction)
                            (th/ex-of-code? (:error out) :taskclan-auth-unavailable)))]
    (t/testing "the shared key is refused (a configuration error, not a wrong password)"
      (with-redefs [cf/config taskclan-config
                    http/req  (engine-reply 401 {:error "unauthorized"})]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "the engine fails"
      (with-redefs [cf/config taskclan-config
                    http/req  (engine-reply 502 {:error "auth_unavailable"})]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "the engine is unreachable"
      (with-redefs [cf/config taskclan-config
                    http/req  (fn [_ _ _] (throw (java.net.ConnectException. "refused")))]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "the engine answers someone else's email"
      (with-redefs [cf/config taskclan-config
                    http/req  (engine-reply 200 {:id "u-2" :email "eve@example.com" :name "Eve"})]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "the engine answers something that is not JSON"
      (with-redefs [cf/config taskclan-config
                    http/req  (fn [_ _ _] {:status 200 :body "<html>"})]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "no engine URI"
      (with-redefs [cf/config (dissoc taskclan-config :taskclan-engine-uri)
                    http/req  (fn [& _] (throw (ex-info "must not be called" {})))]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity engine-cfg "ada@example.com" password))))))

    (t/testing "no shared key"
      (with-redefs [cf/config taskclan-config
                    http/req  (fn [& _] (throw (ex-info "must not be called" {})))]
        (t/is (unavailable? (th/try-on! (taskclan/fetch-identity {::setup/shared-keys {}} "ada@example.com" password))))))))

;; ---- login-with-password with the flag on

(defn- login!
  [email]
  (th/command! {::th/type :login-with-password
                :email email
                :password password}))

(defn- local-password
  [email]
  (:password (th/db-get :profile {:email email})))

(t/deftest login-flag-off-keeps-the-local-password-path
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                taskclan/fetch-identity (fn [& _] (throw (ex-info "must not be called" {})))]
    (let [profile (th/create-profile* 300 {:is-active true})
          good    (th/command! {::th/type :login-with-password
                                :email (:email profile)
                                :password "Test123!"})
          bad     (th/command! {::th/type :login-with-password
                                :email (:email profile)
                                :password password})]
      (t/is (nil? (:error good)))
      (t/is (th/ex-of-code? (:error bad) :wrong-credentials)))))

(t/deftest login-with-taskclan-logs-in-an-existing-profile
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config]
    (let [profile (th/create-profile* 301 {:is-active true})
          before  (local-password (:email profile))
          seen    (atom nil)]
      (with-redefs [taskclan/fetch-identity (fn [_ email pwd]
                                              (reset! seen [email pwd])
                                              {:id "u-1" :email email :fullname "Taskclan Name"})]
        (let [out (login! (:email profile))]
          (t/is (nil? (:error out)))
          (t/is (= (:id profile) (-> out :result :id)))
          (t/is (= [(:email profile) password] @seen))))
      (t/testing "the Taskclan password is not stored and the local one is not read"
        (t/is (= before (local-password (:email profile))))))))

(t/deftest login-with-taskclan-ignores-the-local-password
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config
                taskclan/fetch-identity (fn [& _] (throw (ex-info "wrong"
                                                                  {:type :validation
                                                                   :code :wrong-credentials})))]
    (let [profile (th/create-profile* 302 {:is-active true})
          out     (th/command! {::th/type :login-with-password
                                :email (:email profile)
                                :password "Test123!"})]
      (t/is (th/ex-of-code? (:error out) :wrong-credentials)))))

(t/deftest login-with-taskclan-creates-a-profile
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config
                taskclan/fetch-identity (fn [_ email _]
                                          {:id "u-9" :email email :fullname "New Person"})]
    (let [out     (login! "New.Person@Example.com")
          profile (th/db-get :profile {:email "new.person@example.com"})]
      (t/is (nil? (:error out)))
      (t/is (= "New Person" (:fullname profile)))
      (t/is (true? (:is-active profile)))
      (t/is (= "oidc" (:auth-backend profile)))
      (t/testing "no local password is made up from the Taskclan one"
        (t/is (= "!" (:password profile))))
      (t/testing "the new profile has a default team"
        (t/is (some? (:default-team-id profile))))
      (t/is (= (:id profile) (-> out :result :id))))))

(t/deftest login-with-taskclan-respects-the-registration-gate
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console :disable-registration])
                cf/config        taskclan-config
                taskclan/fetch-identity (fn [_ email _]
                                          {:id "u-9" :email email :fullname "New Person"})]
    (let [out (login! "new.person@example.com")]
      (t/is (th/ex-of-code? (:error out) :registration-disabled))
      (t/is (nil? (th/db-get :profile {:email "new.person@example.com"}))))))

(t/deftest login-with-taskclan-activates-an-inactive-profile
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config
                taskclan/fetch-identity (fn [_ email _]
                                          {:id "u-1" :email email :fullname "Someone"})]
    (let [profile (th/create-profile* 303 {:is-active false})
          out     (login! (:email profile))]
      (t/is (nil? (:error out)))
      (t/is (true? (:is-active (th/db-get :profile {:id (:id profile)})))))))

(t/deftest login-with-taskclan-refuses-a-blocked-profile
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config
                taskclan/fetch-identity (fn [_ email _]
                                          {:id "u-1" :email email :fullname "Someone"})]
    (let [profile (th/create-profile* 304 {:is-active true})
          _       (th/db-update! :profile {:is-blocked true} {:id (:id profile)})
          out     (login! (:email profile))]
      (t/is (th/ex-of-type? (:error out) :restriction))
      (t/is (th/ex-of-code? (:error out) :profile-blocked)))))

(t/deftest login-with-taskclan-reports-an-unavailable-engine
  (with-redefs [app.config/flags (flags/parse flags/default [:disable-admin-console])
                cf/config        taskclan-config
                http/req         (fn [_ _ _] (throw (java.net.ConnectException. "refused")))]
    (let [out (login! "ada@example.com")]
      (t/is (th/ex-of-code? (:error out) :taskclan-auth-unavailable))
      (t/is (nil? (th/db-get :profile {:email "ada@example.com"}))))))
