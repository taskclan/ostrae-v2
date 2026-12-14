;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.auth.taskclan
  "Email and password login against the Taskclan accounts.

  When `:taskclan-password-auth` is on, the password form does not read
  the local profile table: the credentials go to the Taskclan engine
  (`:taskclan-engine-uri`), which checks them against Taskclan Supabase
  Auth. The call carries the admin console shared key, the same one the
  Nitrate calls use. The password is only sent, never stored or logged."
  (:require
   [app.common.exceptions :as ex]
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.config :as cf]
   [app.http.client :as http]
   [app.setup :as-alias setup]
   [cuerdas.core :as str]))

(def ^:private verify-path
  "Engine route that checks an email and password."
  "api/ostrae-v2/auth/password")

(def ^:private request-timeout-ms
  10000)

(def ^:private default-retry-after-seconds
  60)

(defn enabled?
  "True when the password form takes Taskclan credentials."
  []
  (true? (cf/get :taskclan-password-auth)))

(defn- raise-unavailable
  [hint]
  (ex/raise :type :restriction
            :code :taskclan-auth-unavailable
            :hint hint))

(defn- decode-body
  [body]
  (try
    (json/decode body :key-fn json/read-kebab-key)
    (catch Throwable _
      nil)))

(defn- get-engine-response
  "Posts the credentials to the engine. Returns the response map, or
  raises `:taskclan-auth-unavailable` when the engine is not configured or
  does not answer. The request is never logged: it holds the password."
  [cfg email password]
  (let [base (cf/get :taskclan-engine-uri)
        skey (-> cfg ::setup/shared-keys :admin-console)]

    (when (or (nil? base) (nil? skey))
      (raise-unavailable "taskclan password auth is not configured"))

    (try
      (http/req cfg {:method :post
                     :uri (cf/join-uri base verify-path)
                     :version :http1.1
                     :timeout request-timeout-ms
                     :headers {"content-type" "application/json"
                               "accept" "application/json"
                               "x-shared-key" skey}
                     :body (json/encode {:email email :password password})}
                {:skip-ssrf-check? true})
      (catch Throwable cause
        (l/wrn :hint "taskclan password auth: engine is unreachable"
               :cause cause)
        (raise-unavailable "taskclan engine is unreachable")))))

(defn fetch-identity
  "Checks `email` and `password` against the Taskclan accounts. Returns
  `{:id :email :fullname}` of the account when they are right. Raises
  `:wrong-credentials` when they are not, `:account-locked` when the
  engine rate limit is spent, and `:taskclan-auth-unavailable` when the
  engine cannot answer."
  [cfg email password]
  (let [{:keys [status body]} (get-engine-response cfg email password)
        data                  (decode-body body)]
    (cond
      (and (= 200 status)
           (string? (:email data))
           (= (str/lower (:email data)) email))
      {:id       (:id data)
       :email    email
       :fullname (let [name (:name data)]
                   (if (str/blank? name) email name))}

      (and (= 401 status)
           (= "invalid_credentials" (:error data)))
      (ex/raise :type :validation
                :code :wrong-credentials)

      (= 429 status)
      (ex/raise :type :rate-limit
                :code :account-locked
                :hint "too many login attempts"
                :ttl (let [ttl (:retry-after data)]
                       (if (pos-int? ttl) ttl default-retry-after-seconds)))

      :else
      (do
        (l/err :hint "taskclan password auth: unexpected engine response"
               :status status
               :error (:error data))
        (raise-unavailable "unexpected response from the taskclan engine")))))
