;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.media.ml
  "Runs the video editor's model jobs: Node scripts in the folder set
  by `:video-ml-dir` (experiments/video/ml in the repository), with
  their models in `:video-ml-models`. A job writes to the files it is
  given, or prints `error: <code>` on its last line of stderr."
  (:require
   [app.common.exceptions :as ex]
   [app.common.logging :as l]
   [app.config :as cf]
   [app.util.shell :as shell]
   [cuerdas.core :as str]
   [datoteka.fs :as fs]))

(def ^:private user-errors
  "Job errors that are the caller's to fix."
  #{:bad-arguments :no-text :too-long :bad-voice :bad-media :no-face
    :too-big :bad-strokes})

(defn available?
  []
  (let [dir (cf/get :video-ml-dir)]
    (boolean (and dir (fs/exists? (fs/join dir "node_modules"))))))

(defn check-available
  []
  (when-not (available?)
    (ex/raise :type :restriction
              :code :video-ml-unavailable
              :hint "model jobs are not set up on this server")))

(defn error-code
  "The code of the `error: <code>` line in a job's stderr, or nil."
  [err]
  (some->> (str/lines (or err ""))
           (keep #(second (re-matches #"error: ([a-z0-9-]+)" (str/trim %))))
           (last)
           (keyword)))

(defn- error-type
  [code]
  (cond
    (contains? user-errors code) :validation
    ;; A model the job needs is not on this server.
    (= :model-missing code)      :restriction
    :else                        :internal))

(defn raise-job-error
  "Raises the error a model job's `code` stands for: the caller's input
  (:validation), a missing model (:restriction) or a failure. The local
  jobs and the GPU worker (see `app.media.runpod`) share the codes."
  [script code]
  (case (error-type code)
    :validation
    (ex/raise :type :validation
              :code code
              :hint (str "the " script " job refused its input"))

    :restriction
    (ex/raise :type :restriction
              :code :video-ml-unavailable
              :hint (str "a model the " script " job needs is missing"))

    (ex/raise :type :internal
              :code :video-ml-failed
              :hint (str "the " script " job failed"))))

(defn run-job
  "Runs `script` with `args` (a map of option to value) and returns
  what it printed, or raises with the job's error code."
  [cfg script args & {:keys [timeout] :or {timeout 600}}]
  (check-available)
  (let [dir    (cf/get :video-ml-dir)
        cmd    (into ["node" (str (fs/join dir script))]
                     (mapcat (fn [[k v]] [(str "--" (name k)) (str v)]))
                     args)
        result (shell/exec! cfg
                            :cmd cmd
                            :env {"OSTRAE_ML_MODELS" (str (cf/get :video-ml-models))
                                  "OSTRAE_ML_OFFLINE" "1"}
                            :timeout timeout)]
    (when-not (zero? (:exit result))
      (let [code (or (error-code (:err result)) :failed)]
        (when (= :internal (error-type code))
          (l/wrn :hint "model job failed" :script script
                 :exit (:exit result) :err (:err result)))
        (raise-job-error script code)))
    (:out result)))
