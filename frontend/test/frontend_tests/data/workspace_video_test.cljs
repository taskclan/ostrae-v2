;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.data.workspace-video-test
  (:require
   ["@penpot/video" :as video]
   [app.common.files.changes :as cfc]
   [app.common.schema :as sm]
   [app.common.types.video :as ctvd]
   [app.common.uuid :as uuid]
   [app.main.data.workspace.video :as dwv]
   [beicon.v2.core :as rx]
   [cljs.test :as t :include-macros true]))

(def ^:private second-ticks ctvd/ticks-per-second)

(def ^:private media
  #js {:id "6a7bd2a2-4d6c-80b4-8007-3b6f2a8d1c01" :name "a.mp4" :duration 6})

(defn- video-page
  "A page holding `timeline`, made through the changes a real page uses."
  [timeline]
  (let [page    {:id #uuid "6a7bd2a2-4d6c-80b4-8007-3b6f2a8d1c00"
                 :name "Video"
                 :objects {}}
        changes (dwv/timeline-changes nil page timeline)]
    (-> {:pages-index {(:id page) page} :pages [(:id page)]}
        (cfc/process-changes (:redo-changes changes) true)
        (get-in [:pages-index (:id page)]))))

(defn- edit
  "Applies the engine's edit `f` to `page`'s timeline through changes.
  Returns the page after and the changes."
  [page f]
  (let [doc     (f (dwv/timeline->engine (:timeline page)))
        changes (dwv/timeline-changes nil page (dwv/engine->timeline doc))
        apply!  (fn [page changes]
                  (-> {:pages-index {(:id page) page} :pages [(:id page)]}
                      (cfc/process-changes changes true)
                      (get-in [:pages-index (:id page)])))]
    {:page (apply! page (:redo-changes changes))
     :undone (apply! (apply! page (:redo-changes changes)) (:undo-changes changes))
     :changes changes}))

(defn- spans
  [page]
  (->> (vals (get-in page [:timeline :clips]))
       (sort-by :start)
       (map (fn [{:keys [start duration track-id]}]
              [track-id (/ start second-ticks) (/ duration second-ticks)]))))

(t/deftest an-empty-timeline-matches-the-engine
  (let [doc (dwv/timeline->engine (ctvd/default-timeline))]
    (t/is (= (js->clj (video/emptyTimeline) :keywordize-keys true)
             (js->clj doc :keywordize-keys true)))))

(t/deftest engine-edits-round-trip-through-changes
  (let [page (video-page (ctvd/default-timeline))
        {:keys [page]} (edit page #(video/addVideoClip % #js {:id (dwv/new-clip-id) :media media}))
        {:keys [page]} (edit page #(video/addVideoClip % #js {:id (dwv/new-clip-id) :media media}))
        {:keys [page undone changes]}
        (edit page #(video/split % (* 2 second-ticks) #js {:newId dwv/new-clip-id}))]
    (t/is (= [["video-1" 0 2] ["video-1" 2 4] ["video-1" 6 6]] (spans page)))
    ;; Splitting changes one clip and adds one.
    (t/is (= 2 (count (:redo-changes changes))))
    (t/is (= [["video-1" 0 6] ["video-1" 6 6]] (spans undone)))
    (t/is (ctvd/valid-timeline? (:timeline page)))))

(t/deftest the-engine-reads-back-what-it-wrote
  (let [page (video-page (ctvd/default-timeline))
        {:keys [page]} (edit page #(video/addVideoClip % #js {:id (dwv/new-clip-id) :media media}))
        {:keys [page]} (edit page #(video/addTextClip % #js {:id (dwv/new-clip-id) :at 0 :text "Hi"}))
        ^js doc   (dwv/timeline->engine (:timeline page))
        back      (dwv/timeline->engine (dwv/engine->timeline doc))
        ^js track (aget (.-tracks doc) 2)
        ^js first (aget (.-clips track) 0)
        ^js found (video/findClip doc (.-id first))]
    (t/is (= (js->clj doc) (js->clj back)))
    (t/is (= "6a7bd2a2-4d6c-80b4-8007-3b6f2a8d1c01"
             (.. found -clip -mediaId)))))

(t/deftest an-edit-keeps-the-media-bin
  (let [media-id #uuid "6a7bd2a2-4d6c-80b4-8007-3b6f2a8d1c01"
        bin      {media-id {:id media-id :name "a.mp4" :mtype "video/mp4"
                            :width 1280 :height 720 :duration 6}}
        page     (video-page (assoc (ctvd/default-timeline) :media bin))
        doc      (video/addVideoClip (dwv/timeline->engine (:timeline page))
                                     #js {:id (dwv/new-clip-id) :media media})
        timeline (dwv/page-timeline page doc)
        changes  (dwv/timeline-changes nil page timeline)]
    (t/is (= bin (:media timeline)))
    (t/is (ctvd/valid-timeline? timeline))
    ;; Only the new clip changes; the bin is left alone.
    (t/is (= [:set-video-clip] (map :type (:redo-changes changes))))))

(t/deftest an-edit-the-engine-refuses-makes-no-changes
  (let [page (video-page (ctvd/default-timeline))
        {:keys [changes]} (edit page #(video/addVideoClip % #js {:id (dwv/new-clip-id)
                                                                 :media media
                                                                 :trackId "text"}))]
    (t/is (empty? (:redo-changes changes)))))

(t/deftest track-flags-round-trip-and-false-is-absent
  (let [page (video-page (ctvd/default-timeline))
        {:keys [page undone]}
        (edit page #(-> %
                        (video/setTrack "video-1" #js {:locked true :muted true})
                        (video/setTrack "text" #js {:hidden true})))
        tracks (get-in page [:timeline :tracks])]
    (t/is (= [{:id "text" :kind :text :name "Text" :hidden true}
              {:id "video-2" :kind :video :name "Video 2"}
              {:id "video-1" :kind :video :name "Video 1" :locked true :muted true}]
             tracks))
    (t/is (= (:tracks (ctvd/default-timeline)) (get-in undone [:timeline :tracks])))
    (t/is (ctvd/valid-timeline? (:timeline page)))))

(t/deftest audio-tracks-and-text-style-round-trip
  (let [page (video-page (ctvd/default-timeline))
        text-id (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addTrack #js {:id "audio-1" :kind "audio" :name "Audio 1"})
                        (video/addAudioClip #js {:id (dwv/new-clip-id) :media media})
                        (video/addTextClip #js {:id text-id :at 0 :text "Hi"
                                                :style #js {:italic true
                                                            :align "left"
                                                            :background true
                                                            :backgroundColor "#112233"
                                                            :letterSpacing 2}})
                        (video/updateClip text-id #js {:rotation 10})))
        timeline (:timeline page)
        text     (get-in timeline [:clips (uuid text-id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= [["audio-1" 0 6] ["text" 0 3]] (sort (spans page))))
    (t/is (= {:italic true :align "left" :background true
              :background-color "#112233" :letter-spacing 2 :rotation 10}
             (select-keys text [:italic :align :background :background-color
                                :letter-spacing :rotation])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest clip-looks-round-trip
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/setTransition id "in" "wipe")
                        (video/setTransition id "out" "dip-black")
                        (video/addEffect id "blur")
                        (video/addEffect id "grain")
                        (video/updateEffect id 1 #js {:enabled false})
                        (video/updateClip id #js {:filter #js {:name "noir" :strength 0.4}})))
        timeline (:timeline page)
        clip     (get-in timeline [:clips (uuid id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= {:type "wipe" :duration video/DEFAULT_TRANSITION} (:transition-in clip)))
    (t/is (= "dip-black" (get-in clip [:transition-out :type])))
    (t/is (= [{:type "blur" :amount 0.5} {:type "grain" :amount 0.5 :enabled false}]
             (:effects clip)))
    (t/is (= {:name "noir" :strength 0.4} (:filter clip)))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest speed-crop-and-masks-round-trip
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/setSpeed id 2)
                        (video/setRamp id #js [#js [0 0.5] #js [1 2]])
                        (video/updateClip id #js {:reverse true
                                                  :keepPitch false
                                                  :crop #js {:left 0.1 :top 0.2
                                                             :right 0 :bottom 0}
                                                  :mask #js {:shape "ellipse"
                                                             :invert true}})
                        (video/freezeFrame id 0 #js {:duration 705600000
                                                     :newId (fn [_] (dwv/new-clip-id))})))
        timeline (:timeline page)
        clips    (vals (:clips timeline))
        clip     (get-in timeline [:clips (uuid id)])
        still    (first (filter :freeze clips))
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= [[0 0.5] [1 2]] (:ramp clip)))
    (t/is (nil? (:ramp still)))
    (t/is (= {:speed 2 :reverse true :keep-pitch false}
             (select-keys clip [:speed :reverse :keep-pitch])))
    (t/is (= {:left 0.1 :top 0.2 :right 0 :bottom 0} (:crop clip)))
    (t/is (= {:shape "ellipse" :invert true}
             (select-keys (:mask clip) [:shape :invert])))
    (t/is (some? still))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest keyframes-round-trip
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        sec  (video/toTicks 1)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/updateClip id #js {:mask #js {:shape "rect"}})
                        (video/setKeyframe id "x" 0 0)
                        (video/setKeyframe id "x" sec 120)
                        (video/setKeyframeEase id "x" 0 "custom" #js [0.2 1.3 0.5 1])
                        (video/setKeyframe id "maskWidth" sec 0.5)))
        timeline (:timeline page)
        clip     (get-in timeline [:clips (uuid id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= [{:t 0 :v 0 :ease "custom" :curve [0.2 1.3 0.5 1]} {:t sec :v 120}]
             (get-in clip [:keyframes :x])))
    (t/is (= [{:t sec :v 0.5}] (get-in clip [:keyframes :maskWidth])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest colour-keys-round-trip
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        sec  (video/toTicks 1)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/addEffect id "blur" 0.5)
                        (video/setKeyframe id "effectBlur" 0 0)
                        (video/setKeyframe id "gradeLiftHue" 0 350)
                        (video/setKeyframe id "curveRed" 0 #js [#js [0 0] #js [1 0.5]])
                        (video/setKeyframe id "curveRed" sec #js [#js [0 0.1] #js [1 1]])))
        timeline (:timeline page)
        clip     (get-in timeline [:clips (uuid id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= [{:t 0 :pts [[0 0] [1 0.5]]} {:t sec :pts [[0 0.1] [1 1]]}]
             (get-in clip [:keyframes :curveRed])))
    (t/is (= [{:t 0 :v 350}] (get-in clip [:keyframes :gradeLiftHue])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest clip-sound-round-trips
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/updateClip id #js {:pan 0.25
                                                  :eq #js {:low 4 :mid 0 :high -2}
                                                  :compressor 0.5
                                                  :gate 0.3
                                                  :pitch 2
                                                  :voice "hall"})))
        timeline (:timeline page)
        clip     (get-in timeline [:clips (uuid id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= {:pan 0.25 :eq {:low 4 :mid 0 :high -2} :compressor 0.5
              :gate 0.3 :pitch 2 :voice "hall"}
             (select-keys clip [:pan :eq :compressor :gate :pitch :voice])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest clip-colour-and-adjustment-clips-round-trip
  (let [page (video-page (ctvd/default-timeline))
        id   (dwv/new-clip-id)
        adj  (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id id :media media})
                        (video/updateClip id #js {:grade #js {:exposure 0.5
                                                              :gain #js {:hue 30 :amount 0.2 :luma 0.1}}
                                                  :curves #js {:blue #js [#js [0 0] #js [1 0.8]]}
                                                  :hueCurves #js {:sat #js [#js [0.3 0.9]]}
                                                  :lut #js {:name "bleach" :strength 0.5}
                                                  :chroma #js {:color "#00ff00"}})
                        (video/addAdjustmentClip #js {:id adj :at 0 :trackId "video-2"})
                        (video/updateClip adj #js {:filter #js {:name "noir" :strength 0.5}})))
        timeline (:timeline page)
        clip     (get-in timeline [:clips (uuid id)])
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= {:exposure 0.5 :gain {:hue 30 :amount 0.2 :luma 0.1}} (:grade clip)))
    (t/is (= {:blue [[0 0] [1 0.8]]} (:curves clip)))
    (t/is (= {:sat [[0.3 0.9]]} (:hue-curves clip)))
    (t/is (= {:name "bleach" :strength 0.5} (:lut clip)))
    (t/is (= "#00ff00" (get-in clip [:chroma :color])))
    (t/is (= :adjustment (get-in timeline [:clips (uuid adj) :kind])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest a-template-adds-its-tracks-and-titles
  (let [page (video-page (ctvd/default-timeline))
        {:keys [page]}
        (edit page #(.-doc (video/applyTemplate % #js {:templateId "intro"
                                                       :at 0
                                                       :newId dwv/new-clip-id})))
        timeline (:timeline page)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= 2 (count (:clips timeline))))
    (t/is (= 2 (count (filter #(= :text (:kind %)) (:tracks timeline)))))))

(t/deftest stickers-cuts-and-text-animations-round-trip
  (let [page (video-page (ctvd/default-timeline))
        a    (dwv/new-clip-id)
        b    (dwv/new-clip-id)
        s    (dwv/new-clip-id)
        title (dwv/new-clip-id)
        {:keys [page]}
        (edit page #(-> %
                        (video/addVideoClip #js {:id a :media media})
                        (video/addVideoClip #js {:id b :media media})
                        (video/setCutTransition b "dissolve" second-ticks)
                        (video/addStickerClip #js {:id s :at 0 :sticker "heart"})
                        (video/addTextClip #js {:id title :at 0})
                        (video/setTextMotion title "in" "typewriter")))
        timeline (:timeline page)
        ^js doc  (dwv/timeline->engine timeline)]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= {:type "dissolve" :duration second-ticks}
             (get-in timeline [:clips (uuid b) :cut-in])))
    (t/is (= "heart" (get-in timeline [:clips (uuid s) :sticker])))
    (t/is (= "typewriter" (get-in timeline [:clips (uuid title) :text-in :type])))
    (t/is (= (js->clj doc) (js->clj (dwv/timeline->engine (dwv/engine->timeline doc)))))))

(t/deftest own-templates-go-through-profile-props
  (let [title    (dwv/new-clip-id)
        ^js doc  (-> (video/emptyTimeline)
                     (video/addTextClip #js {:id title :at second-ticks :text "Name"})
                     (video/setTextMotion title "in" "rise")
                     (video/addStickerClip #js {:id "s" :at second-ticks :sticker "bar"}))
        template (dwv/engine->template (video/templateFromClips doc #js [title "s"]) "Mine")
        valid?   (sm/validator ctvd/schema:template)
        ^js back (dwv/template->engine template)
        ^js res  (video/applyOwnTemplate (video/emptyTimeline)
                                         #js {:template back :at 0 :newId dwv/new-clip-id})]
    (t/is (valid? template))
    (t/is (= "Mine" (:name template)))
    (t/is (= [:text :sticker] (mapv :kind (:clips template))))
    (t/is (= "rise" (get-in template [:clips 0 :text-in :type])))
    (t/is (= 2 (alength (.-added res))))))

(t/deftest template-slots-go-through-profile-props
  (let [title    (dwv/new-clip-id)
        clip     (dwv/new-clip-id)
        entry    {:id (uuid/next) :name "a.mp4" :mtype "video/mp4" :duration 10}
        image    {:id (uuid/next) :name "logo.png" :mtype "image/png" :duration 0}
        ^js doc  (-> (video/emptyTimeline)
                     (video/addVideoClip #js {:id clip :media (dwv/bin->engine entry)})
                     (video/addTextClip #js {:id title :at 0 :text "Name"}))
        template (dwv/engine->template (video/templateFromClips doc #js [clip title]) "Slots")
        valid?   (sm/validator ctvd/schema:template)
        ^js back (dwv/template->engine template)
        ^js res  (video/applyOwnTemplate (video/emptyTimeline)
                                         #js {:template back :at 0 :newId dwv/new-clip-id
                                              :media #js [(dwv/bin->engine entry)]})
        ^js placed (some #(when (= "video" (.-kind ^js %)) %)
                         (map #(.-clip (video/findClip (.-doc res) %)) (.-added res)))]
    (t/is (valid? template))
    (t/is (= [0] (keep :slot (:clips template))))
    (t/is (nil? (some :media-id (:clips template))))
    (t/is (= (str (:id entry)) (.-mediaId placed)))
    (t/is (true? (.-image (dwv/bin->engine image))))
    (t/is (false? (.-image (dwv/bin->engine entry))))))

(t/deftest captions-need-a-clip-with-sound
  (t/async done
    (let [clip #js {:id "c" :kind "video" :mediaId "not-opened"
                    :in 0 :duration (video/toTicks 2) :start 0}]
      (->> (dwv/transcribe-clip (uuid/next) clip)
           (rx/subs!
            (fn [_] (t/is false "no words without sound") (done))
            (fn [cause]
              (t/is (= :no-sound (:code (ex-data cause))))
              (done)))))))

(t/deftest captions-go-through-file-data
  (let [media #js {:id (str (uuid/next)) :name "a.wav" :duration 6}
        doc   (-> (video/emptyTimeline)
                  (video/addTrack #js {:id (str (uuid/next)) :kind "audio" :name "A"}))
        audio (some #(when (= "audio" (.-kind ^js %)) (.-id ^js %)) (.-tracks doc))
        clip  (str (uuid/next))
        doc   (video/addAudioClip doc #js {:id clip :media media :trackId audio :at 0})
        track (str (uuid/next))
        doc   (video/addCaptions
               doc #js {:clipId clip
                        :trackId track
                        :newId dwv/new-clip-id
                        :words #js [#js {:text "Hello" :start 0.2 :end 0.6}
                                    #js {:text "there." :start 0.6 :end 1.2}]})
        back  (-> doc dwv/engine->timeline dwv/timeline->engine)
        texts (->> (.-tracks back)
                   (some #(when (= track (.-id ^js %)) %))
                   (.-clips)
                   (map #(.-text ^js %)))]
    (t/is (= ["Hello there."] texts))))

(t/deftest cut-out-needs-a-clip-with-a-picture
  (t/async done
    (let [clip #js {:id "c" :kind "video" :mediaId "not-opened"
                    :in 0 :duration (video/toTicks 2) :start 0}]
      (->> (dwv/cut-out-clip (uuid/next) clip #js [] (fn [_]))
           (rx/subs!
            (fn [_] (t/is false "no cut-out without a picture") (done))
            (fn [cause]
              (t/is (= :no-picture (:code (ex-data cause))))
              (done)))))))

(t/deftest cut-out-goes-through-file-data
  (let [media #js {:id (str (uuid/next)) :name "a.mp4" :duration 6
                   :width 640 :height 360}
        clip  (str (uuid/next))
        cut   (str (uuid/next))
        doc   (-> (video/emptyTimeline)
                  (video/addVideoClip #js {:id clip :media media :at 0})
                  (video/useCutOut clip #js {:mediaId cut :name "a (cut out).mp4"
                                             :strokes #js [#js {:mode "add"
                                                                :points #js [#js [0.25 0.5]
                                                                             #js [0.3 0.5]]}]}))
        timeline (dwv/engine->timeline doc)
        page-clip (->> (:clips timeline) vals (filter #(= clip (str (:id %)))) first)
        back  (dwv/timeline->engine timeline)
        ^js c (.-clip (video/findClip back clip))]
    (t/is (ctvd/valid-timeline? timeline))
    (t/is (= (uuid/parse (.-id media)) (get-in page-clip [:cut-out :source])))
    (t/is (= [{:mode "add" :points [[0.25 0.5] [0.3 0.5]]}]
             (get-in page-clip [:cut-out :strokes])))
    (t/is (= cut (.-mediaId c)))
    (t/is (= (.-id media) (.. c -cutOut -source)))
    (t/is (= 1 (.-length (video/cutOutStrokes c))))
    (t/is (= video/MATTE_KEY (.. c -chroma -color)))))

(t/deftest brush-strokes-pile-up-after-the-applied-ones
  (let [brush (-> (dwv/brush-for "c")
                  (dwv/with-stroke [[0.2 0.3] [0.4 0.3]])
                  (assoc :mode "remove")
                  (dwv/with-stroke [[-1 2]])
                  (dwv/with-stroke []))
        clip  #js {:cutOut #js {:source "m" :in 0
                                :strokes #js [#js {:mode "add"
                                                   :points #js [#js [0.5 0.5]]}]}}]
    (t/is (= [{:mode "add" :points [[0.2 0.3] [0.4 0.3]]}
              {:mode "remove" :points [[0 1]]}]
             (:strokes brush)))
    (t/is (= [{:mode "add" :points [[0.5 0.5]]}
              {:mode "add" :points [[0.2 0.3] [0.4 0.3]]}
              {:mode "remove" :points [[0 1]]}]
             (dwv/brush-strokes clip brush)))
    (t/is (= [] (dwv/brush-strokes #js {} (dwv/brush-for "c"))))))

(t/deftest steadying-keys-go-through-file-data
  (let [media  #js {:id (str (uuid/next)) :name "a.mp4" :duration 6
                    :width 1280 :height 720}
        clip   (str (uuid/next))
        shifts (clj->js (for [i (range 20)] {:dx (if (odd? i) -3 3) :dy 1}))
        doc    (-> (video/emptyTimeline)
                   (video/addVideoClip #js {:id clip :media media :at 0})
                   (video/stabilize clip #js {:shifts shifts :media media}))
        back   (-> doc dwv/engine->timeline dwv/timeline->engine)
        ^js c  (.-clip (video/findClip back clip))]
    (t/is (= 21 (.-length (.. c -keyframes -x))))
    (t/is (= 21 (.-length (.. c -keyframes -y))))
    (t/is (> (.-scale c) 1))))

(t/deftest an-export-job-gives-its-media-once-it-ends
  (let [media-id (uuid/next)]
    (t/is (nil? (dwv/export-job-media {:state "queued"})))
    (t/is (nil? (dwv/export-job-media {:state "running" :done 40 :total 100})))
    (t/is (= {:id media-id :name "Trip.mp4" :mtype "video/mp4" :size 10}
             (dwv/export-job-media {:state "ended"
                                    :media-id media-id
                                    :filename "Trip.mp4"
                                    :mtype "video/mp4"
                                    :size 10})))
    (t/is (= :export-failed
             (try (dwv/export-job-media {:state "error" :error "no codec"})
                  (catch :default e (:type (ex-data e))))))
    (t/is (= :export-cancelled
             (try (dwv/export-job-media {:state "cancelled"})
                  (catch :default e (:type (ex-data e))))))))
