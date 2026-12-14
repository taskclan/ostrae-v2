;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns common-tests.types.video-test
  (:require
   [app.common.files.changes :as cfc]
   [app.common.files.changes-builder :as pcb]
   [app.common.files.helpers :as cfh]
   [app.common.schema :as sm]
   [app.common.test-helpers.files :as thf]
   [app.common.test-helpers.ids-map :as thi]
   [app.common.types.file :as ctf]
   [app.common.types.video :as ctvd]
   [app.common.uuid :as uuid]
   [clojure.test :as t]))

(t/use-fixtures :each thi/test-fixture)

(def second-ticks ctvd/ticks-per-second)

(defn- video-clip
  [id start]
  {:id id
   :kind :video
   :track-id "video-1"
   :name "a.mp4"
   :media-id (uuid/custom 1 1)
   :start start
   :duration (* 6 second-ticks)
   :in 0
   :opacity 1
   :volume 1})

(def a (uuid/custom 0 1))
(def b (uuid/custom 0 2))

(defn- two-clips
  []
  (-> (ctvd/default-timeline)
      (assoc-in [:clips a] (video-clip a 0))
      (assoc-in [:clips b] (video-clip b (* 6 second-ticks)))))

(defn- timeline
  [file]
  (:timeline (thf/current-page file)))

(defn- changes-to
  [file new-timeline]
  (-> (pcb/empty-changes)
      (pcb/with-page (thf/current-page file))
      (pcb/set-video-timeline new-timeline)))

(defn- undo
  [file changes]
  (ctf/update-file-data file #(cfc/process-changes % (:undo-changes changes) true)))

(defn- video-file
  []
  (let [file (thf/sample-file :file1 :page-label :page1)]
    (thf/apply-changes file (changes-to file (two-clips)))))

(t/deftest make-a-page-a-video
  (let [file    (thf/sample-file :file1 :page-label :page1)
        changes (changes-to file (two-clips))
        file'   (thf/apply-changes file changes)]
    (t/is (= (two-clips) (timeline file')))
    (t/is (nil? (timeline (undo file' changes))))))

(t/deftest edit-one-clip
  (let [file    (video-file)
        changes (changes-to file (assoc-in (two-clips) [:clips b :opacity] 0.5))
        file'   (thf/apply-changes file changes)]
    (t/is (= [:set-video-clip] (map :type (:redo-changes changes))))
    (t/is (= 0.5 (get-in (timeline file') [:clips b :opacity])))
    (t/is (= (two-clips) (timeline (undo file' changes))))))

(t/deftest remove-a-clip-and-undo
  (let [file    (video-file)
        changes (changes-to file (update (two-clips) :clips dissoc a))
        file'   (thf/apply-changes file changes)]
    (t/is (= [b] (keys (:clips (timeline file')))))
    (t/is (= (two-clips) (timeline (undo file' changes))))))

(t/deftest change-the-format
  (let [file    (video-file)
        changes (changes-to file (assoc (two-clips) :width 1080 :height 1920))
        file'   (thf/apply-changes file changes)]
    (t/is (= [:set-video-timeline] (map :type (:redo-changes changes))))
    (t/is (= [1080 1920] ((juxt :width :height) (timeline file'))))
    (t/is (= (:clips (two-clips)) (:clips (timeline file'))))))

(t/deftest nothing-changed-makes-no-changes
  (let [changes (changes-to (video-file) (two-clips))]
    (t/is (empty? (:redo-changes changes)))
    (t/is (empty? (:undo-changes changes)))))

(t/deftest remove-the-timeline-and-undo
  (let [file    (video-file)
        changes (changes-to file nil)
        file'   (thf/apply-changes file changes)]
    (t/is (nil? (timeline file')))
    (t/is (= (two-clips) (timeline (undo file' changes))))))

(t/deftest edits-to-different-clips-merge
  (let [file  (video-file)
        mine  (changes-to file (assoc-in (two-clips) [:clips a :opacity] 0.2))
        yours (changes-to file (assoc-in (two-clips) [:clips b :volume] 0))
        file' (-> file
                  (thf/apply-changes mine)
                  (thf/apply-changes yours))]
    (t/is (= 0.2 (get-in (timeline file') [:clips a :opacity])))
    (t/is (= 0 (get-in (timeline file') [:clips b :volume])))))

(t/deftest a-clip-on-a-page-without-timeline-is-ignored
  (let [file    (thf/sample-file :file1 :page-label :page1)
        change  {:type :set-video-clip
                 :page-id (thf/current-page-id file)
                 :id a
                 :clip (video-clip a 0)}
        file'   (ctf/update-file-data file #(cfc/process-changes % [change] true))]
    (t/is (nil? (timeline file')))))

(t/deftest rejects-a-malformed-clip
  (let [file   (thf/sample-file :file1 :page-label :page1)
        change {:type :set-video-clip
                :page-id (thf/current-page-id file)
                :id a
                :clip (assoc (video-clip a 0) :duration 0)}]
    (t/is (thrown? #?(:clj Exception :cljs :default)
                   (cfc/process-changes (:data file) [change] true)))))

(def ^:private bin-media
  {:id (uuid/custom 1 1)
   :name "a.mp4"
   :mtype "video/mp4"
   :width 1280
   :height 720
   :duration 6.0})

(t/deftest add-to-the-media-bin-and-undo
  (let [file    (video-file)
        changes (changes-to file (assoc-in (two-clips) [:media (:id bin-media)] bin-media))
        file'   (thf/apply-changes file changes)]
    (t/is (= [:set-video-media] (map :type (:redo-changes changes))))
    (t/is (= {(:id bin-media) bin-media} (:media (timeline file'))))
    (t/is (= (two-clips) (timeline (undo file' changes))))))

(t/deftest media-a-video-page-uses-is-kept
  (let [other (uuid/custom 2 2)
        file  (video-file)
        file  (thf/apply-changes
               file
               (changes-to file (assoc-in (two-clips) [:media other] (assoc bin-media :id other))))]
    (t/is (= #{(uuid/custom 1 1) other}
             (cfh/collect-used-media (:data file))))))

(t/deftest duplicating-relinks-clips-and-the-bin
  (let [old-id (uuid/custom 1 1)
        new-id (uuid/custom 3 3)
        tl     (-> (two-clips)
                   (assoc-in [:media old-id] bin-media))
        tl'    (cfh/relink-refs tl #(if (= % old-id) new-id %))]
    (t/is (= #{new-id} (into #{} (map :media-id) (vals (:clips tl')))))
    (t/is (= {new-id (assoc bin-media :id new-id)} (:media tl')))))

(t/deftest track-flags-and-audio-tracks-are-valid
  (let [timeline (-> (two-clips)
                     (update :tracks conj {:id "audio-1" :kind :audio :name "Audio 1"
                                           :muted true})
                     (update-in [:tracks 0] assoc :locked true :hidden true)
                     (assoc-in [:clips (uuid/custom 0 3)]
                               {:id (uuid/custom 0 3)
                                :kind :audio
                                :track-id "audio-1"
                                :media-id (uuid/custom 1 1)
                                :start 0
                                :duration second-ticks
                                :in 0
                                :volume 1}))]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest text-style-is-valid
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :text :track-id "text" :text "Hi"
                            :start 0 :duration second-ticks
                            :font "worksans" :italic true :align "left"
                            :letter-spacing 2 :line-height 1.2 :shadow false
                            :background true :background-color "#112233"
                            :rotation 15})]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest text-alignment-stays-a-string-when-decoded
  ;; The backend decodes request params with the json transformer
  ;; before it validates them; a keyword here fails validation.
  (let [decode (sm/decoder ctvd/schema:clip (sm/json-transformer))
        clip   (decode {:id (uuid/custom 0 4) :kind "text" :track-id "text"
                        :text "Hi" :start 0 :duration second-ticks
                        :align "left"})]
    (t/is (= "left" (:align clip)))
    (t/is (= :text (:kind clip)))))

(t/deftest clip-looks-are-valid
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :text :track-id "text" :text "Hi"
                            :start 0 :duration second-ticks
                            :transition-in {:type "dissolve" :duration 100}
                            :transition-out {:type "dip-black" :duration 100}
                            :effects [{:type "blur" :amount 0.5}
                                      {:type "glow" :amount 1 :enabled false}]
                            :filter {:name "noir" :strength 0.4}})]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest rejects-bad-clip-looks
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :text :track-id "text" :text "Hi"
              :start 0 :duration second-ticks}
        bad? (fn [extra]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (merge clip extra)))))]
    (t/is (bad? {:transition-in {:type "spin" :duration 1}}))
    (t/is (bad? {:effects [{:type "blur" :amount 2}]}))
    (t/is (bad? {:effects [{:type "emboss" :amount 0.5}]}))
    (t/is (not (bad? {:effects [{:type "sharpen" :amount 0.5}
                                {:type "rgb-split" :amount 0.2}]})))
    (t/is (bad? {:effects (vec (repeat 9 {:type "blur" :amount 0.1}))}))
    (t/is (bad? {:filter {:name "mono" :strength -1}}))))

(t/deftest clip-looks-stay-strings-when-decoded
  (let [decode (sm/decoder ctvd/schema:clip (sm/json-transformer))
        clip   (decode {:id (uuid/custom 0 4) :kind "text" :track-id "text"
                        :text "Hi" :start 0 :duration second-ticks
                        :transition-in {:type "wipe" :duration 10}
                        :effects [{:type "grain" :amount 0.3}]
                        :filter {:name "warm" :strength 1}})]
    (t/is (= "wipe" (get-in clip [:transition-in :type])))
    (t/is (= "grain" (get-in clip [:effects 0 :type])))
    (t/is (= "warm" (get-in clip [:filter :name])))))

(t/deftest speed-crop-and-masks-are-valid
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :video :track-id "video-1"
                            :start 0 :duration second-ticks :in 0
                            :media-id (uuid/custom 0 5)
                            :speed 2.5 :reverse true :keep-pitch false
                            :crop {:left 0.1 :top 0 :right 0.2 :bottom 0.05}
                            :mask {:shape "ellipse" :x 0 :y -0.5
                                   :width 0.7 :height 0.7 :rotation 30
                                   :feather 0.2 :invert true}})]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (ctvd/valid-timeline?
           (assoc-in timeline [:clips id :freeze] true)))))

(t/deftest rejects-bad-speed-crop-and-masks
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :video :track-id "video-1"
              :start 0 :duration second-ticks}
        mask {:shape "rect" :x 0 :y 0 :width 1 :height 1 :rotation 0
              :feather 0 :invert false}
        bad? (fn [extra]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (merge clip extra)))))]
    (t/is (not (bad? {:mask mask})))
    (t/is (bad? {:speed 0}))
    (t/is (bad? {:speed 20}))
    (t/is (bad? {:crop {:left 0.95 :top 0 :right 0 :bottom 0}}))
    (t/is (bad? {:crop {:left 0.1}}))
    (t/is (bad? {:mask (assoc mask :shape "star")}))
    (t/is (bad? {:mask (assoc mask :feather 2)}))))

(t/deftest mask-shapes-stay-strings-when-decoded
  (let [decode (sm/decoder ctvd/schema:clip (sm/json-transformer))
        clip   (decode {:id (uuid/custom 0 4) :kind "video"
                        :track-id "video-1" :start 0 :duration second-ticks
                        :mask {:shape "mirror" :x 0 :y 0 :width 1
                               :height 0.4 :rotation 0 :feather 0.1
                               :invert false}})]
    (t/is (= "mirror" (get-in clip [:mask :shape])))))

(t/deftest keyframes-are-valid
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :text :track-id "text" :text "Hi"
                            :start 0 :duration second-ticks
                            :keyframes {:x [{:t 0 :v 0 :ease "ease-in"}
                                            {:t 100 :v 50}]
                                        :maskFeather [{:t 0 :v 0.2 :ease "custom"
                                                       :curve [0.2 1.4 0.6 1]}]
                                        :effectRgbSplit [{:t 0 :v 0} {:t 100 :v 1}]
                                        :gradeExposure [{:t 0 :v -1}]
                                        :filterStrength [{:t 0 :v 0.5}]
                                        :gradeLiftHue [{:t 0 :v 350} {:t 100 :v 10}]
                                        :curveRed [{:t 0 :pts [[0 0] [1 0.5]]}
                                                   {:t 100 :pts [[0 0] [0.5 0.4] [1 1]] :ease "ease"}]}})]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest rejects-bad-keyframes
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :text :track-id "text" :text "Hi"
              :start 0 :duration second-ticks}
        bad? (fn [keyframes]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (assoc clip :keyframes keyframes)))))]
    (t/is (bad? {:color [{:t 0 :v 1}]}))
    (t/is (bad? {:effectEmboss [{:t 0 :v 1}]}))
    ;; A curve's keys hold points, a number's keys numbers.
    (t/is (bad? {:curveMaster [{:t 0 :v 1}]}))
    (t/is (bad? {:curveMaster [{:t 0 :pts [[0 0]]}]}))
    (t/is (bad? {:gradeLiftHue [{:t 0 :pts [[0 0] [1 1]]}]}))
    (t/is (bad? {:x [{:t -1 :v 1}]}))
    (t/is (bad? {:x [{:t 0 :v 1 :ease "bounce"}]}))
    (t/is (bad? {:x [{:t 0 :v 1 :ease "custom" :curve [0 1]}]}))))

(t/deftest keyframes-decode-from-json
  (let [decode (sm/decoder ctvd/schema:clip (sm/json-transformer))
        clip   (decode {:id (uuid/custom 0 4) :kind "text" :track-id "text"
                        :text "Hi" :start 0 :duration second-ticks
                        :keyframes {"maskX" [{:t 0 :v 0.5 :ease "hold"}]
                                    "curveBlue" [{:t 0 :pts [[0 0] [1 0.5]]}]}})]
    (t/is (= [{:t 0 :v 0.5 :ease "hold"}] (get-in clip [:keyframes :maskX])))
    (t/is (= [{:t 0 :pts [[0 0] [1 0.5]]}] (get-in clip [:keyframes :curveBlue])))))

(t/deftest clip-sound-is-valid
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :video :track-id "video-1"
                            :start 0 :duration second-ticks :in 0
                            :media-id (uuid/custom 0 5)
                            :pan -0.5 :eq {:low 3 :mid -2 :high 0}
                            :compressor 0.4 :gate 0.2 :pitch -3 :voice "radio"
                            :keyframes {:pan [{:t 0 :v -1} {:t 100 :v 1}]}})]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest rejects-bad-clip-sound
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :video :track-id "video-1"
              :start 0 :duration second-ticks}
        bad? (fn [extra]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (merge clip extra)))))]
    (t/is (bad? {:pan 2}))
    (t/is (bad? {:eq {:low 30 :mid 0 :high 0}}))
    (t/is (bad? {:eq {:low 1}}))
    (t/is (bad? {:pitch 13}))
    (t/is (bad? {:voice "kazoo"}))
    (t/is (bad? {:gate 1.5}))))

(t/deftest clip-colour-and-adjustment-clips-are-valid
  (let [id       (uuid/custom 0 4)
        adj      (uuid/custom 0 6)
        timeline (-> (ctvd/default-timeline)
                     (assoc-in [:clips id]
                               {:id id :kind :video :track-id "video-1"
                                :start 0 :duration second-ticks :in 0
                                :media-id (uuid/custom 0 5)
                                :grade {:exposure 0.5 :contrast -0.2
                                        :lift {:hue 220 :amount 0.3 :luma 0}}
                                :curves {:master [[0 0.1] [0.5 0.6] [1 1]]}
                                :hue-curves {:hue [[0 0.6] [0.5 0.4]]
                                             :sat [[0.3 0.8]]}
                                :lut {:name "teal-orange" :strength 0.7}
                                :ramp [[0 0.5] [1 2]]
                                :chroma {:color "#00ff00" :tolerance 0.3
                                         :softness 0.2 :spill 0.5}})
                     (assoc-in [:clips adj]
                               {:id adj :kind :adjustment :track-id "video-2"
                                :start 0 :duration second-ticks
                                :x 0 :y 0 :scale 1 :opacity 1
                                :filter {:name "mono" :strength 1}
                                :grade {:saturation 0.4}}))]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest rejects-bad-clip-colour
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :video :track-id "video-1"
              :start 0 :duration second-ticks}
        bad? (fn [extra]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (merge clip extra)))))]
    (t/is (bad? {:grade {:exposure 4}}))
    (t/is (bad? {:grade {:lift {:hue 10 :amount 2 :luma 0}}}))
    (t/is (bad? {:curves {:red [[0 0]]}}))
    (t/is (bad? {:curves {:red [[0 0] [1 2]]}}))
    (t/is (bad? {:hue-curves {:sat []}}))
    (t/is (bad? {:hue-curves {:hue [[0 1.5]]}}))
    (t/is (bad? {:lut {:name "x" :strength 2}}))
    (t/is (bad? {:ramp [[0 1]]}))
    (t/is (bad? {:ramp [[0 1 2] [1 1 2]]}))
    (t/is (bad? {:lut {:name "x" :strength 1 :data (apply str (repeat 20001 "A"))}}))
    (t/is (bad? {:chroma {:color "green" :tolerance 0.3 :softness 0.2 :spill 0}}))
    (t/is (bad? {:kind :hologram}))))

(t/deftest rejects-an-unknown-text-alignment
  (let [id       (uuid/custom 0 4)
        timeline (assoc-in (ctvd/default-timeline) [:clips id]
                           {:id id :kind :text :track-id "text" :text "Hi"
                            :start 0 :duration second-ticks :align "justify"})]
    (t/is (not (ctvd/valid-timeline? timeline)))))

(t/deftest stickers-text-animations-and-cuts-are-valid
  (let [s        (uuid/custom 0 7)
        t1       (uuid/custom 0 8)
        t2       (uuid/custom 0 9)
        timeline (-> (ctvd/default-timeline)
                     (assoc-in [:clips s]
                               {:id s :kind :sticker :track-id "video-2"
                                :start 0 :duration second-ticks
                                :sticker "star" :color "#ffd23f"
                                :x 0 :y 0 :scale 1 :opacity 1})
                     (assoc-in [:clips t1]
                               {:id t1 :kind :text :track-id "text"
                                :start 0 :duration second-ticks :text "A"
                                :text-in {:type "rise" :duration 100}})
                     (assoc-in [:clips t2]
                               {:id t2 :kind :text :track-id "text"
                                :start second-ticks :duration second-ticks
                                :text "B"
                                :cut-in {:type "dissolve" :duration 100}
                                :text-out {:type "typewriter" :duration 100}}))]
    (t/is (ctvd/valid-timeline? timeline))))

(t/deftest rejects-bad-stickers-and-text-animations
  (let [id   (uuid/custom 0 4)
        clip {:id id :kind :sticker :track-id "video-1"
              :start 0 :duration second-ticks}
        bad? (fn [extra]
               (not (ctvd/valid-timeline?
                     (assoc-in (ctvd/default-timeline) [:clips id]
                               (merge clip extra)))))]
    (t/is (bad? {:sticker "dragon"}))
    (t/is (bad? {:text-in {:type "spin" :duration 1}}))
    (t/is (bad? {:cut-in {:type "dissolve" :duration -1}}))))

(t/deftest own-templates-are-valid
  (let [valid? (sm/validator ctvd/schema:template)
        template {:id (uuid/custom 0 1)
                  :name "My lower third"
                  :height 720
                  :clips [{:kind :sticker :sticker "bar" :start 0
                           :duration second-ticks :lane 0}
                          {:kind :text :text "Name" :start 100
                           :duration second-ticks :lane 0
                           :text-in {:type "words" :duration 50}}]}]
    (t/is (valid? template))
    (t/is (not (valid? (assoc template :clips []))))
    (t/is (not (valid? (assoc-in template [:clips 0 :lane] -1))))
    (t/is (not (valid? (update-in template [:clips 0] dissoc :lane))))
    (t/testing "video clips and image stickers are slots"
      (let [slotted (update template :clips conj
                            {:kind :video :start 0 :duration second-ticks
                             :lane 0 :slot 0}
                            {:kind :sticker :start 0 :duration second-ticks
                             :lane 1 :slot 1})]
        (t/is (valid? slotted))
        (t/is (not (valid? (assoc-in slotted [:clips 2 :slot] -1))))))))
