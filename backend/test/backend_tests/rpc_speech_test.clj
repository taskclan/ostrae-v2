;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns backend-tests.rpc-speech-test
  (:require
   [app.config :as cf]
   [app.rpc :as-alias rpc]
   [app.rpc.commands.speech :as speech]
   [backend-tests.helpers :as th]
   [clojure.test :as t]
   [datoteka.fs :as fs])
  (:import
   java.nio.ByteBuffer
   java.nio.ByteOrder))

(t/use-fixtures :once th/state-init)
(t/use-fixtures :each th/database-reset)

(def ^:private whisper-bin "/home/penpot/whisper/build/whisper-cli")
(def ^:private whisper-model "/home/penpot/whisper/models/ggml-base.en.bin")

(defn- silent-wav
  "Bytes of a WAV file of `seconds` of silence, 16 kHz mono 16-bit."
  [seconds]
  (let [rate 16000
        data (* 2 rate seconds)
        buf  (doto (ByteBuffer/allocate (+ 44 data))
               (.order ByteOrder/LITTLE_ENDIAN))]
    (.put buf (.getBytes "RIFF" "US-ASCII"))
    (.putInt buf (+ 36 data))
    (.put buf (.getBytes "WAVEfmt " "US-ASCII"))
    (.putInt buf 16)
    (.putShort buf (short 1))
    (.putShort buf (short 1))
    (.putInt buf rate)
    (.putInt buf (* 2 rate))
    (.putShort buf (short 2))
    (.putShort buf (short 16))
    (.put buf (.getBytes "data" "US-ASCII"))
    (.putInt buf data)
    (.array buf)))

(defn- upload
  [bytes]
  (let [path (fs/create-tempfile :dir "/tmp/penpot" :prefix "test-speech-")]
    (with-open [out (java.io.FileOutputStream. (str path))]
      (.write out ^bytes bytes))
    {:filename "sound.wav" :path path :mtype "audio/wav" :size (count bytes)}))

(defn- transcribe!
  [content]
  (let [prof (th/create-profile* 1)
        file (th/create-file* 1 {:profile-id (:id prof)
                                 :project-id (:default-project-id prof)
                                 :is-shared false})]
    (th/multipart-command! {::th/type :transcribe-audio
                            ::rpc/profile-id (:id prof)
                            :file-id (:id file)
                            :content content})))

(t/deftest segments-become-words
  (t/is (= [{:text "Hello" :start 0.32 :end 0.5}
            {:text "there." :start 0.5 :end 1.25}]
           (speech/segments->words
            [{:text "" :offsets {:from 0 :to 320}}
             {:text " Hello" :offsets {:from 320 :to 500}}
             {:text " [MUSIC]" :offsets {:from 500 :to 500}}
             {:text " there." :offsets {:from 500 :to 1250}}
             {:text " lost" :offsets {}}]))))

(t/deftest refused-when-not-set-up
  (with-redefs [cf/get (th/config-get-mock {:whisper-bin nil
                                            :whisper-model nil})]
    (let [out (transcribe! (upload (silent-wav 1)))]
      (t/is (th/ex-of-code? (:error out) :speech-unavailable)))))

(t/deftest refuses-what-is-not-wav
  (let [out (transcribe! (upload (.getBytes "not a sound at all" "UTF-8")))]
    (t/is (th/ex-of-type? (:error out) :validation))))

(t/deftest silence-has-no-words
  (if (and (fs/exists? whisper-bin) (fs/exists? whisper-model))
    (with-redefs [cf/get (th/config-get-mock {:whisper-bin whisper-bin
                                              :whisper-model whisper-model})]
      (let [out (transcribe! (upload (silent-wav 2)))]
        (t/is (nil? (:error out)))
        (t/is (vector? (:words (:result out))))))
    (t/is true "whisper.cpp is not installed here")))
