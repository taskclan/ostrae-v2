;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.rpc.commands.speech
  "Speech to text for the video editor. The browser sends a clip's
  sound as a 16 kHz mono WAV file; whisper.cpp turns it into words
  with their times, which the editor lays out as captions."
  (:require
   [app.common.exceptions :as ex]
   [app.common.json :as json]
   [app.common.logging :as l]
   [app.common.schema :as sm]
   [app.config :as cf]
   [app.db :as db]
   [app.media.validation :as media.v]
   [app.rpc :as-alias rpc]
   [app.rpc.climit :as climit]
   [app.rpc.commands.files :as files]
   [app.rpc.doc :as-alias doc]
   [app.storage.tmp :as tmp]
   [app.util.services :as sv]
   [app.util.shell :as shell]
   [cuerdas.core :as str]
   [datoteka.fs :as fs]
   [datoteka.io :as io]))

(def ^:private max-wav-size
  "About 30 minutes of 16 kHz mono 16-bit sound."
  (* 1024 1024 60))

(def ^:private timeout-seconds 600)

(defn- wav?
  [path]
  (with-open [in (io/input-stream path)]
    (let [head (byte-array 12)
          n    (.read ^java.io.InputStream in head)]
      (and (= n 12)
           (= "RIFF" (String. head 0 4 "US-ASCII"))
           (= "WAVE" (String. head 8 4 "US-ASCII"))))))

(defn segments->words
  "Words {:text :start :end}, in seconds, from the `transcription` of
  whisper.cpp's JSON output. Empty segments and bracketed sounds such
  as [MUSIC] are left out."
  [transcription]
  (into []
        (keep (fn [{:keys [text offsets]}]
                (let [text (str/trim (or text ""))]
                  (when (and (not (str/empty? text))
                             (not (re-matches #"[\[(].*[\])]" text))
                             (number? (:from offsets))
                             (number? (:to offsets)))
                    {:text text
                     :start (/ (:from offsets) 1000.0)
                     :end (/ (:to offsets) 1000.0)}))))
        transcription))

(defn- whisper-config
  []
  (let [bin   (cf/get :whisper-bin)
        model (cf/get :whisper-model)]
    (when-not (and bin model (fs/exists? model))
      (ex/raise :type :restriction
                :code :speech-unavailable
                :hint "speech to text is not set up on this server"))
    {:bin bin :model model}))

(defn- transcribe
  [cfg path language]
  (let [{:keys [bin model]} (whisper-config)
        base   (tmp/tempfile :prefix "penpot.speech." :suffix "")
        out    (fs/path (str base ".json"))
        result (shell/exec! cfg
                            :cmd [bin "-m" (str model)
                                  "-f" (str path)
                                  "-l" language
                                  "-ml" "1" "-sow" "-np" "-oj"
                                  "-t" "4"
                                  "-of" (str base)]
                            :timeout timeout-seconds)]
    (try
      (when-not (and (zero? (:exit result)) (fs/exists? out))
        (l/wrn :hint "whisper failed" :exit (:exit result) :err (:err result))
        (ex/raise :type :internal
                  :code :speech-failed
                  :hint "speech to text failed"))
      (-> (slurp (str out))
          (json/decode :key-fn keyword)
          :transcription
          segments->words)
      (finally
        (fs/delete out)))))

(def ^:private schema:transcribe-audio
  [:map {:title "transcribe-audio" :closed true}
   [:file-id ::sm/uuid]
   [:language {:optional true} [:enum "auto" "en" "es" "fr" "de" "it" "pt" "nl"]]
   [:content media.v/schema:upload]])

(sv/defmethod ::transcribe-audio
  "Returns the words spoken in `content`, a 16 kHz mono WAV file, as
  {:words [{:text :start :end}]}, times in seconds."
  {::doc/added "2.20"
   ::sm/params schema:transcribe-audio
   ::rpc/multipart-only-params [:content]
   ::climit/id [[:speech/by-profile ::rpc/profile-id]
                [:speech/global]]}
  [{:keys [::db/pool] :as cfg}
   {:keys [::rpc/profile-id file-id language content]}]
  (files/check-edition-permissions! pool profile-id file-id)
  (media.v/check-upload-path content)
  (let [path (:path content)
        size (fs/size path)]
    (when (> size max-wav-size)
      (ex/raise :type :restriction
                :code :speech-too-long
                :hint "the sound is too long to transcribe"))
    (when-not (wav? path)
      (ex/raise :type :validation
                :code :params-validation
                :hint "the sound must be a WAV file"))
    {:words (transcribe cfg path (or language "auto"))}))
