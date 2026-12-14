;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.sound-library
  "The sounds Ostrae makes itself, in the Audio tab. Each plays as a
  preview and adds at the playhead: the first time, it is rendered,
  saved as a WAV file in the page's media bin, and then used like any
  uploaded sound."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.video :as dwv]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.controls.input :refer [input*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(defn add-sound
  "An edit that puts the sound of bin entry `item` on the first audio
  track as clip `id`: at `at`, or after the track's last clip when
  `at` is nil. Adds an audio track if the timeline has none."
  [item id at]
  (fn [^js doc]
    (let [^js doc (if (some #(= "audio" (.-kind ^js %)) (.-tracks doc))
                    doc
                    (video/addTrack doc #js {:id (dwv/new-clip-id)
                                             :kind "audio"
                                             :name (tr "workspace.video.track.audio-1")}))]
      (video/addAudioClip doc #js {:id id :media (dwv/bin->engine item) :at at}))))

(defn- sound-label
  [id]
  (case id
    "whoosh"   (tr "workspace.video.sounds.whoosh")
    "riser"    (tr "workspace.video.sounds.riser")
    "impact"   (tr "workspace.video.sounds.impact")
    "pop"      (tr "workspace.video.sounds.pop")
    "click"    (tr "workspace.video.sounds.click")
    "chime"    (tr "workspace.video.sounds.chime")
    "ding"     (tr "workspace.video.sounds.ding")
    "pulse"    (tr "workspace.video.sounds.pulse")
    "warm-pad" (tr "workspace.video.sounds.warm-pad")
    "drive"    (tr "workspace.video.sounds.drive")
    "drift"    (tr "workspace.video.sounds.drift")
    id))

(defn sound-matches?
  "True when `query` is blank or found, case ignored, in `label`."
  [label query]
  (let [q (str/lower (str/trim (or query "")))]
    (or (str/empty? q)
        (str/includes? (str/lower (or label "")) q))))

(defn- format-seconds
  [seconds]
  (if (< seconds 10)
    (str (.toFixed seconds 1) " s")
    (str (js/Math.round seconds) " s")))

;; Rendered sounds by id, kept for previews in this browser session.
(defonce ^:private rendered (atom {}))

(defn- render
  [id]
  (if-let [buffer (get @rendered id)]
    (js/Promise.resolve buffer)
    (-> (video/renderSound id)
        (.then (fn [buffer] (swap! rendered assoc id buffer) buffer)))))

;; The preview that plays: {:id :node}. One at a time.
(defonce ^:private preview (atom nil))
(defonce ^:private preview-ctx (atom nil))

(defn- stop-preview
  []
  (when-let [{:keys [^js node]} @preview]
    (reset! preview nil)
    (.stop node)))

(defn- play-preview
  "Plays sound `id`; calls `on-end` when it stops, by itself or not."
  [id on-end]
  (stop-preview)
  (-> (render id)
      (.then
       (fn [buffer]
         (let [^js ctx (or @preview-ctx (reset! preview-ctx (js/AudioContext.)))
               node    (.createBufferSource ctx)]
           (set! (.-buffer node) buffer)
           (.connect node (.-destination ctx))
           (set! (.-onended node)
                 (fn []
                   (when (= node (:node @preview)) (reset! preview nil))
                   (on-end)))
           (reset! preview {:id id :node node})
           (.resume ctx)
           (.start node))))
      (.catch (fn [cause]
                (js/console.error "video: cannot play sound" id cause)
                (on-end)))))

(mf/defc sound-row*
  {::mf/private true}
  [{:keys [id seconds playing busy on-play on-add]}]
  (let [label (sound-label id)]
    [:li {:class (stl/css :sound)
          :data-testid "video-library-sound"}
     [:> icon-button* {:variant "ghost"
                       :icon (if playing i/pause i/play)
                       :icon-size "s"
                       :data-sound id
                       :aria-pressed playing
                       :aria-label (if playing
                                     (tr "workspace.video.sounds.stop" label)
                                     (tr "workspace.video.sounds.play" label))
                       :on-click on-play}]
     [:> text* {:as "span" :typography t/body-small :class (stl/css :sound-name)}
      label]
     [:> text* {:as "span" :typography t/body-small :class (stl/css :sound-length)}
      (format-seconds seconds)]
     [:> icon-button* {:variant "ghost"
                       :icon i/add
                       :icon-size "s"
                       :data-sound id
                       :disabled busy
                       :aria-busy busy
                       :aria-label (tr "workspace.video.sounds.add" label)
                       :on-click on-add}]]))

(defn- voice-label
  [id]
  (case id
    "af_heart"   (tr "workspace.video.speech.voice-heart")
    "af_bella"   (tr "workspace.video.speech.voice-bella")
    "am_michael" (tr "workspace.video.speech.voice-michael")
    "am_fenrir"  (tr "workspace.video.speech.voice-fenrir")
    "bf_emma"    (tr "workspace.video.speech.voice-emma")
    "bm_george"  (tr "workspace.video.speech.voice-george")
    id))

(defn speech-name
  "The media name of speech made from `text`: its first words."
  [text]
  (let [words (->> (str/split (str/trim (or text "")) #"\s+")
                   (take 5)
                   (str/join " "))]
    (str (if (str/empty? words) "Speech" words) ".wav")))

(def ^:private max-speech-chars 5000)

(mf/defc speech-maker*
  "Turns typed text into a voice on the server and places it at the
  playhead."
  {::mf/private true}
  [{:keys [page-id file-id place]}]
  (let [words* (mf/use-state "")
        text   (deref words*)
        voice* (mf/use-state (first dwv/speech-voices))
        voice  (deref voice*)
        busy*  (mf/use-state false)
        busy   (deref busy*)

        on-make
        (mf/use-fn
         (mf/deps page-id file-id text voice place)
         (fn []
           (reset! busy* true)
           (->> (dwv/text-to-speech {:file-id file-id
                                     :text (str/trim text)
                                     :voice voice
                                     :name (speech-name text)})
                (rx/subs!
                 (fn [{:keys [media ^js source]}]
                   (let [item (dwv/bin-entry media source)]
                     (dwv/put-source (:id media) source)
                     (st/emit! (dwv/add-to-bin page-id item))
                     (place item)
                     (reset! words* "")))
                 (fn [cause]
                   (reset! busy* false)
                   (js/console.error "video: speech failed" cause)
                   (st/emit! (ntf/error
                              (if (= :video-ml-unavailable (:code (ex-data cause)))
                                (tr "workspace.video.speech.unavailable")
                                (tr "workspace.video.speech.failed")))))
                 #(reset! busy* false)))))]
    [:div {:class (stl/css :speech)}
     [:> text* {:as "h4" :typography t/body-small :class (stl/css :sound-group-title)}
      (tr "workspace.video.speech.title")]
     [:textarea {:class (stl/css :speech-text)
                 :value text
                 :rows 3
                 :max-length max-speech-chars
                 :disabled busy
                 :placeholder (tr "workspace.video.speech.placeholder")
                 :aria-label (tr "workspace.video.speech.title")
                 :on-change #(reset! words* (.. ^js % -target -value))}]
     [:div {:class (stl/css :speech-actions)}
      [:> select* {:options (mapv (fn [id] {:id id :label (voice-label id)})
                                  dwv/speech-voices)
                   :aria-label (tr "workspace.video.speech.voice")
                   :default-selected voice
                   :disabled busy
                   :on-change #(reset! voice* %)}]
      [:> button* {:variant "secondary"
                   :disabled (or busy (str/blank? text) (nil? file-id))
                   :aria-busy busy
                   :on-click on-make}
       (if busy
         (tr "workspace.video.speech.working")
         (tr "workspace.video.speech.make"))]]]))

(mf/defc sound-library*
  "The library, by kind, with its licence."
  [{:keys [page-id file-id bin clock on-edit]}]
  (let [playing*  (mf/use-state nil)
        playing   (deref playing*)
        busy*     (mf/use-state #{})
        busy      (deref busy*)
        query*    (mf/use-state "")
        query     (deref query*)

        on-play
        (mf/use-fn
         (fn [^js event]
           (let [id (.. event -currentTarget -dataset -sound)]
             (if (= id (:id @preview))
               (stop-preview)
               (do (reset! playing* id)
                   (play-preview id #(swap! playing* (fn [p] (if (= p id) nil p)))))))))

        place
        (mf/use-fn
         (mf/deps clock on-edit)
         (fn [item]
           (let [id (dwv/new-clip-id)]
             (on-edit (add-sound item id (:t @clock)))
             (st/emit! (dwv/select-clip id)))))

        on-add
        (mf/use-fn
         (mf/deps page-id file-id bin place)
         (fn [^js event]
           (let [id   (.. event -currentTarget -dataset -sound)
                 name (str (sound-label id) ".wav")]
             (if-let [item (some #(when (= name (:name %)) %) bin)]
               (place item)
               (do
                 (swap! busy* conj id)
                 (->> (rx/from (-> (render id) (.then video/encodeWav)))
                      (rx/mapcat #(dwv/upload-video {:file-id file-id :blob % :name name}))
                      (rx/subs!
                       (fn [{:keys [media ^js source]}]
                         (let [item (dwv/bin-entry media source)]
                           (dwv/put-source (:id media) source)
                           (st/emit! (dwv/add-to-bin page-id item))
                           (place item)))
                       (fn [cause]
                         (js/console.error "video: cannot add sound" id cause)
                         (swap! busy* disj id)
                         (st/emit! (ntf/error (if (dwv/upload-limit? cause)
                                                (tr "workspace.video.bin.upload-limit")
                                                (tr "workspace.video.sounds.failed" (sound-label id))))))
                       #(swap! busy* disj id))))))))]

    (mf/with-effect []
      #(stop-preview))

    [:section {:class (stl/css :library)
               :aria-label (tr "workspace.video.sounds.title")}
     [:> text* {:as "h3" :typography t/headline-small :class (stl/css :library-title)}
      (tr "workspace.video.sounds.title")]
     [:> speech-maker* {:page-id page-id :file-id file-id :place place}]
     [:> input* {:type "search"
                 :aria-label (tr "workspace.video.sounds.search")
                 :placeholder (tr "workspace.video.sounds.search")
                 :max-length 40
                 :value query
                 :on-change #(reset! query* (.. ^js % -target -value))}]
     (for [kind ["effect" "music"]
           :let [sounds (filter #(and (= kind (.-kind ^js %))
                                      (sound-matches?
                                       (sound-label (.-id ^js %)) query))
                                video/SOUNDS)]
           :when (seq sounds)]
       [:div {:key kind :class (stl/css :sound-group)}
        [:> text* {:as "h4" :typography t/body-small :class (stl/css :sound-group-title)}
         (if (= kind "effect")
           (tr "workspace.video.sounds.effects")
           (tr "workspace.video.sounds.music"))]
        [:ul {:class (stl/css :sounds)}
         (for [^js sound sounds
               :let [id (.-id sound)]]
           [:> sound-row* {:key id
                           :id id
                           :seconds (.-seconds sound)
                           :playing (= id playing)
                           :busy (contains? busy id)
                           :on-play on-play
                           :on-add on-add}])]])
     (when-not (some #(sound-matches? (sound-label (.-id ^js %)) query)
                     video/SOUNDS)
       [:> text* {:as "p" :typography t/body-small :class (stl/css :licence)}
        (tr "workspace.video.sounds.none")])
     [:> text* {:as "p" :typography t/body-small :class (stl/css :licence)}
      (tr "workspace.video.sounds.licence")]]))
