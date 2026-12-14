;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.rpc.commands.video-jobs
  "Server jobs of the video editor that make new media: speech from
  text, cut-outs, cleaned and sharper copies. Each one runs a model
  job (see `app.media.ml`) and keeps what it makes as a media object of
  the file, which the editor then places like an upload."
  (:require
   [app.common.exceptions :as ex]
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.common.media :as cm]
   [app.common.schema :as sm]
   [app.common.types.video :as ctvd]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.db :as db]
   [app.loggers.audit :as-alias audit]
   [app.media.ml :as ml]
   [app.media.runpod :as runpod]
   [app.media.validation :as media.v]
   [app.rpc :as-alias rpc]
   [app.rpc.climit :as climit]
   [app.rpc.commands.files :as files]
   [app.rpc.commands.media :as media]
   [app.rpc.doc :as-alias doc]
   [app.storage.tmp :as tmp]
   [app.util.services :as sv]
   [datoteka.fs :as fs]
   [datoteka.io :as io]
   [promesa.exec :as px]
   [yetti.response :as yres]))

(def voices
  "Kokoro voices offered for speech: US and British English."
  ["af_heart" "af_bella" "am_michael" "am_fenrir" "bf_emma" "bm_george"])

(defn- keep-media
  "Makes the job's output at `path` a media object of `file-id`."
  [cfg {:keys [file-id name mtype width height path]}]
  (db/tx-run! cfg
              (fn [{:keys [::db/conn] :as cfg}]
                (let [mobj (media/create-file-video-object
                            cfg {:file-id file-id
                                 :is-local true
                                 :name name
                                 :width width
                                 :height height
                                 :content {:path path
                                           :mtype mtype
                                           :size (fs/size path)}})]
                  (db/update! conn :file
                              {:has-media-trimmed false}
                              {:id file-id}
                              {::db/return-keys false})
                  mobj))))

;; --- Text to speech

(def ^:private schema:text-to-speech
  [:map {:title "text-to-speech" :closed true}
   [:file-id ::sm/uuid]
   [:text [:string {:min 1 :max 5000}]]
   [:voice (into [:enum] voices)]
   [:speed {:optional true} [::sm/number {:min 0.5 :max 2}]]
   [:name [:string {:max 250}]]])

(sv/defmethod ::text-to-speech
  "Speaks `text` in `voice` and keeps it as a WAV media object of the
  file, which it returns."
  {::doc/added "2.20"
   ::sm/params schema:text-to-speech
   ::climit/id [[:video-ml/by-profile ::rpc/profile-id]
                [:video-ml/global]]}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id file-id text voice speed name]}]
  (files/check-edition-permissions! pool profile-id file-id)
  (ml/check-available)
  (let [in  (tmp/tempfile :prefix "penpot.tts." :suffix ".txt")
        out (tmp/tempfile :prefix "penpot.tts." :suffix ".wav")]
    (spit (str in) text :encoding "UTF-8")
    (ml/run-job cfg "tts.mjs" {:text in :voice voice :speed (or speed 1) :out out})
    (with-meta
      (keep-media cfg {:file-id file-id :name name :mtype "audio/wav"
                       :width 1 :height 1 :path out})
      {::audit/replace-props {:file-id file-id :voice voice}})))

;; --- Voice cleaning

(def ^:private schema:denoise-audio
  [:map {:title "denoise-audio" :closed true}
   [:file-id ::sm/uuid]
   [:name [:string {:max 250}]]
   [:content media.v/schema:upload]])

(sv/defmethod ::denoise-audio
  "Takes the noise out of `content`, a 48 kHz mono WAV of a clip's
  media, and keeps the result as a WAV media object of the file, which
  it returns."
  {::doc/added "2.20"
   ::sm/params schema:denoise-audio
   ::rpc/multipart-only-params [:content]
   ::climit/id [[:video-ml/by-profile ::rpc/profile-id]
                [:video-ml/global]]}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id file-id name content]}]
  (files/check-edition-permissions! pool profile-id file-id)
  (media.v/check-upload-path content)
  (media.v/check-video-size content)
  (ml/check-available)
  (let [bin (cf/get :rnnoise-bin)]
    (when-not (and bin (fs/exists? bin))
      (ex/raise :type :restriction
                :code :video-ml-unavailable
                :hint "voice cleaning is not set up on this server"))
    (let [out (tmp/tempfile :prefix "penpot.denoise." :suffix ".wav")]
      (ml/run-job cfg "denoise.mjs" {:bin bin :in (:path content) :out out})
      (keep-media cfg {:file-id file-id :name name :mtype "audio/wav"
                       :width 1 :height 1 :path out}))))

;; --- Background removal
;;
;; Cutting out takes minutes, longer than a proxy keeps a request open,
;; so it runs in the background: `start-matte-frames` takes the frames
;; and answers with a job id, `matte-frames-status` says how the job
;; stands, and `matte-frames-result` hands over the cut-out frames once.
;; Jobs live in memory: a restart forgets them, and the editor then
;; says the cut-out failed.

(defonce ^:private matte-executor
  (java.util.concurrent.Executors/newFixedThreadPool
   2 (px/thread-factory :prefix "penpot/video-matte/" :daemon true)))

(defonce ^:private matte-jobs (atom {}))

(def ^:private matte-max-age-ms
  "How long a finished job's frames are kept for the editor to fetch."
  (* 60 60 1000))

(defn- forget-old-jobs
  [jobs now]
  (into {}
        (remove (fn [[_ {:keys [status ended]}]]
                  (and (not= :running status)
                       (> (- now ended) matte-max-age-ms))))
        jobs))

(defn- own-job
  "The job `job-id` of `profile-id`; raises :not-found when there is no
  such job, or it is another person's."
  [profile-id job-id]
  (let [job (get @matte-jobs job-id)]
    (when-not (= profile-id (:profile-id job))
      (ex/raise :type :not-found
                :code :object-not-found
                :hint "there is no such cut-out job"))
    job))

(defn- run-matte-locally
  "Runs the Node cut-out job; `strokes` go to it as a JSON file."
  [cfg in out strokes]
  (let [strokes-file (when strokes
                       (let [path (tmp/tempfile :prefix "penpot.matte." :suffix ".json"
                                                :min-age "2h")]
                         (spit (str path) (json/encode strokes) :encoding "UTF-8")
                         path))]
    (try
      ;; The brush asks MobileSAM about every frame too.
      (ml/run-job cfg "matte.mjs"
                  (cond-> {:in in :out out}
                    strokes-file (assoc :strokes strokes-file))
                  :timeout (if strokes 3600 1800))
      (finally
        (some-> strokes-file fs/delete)))))

(defn- run-matte-on-worker
  "Runs the cut-out on the GPU worker, or locally when the worker cannot
  take the job or loses it and the local job is set up."
  [cfg job-id in out strokes]
  (try
    (runpod/run-matte cfg {:job-id job-id :in in :out out :strokes strokes})
    (catch Exception cause
      (cond
        (not (runpod/worker-unavailable? cause))
        (throw cause)

        (ml/available?)
        (do
          (l/wrn :hint "GPU worker unavailable, cutting out locally" :job-id job-id)
          (run-matte-locally cfg in out strokes))

        :else
        (ex/raise :type :internal
                  :code :video-ml-failed
                  :hint "the GPU worker is unavailable"
                  :cause cause)))))

(defn- run-matte
  "Runs the cut-out job `job-id` on the GPU worker when one is set up,
  else locally, and records how it ended."
  [cfg job-id in out strokes]
  (let [result (try
                 (if (runpod/available? cfg)
                   (run-matte-on-worker cfg job-id in out strokes)
                   (run-matte-locally cfg in out strokes))
                 {:status :done}
                 (catch Throwable cause
                   (let [{:keys [type code]} (ex-data cause)]
                     {:status :failed
                      :type (or type :internal)
                      :code (or code :video-ml-failed)}))
                 (finally
                   (fs/delete in)))]
    (swap! matte-jobs update job-id merge result
           {:ended (System/currentTimeMillis)})))

(def ^:private schema:start-matte-frames
  [:map {:title "start-matte-frames" :closed true}
   [:file-id ::sm/uuid]
   [:content media.v/schema:upload]
   ;; Background brush strokes as JSON; see `ctvd/schema:brush-stroke`.
   [:strokes {:optional true} [:string {:max 65536}]]])

(def ^:private schema:strokes
  [:vector {:min 1 :max ctvd/max-brush-strokes} ctvd/schema:brush-stroke])

(def ^:private valid-strokes?
  (sm/lazy-validator schema:strokes))

(defn- parse-strokes
  "The brush strokes in the JSON `text`, or nil for none; raises when
  they are not strokes."
  [text]
  (when-not (or (nil? text) (= "" text) (= "[]" text))
    (let [strokes (try
                    (json/decode text :key-fn keyword)
                    (catch Throwable _ nil))]
      (when-not (and (sequential? strokes) (valid-strokes? (vec strokes)))
        (ex/raise :type :validation
                  :code :bad-strokes
                  :hint "the brush strokes are not valid"))
      (vec strokes))))

(sv/defmethod ::start-matte-frames
  "Starts cutting the person out of each frame of `content`, a frame
  pack of JPEG files (see experiments/video/ml/frames.mjs), over pure
  green. `strokes`, background brush strokes as JSON, add to or take
  from what is cut out. Answers {:job-id}; one job at a time per
  person."
  {::doc/added "2.20"
   ::sm/params schema:start-matte-frames
   ::rpc/multipart-only-params [:content]}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id file-id content strokes]}]
  (files/check-edition-permissions! pool profile-id file-id)
  (media.v/check-upload-path content)
  (media.v/check-video-size content)
  (when-not (runpod/available? cfg)
    (ml/check-available))
  (let [now     (System/currentTimeMillis)
        strokes (parse-strokes strokes)]
    (swap! matte-jobs forget-old-jobs now)
    (when (some #(and (= profile-id (:profile-id %)) (= :running (:status %)))
                (vals @matte-jobs))
      (ex/raise :type :restriction
                :code :video-ml-busy
                :hint "a cut-out of yours is still running"))
    (let [job-id (uuid/next)
          ;; The upload goes when the request ends; the job keeps a copy.
          in     (tmp/tempfile :prefix "penpot.matte." :suffix ".ostf"
                               :min-age "2h")
          out    (tmp/tempfile :prefix "penpot.matte." :suffix ".ostf"
                               :min-age "2h")]
      (java.nio.file.Files/copy
       ^java.nio.file.Path (fs/path (:path content))
       ^java.nio.file.Path in
       ^"[Ljava.nio.file.CopyOption;"
       (into-array java.nio.file.CopyOption
                   [java.nio.file.StandardCopyOption/REPLACE_EXISTING]))
      (swap! matte-jobs assoc job-id {:profile-id profile-id
                                      :status :running
                                      :out out
                                      :started now})
      (.execute ^java.util.concurrent.ExecutorService matte-executor
                ^Runnable (fn [] (run-matte cfg job-id in out strokes)))
      {:job-id job-id})))

(def ^:private schema:matte-job
  [:map {:title "matte-job" :closed true}
   [:job-id ::sm/uuid]])

(sv/defmethod ::matte-frames-status
  "How the cut-out job `job-id` stands: {:status} of :running or :done,
  or raises with the error the job ended with."
  {::doc/added "2.20"
   ::sm/params schema:matte-job}
  [_ {:keys [::rpc/profile-id job-id]}]
  (let [{:keys [status type code]} (own-job profile-id job-id)]
    (when (= :failed status)
      (swap! matte-jobs dissoc job-id)
      (ex/raise :type type :code code :hint "the cut-out failed"))
    {:status status}))

(sv/defmethod ::matte-frames-result
  "The cut-out frames of the finished job `job-id` as a frame pack, in
  the order they were sent. The job is forgotten after."
  {::doc/added "2.20"
   ::sm/params schema:matte-job}
  [_ {:keys [::rpc/profile-id job-id]}]
  (let [{:keys [status out]} (own-job profile-id job-id)]
    (when-not (= :done status)
      (ex/raise :type :validation
                :code :job-not-done
                :hint "the cut-out has not finished"))
    (swap! matte-jobs dissoc job-id)
    (yres/stream-body
     (fn [_ output]
       (try
         (with-open [input (io/input-stream out)]
           (io/copy input output))
         (finally
           (fs/delete out)))))))

;; --- Sharper stills

(def ^:private schema:upscale-image
  [:map {:title "upscale-image" :closed true}
   [:file-id ::sm/uuid]
   [:name [:string {:max 250}]]
   [:content media.v/schema:upload]])

(sv/defmethod ::upscale-image
  "Makes `content`, a still image, sharper at twice its size (up to 768
  pixels on its longer side first) and keeps the result as a PNG media
  object of the file, which it returns."
  {::doc/added "2.20"
   ::sm/params schema:upscale-image
   ::rpc/multipart-only-params [:content]
   ::climit/id [[:video-ml/by-profile ::rpc/profile-id]
                [:video-ml/global]]}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id file-id name content]}]
  (files/check-edition-permissions! pool profile-id file-id)
  (media.v/check-upload-path content)
  (media.v/check-media-type content cm/editor-image-types)
  (media.v/check-video-size content)
  (ml/check-available)
  (let [out  (tmp/tempfile :prefix "penpot.upscale." :suffix ".png")
        size (-> (ml/run-job cfg "upscale.mjs" {:in (:path content) :out out})
                 (json/decode :key-fn keyword))]
    (keep-media cfg {:file-id file-id :name name :mtype "image/png"
                     :width (:width size) :height (:height size)
                     :path out})))
