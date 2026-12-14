;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.data.video-timeline
  "Converting a video page's `:timeline` to the `@penpot/video`
  engine's document and back. Kept apart from the workspace so the
  exporter's render page can read a video without the editor."
  (:require
   [app.common.uuid :as uuid]))

(def ^:private clip-keys
  "Clip keys as the page stores them, with the engine's spelling. Ids
  and the track are converted on their own."
  {:name "name"
   :start "start"
   :duration "duration"
   :in "in"
   :x "x"
   :y "y"
   :scale "scale"
   :rotation "rotation"
   :opacity "opacity"
   :volume "volume"
   :fade-in "fadeIn"
   :fade-out "fadeOut"
   :text "text"
   :size "size"
   :weight "weight"
   :color "color"
   :sticker "sticker"
   :font "font"
   :italic "italic"
   :align "align"
   :letter-spacing "letterSpacing"
   :line-height "lineHeight"
   :shadow "shadow"
   :background "background"
   :background-color "backgroundColor"
   :speed "speed"
   :reverse "reverse"
   :keep-pitch "keepPitch"
   :freeze "freeze"
   :pan "pan"
   :compressor "compressor"
   :gate "gate"
   :pitch "pitch"
   :voice "voice"})

(def ^:private look-keys
  "Clip keys whose values are nested data (transitions, effects,
  filter, crop, mask, eq, grade, curves, hue curves, LUT, speed ramp,
  chroma, text animations and keyframes), converted whole. Their inner
  keys are single words, the same in both spellings."
  {:transition-in "transitionIn"
   :transition-out "transitionOut"
   :cut-in "cutIn"
   :text-in "textIn"
   :text-out "textOut"
   :effects "effects"
   :filter "filter"
   :crop "crop"
   :mask "mask"
   :eq "eq"
   :grade "grade"
   :curves "curves"
   :hue-curves "hueCurves"
   :lut "lut"
   :ramp "ramp"
   :chroma "chroma"
   :cut-out "cutOut"
   :keyframes "keyframes"})

(def ^:private track-flags
  "Track flags, stored only when true, as the engine keeps them."
  [:locked :hidden :muted])

(defn- clip->engine
  [^js clip]
  (let [obj #js {:id (str (:id clip))
                 :kind (name (:kind clip))}]
    (when-let [media-id (:media-id clip)]
      (unchecked-set obj "mediaId" (str media-id)))
    (doseq [[k js-k] clip-keys]
      (when-some [v (get clip k)]
        (unchecked-set obj js-k v)))
    (doseq [[k js-k] look-keys]
      (when-some [v (get clip k)]
        (unchecked-set obj js-k (clj->js v))))
    ;; The cut-out's source is a media id, a string to the engine.
    (when-let [^js cut-out (unchecked-get obj "cutOut")]
      (unchecked-set cut-out "source" (str (unchecked-get cut-out "source"))))
    obj))

(defn- engine->clip
  [track-id ^js obj]
  (let [clip (reduce-kv (fn [^js clip k js-k]
                          (let [v (unchecked-get obj js-k)]
                            (cond-> clip (some? v) (assoc k v))))
                        {:id (uuid/parse (unchecked-get obj "id"))
                         :kind (keyword (unchecked-get obj "kind"))
                         :track-id track-id}
                        clip-keys)
        clip (reduce-kv (fn [clip k js-k]
                          (let [v (unchecked-get obj js-k)]
                            (cond-> clip
                              (some? v) (assoc k (js->clj v :keywordize-keys true)))))
                        clip
                        look-keys)]
    (cond-> clip
      (some? (unchecked-get obj "mediaId"))
      (assoc :media-id (uuid/parse (unchecked-get obj "mediaId")))

      (some? (get-in clip [:cut-out :source]))
      (update-in [:cut-out :source] uuid/parse))))

(defn template->engine
  "A template of your own as profile props keep it, for the engine's
  `applyOwnTemplate`."
  [template]
  #js {:height (:height template)
       :clips (->> (:clips template)
                   (map (fn [clip]
                          (let [obj (clip->engine (assoc clip :id uuid/zero))]
                            (js-delete obj "id")
                            (unchecked-set obj "lane" (:lane clip 0))
                            (when-some [slot (:slot clip)]
                              (unchecked-set obj "slot" slot))
                            obj)))
                   (into-array))})

(defn engine->template
  "The engine's `templateFromClips` result as profile props keep it,
  named `name`."
  [^js obj name]
  {:id (uuid/next)
   :name name
   :height (unchecked-get obj "height")
   :clips (->> (unchecked-get obj "clips")
               (mapv (fn [^js c]
                       (unchecked-set c "id" (str uuid/zero))
                       (cond-> (-> (engine->clip "" c)
                                   (dissoc :id :track-id)
                                   (assoc :lane (unchecked-get c "lane")))
                         (some? (unchecked-get c "slot"))
                         (assoc :slot (unchecked-get c "slot"))))))})

(defn timeline->engine
  "The page's timeline as the engine's document: tracks top first, each
  with its clips in time order."
  [{:keys [width height ^js fps background tracks clips]}]
  (let [by-track (group-by :track-id (vals clips))]
    #js {:width width
         :height height
         :fps #js {:num (:num fps) :den (:den fps)}
         :background background
         :tracks (->> tracks
                      (map (fn [{:keys [id kind] :as track}]
                             (let [obj #js {:id id
                                            :kind (name kind)
                                            :name (:name track)
                                            :clips (->> (get by-track id)
                                                        (sort-by :start)
                                                        (map clip->engine)
                                                        (into-array))}]
                               (doseq [flag track-flags
                                       :when (get track flag)]
                                 (unchecked-set obj (name flag) true))
                               obj)))
                      (into-array))}))

(defn engine->timeline
  "The engine's document as a page timeline."
  [^js doc]
  (let [tracks (vec (unchecked-get doc "tracks"))
        fps    (unchecked-get doc "fps")]
    {:width (unchecked-get doc "width")
     :height (unchecked-get doc "height")
     :fps {:num (unchecked-get fps "num")
           :den (unchecked-get fps "den")}
     :background (unchecked-get doc "background")
     :tracks (mapv (fn [^js track]
                     (reduce (fn [out flag]
                               (cond-> out
                                 (unchecked-get track (name flag)) (assoc flag true)))
                             {:id (unchecked-get track "id")
                              :kind (keyword (unchecked-get track "kind"))
                              :name (unchecked-get track "name")}
                             track-flags))
                   tracks)
     :clips (into {}
                  (comp
                   (mapcat (fn [^js track]
                             (let [track-id (unchecked-get track "id")]
                               (map (partial engine->clip track-id)
                                    (unchecked-get track "clips")))))
                   (map (juxt :id identity)))
                  tracks)}))
