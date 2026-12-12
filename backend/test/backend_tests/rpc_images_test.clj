;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns backend-tests.rpc-images-test
  (:require
   [app.common.json :as json]
   [app.config :as cf]
   [app.http.client :as http]
   [app.nitrate :as nitrate]
   [app.rpc :as-alias rpc]
   [app.rpc.commands.images :as images]
   [app.storage :as sto]
   [backend-tests.helpers :as th]
   [clojure.test :as t]
   [cuerdas.core :as str]))

(t/use-fixtures :once (t/compose-fixtures
                       (partial th/init-config [:enable-admin-console])
                       th/init-system))

(t/use-fixtures :each th/database-reset)

(def ^:private engine "https://engine.test/api/ostrae-v2/nitrate/")

(def ^:private image
  {:image "/9j/4AAQ"
   :contentType "image/jpeg"
   :width 1024
   :height 1024
   :model "@cf/black-forest-labs/flux-2-klein-4b"
   :credits 6})

(defn- generate!
  "Runs generate-image against a fake engine answering `status` and
   `body`; returns the RPC outcome and the requests the engine saw."
  [params status body & {:keys [uri key n] :or {uri engine key "shared-key" n 1}}]
  (let [profile  (with-redefs [nitrate/call (constantly nil)]
                   (th/create-profile* n {:is-active true}))
        requests (atom [])
        real-get @#'cf/get]
    (with-redefs [cf/get (fn
                           ([k] (if (= k :admin-console-uri) uri (real-get k)))
                           ([k default] (if (= k :admin-console-uri) uri (real-get k default))))
                  images/admin-console-key (constantly key)
                  http/req (fn [_ request _]
                             (swap! requests conj request)
                             {:status status :body (json/encode body)})]
      {:out (th/command! (merge {::th/type :generate-image
                                 ::rpc/profile-id (:id profile)}
                                params))
       :profile profile
       :requests @requests})))

(def ^:private good {:prompt "An orange soda bottle on a concrete ledge" :width 1024 :height 1024})

(t/deftest images-uri-sits-beside-the-nitrate-api
  (doseq [base ["https://engine.test/api/ostrae-v2/nitrate/"
                "https://engine.test/api/ostrae-v2/nitrate"]]
    (with-redefs [cf/get (fn ([_] base) ([_ _] base))]
      (t/is (= "https://engine.test/api/ostrae-v2/images" (images/images-uri))))))

(t/deftest generate-image-returns-the-engine-image
  (let [{:keys [out profile requests]} (generate! good 200 image)
        request (first requests)
        sent    (json/decode (:body request) :key-fn keyword)]
    (t/is (th/success? out))
    (t/is (= {:image "/9j/4AAQ" :content-type "image/jpeg" :width 1024 :height 1024
              :model "@cf/black-forest-labs/flux-2-klein-4b" :credits 6}
             (:result out)))
    (t/is (= 1 (count requests)))
    (t/is (= "https://engine.test/api/ostrae-v2/images" (str (:uri request))))
    (t/is (= "shared-key" (get-in request [:headers "x-shared-key"])))
    (t/is (= (str (:id profile)) (get-in request [:headers "x-profile-id"])))
    (t/is (= "An orange soda bottle on a concrete ledge" (:prompt sent)))
    (t/is (= #{:prompt :width :height :requestId} (set (keys sent))))
    (t/is (string? (:requestId sent)))))

(t/deftest generate-image-reports-missing-credits
  (let [{:keys [out]} (generate! good 402 {:error "insufficient_credits" :credits 6})]
    (t/is (not (th/success? out)))
    (t/is (= :restriction (th/ex-type (:error out))))
    (t/is (= :insufficient-credits (th/ex-code (:error out))))
    (t/is (= 6 (:credits (ex-data (:error out)))))))

(t/deftest generate-image-reports-an-unlinked-profile
  (let [{:keys [out]} (generate! good 403 {:error "no_taskclan_account"})]
    (t/is (= :no-taskclan-account (th/ex-code (:error out))))))

(t/deftest generate-image-reports-an-engine-failure
  (let [{:keys [out]} (generate! good 502 {:error "generation_failed"})]
    (t/is (= :internal (th/ex-type (:error out))))
    (t/is (= :image-generation-failed (th/ex-code (:error out))))))

(t/deftest generate-image-checks-the-request-before-calling-the-engine
  (doseq [[n params] (map-indexed vector [(assoc good :width 1000)
                                          (assoc good :height 4096)
                                          (assoc good :prompt "")])]
    (let [{:keys [out requests]} (generate! params 200 image :n (inc n))]
      (t/is (= :validation (th/ex-type (:error out))) (pr-str params))
      (t/is (empty? requests)))))

(t/deftest generate-image-needs-the-admin-console
  (let [{:keys [out requests]} (generate! good 200 image :key nil)]
    (t/is (= :nitrate-not-configured (th/ex-type (:error out))))
    (t/is (empty? requests))))

;; ── Videos ──────────────────────────────────────────────────────────────

(def ^:private clip-url "https://cdn.example.test/clips/abc.mp4?X-Tos-Signature=x")

(def ^:private clip
  {:url clip-url
   :duration 5
   :resolution "720p"
   :aspectRatio "9:16"
   :audio true
   :model "bytedance/seedance-1.5-pro"
   :credits 1236})

(def ^:private mp4
  "The first bytes of an MP4 (an `ftyp` box) and some padding."
  (byte-array (concat [0 0 0 24 102 116 121 112 105 115 111 109] (repeat 500 7))))

(def ^:private good-video {:prompt "A lime can on marble, slow push-in" :duration 5})

(defn- video!
  [params status body & {:keys [n download refund-status] :or {n 1 refund-status 200}}]
  (let [profile  (with-redefs [nitrate/call (constantly nil)]
                   (th/create-profile* n {:is-active true}))
        requests (atom [])
        download (or download
                     (fn [] {:status 200
                             :headers {"content-type" "video/mp4" "content-length" (str (alength mp4))}
                             :body (java.io.ByteArrayInputStream. mp4)}))
        real-get @#'cf/get]
    (with-redefs [cf/get (fn
                           ([k] (if (= k :admin-console-uri) engine (real-get k)))
                           ([k default] (if (= k :admin-console-uri) engine (real-get k default))))
                  images/admin-console-key (constantly "shared-key")
                  http/req (fn [_ request opts]
                             (swap! requests conj (assoc request ::opts opts))
                             (cond
                               (= :get (:method request))
                               (download)

                               (str/ends-with? (str (:uri request)) "/videos/refund")
                               {:status refund-status :body (json/encode {:refunded 1236})}

                               :else
                               {:status status :body (json/encode body)}))]
      {:out (th/command! (merge {::th/type :generate-video
                                 ::rpc/profile-id (:id profile)}
                                params))
       :profile profile
       :requests @requests})))

(t/deftest generate-video-keeps-a-copy-of-the-clip
  (let [image "data:image/png;base64,iVBORw0KGgo="
        {:keys [out requests profile]} (video! (assoc good-video
                                                      :resolution "720p" :aspect-ratio "9:16" :audio true
                                                      :image image)
                                               200 clip)
        [engine-req clip-req] requests
        sent    (json/decode (:body engine-req) :key-fn keyword)
        result  (:result out)
        storage (:app.storage/storage th/*system*)
        object  (sto/get-object storage (:id result))]
    (t/is (th/success? out))
    (t/is (= {:duration 5 :resolution "720p" :aspect-ratio "9:16" :audio true
              :model "bytedance/seedance-1.5-pro" :credits 1236 :size (alength mp4)}
             (select-keys result [:duration :resolution :aspect-ratio :audio :model :credits :size])))
    (t/testing "the provider's signed URL stays on the server"
      (t/is (not (contains? result :url))))
    (t/testing "the engine call"
      (t/is (= "https://engine.test/api/ostrae-v2/videos" (str (:uri engine-req))))
      (t/is (= 360000 (:timeout engine-req)))
      (t/is (= {:prompt "A lime can on marble, slow push-in" :duration 5 :resolution "720p"
                :aspectRatio "9:16" :audio true :image image}
               (dissoc sent :requestId))))
    (t/testing "the clip is fetched with the SSRF check on"
      (t/is (= clip-url (:uri clip-req)))
      (t/is (not (:skip-ssrf-check? (::opts clip-req)))))
    (t/testing "stored as an owner-only tempfile object"
      (t/is (some? object))
      (t/is (= "tempfile" (:bucket (meta object))))
      (t/is (= (:id profile) (:profile-id (meta object))))
      (t/is (= "video/mp4" (:content-type (meta object))))
      (t/is (= (seq mp4) (seq (sto/get-object-bytes storage object))))
      (t/is (re-find #"/assets/by-id/" (:uri result)))
      (t/is (inst? (:expires-at result))))))

(t/deftest generate-video-retries-a-failed-download-once
  (let [tries (atom 0)
        {:keys [out]} (video! good-video 200 clip
                              :download (fn []
                                          (if (= 1 (swap! tries inc))
                                            {:status 503 :headers {} :body nil}
                                            {:status 200
                                             :headers {"content-type" "video/mp4" "content-length" (str (alength mp4))}
                                             :body (java.io.ByteArrayInputStream. mp4)})))]
    (t/is (th/success? out))
    (t/is (= 2 @tries))))

(defn- refund-requests
  [requests]
  (filter #(str/ends-with? (str (:uri %)) "/videos/refund") requests))

(t/deftest generate-video-refunds-a-clip-it-could-not-keep
  (let [{:keys [out requests]} (video! good-video 200 clip
                                       :download (fn [] {:status 503 :headers {} :body nil}))
        [engine-req] requests
        refunds (refund-requests requests)
        sent    (json/decode (:body (first refunds)) :key-fn keyword)]
    (t/is (= :video-download-failed (th/ex-code (:error out))))
    (t/is (true? (:refunded (ex-data (:error out)))))
    (t/is (= 1 (count refunds)))
    (t/testing "the refund names the clip's own request and what it cost"
      (t/is (= (:requestId (json/decode (:body engine-req) :key-fn keyword)) (:requestId sent)))
      (t/is (= 1236 (:credits sent)))
      (t/is (= "https://engine.test/api/ostrae-v2/videos/refund" (str (:uri (first refunds)))))
      (t/is (= "shared-key" (get-in (first refunds) [:headers "x-shared-key"]))))))

(t/deftest generate-video-says-when-the-refund-failed-too
  (let [{:keys [out requests]} (video! good-video 200 clip
                                       :refund-status 503
                                       :download (fn [] {:status 503 :headers {} :body nil}))]
    (t/is (= :video-download-failed (th/ex-code (:error out))))
    (t/is (false? (:refunded (ex-data (:error out)))))
    (t/testing "the refund is tried twice"
      (t/is (= 2 (count (refund-requests requests)))))))

(t/deftest generate-video-rejects-what-is-not-an-mp4
  (doseq [[n download] (map-indexed vector
                                    [(fn [] {:status 404 :headers {} :body nil})
                                     (fn [] {:status 200 :headers {"content-type" "text/html" "content-length" "10"}
                                             :body (java.io.ByteArrayInputStream. (byte-array 10))})
                                     (fn [] {:status 200 :headers {"content-type" "video/mp4"}
                                             :body (java.io.ByteArrayInputStream. mp4)})])]
    (let [{:keys [out]} (video! good-video 200 clip :n (inc n) :download download)]
      (t/is (= :video-download-failed (th/ex-code (:error out)))))))

(t/deftest generate-video-reports-missing-credits
  (let [{:keys [out requests]} (video! good-video 402 {:error "insufficient_credits" :credits 1236})]
    (t/is (= :insufficient-credits (th/ex-code (:error out))))
    (t/is (= 1236 (:credits (ex-data (:error out)))))
    (t/is (= 1 (count requests)))))

(t/deftest generate-video-reports-an-engine-failure
  (let [{:keys [out]} (video! good-video 503 {:error "provider_unavailable"})]
    (t/is (= :internal (th/ex-type (:error out))))
    (t/is (= :video-generation-failed (th/ex-code (:error out))))))

(t/deftest generate-video-checks-the-request-before-calling-the-engine
  (doseq [[n params] (map-indexed vector [(assoc good-video :duration 13)
                                          (assoc good-video :duration 3)
                                          (assoc good-video :resolution "4k")
                                          (assoc good-video :image "file:///etc/passwd")
                                          (assoc good-video :image (str "https://example.test/" (apply str (repeat images/max-frame-chars "a"))))
                                          (assoc good-video :last-frame-image "https://example.test/end.jpg")])]
    (let [{:keys [out requests]} (video! params 200 clip :n (inc n))]
      (t/is (= :validation (th/ex-type (:error out))) (pr-str params))
      (t/is (empty? requests)))))
