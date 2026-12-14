;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.common.types.video
  "A video page's timeline, as stored in the page under `:timeline`.

  It is the same document the `@penpot/video` engine edits, in Clojure
  form: uuid clip ids, kebab-case keys, and every clip in one map keyed by
  id (each clip names its track) so that two people editing different
  clips never touch the same value. All times are integer ticks,
  705,600,000 per second."
  (:require
   [app.common.schema :as sm]
   [app.common.types.color :as ctc]))

(def ticks-per-second 705600000)

(def track-kinds #{:video :text :audio})
(def clip-kinds #{:video :text :audio :adjustment :sticker})
(def text-aligns #{"left" "center" "right"})

;; The engine's names; see `looks.js` in `@penpot/video`.
(def transition-types
  #{"dissolve" "dip-black" "dip-white" "wipe" "slide" "zoom"})
(def effect-types
  #{"blur" "sharpen" "glow" "vignette" "grain" "rgb-split" "shake"})
(def filter-names
  #{"mono" "sepia" "warm" "cool" "vivid" "fade" "noir" "dream"})

(def max-effects 8)

;; See `stickers.js` and `motion.js` in `@penpot/video`.
(def sticker-names
  #{"star" "sparkle" "burst" "heart" "arrow" "check" "cross" "ring"
    "bubble" "bar" "tag" "underline"})
(def text-motions #{"typewriter" "words" "rise" "pop" "spread"})

;; See `timeline.js` and `shape.js` in `@penpot/video`.
(def mask-shapes #{"rect" "ellipse" "linear" "mirror"})
(def min-speed 0.1)
(def max-speed 10)
(def max-crop 0.9)

;; See `keyframes.js` in `@penpot/video`. Property names are the
;; engine's, as keywords.
(def animatable
  #{:x :y :scale :rotation :opacity :volume :pan :eqLow :eqMid :eqHigh
    :maskX :maskY :maskWidth :maskHeight :maskRotation :maskFeather
    ;; An effect's amount: `effectProp` in `keyframes.js`.
    :effectBlur :effectSharpen :effectGlow :effectVignette :effectGrain
    :effectRgbSplit :effectShake
    :gradeExposure :gradeContrast :gradeSaturation :gradeTemperature :gradeTint
    :filterStrength :lutStrength
    ;; Each wheel's hue, amount and luma.
    :gradeLiftHue :gradeLiftAmount :gradeLiftLuma
    :gradeGammaHue :gradeGammaAmount :gradeGammaLuma
    :gradeGainHue :gradeGainAmount :gradeGainLuma
    :chromaColor :chromaTolerance :chromaSoftness :chromaSpill
    ;; A title's style, and a sticker's colour.
    :size :color :letterSpacing :lineHeight :backgroundColor})

;; Properties whose keys hold a curve's points (`pts`) rather than a
;; number (`v`).
(def animatable-curves
  #{:curveMaster :curveRed :curveGreen :curveBlue})
;; Colours, stored as hex strings.
(def animatable-colors
  #{:chromaColor :color :backgroundColor})
(def eases #{"linear" "hold" "ease" "ease-in" "ease-out" "ease-in-out" "custom"})
(def max-keyframes 500)

;; See `audio.js` in `@penpot/video`.
(def voices #{"robot" "echo" "radio" "hall" "underwater" "megaphone"})
(def max-eq 24)
(def max-pitch 12)

;; Enums, not `::sm/one-of`, which decodes to keywords: the engine
;; names travel as strings.
(defn- string-enum
  [values]
  (into [:enum] (sort values)))

(def schema:transition
  [:map {:title "VideoTransition"}
   [:type (string-enum transition-types)]
   [:duration [::sm/int {:min 0}]]])

(def schema:text-motion
  [:map {:title "VideoTextMotion"}
   [:type (string-enum text-motions)]
   [:duration [::sm/int {:min 0}]]])

(def schema:effect
  [:map {:title "VideoEffect"}
   [:type (string-enum effect-types)]
   [:amount [::sm/number {:min 0 :max 1}]]
   ;; Absent means on.
   [:enabled {:optional true} :boolean]])

(def schema:filter
  [:map {:title "VideoFilter"}
   [:name (string-enum filter-names)]
   [:strength [::sm/number {:min 0 :max 1}]]])

(def schema:lut
  "A 3D colour table: one of Ostrae's looks by name, or an imported
  .cube resampled to 17³ in `data`. See `lut.js` in `@penpot/video`."
  [:map {:title "VideoLut"}
   [:name [:string {:max 120}]]
   [:strength [::sm/number {:min 0 :max 1}]]
   [:data {:optional true} [:string {:max 20000}]]])

(def schema:crop
  "Shares of the source picture cut from each side."
  [:map {:title "VideoCrop"}
   [:left [::sm/number {:min 0 :max max-crop}]]
   [:top [::sm/number {:min 0 :max max-crop}]]
   [:right [::sm/number {:min 0 :max max-crop}]]
   [:bottom [::sm/number {:min 0 :max max-crop}]]])

(def schema:mask
  "A shape that shows part of a video clip: its centre and size in
  shares of the clip's box, turned by `rotation` degrees."
  [:map {:title "VideoMask"}
   [:shape (string-enum mask-shapes)]
   [:x [::sm/number {:min -2 :max 2}]]
   [:y [::sm/number {:min -2 :max 2}]]
   [:width [::sm/number {:min 0.01 :max 2}]]
   [:height [::sm/number {:min 0.01 :max 2}]]
   [:rotation ::sm/safe-number]
   [:feather [::sm/number {:min 0 :max 1}]]
   [:invert :boolean]])

(def schema:keyframe
  "A value at `t` ticks into the clip, and how it moves on to the next."
  [:map {:title "VideoKeyframe"}
   [:t [::sm/int {:min 0}]]
   [:v ::sm/safe-number]
   [:ease {:optional true} (string-enum eases)]
   [:curve {:optional true} [:vector {:min 4 :max 4} ::sm/safe-number]]])

(def schema:eq
  "Gain in dB of the low, middle and high bands."
  [:map {:title "VideoEq"}
   [:low [::sm/number {:min (- max-eq) :max max-eq}]]
   [:mid [::sm/number {:min (- max-eq) :max max-eq}]]
   [:high [::sm/number {:min (- max-eq) :max max-eq}]]])

;; See `grade.js` in `@penpot/video`.
(def max-exposure 3)
(def max-curve-points 16)

(def ^:private schema:unit
  [::sm/number {:min -1 :max 1}])

(def schema:wheel
  "A colour wheel: towards `hue` degrees by `amount`, and lighter or
  darker by `luma`."
  [:map {:title "VideoWheel"}
   [:hue [::sm/number {:min 0 :max 360}]]
   [:amount [::sm/number {:min 0 :max 1}]]
   [:luma schema:unit]])

(def schema:grade
  [:map {:title "VideoGrade"}
   [:exposure {:optional true} [::sm/number {:min (- max-exposure) :max max-exposure}]]
   [:contrast {:optional true} schema:unit]
   [:saturation {:optional true} schema:unit]
   [:temperature {:optional true} schema:unit]
   [:tint {:optional true} schema:unit]
   [:lift {:optional true} schema:wheel]
   [:gamma {:optional true} schema:wheel]
   [:gain {:optional true} schema:wheel]])

(def ^:private schema:curve
  [:vector {:min 2 :max max-curve-points}
   [:vector {:min 2 :max 2} [::sm/number {:min 0 :max 1}]]])

(def schema:curves
  "Points [x y] of the master curve and each channel's, by x."
  [:map {:title "VideoCurves"}
   [:master {:optional true} schema:curve]
   [:red {:optional true} schema:curve]
   [:green {:optional true} schema:curve]
   [:blue {:optional true} schema:curve]])

(def ^:private schema:hue-curve
  [:vector {:min 1 :max max-curve-points}
   [:vector {:min 2 :max 2} [::sm/number {:min 0 :max 1}]]])

(def schema:hue-curves
  "Points [x y] of the hue curves, by x: x a hue (0 and 1 red), y 0.5
  for no change. See `grade.js` in `@penpot/video`."
  [:map {:title "VideoHueCurves"}
   [:hue {:optional true} schema:hue-curve]
   [:sat {:optional true} schema:hue-curve]
   [:luma {:optional true} schema:hue-curve]])

(def schema:curve-keyframe
  "A curve at `t` ticks into the clip, and how it moves on to the next."
  [:map {:title "VideoCurveKeyframe"}
   [:t [::sm/int {:min 0}]]
   [:pts schema:curve]
   [:ease {:optional true} (string-enum eases)]
   [:curve {:optional true} [:vector {:min 4 :max 4} ::sm/safe-number]]])

(def schema:color-keyframe
  "A colour at `t` ticks into the clip, as #rrggbb."
  [:map {:title "VideoColorKeyframe"}
   [:t [::sm/int {:min 0}]]
   [:v ctc/schema:hex-color]
   [:ease {:optional true} (string-enum eases)]
   [:curve {:optional true} [:vector {:min 4 :max 4} ::sm/safe-number]]])

(defn- keys-fit?
  "Whether each property's keys hold what it moves: points for a
  curve, a hex colour for the chroma colour, numbers for the rest."
  [keyframes]
  (every? (fn [[prop keys]]
            (cond
              (contains? animatable-curves prop)
              (every? #(contains? % :pts) keys)
              (contains? animatable-colors prop)
              (every? #(ctc/hex-color-string? (:v %)) keys)
              :else
              (every? #(number? (:v %)) keys)))
          keyframes))

(def schema:keyframes
  [:and {:title "VideoKeyframes"}
   [:map-of
    (into [:enum] (sort (into animatable animatable-curves)))
    [:vector {:max max-keyframes} [:or schema:keyframe schema:curve-keyframe schema:color-keyframe]]]
   [:fn {:error/message "a curve's keys hold points, a colour's a hex, the others numbers"} keys-fit?]])

(def schema:chroma
  "A key that clears the colour `color` from a video clip."
  [:map {:title "VideoChroma"}
   [:color ctc/schema:hex-color]
   [:tolerance [::sm/number {:min 0 :max 1}]]
   [:softness [::sm/number {:min 0 :max 1}]]
   [:spill [::sm/number {:min 0 :max 1}]]])

(def brush-modes #{"add" "remove"})
(def max-brush-strokes 40)
(def max-brush-points 64)

(def schema:brush-stroke
  "A stroke of the background brush, in the source picture's own space:
  `[u v]` points from 0 to 1 across and down. See `brush.js` in
  `@penpot/video`."
  [:map {:title "VideoBrushStroke"}
   [:mode (string-enum brush-modes)]
   [:points [:vector {:min 1 :max max-brush-points}
             [:vector {:min 2 :max 2} [::sm/number {:min 0 :max 1}]]]]])

(def schema:cut-out
  "Where a cut-out clip came from: its `source` media, the ticks into
  it the cut-out began, and the brush strokes it was made with."
  [:map {:title "VideoCutOut"}
   [:source ::sm/uuid]
   [:in [::sm/int {:min 0}]]
   [:strokes {:optional true}
    [:vector {:max max-brush-strokes} schema:brush-stroke]]])

(def schema:fps
  [:map {:title "VideoFps"}
   [:num [::sm/int {:min 1}]]
   [:den [::sm/int {:min 1}]]])

(def schema:track
  [:map {:title "VideoTrack"}
   [:id :string]
   [:kind [::sm/one-of track-kinds]]
   [:name :string]
   ;; Absent means false: a locked track's clips cannot be edited, a
   ;; hidden one draws nothing, a muted one plays no sound.
   [:locked {:optional true} :boolean]
   [:hidden {:optional true} :boolean]
   [:muted {:optional true} :boolean]])

(def schema:clip
  [:map {:title "VideoClip"}
   [:id ::sm/uuid]
   [:kind [::sm/one-of clip-kinds]]
   [:track-id :string]
   [:name {:optional true} :string]
   [:start [::sm/int {:min 0}]]
   [:duration [::sm/int {:min 1}]]
   [:in {:optional true} [::sm/int {:min 0}]]
   [:media-id {:optional true} ::sm/uuid]
   [:x {:optional true} ::sm/safe-number]
   [:y {:optional true} ::sm/safe-number]
   [:scale {:optional true} ::sm/safe-number]
   [:rotation {:optional true} ::sm/safe-number]
   [:opacity {:optional true} ::sm/safe-number]
   [:volume {:optional true} ::sm/safe-number]
   [:fade-in {:optional true} [::sm/int {:min 0}]]
   [:fade-out {:optional true} [::sm/int {:min 0}]]
   [:text {:optional true} :string]
   [:size {:optional true} ::sm/safe-number]
   [:weight {:optional true} ::sm/safe-number]
   [:color {:optional true} ctc/schema:hex-color]
   ;; Which of the engine's stickers; sticker clips only.
   [:sticker {:optional true} (string-enum sticker-names)]
   ;; Text style; absent takes the engine's `TEXT_DEFAULTS`.
   [:font {:optional true} :string]
   [:italic {:optional true} :boolean]
   [:align {:optional true} (string-enum text-aligns)]
   [:letter-spacing {:optional true} ::sm/safe-number]
   [:line-height {:optional true} ::sm/safe-number]
   [:shadow {:optional true} :boolean]
   [:background {:optional true} :boolean]
   [:background-color {:optional true} ctc/schema:hex-color]
   ;; Look; absent means none.
   [:transition-in {:optional true} schema:transition]
   [:transition-out {:optional true} schema:transition]
   ;; A transition from the clip before, centred on the cut.
   [:cut-in {:optional true} schema:transition]
   ;; Text animations; titles only.
   [:text-in {:optional true} schema:text-motion]
   [:text-out {:optional true} schema:text-motion]
   [:effects {:optional true} [:vector {:max max-effects} schema:effect]]
   [:filter {:optional true} schema:filter]
   ;; Time; absent means normal speed, forwards, pitch kept.
   [:speed {:optional true} [::sm/number {:min min-speed :max max-speed}]]
   ;; Points [share-of-clip factor] that move the speed over the clip.
   ;; See `timeline.js` in `@penpot/video`.
   [:ramp {:optional true}
    [:vector {:min 2 :max 16}
     [:vector {:min 2 :max 2} [::sm/number {:min 0 :max 100}]]]]
   [:reverse {:optional true} :boolean]
   [:keep-pitch {:optional true} :boolean]
   ;; A still of the source frame at `:in`.
   [:freeze {:optional true} :boolean]
   ;; Picture; video clips only.
   [:crop {:optional true} schema:crop]
   [:mask {:optional true} schema:mask]
   ;; Sound; video and audio clips only.
   [:pan {:optional true} [::sm/number {:min -1 :max 1}]]
   [:eq {:optional true} schema:eq]
   [:compressor {:optional true} [::sm/number {:min 0 :max 1}]]
   [:gate {:optional true} [::sm/number {:min 0 :max 1}]]
   [:pitch {:optional true} [::sm/number {:min (- max-pitch) :max max-pitch}]]
   [:voice {:optional true} (string-enum voices)]
   ;; Colour; the key on video clips only.
   [:grade {:optional true} schema:grade]
   [:curves {:optional true} schema:curves]
   [:hue-curves {:optional true} schema:hue-curves]
   [:lut {:optional true} schema:lut]
   [:chroma {:optional true} schema:chroma]
   [:cut-out {:optional true} schema:cut-out]
   ;; Values that change over the clip.
   [:keyframes {:optional true} schema:keyframes]])

(def max-templates 50)
(def max-template-clips 40)

(def schema:template-clip
  "A clip kept in a template of your own: no id or track; its start
  counts from the template's first clip and `:lane` numbers its track
  from the top among tracks of its kind. A video clip or image sticker
  keeps no media: `:slot` numbers it among the media the template asks
  for when placed."
  (-> schema:clip
      (sm/dissoc-key :id)
      (sm/dissoc-key :track-id)
      (sm/update-properties assoc :title "VideoTemplateClip")
      (sm/merge [:map
                 [:lane [::sm/int {:min 0 :max max-template-clips}]]
                 [:slot {:optional true} [::sm/int {:min 0 :max max-template-clips}]]])))

(def schema:template
  "Titles, stickers, adjustment clips and media slots saved to use
  again, kept in the profile's props. `:height` is the frame they were
  made on."
  [:map {:title "VideoTemplate"}
   [:id ::sm/uuid]
   [:name [::sm/text {:max 80}]]
   [:height [::sm/int {:min 1 :max 8192}]]
   [:clips [:vector {:min 1 :max max-template-clips} schema:template-clip]]])

(def schema:media
  "A video in the page's media bin: a file media object and the length
  the uploading browser read from it."
  [:map {:title "VideoMedia"}
   [:id ::sm/uuid]
   [:name :string]
   [:mtype :string]
   [:width [::sm/int {:min 0}]]
   [:height [::sm/int {:min 0}]]
   [:duration ::sm/safe-number]])

(def schema:attrs
  "The timeline's own values, everything but its clips."
  [:map {:title "VideoTimelineAttrs"}
   [:width [::sm/int {:min 1 :max 8192}]]
   [:height [::sm/int {:min 1 :max 8192}]]
   [:fps schema:fps]
   [:background ctc/schema:hex-color]
   [:tracks [:vector {:gen/max 8} schema:track]]])

(def schema:timeline
  (-> schema:attrs
      (sm/update-properties assoc :title "VideoTimeline")
      (sm/merge [:map
                 [:clips [:map-of {:gen/max 4} ::sm/uuid schema:clip]]
                 [:media {:optional true} [:map-of {:gen/max 4} ::sm/uuid schema:media]]])))

(def attr-keys [:width :height :fps :background :tracks])

(def check-timeline
  (sm/check-fn schema:timeline))

(def valid-timeline?
  (sm/lazy-validator schema:timeline))

(defn video-page?
  [page]
  (contains? page :timeline))

(defn timeline-attrs
  [timeline]
  (select-keys timeline attr-keys))

(defn default-timeline
  "An empty 1280x720, 30 fps timeline with the engine's three tracks."
  []
  {:width 1280
   :height 720
   :fps {:num 30 :den 1}
   :background "#000000"
   :tracks [{:id "text" :kind :text :name "Text"}
            {:id "video-2" :kind :video :name "Video 2"}
            {:id "video-1" :kind :video :name "Video 1"}]
   :clips {}})
