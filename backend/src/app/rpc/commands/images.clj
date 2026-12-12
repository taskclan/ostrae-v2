;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.rpc.commands.images
  "Generated images and videos, made on Taskclan's cloud.

   Images: when the browser cannot make them.

   Ostrae makes ad images in the browser when the user's GPU can
   (experiments/ads). When it can't, the frontend calls `generate-image`
   here, and this backend asks Taskclan's engine for the same model,
   FLUX.2 [klein] 4B, on Cloudflare Workers AI. The engine holds the
   Cloudflare token and charges the Taskclan credits of the user linked
   to the calling profile.

   The engine is the Nitrate host: the request goes to `../images`
   beside PENPOT_ADMIN_CONSOLE_URI (`.../api/ostrae-v2/nitrate/`),
   signed with the same admin-console shared key.

   The image comes back as base64, a JPEG today. Workers AI ignores
   steps and seed, so neither is offered.

   Videos (`generate-video`): ByteDance Seedance 1.5 Pro on Workers AI
   (1 Pro Fast for silent clips while 1.5 Pro is closed), 4 to 12
   seconds, from a prompt or a first (and last) frame, with sound when
   asked. The engine answers with a signed URL on ByteDance's storage
   that expires after 24 hours, so the clip is copied here at once: an
   owner-only `tempfile` object, kept `video-keep-days` days (files can't
   hold video yet), served from `assets/by-id/<id>` to its profile only."
  (:require
   [app.common.data :as d]
   [app.common.exceptions :as ex]
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.common.schema :as sm]
   [app.common.time :as ct]
   [app.common.uri :as u]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.http.client :as http]
   [app.rpc :as-alias rpc]
   [app.rpc.doc :as-alias doc]
   [app.setup :as-alias setup]
   [app.storage :as sto]
   [app.storage.tmp :as tmp]
   [app.util.services :as sv]
   [datoteka.io :as io]))

(def min-side 256)
(def max-side 1536)
(def max-prompt 2048)
(def min-video-seconds
  "Cloudflare refuses shorter clips."
  4)
(def max-video-seconds 12)

(def video-keep-days
  "How long a stored clip is kept before the storage GC removes it."
  7)

(def max-clip-bytes
  "A 12-second 1080p clip is well under this."
  (* 200 1024 1024))

(def ^:private schema:side
  [:and ::sm/int [:>= min-side] [:<= max-side]
   [:fn {:error/message "must be a multiple of 16"} #(zero? (mod % 16))]])

(def ^:private schema:generate-image-params
  [:map {:title "GenerateImageParams"}
   [:prompt [:and ::sm/text [:fn {:error/message "too long"} #(<= (count %) max-prompt)]]]
   [:width schema:side]
   [:height schema:side]])

(def ^:private schema:generated-image
  [:map {:title "GeneratedImage"}
   [:image ::sm/text]
   [:content-type ::sm/text]
   [:width ::sm/int]
   [:height ::sm/int]
   [:model ::sm/text]
   [:credits ::sm/int]])

(def ^:private coerce-result
  (sm/coercer schema:generated-image :type :validation :hint "invalid image received from the engine"))

(def max-frame-chars
  "A first or last frame as a URL or data URI; the engine takes no more."
  11000000)

(def ^:private schema:frame
  [:and ::sm/text
   [:fn {:error/message "too large"} #(<= (count %) max-frame-chars)]
   [:fn {:error/message "must be an https URL or a data:image base64 URI"}
    #(boolean (re-matches #"(?s)https://\S+|data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+" %))]])

(def ^:private schema:generate-video-params
  [:and
   [:map {:title "GenerateVideoParams"}
    [:prompt [:and ::sm/text [:fn {:error/message "too long"} #(<= (count %) max-prompt)]]]
    [:duration [:and ::sm/int [:>= min-video-seconds] [:<= max-video-seconds]]]
    [:resolution {:optional true} [:enum "480p" "720p" "1080p"]]
    [:aspect-ratio {:optional true} [:enum "16:9" "4:3" "1:1" "3:4" "9:16" "21:9" "9:21"]]
    [:audio {:optional true} ::sm/boolean]
    [:image {:optional true} schema:frame]
    [:last-frame-image {:optional true} schema:frame]]
   [:fn {:error/message "last-frame-image needs image"}
    (fn [{:keys [image last-frame-image]}] (or (nil? last-frame-image) (some? image)))]])

(def ^:private schema:engine-video
  [:map {:title "EngineVideo"}
   [:url ::sm/text]
   [:duration ::sm/int]
   [:resolution ::sm/text]
   [:aspect-ratio ::sm/text]
   [:audio ::sm/boolean]
   [:model ::sm/text]
   [:credits ::sm/int]])

(def ^:private coerce-video
  (sm/coercer schema:engine-video :type :validation :hint "invalid video received from the engine"))

(def ^:private schema:generated-video
  [:map {:title "GeneratedVideo"}
   [:id ::sm/uuid]
   [:uri ::sm/text]
   [:expires-at ::ct/inst]
   [:size ::sm/int]
   [:duration ::sm/int]
   [:resolution ::sm/text]
   [:aspect-ratio ::sm/text]
   [:audio ::sm/boolean]
   [:model ::sm/text]
   [:credits ::sm/int]])

(defn engine-uri
  "An engine endpoint beside the Nitrate API: `images`, `videos`."
  [path]
  (when-let [base (cf/get :admin-console-uri)]
    (cf/join-uri base (str "../" path))))

(defn images-uri
  "The engine's image endpoint, beside the Nitrate API."
  []
  (engine-uri "images"))

(defn admin-console-key
  [cfg]
  (-> cfg ::setup/shared-keys :admin-console))

(defn- request-engine
  [cfg profile-id path params timeout]
  (let [uri (engine-uri path)
        key (admin-console-key cfg)]
    (when (or (nil? uri) (nil? key) (not (contains? cf/flags :admin-console)))
      (ex/raise :type :nitrate-not-configured
                :hint (str "cloud " path " need the admin console (Nitrate) to be configured")))
    (http/req cfg
              {:method :post
               :uri uri
               :headers {"content-type" "application/json"
                         "accept" "application/json"
                         "x-shared-key" key
                         "x-profile-id" (str profile-id)}
               :timeout timeout
               :body (json/encode (update params :request-id #(or % (str (uuid/next))))
                                  :key-fn json/write-camel-key)}
              {:skip-ssrf-check? true})))

(defn- engine-result
  "The engine's answer as a result, or the error a client can act on."
  [response coerce failure-code]
  (let [status (:status response)
        body   (some-> (:body response) (json/decode :key-fn json/read-kebab-key))]
    (cond
      (= status 200)
      (coerce body)

      (= status 402)
      (ex/raise :type :restriction
                :code :insufficient-credits
                :credits (:credits body))

      (= status 403)
      (ex/raise :type :restriction
                :code :no-taskclan-account
                :hint "this profile is not linked to a Taskclan account")

      :else
      (do
        (l/error :hint "engine could not make it" :code failure-code :status status :error (:error body))
        (ex/raise :type :internal
                  :code failure-code
                  :status status)))))

(sv/defmethod ::generate-image
  "Make one image from a prompt on Taskclan's cloud, charged to the
   calling user's Taskclan credits."
  {::rpc/auth true
   ::doc/added "2.18"
   ::sm/params schema:generate-image-params
   ::sm/result schema:generated-image}
  [cfg {:keys [::rpc/profile-id] :as params}]
  ;; Workers AI takes about 8 seconds; the engine gives it up to 90.
  (-> (request-engine cfg profile-id "images" (select-keys params [:prompt :width :height]) 120000)
      (engine-result coerce-result :image-generation-failed)))

;; The clip URL comes from the engine but points at the provider's
;; storage, so the download keeps the SSRF check on.
(defn- download-clip
  "Fetch the clip into a temp file: `{:path :size}`. Raises
   `:video-download-failed` when it can't."
  [cfg uri]
  (let [fail     (fn [hint & [cause]]
                   (ex/raise :type :internal
                             :code :video-download-failed
                             :hint hint
                             :cause cause))
        response (try
                   (http/req cfg {:method :get :uri uri :timeout 120000} {:response-type :input-stream})
                   (catch java.io.IOException cause
                     (fail "I/O error fetching the clip" cause)))
        {:keys [status headers body]} response]
    (with-open [_ (or body (java.io.ByteArrayInputStream. (byte-array 0)))]
      (let [size  (some-> (get headers "content-length") d/parse-integer)
            mtype (get headers "content-type")]
        (when-not (= 200 status) (fail (str "unexpected status " status)))
        (when-not (= "video/mp4" mtype) (fail (str "unexpected content type " mtype)))
        (when-not (and size (< 0 size max-clip-bytes)) (fail (str "missing or oversized clip: " size)))
        (let [path    (tmp/tempfile :prefix "ostrae.video.")
              written (io/write* path body :size size)]
          (when-not (= written size) (fail "short read"))
          {:path path :size size})))))

(defn- store-clip!
  "Keep the clip as an owner-only tempfile object of `profile-id`."
  [cfg profile-id {:keys [path size]}]
  (let [storage (sto/resolve cfg)
        expires (ct/in-future {:days video-keep-days})
        data    (-> (sto/content path)
                    (sto/wrap-with-hash (sto/calculate-hash path)))
        object  (sto/put-object! storage {::sto/content data
                                          ::sto/deduplicate? false
                                          ::sto/touched-at expires
                                          :profile-id profile-id
                                          :content-type "video/mp4"
                                          :bucket sto/tempfile-bucket})]
    {:id (:id object)
     :uri (-> (cf/get :public-uri)
              (u/ensure-path-slash)
              (u/join "assets/by-id/")
              (u/join (str (:id object)))
              (str))
     :expires-at expires
     :size size}))

(defn- refund-clip!
  "Ask the engine to give back the credits of a clip that never reached
   the user. Keyed by the request, so a repeat refunds once. Returns
   true when the engine took it."
  [cfg profile-id request-id credits]
  (letfn [(attempt []
            (try
              (= 200 (:status (request-engine cfg profile-id "videos/refund"
                                              {:request-id request-id :credits credits}
                                              30000)))
              (catch Throwable cause
                (l/error :hint "clip refund request failed" :request-id request-id :cause cause)
                false)))]
    (or (attempt) (attempt))))

(defn- keep-clip!
  "Copy a clip the user has already paid for, trying the download twice.
   When both fail the clip is lost: its credits are refunded and the
   error says whether that worked."
  [cfg profile-id request-id {:keys [url credits] :as video}]
  (let [clip (try
               (download-clip cfg url)
               (catch Throwable cause
                 (l/warn :hint "clip download failed, retrying" :cause cause)
                 (try
                   (download-clip cfg url)
                   (catch Throwable cause
                     (let [refunded (refund-clip! cfg profile-id request-id credits)]
                       (when-not refunded
                         (l/error :hint "lost a paid clip and could not refund it"
                                  :request-id request-id :credits credits))
                       (ex/raise :type :internal
                                 :code :video-download-failed
                                 :hint "the clip was made but could not be kept"
                                 :refunded refunded
                                 :cause cause))))))]
    (-> (dissoc video :url)
        (merge (store-clip! cfg profile-id clip)))))

(sv/defmethod ::generate-video
  "Make one video clip on Taskclan's cloud, charged to the calling
   user's Taskclan credits."
  {::rpc/auth true
   ::doc/added "2.18"
   ::sm/params schema:generate-video-params
   ::sm/result schema:generated-video}
  [cfg {:keys [::rpc/profile-id] :as params}]
  (let [request-id (str (uuid/next))]
    ;; A clip takes minutes; the engine gives Workers AI up to 5.
    (-> (request-engine cfg profile-id "videos"
                        (-> (select-keys params [:prompt :duration :resolution :aspect-ratio :audio :image :last-frame-image])
                            (assoc :request-id request-id))
                        360000)
        (engine-result coerce-video :video-generation-failed)
        (->> (keep-clip! cfg profile-id request-id)))))
