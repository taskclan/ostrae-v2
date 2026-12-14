;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns backend-tests.rpc-video-jobs-test
  (:require
   [app.common.json :as json]
   [app.config :as cf]
   [app.http.client :as http]
   [app.media.ml :as ml]
   [app.rpc :as-alias rpc]
   [app.storage :as-alias sto]
   [backend-tests.helpers :as th]
   [clojure.test :as t]
   [cuerdas.core :as str]
   [datoteka.fs :as fs]
   [ring.core.protocols :as rcp])
  (:import
   java.awt.image.BufferedImage
   java.io.ByteArrayOutputStream
   java.net.http.HttpClient
   java.net.http.HttpRequest
   java.net.http.HttpRequest$BodyPublishers
   java.net.http.HttpResponse$BodyHandlers
   java.net.URI
   java.nio.ByteBuffer
   java.nio.ByteOrder
   javax.imageio.ImageIO))

(t/use-fixtures :once th/state-init)
(t/use-fixtures :each th/database-reset)

(def ^:private ml-dir "/home/penpot/penpot/experiments/video/ml")
(def ^:private ml-models "/home/penpot/ml-models")

(def ^:private set-up?
  (and (fs/exists? (fs/join ml-dir "node_modules"))
       (fs/exists? ml-models)))

(defn- ml-config
  []
  (th/config-get-mock {:video-ml-dir ml-dir :video-ml-models ml-models}))

(defn- file-of
  [prof]
  (th/create-file* 1 {:profile-id (:id prof)
                      :project-id (:default-project-id prof)
                      :is-shared false}))

(t/deftest job-errors-are-read-from-stderr
  (t/is (= :too-long (ml/error-code "Traceback...\nerror: too-long\n")))
  (t/is (= :failed (ml/error-code "error: bad-voice\nerror: failed")))
  (t/is (nil? (ml/error-code "something broke")))
  (t/is (nil? (ml/error-code nil))))

(t/deftest speech-refused-when-not-set-up
  (with-redefs [cf/get (th/config-get-mock {:video-ml-dir nil})]
    (let [prof (th/create-profile* 1)
          out  (th/command! {::th/type :text-to-speech
                             ::rpc/profile-id (:id prof)
                             :file-id (:id (file-of prof))
                             :text "Hello"
                             :voice "af_heart"
                             :name "Hello.wav"})]
      (t/is (th/ex-of-code? (:error out) :video-ml-unavailable)))))

(t/deftest speech-takes-only-known-voices
  (let [prof (th/create-profile* 1)
        out  (th/command! {::th/type :text-to-speech
                           ::rpc/profile-id (:id prof)
                           :file-id (:id (file-of prof))
                           :text "Hello"
                           :voice "someone"
                           :name "Hello.wav"})]
    (t/is (th/ex-of-type? (:error out) :validation))))

(t/deftest speech-becomes-a-sound-in-the-file
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof (th/create-profile* 1)
            file (file-of prof)
            out  (th/command! {::th/type :text-to-speech
                               ::rpc/profile-id (:id prof)
                               :file-id (:id file)
                               :text "Hello from Ostrae."
                               :voice "af_heart"
                               :speed 1.2
                               :name "Hello.wav"})]
        (t/is (nil? (:error out)))
        (t/is (= "audio/wav" (:mtype (:result out))))
        (t/is (= (:id file) (:file-id (:result out))))))
    (t/is true "model jobs are not set up here")))

(defn- noisy-wav
  "A WAV file of `seconds` of noise, 48 kHz mono 16-bit."
  [seconds]
  (let [rate 48000
        n    (* rate seconds)
        buf  (doto (java.nio.ByteBuffer/allocate (+ 44 (* 2 n)))
               (.order java.nio.ByteOrder/LITTLE_ENDIAN))
        rnd  (java.util.Random. 7)]
    (.put buf (.getBytes "RIFF" "US-ASCII"))
    (.putInt buf (+ 36 (* 2 n)))
    (.put buf (.getBytes "WAVEfmt " "US-ASCII"))
    (.putInt buf 16)
    (.putShort buf (short 1))
    (.putShort buf (short 1))
    (.putInt buf rate)
    (.putInt buf (* 2 rate))
    (.putShort buf (short 2))
    (.putShort buf (short 16))
    (.put buf (.getBytes "data" "US-ASCII"))
    (.putInt buf (* 2 n))
    (dotimes [_ n]
      (.putShort buf (short (* 3000 (.nextGaussian rnd)))))
    (let [path (fs/create-tempfile :dir "/tmp/penpot" :prefix "test-noise-")]
      (with-open [out (java.io.FileOutputStream. (str path))]
        (.write out (.array buf)))
      {:filename "noise.wav" :path path :mtype "audio/wav" :size (fs/size path)})))

(t/deftest noise-is-cleaned-into-a-new-sound
  (if (and set-up? (fs/exists? "/home/penpot/rnnoise/build/rnnoise_demo"))
    (with-redefs [cf/get (th/config-get-mock
                          {:video-ml-dir ml-dir
                           :video-ml-models ml-models
                           :rnnoise-bin "/home/penpot/rnnoise/build/rnnoise_demo"})]
      (let [prof (th/create-profile* 1)
            file (file-of prof)
            out  (th/multipart-command! {::th/type :denoise-audio
                                         ::rpc/profile-id (:id prof)
                                         :file-id (:id file)
                                         :name "noise clean.wav"
                                         :content (noisy-wav 1)})]
        (t/is (nil? (:error out)))
        (t/is (= "audio/wav" (:mtype (:result out))))))
    (t/is true "voice cleaning is not set up here")))

(defn- jpeg
  "Bytes of a grey JPEG `w` by `h` pixels."
  [w h]
  (let [img (BufferedImage. w h BufferedImage/TYPE_INT_RGB)
        out (ByteArrayOutputStream.)]
    (doto (.createGraphics img)
      (.setColor java.awt.Color/GRAY)
      (.fillRect 0 0 w h)
      (.dispose))
    (ImageIO/write img "jpg" out)
    (.toByteArray out)))

(defn- frame-pack
  "A frame pack (see experiments/video/ml/frames.mjs) of `images`."
  [images]
  (let [size (reduce + 8 (map #(+ 4 (alength ^bytes %)) images))
        buf  (doto (ByteBuffer/allocate size)
               (.order ByteOrder/LITTLE_ENDIAN))]
    (.put buf (.getBytes "OSTF" "US-ASCII"))
    (.putInt buf (count images))
    (doseq [^bytes image images]
      (.putInt buf (alength image))
      (.put buf image))
    (.array buf)))

(defn- upload
  [^bytes bytes name mtype]
  (let [path (fs/create-tempfile :dir "/tmp/penpot" :prefix "test-jobs-")]
    (with-open [out (java.io.FileOutputStream. (str path))]
      (.write out bytes))
    {:filename name :path path :mtype mtype :size (alength bytes)}))

(defn- read-pack
  "The images of the frame pack a stream body writes, as byte arrays."
  [body]
  (let [out (ByteArrayOutputStream.)]
    (rcp/write-body-to-stream body {} out)
    (let [buf (doto (ByteBuffer/wrap (.toByteArray out))
                (.order ByteOrder/LITTLE_ENDIAN))
          magic (byte-array 4)]
      (.get buf magic)
      (assert (= "OSTF" (String. magic "US-ASCII")))
      (vec (repeatedly (.getInt buf)
                       #(let [image (byte-array (.getInt buf))]
                          (.get buf image)
                          image))))))

(defn- wait-for-job
  "Asks after the cut-out job until it ends; the last answer."
  [prof job-id]
  (loop [n 0]
    (let [out (th/command! {::th/type :matte-frames-status
                            ::rpc/profile-id (:id prof)
                            :job-id job-id})]
      (if (and (= :running (:status (:result out))) (< n 600))
        (do (Thread/sleep 200) (recur (inc n)))
        out))))

(defn- start-cut-out
  ([prof bytes] (start-cut-out prof bytes nil))
  ([prof bytes strokes] (start-cut-out prof (file-of prof) bytes strokes))
  ([prof file bytes strokes]
   (th/multipart-command!
    (cond-> {::th/type :start-matte-frames
             ::rpc/profile-id (:id prof)
             :file-id (:id file)
             :content (upload bytes "frames.ostf" "application/octet-stream")}
      strokes (assoc :strokes strokes)))))

(defn- square
  "Bytes of a dark grey JPEG `w` by `h` pixels with a light square in
  its middle half."
  [w h]
  (let [img (BufferedImage. w h BufferedImage/TYPE_INT_RGB)
        out (ByteArrayOutputStream.)]
    (doto (.createGraphics img)
      (.setColor (java.awt.Color. 90 90 90))
      (.fillRect 0 0 w h)
      (.setColor (java.awt.Color. 240 240 240))
      (.fillRect (quot w 4) (quot h 4) (quot w 2) (quot h 2))
      (.dispose))
    (ImageIO/write img "jpg" out)
    (.toByteArray out)))

(defn- green?
  "Whether pixel (x, y) of the JPEG `bytes` is near the key green."
  [^bytes bytes x y]
  (let [rgb (.getRGB (ImageIO/read (java.io.ByteArrayInputStream. bytes)) x y)
        r   (bit-and (bit-shift-right rgb 16) 0xff)
        g   (bit-and (bit-shift-right rgb 8) 0xff)
        b   (bit-and rgb 0xff)]
    (and (< r 40) (> g 215) (< b 40))))

(def ^:private sam-set-up?
  (fs/exists? (fs/join ml-models "mobilesam" "mobilesam-onnx-float"
                       "encoder_onnx" "encoder.onnx")))

(t/deftest frames-come-back-cut-out
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(jpeg 64 48) (jpeg 64 48)]))
            job-id (:job-id (:result start))
            status (wait-for-job prof job-id)
            result (th/command! {::th/type :matte-frames-result
                                 ::rpc/profile-id (:id prof)
                                 :job-id job-id})
            images (read-pack (:result result))]
        (t/is (nil? (:error start)))
        (t/is (= :done (:status (:result status))))
        (t/is (= 2 (count images)))
        (t/is (every? #(= 64 (.getWidth (ImageIO/read
                                         (java.io.ByteArrayInputStream. %))))
                      images))
        (t/testing "the result is handed over once"
          (let [again (th/command! {::th/type :matte-frames-result
                                    ::rpc/profile-id (:id prof)
                                    :job-id job-id})]
            (t/is (th/ex-of-type? (:error again) :not-found))))))
    (t/is true "model jobs are not set up here")))

(t/deftest frames-must-be-a-pack
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (.getBytes "not frames" "UTF-8"))
            status (wait-for-job prof (:job-id (:result start)))]
        (t/is (th/ex-of-type? (:error status) :validation))))
    (t/is true "model jobs are not set up here")))

(t/deftest the-brush-brings-back-what-the-cut-out-lost
  ;; No person: the cut-out keys it all green, and the stroke on the
  ;; square brings the square back, edge to edge.
  (if (and set-up? sam-set-up?)
    (with-redefs [cf/get (ml-config)]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(square 160 96)])
                                  "[{\"mode\":\"add\",\"points\":[[0.45,0.5],[0.55,0.5]]}]")
            job-id (:job-id (:result start))
            status (wait-for-job prof job-id)
            result (th/command! {::th/type :matte-frames-result
                                 ::rpc/profile-id (:id prof)
                                 :job-id job-id})
            [image] (read-pack (:result result))]
        (t/is (nil? (:error start)))
        (t/is (= :done (:status (:result status))))
        (t/is (not (green? image 80 48)) "the square's middle")
        (t/is (not (green? image 44 28)) "near the square's corner")
        (t/is (green? image 8 8) "the background")))
    (t/is true "the brush is not set up here")))

(t/deftest the-brush-takes-only-strokes
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof (th/create-profile* 1)
            file (file-of prof)]
        (doseq [bad ["not json"
                     "{\"mode\":\"add\"}"
                     "[{\"mode\":\"paint\",\"points\":[[0.5,0.5]]}]"
                     "[{\"mode\":\"add\",\"points\":[[2,0.5]]}]"]]
          (let [out (start-cut-out prof file (frame-pack [(jpeg 16 16)]) bad)]
            (t/is (th/ex-of-type? (:error out) :validation) bad)
            (t/is (= :bad-strokes (th/ex-code (:error out))) bad)))))
    (t/is true "model jobs are not set up here")))

(t/deftest cut-out-jobs-are-their-owners
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof   (th/create-profile* 1)
            other  (th/create-profile* 2)
            start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
            out    (th/command! {::th/type :matte-frames-status
                                 ::rpc/profile-id (:id other)
                                 :job-id (:job-id (:result start))})]
        (t/is (th/ex-of-type? (:error out) :not-found))
        (wait-for-job prof (:job-id (:result start)))))
    (t/is true "model jobs are not set up here")))

(defn- png
  "Bytes of a PNG `w` by `h` pixels."
  [w h]
  (let [img (BufferedImage. w h BufferedImage/TYPE_INT_RGB)
        out (ByteArrayOutputStream.)]
    (ImageIO/write img "png" out)
    (.toByteArray out)))

(t/deftest a-still-comes-back-twice-the-size
  (if set-up?
    (with-redefs [cf/get (ml-config)]
      (let [prof (th/create-profile* 1)
            out  (th/multipart-command!
                  {::th/type :upscale-image
                   ::rpc/profile-id (:id prof)
                   :file-id (:id (file-of prof))
                   :name "still (sharp).png"
                   :content (upload (png 30 21) "still.png" "image/png")})]
        (t/is (nil? (:error out)))
        (t/is (= "image/png" (:mtype (:result out))))
        (t/is (= [60 42] ((juxt :width :height) (:result out))))))
    (t/is true "model jobs are not set up here")))

(t/deftest only-stills-are-made-sharper
  (let [prof (th/create-profile* 1)
        out  (th/multipart-command!
              {::th/type :upscale-image
               ::rpc/profile-id (:id prof)
               :file-id (:id (file-of prof))
               :name "x.png"
               :content (upload (.getBytes "not an image" "UTF-8")
                                "x.png" "image/png")})]
    (t/is (th/ex-of-type? (:error out) :validation))))

;; --- Cut-outs on the GPU worker
;;
;; A fake RunPod endpoint stands in for the worker: it reads the frames
;; by the signed URL it is given and writes them back unchanged by the
;; other, through the S3 bucket of the test system's objects storage.

(defn- runpod-config
  "RunPod set up, and the local job not, so only the worker can run."
  []
  (th/config-get-mock {:video-ml-runpod-endpoint "endpoint-1"
                       :video-ml-runpod-api-key "test-key"
                       :video-ml-dir nil}))

(defn- s3-set-up?
  []
  (some? (get-in th/*system* [::sto/storage ::sto/backends :s3])))

(defn- fetch
  "A plain HTTP request, as the worker makes it: {:status :body}."
  ([url] (fetch url nil))
  ([url ^bytes body]
   (let [builder  (HttpRequest/newBuilder (URI. url))
         request  (if body
                    (.build (.PUT builder (HttpRequest$BodyPublishers/ofByteArray body)))
                    (.build (.GET builder)))
         response (.send (HttpClient/newHttpClient) request
                         (HttpResponse$BodyHandlers/ofByteArray))]
     {:status (.statusCode response) :body (.body response)})))

(defn- echo-frames
  "The worker's part: the frames back unchanged, and a finished status."
  [{:keys [input_url output_url]}]
  (let [frames (:body (fetch input_url))]
    (fetch output_url frames)
    {:status "COMPLETED" :output {:frames 1}}))

(defn- fake-runpod
  "`http/req` as RunPod answers it. Keeps the job's input in `seen`;
  `finish` takes that input and gives the job's final status."
  [seen finish]
  (fn [_ {:keys [uri body]} _]
    (cond
      (str/ends-with? uri "/endpoint-1/run")
      (do
        (reset! seen (:input (json/decode body :key-fn keyword)))
        {:status 200 :body (json/encode {:id "run-1" :status "IN_QUEUE"})})

      (str/ends-with? uri "/endpoint-1/status/run-1")
      {:status 200 :body (json/encode (finish @seen))}

      :else
      {:status 404 :body "{}"})))

(t/deftest frames-go-to-the-gpu-worker-and-back
  (if (s3-set-up?)
    (let [seen   (atom nil)
          frames (frame-pack [(jpeg 32 24) (jpeg 32 24)])]
      (with-redefs [cf/get (runpod-config)
                    http/req (fake-runpod seen echo-frames)]
        (let [prof   (th/create-profile* 1)
              start  (start-cut-out prof frames
                                    "[{\"mode\":\"add\",\"points\":[[0.5,0.5]]}]")
              job-id (:job-id (:result start))
              status (wait-for-job prof job-id)
              result (th/command! {::th/type :matte-frames-result
                                   ::rpc/profile-id (:id prof)
                                   :job-id job-id})]
          (t/is (nil? (:error start)))
          (t/is (= :done (:status (:result status))))
          (t/is (= 2 (count (read-pack (:result result)))))
          (t/is (= [{:mode "add" :points [[0.5 0.5]]}] (:strokes @seen)))
          (t/testing "the frames are gone from the bucket"
            (t/is (= 404 (:status (fetch (:input_url @seen)))))))))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-lost-status-answer-is-asked-again
  (if (s3-set-up?)
    (let [seen  (atom nil)
          asks  (atom 0)
          fake  (fake-runpod seen echo-frames)
          flaky (fn [cfg request opts]
                  (if (and (str/includes? (:uri request) "/status/")
                           (= 1 (swap! asks inc)))
                    {:status 502 :body "{}"}
                    (fake cfg request opts)))]
      (with-redefs [cf/get (runpod-config)
                    http/req flaky]
        (let [prof   (th/create-profile* 1)
              start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
              status (wait-for-job prof (:job-id (:result start)))]
          (t/is (= :done (:status (:result status))))
          (t/is (= 2 @asks)))))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-gpu-worker-refusal-is-the-callers-to-fix
  (if (s3-set-up?)
    (with-redefs [cf/get (runpod-config)
                  http/req (fake-runpod (atom nil)
                                        (constantly {:status "COMPLETED"
                                                     :output {:error "bad-media"}}))]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
            status (wait-for-job prof (:job-id (:result start)))]
        (t/is (th/ex-of-type? (:error status) :validation))
        (t/is (= :bad-media (th/ex-code (:error status))))))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-gpu-worker-failure-is-a-failed-cut-out
  (if (s3-set-up?)
    (with-redefs [cf/get (runpod-config)
                  http/req (fake-runpod (atom nil)
                                        (constantly {:status "FAILED"
                                                     :error "Traceback (most recent call last)"}))]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
            status (wait-for-job prof (:job-id (:result start)))]
        (t/is (th/ex-of-type? (:error status) :internal))
        (t/is (= :video-ml-failed (th/ex-code (:error status))))))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-refused-gpu-request-is-a-failed-cut-out
  (if (s3-set-up?)
    (with-redefs [cf/get (runpod-config)
                  http/req (constantly {:status 401 :body "{}"})]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
            status (wait-for-job prof (:job-id (:result start)))]
        (t/is (nil? (:error start)))
        (t/is (= :video-ml-failed (th/ex-code (:error status))))))
    (t/is true "the objects storage is not S3 here")))

(defn- local-job
  "`ml/run-job` as the local Node job runs it: the frames back
  unchanged. Counts its runs in `runs`."
  [runs]
  (fn [_ _ {:keys [in out]} & _]
    (swap! runs inc)
    (java.nio.file.Files/copy ^java.nio.file.Path (fs/path in)
                              ^java.nio.file.Path (fs/path out)
                              ^"[Ljava.nio.file.CopyOption;"
                              (into-array java.nio.file.CopyOption
                                          [java.nio.file.StandardCopyOption/REPLACE_EXISTING]))))

(defn- cut-out-with-local-job
  "Runs a cut-out of one frame with the worker answering as `fake-req`
  and the local job set up; the job's status and the local runs."
  [fake-req]
  (let [runs (atom 0)]
    (with-redefs [cf/get (runpod-config)
                  http/req fake-req
                  ml/available? (constantly true)
                  ml/run-job (local-job runs)]
      (let [prof   (th/create-profile* 1)
            start  (start-cut-out prof (frame-pack [(jpeg 16 16)]))
            status (wait-for-job prof (:job-id (:result start)))]
        {:status status :runs @runs}))))

(t/deftest a-worker-that-cannot-take-the-job-hands-it-to-the-local-job
  (if (s3-set-up?)
    (let [{:keys [status runs]} (cut-out-with-local-job
                                 (constantly {:status 503 :body "{}"}))]
      (t/is (= :done (:status (:result status))))
      (t/is (= 1 runs)))
    (t/is true "the objects storage is not S3 here")))

(t/deftest an-unreachable-worker-hands-the-job-to-the-local-job
  (if (s3-set-up?)
    (let [{:keys [status runs]} (cut-out-with-local-job
                                 (fn [& _] (throw (java.net.ConnectException. "refused"))))]
      (t/is (= :done (:status (:result status))))
      (t/is (= 1 runs)))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-job-the-worker-lost-goes-to-the-local-job
  (if (s3-set-up?)
    (let [fake (fake-runpod (atom nil) echo-frames)
          lost (fn [cfg request opts]
                 (if (str/includes? (:uri request) "/status/")
                   {:status 404 :body "{}"}
                   (fake cfg request opts)))
          {:keys [status runs]} (cut-out-with-local-job lost)]
      (t/is (= :done (:status (:result status))))
      (t/is (= 1 runs)))
    (t/is true "the objects storage is not S3 here")))

(t/deftest a-job-the-worker-failed-is-not-run-again
  (if (s3-set-up?)
    (let [{:keys [status runs]} (cut-out-with-local-job
                                 (fake-runpod (atom nil)
                                              (constantly {:status "FAILED"
                                                           :error "failed"})))]
      (t/is (= :video-ml-failed (th/ex-code (:error status))))
      (t/is (zero? runs)))
    (t/is true "the objects storage is not S3 here")))

(t/deftest cut-outs-need-the-worker-or-the-local-job
  (with-redefs [cf/get (th/config-get-mock {:video-ml-runpod-endpoint nil
                                            :video-ml-dir nil})]
    (let [prof  (th/create-profile* 1)
          start (start-cut-out prof (frame-pack [(jpeg 16 16)]))]
      (t/is (th/ex-of-code? (:error start) :video-ml-unavailable)))))
