;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.media.runpod
  "Runs the video editor's cut-out job on a RunPod Serverless GPU
  worker (experiments/video/gpu-worker) instead of the local Node job.

  The frame packs pass through the S3 bucket of the objects storage,
  under `video-ml/<job-id>/`: the backend puts the frames there, gives
  the worker signed URLs to read them and to write the result, waits for
  the job, reads the result and deletes both objects. They are not
  storage objects (no database rows); a lifecycle rule on the prefix
  catches any a crash leaves behind.

  Set PENPOT_VIDEO_ML_RUNPOD_ENDPOINT (the endpoint id) and
  PENPOT_VIDEO_ML_RUNPOD_API_KEY to use it; it also needs the S3
  objects storage. Without them the local job runs, as before.

  When the worker cannot take a job, or loses one, `run-matte` raises
  :video-ml-worker-unavailable (see `worker-unavailable?`) so the
  caller can run the local job instead. A job the worker ran and
  refused or failed does not: running it again would fail the same way.

  The worker can also run as a server of your own (server.py in the
  worker), which answers the same requests: point
  PENPOT_VIDEO_ML_RUNPOD_URI at it, with any endpoint name and the key
  it was started with."
  (:require
   [app.common.data.macros :as dm]
   [app.common.exceptions :as ex]
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.config :as cf]
   [app.http.client :as http]
   [app.media.ml :as ml]
   [app.storage :as-alias sto]
   [app.storage.s3 :as-alias ss3]
   [datoteka.fs :as fs])
  (:import
   java.nio.file.Path
   java.time.Duration
   java.util.concurrent.CompletableFuture
   java.util.concurrent.TimeUnit
   software.amazon.awssdk.core.async.AsyncRequestBody
   software.amazon.awssdk.core.async.AsyncResponseTransformer
   software.amazon.awssdk.services.s3.model.DeleteObjectRequest
   software.amazon.awssdk.services.s3.model.GetObjectRequest
   software.amazon.awssdk.services.s3.model.PutObjectRequest
   software.amazon.awssdk.services.s3.presigner.model.GetObjectPresignRequest
   software.amazon.awssdk.services.s3.presigner.model.PresignedGetObjectRequest
   software.amazon.awssdk.services.s3.presigner.model.PresignedPutObjectRequest
   software.amazon.awssdk.services.s3.presigner.model.PutObjectPresignRequest
   software.amazon.awssdk.services.s3.presigner.S3Presigner
   software.amazon.awssdk.services.s3.S3AsyncClient))

(def ^:private default-uri "https://api.runpod.ai/v2")

(def ^:private default-timeout
  "How long the worker may run one job unless
  PENPOT_VIDEO_ML_RUNPOD_TIMEOUT says otherwise. A worker on CPU (see
  server.py in the worker) needs about an hour for a full clip with
  brush strokes."
  (Duration/ofMinutes 20))

(def ^:private queue-wait
  "Time on top of the job's own for RunPod's queue and a cold start."
  (Duration/ofMinutes 10))

(defn- get-timeout
  ^Duration []
  (or (cf/get :video-ml-runpod-timeout) default-timeout))

(defn- get-deadline
  "How long the backend waits for a job before it cancels it; the
  signed URLs last as long."
  ^Duration []
  (.plus (get-timeout) ^Duration queue-wait))

(def ^:private poll-ms 2000)

(def ^:private s3-timeout-s
  "How long one put, get or delete of a frame pack may take."
  300)

(defn- get-s3
  "The S3 backend of the objects storage, or nil when there is none."
  [cfg]
  (get-in cfg [::sto/storage ::sto/backends :s3]))

(defn available?
  "Whether cut-outs run on the GPU worker: RunPod is configured and the
  objects storage has an S3 backend to pass the frames through."
  [cfg]
  (boolean (and (cf/get :video-ml-runpod-endpoint)
                (cf/get :video-ml-runpod-api-key)
                (get-s3 cfg))))

;; --- S3

(defn- object-key
  [s3 job-id name]
  (dm/str (::ss3/prefix s3) "video-ml/" job-id "/" name))

(defn- await-s3
  [^CompletableFuture future]
  (.get future s3-timeout-s TimeUnit/SECONDS))

(defn- put-file
  [{:keys [::ss3/client ::ss3/bucket]} key ^Path path]
  (let [request (.. (PutObjectRequest/builder)
                    (bucket bucket)
                    (key key)
                    (contentType "application/octet-stream")
                    (build))]
    (await-s3 (.putObject ^S3AsyncClient client
                          ^PutObjectRequest request
                          (AsyncRequestBody/fromFile path)))))

(defn- get-file
  "Writes the object `key` to `path`, replacing what is there."
  [{:keys [::ss3/client ::ss3/bucket]} key ^Path path]
  (let [request (.. (GetObjectRequest/builder)
                    (bucket bucket)
                    (key key)
                    (build))]
    (fs/delete path)
    (await-s3 (.getObject ^S3AsyncClient client
                          ^GetObjectRequest request
                          (AsyncResponseTransformer/toFile path)))))

(defn- delete-object
  [{:keys [::ss3/client ::ss3/bucket]} key]
  (let [request (.. (DeleteObjectRequest/builder)
                    (bucket bucket)
                    (key key)
                    (build))]
    (await-s3 (.deleteObject ^S3AsyncClient client ^DeleteObjectRequest request))))

(defn- get-read-url
  [{:keys [::ss3/presigner ::ss3/bucket]} key]
  (let [object  (.. (GetObjectRequest/builder) (bucket bucket) (key key) (build))
        request (.. (GetObjectPresignRequest/builder)
                    (signatureDuration (get-deadline))
                    (getObjectRequest ^GetObjectRequest object)
                    (build))]
    (str (.url ^PresignedGetObjectRequest
          (.presignGetObject ^S3Presigner presigner ^GetObjectPresignRequest request)))))

(defn- get-write-url
  "A signed PUT URL for `key`. No Content-Type is signed, so the worker
  sends none."
  [{:keys [::ss3/presigner ::ss3/bucket]} key]
  (let [object  (.. (PutObjectRequest/builder) (bucket bucket) (key key) (build))
        request (.. (PutObjectPresignRequest/builder)
                    (signatureDuration (get-deadline))
                    (putObjectRequest ^PutObjectRequest object)
                    (build))]
    (str (.url ^PresignedPutObjectRequest
          (.presignPutObject ^S3Presigner presigner ^PutObjectPresignRequest request)))))

;; Deleting the output of a job that failed finds nothing there, which
;; S3 answers with success.
(defn- delete-quietly
  [s3 key]
  (try
    (delete-object s3 key)
    (catch Throwable cause
      (l/wrn :hint "cannot delete cut-out frames" :key key :cause cause))))

;; --- RunPod

(defn- unavailable
  [hint & {:as data}]
  (ex/raise :type :internal
            :code :video-ml-worker-unavailable
            :hint hint
            ::status (:status data)
            :cause (:cause data)))

(defn worker-unavailable?
  "True when `cause` says the worker could not take the job or lost it,
  so the job has not run there."
  [cause]
  (= :video-ml-worker-unavailable (:code (ex-data cause))))

(defn- api-request
  "A request to the RunPod endpoint at `path`; its JSON answer. Raises
  :video-ml-worker-unavailable, with the HTTP status when there is one,
  when the request fails or RunPod does not answer with success. Never
  logs the body: it holds signed URLs."
  [cfg method path body]
  (let [base     (or (some-> (cf/get :video-ml-runpod-uri) str) default-uri)
        endpoint (cf/get :video-ml-runpod-endpoint)
        response (try
                   (http/req cfg
                             (cond-> {:method method
                                      :uri (dm/str base "/" endpoint path)
                                      :headers {"authorization"
                                                (dm/str "Bearer " (cf/get :video-ml-runpod-api-key))
                                                "content-type" "application/json"}
                                      :timeout 30000}
                               body (assoc :body (json/encode body)))
                             {:skip-ssrf-check? true})
                   (catch Exception cause
                     (unavailable "cannot reach the GPU worker" :cause cause)))]
    (when-not (<= 200 (:status response) 299)
      (l/wrn :hint "request to RunPod failed" :path path :status (:status response))
      (unavailable "the GPU worker did not take the request" :status (:status response)))
    (json/decode (:body response) :key-fn keyword)))

(defn- job-error-code
  "The worker's error code in a finished job's status, or nil when it
  cut out the frames. The handler answers `{error: code}`, which RunPod
  reports in `output` or, as a failed job, in `error`."
  [{:keys [status output error]}]
  (let [code (or (:error output) error)]
    (cond
      (and (= "COMPLETED" status) (nil? code))
      nil

      (and (string? code) (re-matches #"[a-z0-9-]+" code))
      (keyword code)

      :else
      :failed)))

(def ^:private finished
  #{"COMPLETED" "FAILED" "CANCELLED" "TIMED_OUT"})

(def ^:private silence-ms
  "How long the worker may fail to answer about a job before the job
  counts as lost."
  (* 2 60 1000))

(defn- wait-for-job
  "Asks RunPod how the job `run-id` stands until it ends, and returns
  its last status. A failed question is asked again, as the job runs on
  meanwhile, but a worker that no longer knows the job (404) or has not
  answered for `silence-ms` has lost it: raises
  :video-ml-worker-unavailable. Cancels the job and raises when it runs
  past the deadline."
  [cfg run-id]
  (let [deadline (+ (System/currentTimeMillis) (.toMillis (get-deadline)))]
    (loop [answered (System/currentTimeMillis)]
      (let [status (try
                     (api-request cfg :get (dm/str "/status/" run-id) nil)
                     (catch Exception cause
                       (when (= 404 (::status (ex-data cause)))
                         (l/wrn :hint "the GPU worker lost the job" :run-id run-id)
                         (throw cause))
                       (l/wrn :hint "cannot get the GPU job status" :run-id run-id
                              :cause cause)
                       nil))
            now    (System/currentTimeMillis)]
        (cond
          (contains? finished (:status status))
          status

          (and (nil? status) (> (- now answered) silence-ms))
          (do
            (ex/ignoring (api-request cfg :post (dm/str "/cancel/" run-id) nil))
            (l/wrn :hint "the GPU worker stopped answering" :run-id run-id)
            (unavailable "the GPU worker stopped answering"))

          (> (System/currentTimeMillis) deadline)
          (do
            (ex/ignoring (api-request cfg :post (dm/str "/cancel/" run-id) nil))
            (l/wrn :hint "cut-out on the GPU took too long" :run-id run-id)
            (ex/raise :type :internal
                      :code :video-ml-failed
                      :hint "the cut-out took too long"))

          :else
          (do
            (Thread/sleep (long poll-ms))
            (recur (if status now answered))))))))

(defn run-matte
  "Cuts out the frame pack at `in` on the GPU worker and writes the
  result pack to `out`; `strokes` are the brush strokes, or nil. Raises
  as `ml/run-job` does for the local job, or
  :video-ml-worker-unavailable (see the namespace doc)."
  [cfg {:keys [job-id in out strokes]}]
  (let [s3      (get-s3 cfg)
        in-key  (object-key s3 job-id "in.ostf")
        out-key (object-key s3 job-id "out.ostf")]
    (try
      (put-file s3 in-key in)
      (let [run    (api-request cfg :post "/run"
                                {:input (cond-> {:input_url (get-read-url s3 in-key)
                                                 :output_url (get-write-url s3 out-key)}
                                          strokes (assoc :strokes strokes))
                                 :policy {:executionTimeout (.toMillis (get-timeout))}})
            status (wait-for-job cfg (:id run))]
        (when-let [code (job-error-code status)]
          (when (= :failed code)
            (l/wrn :hint "cut-out on the GPU failed" :run-id (:id run) :status (:status status)))
          (ml/raise-job-error "matte" code))
        (l/inf :hint "cut-out on the GPU done" :run-id (:id run)
               :frames (-> status :output :frames)
               :ms (-> status :output :timing :jobMs))
        (get-file s3 out-key out))
      (finally
        (delete-quietly s3 in-key)
        (delete-quietly s3 out-key)))))
