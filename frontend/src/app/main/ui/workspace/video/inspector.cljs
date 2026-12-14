;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.inspector
  "The right sidebar on a video page: the selected clip's look, text
  style, sound and fades, or the video's own format when no clip is
  selected. Every change is an engine edit committed to the page, so it
  undoes."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.main.data.helpers :as dsh]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.video :as dwv]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [app.main.ui.components.title-bar :refer [title-bar*]]
   [app.main.ui.context :as ctx]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.controls.numeric-input :refer [numeric-input*]]
   [app.main.ui.ds.controls.radio-buttons :refer [radio-buttons*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.controls.switch :refer [switch*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.ds.layout.tab-switcher :refer [tab-switcher*]]
   [app.main.ui.workspace.video.anim-field :refer [anim-field* key-diamond* keys-at]]
   [app.main.ui.workspace.video.looks :refer [looks-inspector* sticker-name]]
   [app.main.ui.workspace.video.preview :as preview]
   [app.main.ui.workspace.video.timeline :refer [free-track-name]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def ^:private ticks-per-second (video/toTicks 1))

(defn- seconds [ticks] (/ (js/Math.round (* 100 (/ ticks ticks-per-second))) 100))
(defn- percent [v] (js/Math.round (* 100 v)))

(def ^:private fps-options
  [{:id "24" :label "24 fps" :fps {:num 24 :den 1}}
   {:id "25" :label "25 fps" :fps {:num 25 :den 1}}
   {:id "30" :label "30 fps" :fps {:num 30 :den 1}}
   {:id "60" :label "60 fps" :fps {:num 60 :den 1}}])

(def ^:private weight-options
  [{:id "300" :label "Light"}
   {:id "400" :label "Regular"}
   {:id "600" :label "Semibold"}
   {:id "700" :label "Bold"}
   {:id "900" :label "Black"}])

(def ^:private mask-options
  [{:id "none" :label-key "workspace.video.inspector.mask-none"}
   {:id "rect" :label-key "workspace.video.inspector.mask-rect"}
   {:id "ellipse" :label-key "workspace.video.inspector.mask-ellipse"}
   {:id "linear" :label-key "workspace.video.inspector.mask-linear"}
   {:id "mirror" :label-key "workspace.video.inspector.mask-mirror"}])

(def ^:private no-crop #js {:left 0 :top 0 :right 0 :bottom 0})

(defn- style-of
  "A text clip's style key, or the engine's default for it."
  [^js clip k]
  (let [v (unchecked-get clip k)]
    (if (some? v) v (unchecked-get video/TEXT_DEFAULTS k))))

(mf/defc field*
  "One labelled number, half the sidebar wide."
  {::mf/private true}
  [{:keys [label value on-change min max step text-icon]}]
  [:div {:class (stl/css :field)}
   [:> numeric-input* {:property label
                       :text-icon text-icon
                       :value value
                       :min min
                       :max max
                       :step step
                       :on-change on-change}]])

(mf/defc section*
  {::mf/private true}
  [{:keys [title children]}]
  [:section {:class (stl/css :section)
             :aria-label title}
   [:div {:class (stl/css :section-title)}
    [:> title-bar* {:collapsable false :title title}]]
   [:div {:class (stl/css :section-content)}
    children]])

(mf/defc color-field*
  "A colour, committed when the picker closes."
  {::mf/private true}
  [{:keys [label value on-change]}]
  (let [on-change
        (mf/use-fn
         (mf/deps on-change value)
         (fn [^js event]
           (let [v (dom/get-value (dom/get-target event))]
             (when (not= v value) (on-change v)))))]
    [:label {:class (stl/css :color-field)}
     [:input {:type "color"
              :key value
              :class (stl/css :color-swatch)
              :default-value value
              :on-blur on-change}]
     [:> text* {:as "span" :typography t/body-small :class (stl/css :color-label)}
      label]
     [:> text* {:as "span" :typography t/code-font :class (stl/css :color-value)}
      value]]))

(mf/defc keyed-color-field*
  "A colour that can change over the clip: the colour at the playhead,
  and a diamond that keys it there."
  {::mf/private true}
  [{:keys [^js clip prop label t edit]}]
  (let [id    (.-id clip)
        value (video/valueAt clip prop t)
        on-change
        (mf/use-fn
         (mf/deps edit id prop t)
         (fn [v] (edit #(video/updateClipAt % id (js-obj prop v) t))))]
    [:div {:class (stl/css :keyed-color)}
     [:> color-field* {:label label :value value :on-change on-change}]
     [:> key-diamond* {:clip clip :props [prop] :label label :t t :edit edit}]]))

(mf/defc toggle-field*
  "A labelled on/off switch, full width."
  {::mf/private true}
  [{:keys [label value on-change]}]
  [:div {:class (stl/css :toggle-field)}
   [:> switch* {:key (str value)
                :label label
                :default-checked value
                :on-change on-change}]])

(mf/defc text-style*
  "Font, weight, size, italic, alignment, spacing, colour, shadow and
  background of a title."
  {::mf/private true}
  [{:keys [^js clip edit-clip t edit]}]
  (let [font       (style-of clip "font")
        italic     (style-of clip "italic")
        background (style-of clip "background")
        fonts      (mf/with-memo [] (dwv/get-title-fonts))
        font-options
        (mf/with-memo [fonts font]
          (cond-> (mapv (fn [{:keys [family name]}] {:id family :label name}) fonts)
            (not-any? #(= font (:family %)) fonts)
            (conj {:id font :label font})))

        on-font
        (mf/use-fn
         (mf/deps edit-clip clip)
         (fn [family]
           ;; Drawn once loaded; the editor redraws when fonts arrive.
           (dwv/load-title-font family (.-weight clip) (style-of clip "italic"))
           (edit-clip #js {:font family})))]
    [:*
     [:div {:class (stl/css :field :field-wide)}
      [:> select* {:key font
                   :options font-options
                   :aria-label (tr "workspace.video.inspector.font")
                   :default-selected font
                   :on-change on-font}]]
     [:div {:class (stl/css :field)}
      [:> select* {:key (str (.-weight clip))
                   :options weight-options
                   :aria-label (tr "workspace.video.inspector.weight")
                   :default-selected (str (.-weight clip))
                   :on-change #(edit-clip #js {:weight (js/parseInt % 10)})}]]
     [:> anim-field* {:clip clip :prop "size" :t t :edit edit
                      :label (tr "workspace.video.inspector.size")
                      :text-icon "Aa" :min 8 :max 400}]
     [:div {:class (stl/css :field)}
      [:> radio-buttons* {:name (dm/str "align-" (.-id clip))
                          :selected (style-of clip "align")
                          :options [{:id "align-left" :value "left" :icon i/text-align-left
                                     :label (tr "workspace.video.inspector.align-left")}
                                    {:id "align-center" :value "center" :icon i/text-align-center
                                     :label (tr "workspace.video.inspector.align-center")}
                                    {:id "align-right" :value "right" :icon i/text-align-right
                                     :label (tr "workspace.video.inspector.align-right")}]
                          :on-change #(edit-clip #js {:align %})}]]
     [:div {:class (stl/css :field)}
      [:> radio-buttons* {:name (dm/str "italic-" (.-id clip))
                          :selected (if italic "italic" "")
                          :allow-empty true
                          :options [{:id "italic" :value "italic" :icon i/italic
                                     :label (tr "workspace.video.inspector.italic")}]
                          :on-change #(edit-clip #js {:italic (= "italic" %)})}]]
     [:> anim-field* {:clip clip :prop "letterSpacing" :t t :edit edit
                      :label (tr "workspace.video.inspector.letter-spacing")
                      :text-icon "|A|" :min -50 :max 200}]
     [:> anim-field* {:clip clip :prop "lineHeight" :t t :edit edit
                      :label (tr "workspace.video.inspector.line-height")
                      :text-icon "↕" :min 0.5 :max 4 :step 0.05}]
     [:> keyed-color-field* {:clip clip :prop "color" :t t :edit edit
                             :label (tr "workspace.video.inspector.color")}]
     [:> toggle-field* {:label (tr "workspace.video.inspector.drop-shadow")
                        :value (style-of clip "shadow")
                        :on-change #(edit-clip #js {:shadow %})}]
     [:> toggle-field* {:label (tr "workspace.video.inspector.text-background")
                        :value background
                        :on-change #(edit-clip #js {:background %})}]
     (when background
       [:> keyed-color-field* {:clip clip :prop "backgroundColor" :t t :edit edit
                               :label (tr "workspace.video.inspector.background-color")}])]))

(def ^:private ease-options
  [{:id "linear" :label-key "workspace.video.keyframes.ease-linear"}
   {:id "ease" :label-key "workspace.video.keyframes.ease-ease"}
   {:id "ease-in" :label-key "workspace.video.keyframes.ease-in"}
   {:id "ease-out" :label-key "workspace.video.keyframes.ease-out"}
   {:id "ease-in-out" :label-key "workspace.video.keyframes.ease-in-out"}
   {:id "hold" :label-key "workspace.video.keyframes.ease-hold"}
   {:id "custom" :label-key "workspace.video.keyframes.ease-custom"}])

(defn- round2 [v] (/ (js/Math.round (* 100 v)) 100))

(defn- mth-clamp [v lo hi] (js/Math.max lo (js/Math.min hi v)))

(def ^:private curve-pad
  "Room above and below the unit square for curves that overshoot."
  0.5)

(mf/defc curve-editor*
  "A custom ease as a Bézier curve with two handles to drag."
  {::mf/private true}
  [{:keys [curve on-change]}]
  (let [[x1 y1 x2 y2] curve
        draft*  (mf/use-state nil)
        [x1 y1 x2 y2] (or (deref draft*) [x1 y1 x2 y2])
        svg-ref (mf/use-ref nil)
        ;; Unit-square point to SVG units: 100 wide, y up.
        sx (fn [x] (* 100 x))
        sy (fn [y] (* 100 (- (+ 1 curve-pad) y)))
        height (* 100 (+ 1 (* 2 curve-pad)))

        start-drag
        (mf/use-fn
         (mf/deps curve on-change)
         (fn [handle ^js event]
           (let [^js svg (mf/ref-val svg-ref)
                 latest  (atom (vec curve))
                 point   (fn [^js ev]
                           (let [r (.getBoundingClientRect svg)
                                 x (/ (- (.-clientX ev) (.-left r)) (.-width r))
                                 y (- (+ 1 curve-pad)
                                      (* (/ (- (.-clientY ev) (.-top r)) (.-height r))
                                         (+ 1 (* 2 curve-pad))))]
                             [(round2 (mth-clamp x 0 1))
                              (round2 (mth-clamp y (- curve-pad) (+ 1 curve-pad)))]))
                 move    (fn [^js ev]
                           (let [[x y] (point ev)
                                 next  (if (= handle 1)
                                         (assoc @latest 0 x 1 y)
                                         (assoc @latest 2 x 3 y))]
                             (reset! latest next)
                             (reset! draft* next)))
                 up      (fn up [_]
                           (.removeEventListener svg "pointermove" move)
                           (.removeEventListener svg "pointerup" up)
                           (reset! draft* nil)
                           (on-change @latest))]
             (.stopPropagation event)
             (.setPointerCapture svg (.-pointerId event))
             (.addEventListener svg "pointermove" move)
             (.addEventListener svg "pointerup" up))))]
    [:svg {:ref svg-ref
           :class (stl/css :curve-editor)
           :view-box (dm/str "-6 -6 112 " (+ height 12))
           :role "group"
           :aria-label (tr "workspace.video.keyframes.curve")}
     [:rect {:class (stl/css :curve-box) :x 0 :y (sy 1) :width 100 :height 100}]
     [:line {:class (stl/css :curve-arm) :x1 (sx 0) :y1 (sy 0) :x2 (sx x1) :y2 (sy y1)}]
     [:line {:class (stl/css :curve-arm) :x1 (sx 1) :y1 (sy 1) :x2 (sx x2) :y2 (sy y2)}]
     [:path {:class (stl/css :curve-line)
             :d (dm/str "M" (sx 0) "," (sy 0)
                        " C" (sx x1) "," (sy y1) " " (sx x2) "," (sy y2)
                        " " (sx 1) "," (sy 1))}]
     [:circle {:class (stl/css :curve-handle) :cx (sx x1) :cy (sy y1) :r 5
               :on-pointer-down #(start-drag 1 %)}]
     [:circle {:class (stl/css :curve-handle) :cx (sx x2) :cy (sy y2) :r 5
               :on-pointer-down #(start-drag 2 %)}]]))

(defonce ^:private copied-keys
  ;; The id of the clip whose keys were copied, to paste on another.
  (atom nil))

(mf/defc keyframes-section*
  "Stepping between a clip's keyframes, and how the values at the
  playhead's keys ease on to the next ones."
  {::mf/private true}
  [{:keys [^js clip t edit]}]
  (let [id      (.-id clip)
        here    (keys-at clip t)
        ^js key (second (first here))
        ease    (or (some-> key .-ease) "linear")
        curve   (or (some-> key .-curve js->clj)
                    ;; A new custom curve starts from Smooth, so its handles
                    ;; are off the corners and easy to grab.
                    (js->clj (unchecked-get video/EASE_CURVES
                                            (if (contains? #{"custom" "linear" "hold"} ease)
                                              "ease"
                                              ease)))
                    [0 0 1 1])
        prev-t  (video/nextKeyframe clip t -1)
        next-t  (video/nextKeyframe clip t 1)
        times   (video/keyframeTimes clip)
        copied  (mf/deref copied-keys)

        set-ease
        (mf/use-fn
         (mf/deps edit id t here)
         (fn [ease curve]
           (edit (fn [doc]
                   (reduce (fn [doc [prop _]]
                             (video/setKeyframeEase doc id prop t ease (some-> curve clj->js)))
                           doc
                           here)))))]
    [:> section* {:title (tr "workspace.video.keyframes")}
     [:div {:class (stl/css :key-copy)}
      [:> button* {:variant "secondary"
                   :disabled (empty? times)
                   :on-click #(reset! copied-keys id)}
       (tr "workspace.video.keyframes.copy")]
      [:> button* {:variant "secondary"
                   :disabled (or (nil? copied) (= copied id))
                   :on-click #(edit (fn [doc] (video/copyKeys doc copied id)))}
       (tr "workspace.video.keyframes.paste")]]
     (if (empty? times)
       [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
        (tr "workspace.video.keyframes.hint")]
       [:*
        [:div {:class (stl/css :key-nav)}
         [:> icon-button* {:variant "ghost" :icon i/arrow-left
                           :aria-label (tr "workspace.video.keyframes.previous")
                           :disabled (nil? prev-t)
                           :on-click #(dwv/seek prev-t)}]
         [:> text* {:as "span" :typography t/body-small :class (stl/css :key-count)}
          (tr "workspace.video.keyframes.count" (count times))]
         [:> icon-button* {:variant "ghost" :icon i/arrow-right
                           :aria-label (tr "workspace.video.keyframes.next")
                           :disabled (nil? next-t)
                           :on-click #(dwv/seek next-t)}]]
        (when key
          [:*
           [:div {:class (stl/css :field :field-wide)}
            [:> select* {:key (dm/str id ":" t ":" ease)
                         :options (mapv (fn [{:keys [id label-key]}] {:id id :label (tr label-key)})
                                        ease-options)
                         :aria-label (tr "workspace.video.keyframes.ease")
                         :default-selected ease
                         :on-change #(set-ease % (when (= % "custom") curve))}]]
           (when (= ease "custom")
             [:> curve-editor* {:key (dm/str id ":" t)
                                :curve curve
                                :on-change #(set-ease "custom" %)}])])])]))

(defn- ramp-label
  [id]
  (case id
    "speed-up"    (tr "workspace.video.inspector.ramp-speed-up")
    "slow-down"   (tr "workspace.video.inspector.ramp-slow-down")
    "slow-middle" (tr "workspace.video.inspector.ramp-slow-middle")
    "fast-middle" (tr "workspace.video.inspector.ramp-fast-middle")
    (tr "workspace.video.inspector.ramp-own")))

(defn- ramp-id
  "Which of the named ramps `ramp` is: its name, \"none\", or \"own\"."
  [^js ramp]
  (if (nil? ramp)
    "none"
    (let [text (js/JSON.stringify ramp)]
      (or (some (fn [[id r]] (when (= text (js/JSON.stringify r)) id))
                (js/Object.entries video/RAMPS))
          "own"))))

(mf/defc speed-section*
  "How fast a clip plays, how that changes over it, which way, and
  whether its pitch moves."
  {::mf/private true}
  [{:keys [^js clip edit edit-clip]}]
  (let [speed (or (.-speed clip) 1)
        ramp  (ramp-id (.-ramp clip))
        on-speed
        (mf/use-fn
         (mf/deps edit clip)
         (fn [v]
           (when (number? v)
             (edit #(video/setSpeed % (.-id clip) (/ v 100))))))
        on-ramp
        (mf/use-fn
         (mf/deps edit clip)
         (fn [id]
           (when (not= id "own")
             (edit #(video/setRamp % (.-id clip)
                                   (when (not= id "none")
                                     (unchecked-get video/RAMPS id)))))))]
    [:> section* {:title (tr "workspace.video.inspector.speed")}
     [:> field* {:label (tr "workspace.video.inspector.speed")
                 :text-icon "%"
                 :value (percent speed)
                 :min (percent video/MIN_SPEED)
                 :max (percent video/MAX_SPEED)
                 :on-change on-speed}]
     [:div {:class (stl/css :field :field-wide)}
      [:> select* {:key (dm/str (.-id clip) ramp)
                   :options (cond-> (into [{:id "none" :label (tr "workspace.video.inspector.ramp-none")}]
                                          (map (fn [id] {:id id :label (ramp-label id)}))
                                          (js/Object.keys video/RAMPS))
                              (= ramp "own") (conj {:id "own" :label (ramp-label "own")}))
                   :aria-label (tr "workspace.video.inspector.ramp")
                   :default-selected ramp
                   :data-testid "video-ramp"
                   :on-change on-ramp}]]
     [:> toggle-field* {:label (tr "workspace.video.inspector.reverse")
                        :value (true? (.-reverse clip))
                        :on-change #(edit-clip #js {:reverse %})}]
     (when (and (not= 1 speed) (= ramp "none"))
       [:> toggle-field* {:label (tr "workspace.video.inspector.keep-pitch")
                          :value (not (false? (.-keepPitch clip)))
                          :on-change #(edit-clip #js {:keepPitch %})}])]))

(mf/defc crop-side*
  "The share cut from one side of the picture, in percent."
  {::mf/private true}
  [{:keys [^js crop side label icon edit-clip]}]
  (let [on-change
        (mf/use-fn
         (mf/deps crop side edit-clip)
         (fn [v]
           (when (number? v)
             (edit-clip
              #js {:crop (js/Object.assign #js {} crop (js-obj side (/ v 100)))}))))]
    [:> field* {:label label
                :text-icon icon
                :value (percent (unchecked-get crop side))
                :min 0 :max 90
                :on-change on-change}]))

(mf/defc crop-section*
  "Shares cut from each side of the picture."
  {::mf/private true}
  [{:keys [^js clip edit-clip]}]
  (let [crop (or (.-crop clip) no-crop)]
    [:> section* {:title (tr "workspace.video.inspector.crop")}
     [:> crop-side* {:crop crop :side "left" :icon "L" :edit-clip edit-clip
                     :label (tr "workspace.video.inspector.crop-left")}]
     [:> crop-side* {:crop crop :side "right" :icon "R" :edit-clip edit-clip
                     :label (tr "workspace.video.inspector.crop-right")}]
     [:> crop-side* {:crop crop :side "top" :icon "T" :edit-clip edit-clip
                     :label (tr "workspace.video.inspector.crop-top")}]
     [:> crop-side* {:crop crop :side "bottom" :icon "B" :edit-clip edit-clip
                     :label (tr "workspace.video.inspector.crop-bottom")}]]))

(mf/defc mask-section*
  "A shape that shows part of the picture, and how soft its edge is."
  {::mf/private true}
  [{:keys [^js clip t edit edit-clip]}]
  (let [^js mask (.-mask clip)
        shape (if mask (.-shape mask) "none")
        from-pct #(/ % 100)
        on-shape
        (mf/use-fn
         (mf/deps edit-clip mask)
         (fn [id]
           (edit-clip #js {:mask (when (not= id "none")
                                   (js/Object.assign #js {} video/DEFAULT_MASK mask #js {:shape id}))})))
        box? (contains? #{"rect" "ellipse"} shape)]
    [:> section* {:title (tr "workspace.video.inspector.mask")}
     [:div {:class (stl/css :field :field-wide)}
      [:> select* {:key shape
                   :options (mapv (fn [{:keys [id label-key]}] {:id id :label (tr label-key)})
                                  mask-options)
                   :aria-label (tr "workspace.video.inspector.mask-shape")
                   :default-selected shape
                   :on-change on-shape}]]
     (when mask
       [:*
        [:> anim-field* {:clip clip :prop "maskX" :t t :edit edit
                         :label (tr "workspace.video.inspector.mask-x")
                         :text-icon "X" :min -200 :max 200
                         :to-ui percent :from-ui from-pct}]
        [:> anim-field* {:clip clip :prop "maskY" :t t :edit edit
                         :label (tr "workspace.video.inspector.mask-y")
                         :text-icon "Y" :min -200 :max 200
                         :to-ui percent :from-ui from-pct}]
        (when box?
          [:> anim-field* {:clip clip :prop "maskWidth" :t t :edit edit
                           :label (tr "workspace.video.inspector.mask-width")
                           :text-icon "W" :min 1 :max 200
                           :to-ui percent :from-ui from-pct}])
        (when (or box? (= shape "mirror"))
          [:> anim-field* {:clip clip :prop "maskHeight" :t t :edit edit
                           :label (tr "workspace.video.inspector.mask-height")
                           :text-icon "H" :min 1 :max 200
                           :to-ui percent :from-ui from-pct}])
        [:> anim-field* {:clip clip :prop "maskRotation" :t t :edit edit
                         :label (tr "workspace.video.inspector.mask-rotation")
                         :text-icon "°" :min -360 :max 360}]
        [:> anim-field* {:clip clip :prop "maskFeather" :t t :edit edit
                         :label (tr "workspace.video.inspector.feather")
                         :text-icon "%" :min 0 :max 100
                         :to-ui percent :from-ui from-pct}]
        [:> toggle-field* {:label (tr "workspace.video.inspector.invert-mask")
                           :value (.-invert mask)
                           :on-change #(edit-clip #js {:mask (js/Object.assign #js {} mask #js {:invert %})})}]])]))

(def ^:private voice-options
  [{:id "none" :label-key "workspace.video.inspector.voice-none"}
   {:id "robot" :label-key "workspace.video.inspector.voice-robot"}
   {:id "echo" :label-key "workspace.video.inspector.voice-echo"}
   {:id "radio" :label-key "workspace.video.inspector.voice-radio"}
   {:id "hall" :label-key "workspace.video.inspector.voice-hall"}
   {:id "underwater"
    :label-key "workspace.video.inspector.voice-underwater"}
   {:id "megaphone"
    :label-key "workspace.video.inspector.voice-megaphone"}])

(mf/defc clean-voice*
  "Has the server take the noise out of a clip's sound."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [file-id (mf/use-ctx ctx/current-file-id)
        busy*   (mf/use-state false)
        busy    (deref busy*)

        on-click
        (mf/use-fn
         (mf/deps file-id clip edit)
         (fn []
           (reset! busy* true)
           (let [clip-id (.-id clip)]
             (->> (dwv/clean-voice file-id clip)
                  (rx/subs!
                   (fn [{:keys [media] :as made}]
                     (st/emit! (dwv/place-job-media made))
                     (edit #(video/replaceSound
                             % clip-id
                             #js {:media (dwv/bin->engine (dwv/bin-entry media (:source made)))
                                  :newClipId (dwv/new-clip-id)
                                  :trackId (dwv/new-clip-id)
                                  :trackName (free-track-name % "audio")})))
                   (fn [cause]
                     (reset! busy* false)
                     (js/console.error "video: voice cleaning failed" cause)
                     (st/emit! (ntf/error
                                (case (:code (ex-data cause))
                                  :video-ml-unavailable (tr "workspace.video.inspector.clean-unavailable")
                                  :no-sound (tr "workspace.video.captions.no-sound")
                                  (tr "workspace.video.inspector.clean-failed")))))
                   #(reset! busy* false))))))]
    [:> button* {:variant "secondary"
                 :class (stl/css :field-wide)
                 :disabled (or busy (nil? file-id))
                 :aria-busy busy
                 :on-click on-click}
     (if busy
       (tr "workspace.video.inspector.cleaning")
       (tr "workspace.video.inspector.clean-voice"))]))

(mf/defc steady-section*
  "Takes the shake out of a video clip with keys on its position."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [share*  (mf/use-state nil)
        share   (deref share*)
        ready?  (video/canStabilize clip)

        on-click
        (mf/use-fn
         (mf/deps clip edit)
         (fn []
           (let [clip-id    (.-id clip)
                 ^js source (dwv/get-source (.-mediaId clip))]
             (if-not (some-> source .-sink)
               (st/emit! (ntf/error (tr "workspace.video.inspector.steady-not-open")))
               (do
                 (reset! share* 0)
                 (-> (video/motionOf source clip
                                     #js {:onProgress #(reset! share* %)})
                     (.then (fn [shifts]
                              (edit #(video/stabilize
                                      % clip-id
                                      #js {:shifts shifts :media source}))))
                     (.catch (fn [cause]
                               (js/console.error "video: steadying failed" cause)
                               (st/emit! (ntf/error (tr "workspace.video.inspector.steady-failed")))))
                     (.finally #(reset! share* nil))))))))]
    [:> section* {:title (tr "workspace.video.inspector.steady")}
     [:> button* {:variant "secondary"
                  :class (stl/css :field-wide)
                  :disabled (or (some? share) (not ready?))
                  :aria-busy (some? share)
                  :on-click on-click}
      (if share
        (tr "workspace.video.inspector.steadying" (str (js/Math.round (* 100 share)) "%"))
        (tr "workspace.video.inspector.steady-clip"))]
     [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
      (if ready?
        (tr "workspace.video.inspector.steady-hint")
        (tr "workspace.video.inspector.steady-cannot"))]]))

(mf/defc sharpen-image*
  "Has the server make an image sticker's picture sharper."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [file-id (mf/use-ctx ctx/current-file-id)
        busy*   (mf/use-state false)
        busy    (deref busy*)

        on-click
        (mf/use-fn
         (mf/deps file-id clip edit)
         (fn []
           (reset! busy* true)
           (let [clip-id (.-id clip)]
             (->> (dwv/upscale-still file-id clip)
                  (rx/subs!
                   (fn [{:keys [media] :as made}]
                     (st/emit! (dwv/place-job-media made))
                     (edit #(video/useImage % clip-id
                                            #js {:mediaId (str (:id media))
                                                 :name (:name media)})))
                   (fn [cause]
                     (reset! busy* false)
                     (js/console.error "video: upscaling failed" cause)
                     (st/emit! (ntf/error
                                (if (= :video-ml-unavailable (:code (ex-data cause)))
                                  (tr "workspace.video.inspector.sharpen-unavailable")
                                  (tr "workspace.video.inspector.sharpen-failed")))))
                   #(reset! busy* false))))))]
    [:> button* {:variant "secondary"
                 :class (stl/css :field-wide)
                 :disabled (or busy (nil? file-id))
                 :aria-busy busy
                 :on-click on-click}
     (if busy
       (tr "workspace.video.inspector.sharpening")
       (tr "workspace.video.inspector.sharpen"))]))

(mf/defc sound-section*
  "How loud a clip is, where it sits left to right, its tone, and the
  effects on its voice."
  {::mf/private true}
  [{:keys [^js clip t edit edit-clip]}]
  (let [voice    (or (.-voice clip) "none")
        from-pct #(/ % 100)
        set-pct  (fn [k] (fn [v] (when (number? v) (edit-clip (js-obj k (/ v 100))))))
        on-voice
        (mf/use-fn
         (mf/deps edit-clip)
         (fn [id] (edit-clip #js {:voice (when (not= id "none") id)})))]
    [:> section* {:title (tr "workspace.video.inspector.sound")}
     [:> anim-field* {:clip clip :prop "volume" :t t :edit edit
                      :label (tr "workspace.video.inspector.volume") :text-icon "%"
                      :min 0 :max 200 :to-ui percent :from-ui from-pct}]
     [:> anim-field* {:clip clip :prop "pan" :t t :edit edit
                      :label (tr "workspace.video.inspector.pan") :text-icon "L R"
                      :min -100 :max 100 :to-ui percent :from-ui from-pct}]
     [:> anim-field* {:clip clip :prop "eqLow" :t t :edit edit
                      :label (tr "workspace.video.inspector.eq-low") :text-icon "Lo"
                      :min (- video/MAX_EQ) :max video/MAX_EQ :step 0.5}]
     [:> anim-field* {:clip clip :prop "eqMid" :t t :edit edit
                      :label (tr "workspace.video.inspector.eq-mid") :text-icon "Mid"
                      :min (- video/MAX_EQ) :max video/MAX_EQ :step 0.5}]
     [:> anim-field* {:clip clip :prop "eqHigh" :t t :edit edit
                      :label (tr "workspace.video.inspector.eq-high") :text-icon "Hi"
                      :min (- video/MAX_EQ) :max video/MAX_EQ :step 0.5}]
     [:> field* {:label (tr "workspace.video.inspector.pitch") :text-icon "st"
                 :value (or (.-pitch clip) 0)
                 :min video/MIN_PITCH :max video/MAX_PITCH :step 0.5
                 :on-change #(when (number? %) (edit-clip #js {:pitch %}))}]
     [:> field* {:label (tr "workspace.video.inspector.compressor") :text-icon "%"
                 :value (percent (or (.-compressor clip) 0)) :min 0 :max 100
                 :on-change (set-pct "compressor")}]
     [:> field* {:label (tr "workspace.video.inspector.gate") :text-icon "%"
                 :value (percent (or (.-gate clip) 0)) :min 0 :max 100
                 :on-change (set-pct "gate")}]
     [:div {:class (stl/css :field :field-wide)}
      [:> select* {:key voice
                   :options (mapv (fn [{:keys [id label-key]}] {:id id :label (tr label-key)})
                                  voice-options)
                   :aria-label (tr "workspace.video.inspector.voice")
                   :default-selected voice
                   :on-change on-voice}]]
     [:> clean-voice* {:clip clip :edit edit}]]))

(mf/defc captions-section*
  "Makes captions from what is said in a clip: the server turns its
  sound into words, which go on a new text track."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [file-id (mf/use-ctx ctx/current-file-id)
        busy*   (mf/use-state false)
        busy    (deref busy*)

        on-click
        (mf/use-fn
         (mf/deps file-id clip edit)
         (fn []
           (reset! busy* true)
           (let [clip-id  (.-id clip)
                 track-id (dwv/new-clip-id)]
             (->> (dwv/transcribe-clip file-id clip)
                  (rx/subs!
                   (fn [{:keys [words offset]}]
                     (if (zero? (.-length words))
                       (st/emit! (ntf/info (tr "workspace.video.captions.none")))
                       (edit #(video/addCaptions
                               % #js {:clipId clip-id
                                      :words words
                                      :offset offset
                                      :trackId track-id
                                      :newId dwv/new-clip-id
                                      :name (tr "workspace.video.captions.track")}))))
                   (fn [cause]
                     (reset! busy* false)
                     (js/console.error "video: captions failed" cause)
                     (st/emit! (ntf/error
                                (case (:code (ex-data cause))
                                  :speech-unavailable (tr "workspace.video.captions.unavailable")
                                  :speech-too-long (tr "workspace.video.captions.too-long")
                                  :no-sound (tr "workspace.video.captions.no-sound")
                                  (tr "workspace.video.captions.failed")))))
                   #(reset! busy* false))))))]
    [:> section* {:title (tr "workspace.video.captions.title")}
     [:> button* {:variant "secondary"
                  :disabled (or busy (nil? file-id))
                  :aria-busy busy
                  :on-click on-click}
      (if busy
        (tr "workspace.video.captions.working")
        (tr "workspace.video.captions.make"))]]))

(mf/defc clip-inspector*
  {::mf/private true}
  [{:keys [^js clip t edit edit-clip]}]
  (let [text?   (= "text" (.-kind clip))
        audio?  (= "audio" (.-kind clip))
        video?  (= "video" (.-kind clip))
        adjust? (= "adjustment" (.-kind clip))
        sticker? (= "sticker" (.-kind clip))
        image?   (and sticker? (some? (.-mediaId clip)))
        freeze? (true? (.-freeze clip))
        set-num (fn [k f] (fn [v] (when (number? v) (edit-clip (js-obj k (f v))))))

        on-text
        (mf/use-fn
         (mf/deps edit-clip clip)
         (fn [^js event]
           (let [v (dom/get-value (dom/get-target event))]
             (when (not= v (.-text clip))
               (edit-clip #js {:text v :name v})))))

        on-text-key
        (mf/use-fn
         (fn [^js event]
           (when (= "Enter" (.-key event))
             (dom/blur! (dom/get-target event)))))]

    [:*
     [:div {:class (stl/css :clip-header)}
      [:> text* {:as "h2" :typography t/headline-small :class (stl/css :clip-name)}
       (cond
         text?    (tr "workspace.video.inspector.title-clip")
         image?   (.-name clip)
         sticker? (sticker-name (.-sticker clip))
         :else    (.-name clip))]
      [:> text* {:as "span" :typography t/body-small :class (stl/css :clip-timing)}
       (tr "workspace.video.inspector.timing"
           (seconds (.-start clip))
           (seconds (.-duration clip)))]]

     (when text?
       [:> section* {:title (tr "workspace.video.inspector.text")}
        ;; Keyed on the text as well, so an undo shows in the field.
        [:input {:key (dm/str (.-id clip) ":" (.-text clip))
                 :class (stl/css :text-input)
                 :default-value (.-text clip)
                 :aria-label (tr "workspace.video.inspector.text")
                 :on-blur on-text
                 :on-key-down on-text-key}]
        [:> text-style* {:clip clip :edit-clip edit-clip :t t :edit edit}]])

     (when (and sticker? (not image?))
       [:> section* {:title (tr "workspace.video.inspector.sticker")}
        [:div {:class (stl/css :field)}
         [:> select* {:key (dm/str (.-id clip) (.-sticker clip))
                      :options (mapv (fn [^js s] {:id (.-id s) :label (sticker-name (.-id s))})
                                     video/STICKERS)
                      :aria-label (tr "workspace.video.inspector.sticker")
                      :default-selected (.-sticker clip)
                      :on-change #(edit-clip #js {:sticker % :name %})}]]
        [:> keyed-color-field* {:clip clip :prop "color" :t t :edit edit
                                :label (tr "workspace.video.inspector.color")}]])

     (when image?
       [:> section* {:title (tr "workspace.video.inspector.image")}
        [:> sharpen-image* {:clip clip :edit edit}]
        [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
         (tr "workspace.video.inspector.sharpen-hint")]])

     (when adjust?
       [:*
        [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
         (tr "workspace.video.inspector.adjustment-hint")]
        [:> section* {:title (tr "workspace.video.inspector.opacity")}
         [:> anim-field* {:clip clip :prop "opacity" :t t :edit edit
                          :label (tr "workspace.video.inspector.opacity") :text-icon "%"
                          :min 0 :max 100 :to-ui percent :from-ui #(/ % 100)}]]])

     (when-not (or audio? adjust?)
       [:> section* {:title (tr "workspace.video.inspector.transform")}
        [:> anim-field* {:clip clip :prop "x" :t t :edit edit
                         :label (tr "workspace.video.inspector.x") :text-icon "X"
                         :to-ui js/Math.round}]
        [:> anim-field* {:clip clip :prop "y" :t t :edit edit
                         :label (tr "workspace.video.inspector.y") :text-icon "Y"
                         :to-ui js/Math.round}]
        [:> anim-field* {:clip clip :prop "scale" :t t :edit edit
                         :label (tr "workspace.video.inspector.scale") :text-icon "%"
                         :min 1 :max 1000 :to-ui percent :from-ui #(/ % 100)}]
        [:> anim-field* {:clip clip :prop "rotation" :t t :edit edit
                         :label (tr "workspace.video.inspector.rotation") :text-icon "°"
                         :min -360 :max 360}]
        [:> anim-field* {:clip clip :prop "opacity" :t t :edit edit
                         :label (tr "workspace.video.inspector.opacity") :text-icon "%"
                         :min 0 :max 100 :to-ui percent :from-ui #(/ % 100)}]])

     (when freeze?
       [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
        (tr "workspace.video.inspector.freeze-hint")])

     (when (and video? (not freeze?))
       [:> steady-section* {:clip clip :edit edit}])

     (when video?
       [:> crop-section* {:clip clip :edit-clip edit-clip}])
     (when (or video? adjust?)
       [:> mask-section* {:clip clip :t t :edit edit :edit-clip edit-clip}])

     (when (and (not text?) (not adjust?) (not sticker?) (not freeze?))
       [:> speed-section* {:clip clip :edit edit :edit-clip edit-clip}])

     (when (and (not text?) (not adjust?) (not sticker?) (not freeze?))
       [:> sound-section* {:clip clip :t t :edit edit :edit-clip edit-clip}])

     (when (and (or video? audio?) (not freeze?))
       [:> captions-section* {:clip clip :edit edit}])

     [:> keyframes-section* {:clip clip :t t :edit edit}]

     [:> section* {:title (tr "workspace.video.inspector.fades")}
      [:> field* {:label (tr "workspace.video.inspector.fade-in") :text-icon "In"
                  :value (seconds (.-fadeIn clip)) :min 0 :step 0.1
                  :on-change (set-num "fadeIn" video/toTicks)}]
      [:> field* {:label (tr "workspace.video.inspector.fade-out") :text-icon "Out"
                  :value (seconds (.-fadeOut clip)) :min 0 :step 0.1
                  :on-change (set-num "fadeOut" video/toTicks)}]]]))

(mf/defc video-inspector-body*
  {::mf/private true}
  [{:keys [^js doc edit]}]
  (let [fps-id (str (js/Math.round (/ (.. doc -fps -num) (.. doc -fps -den))))
        set-format (fn [k] (fn [v] (when (and (number? v) (pos? v))
                                     (edit #(video/setFormat % (js-obj k (js/Math.round v)))))))]
    [:*
     [:div {:class (stl/css :clip-header)}
      [:> text* {:as "h2" :typography t/headline-small :class (stl/css :clip-name)}
       (tr "workspace.video.inspector.video")]
      [:> text* {:as "span" :typography t/body-small :class (stl/css :clip-timing)}
       (tr "workspace.video.inspector.length" (seconds (video/duration doc)))]]

     [:> section* {:title (tr "workspace.video.inspector.format")}
      [:> field* {:label (tr "workspace.options.width") :text-icon "W"
                  :value (.-width doc) :min 16 :max 8192
                  :on-change (set-format "width")}]
      [:> field* {:label (tr "workspace.options.height") :text-icon "H"
                  :value (.-height doc) :min 16 :max 8192
                  :on-change (set-format "height")}]
      [:div {:class (stl/css :field)}
       [:> select* {:key fps-id
                    :options (mapv #(select-keys % [:id :label]) fps-options)
                    :aria-label (tr "workspace.video.inspector.rate")
                    :default-selected fps-id
                    :on-change (fn [id]
                                 (when-let [{:keys [^js fps]} (some #(when (= id (:id %)) %) fps-options)]
                                   (edit #(video/setFormat % (clj->js {:fps fps})))))}]]
      [:div {:class (stl/css :field)}
       [:> select* {:key (dm/str (.-width doc) "x" (.-height doc))
                    :options (mapv (fn [{:keys [id]}] {:id id :label id}) preview/formats)
                    :aria-label (tr "workspace.video.format")
                    :default-selected (or (some (fn [{:keys [id width height]}]
                                                  (when (= (* (.-width doc) height)
                                                           (* (.-height doc) width))
                                                    id))
                                                preview/formats)
                                          "")
                    :on-change (fn [id]
                                 (when-let [{:keys [width height]}
                                            (some #(when (= id (:id %)) %) preview/formats)]
                                   (edit #(video/setFormat % #js {:width width :height height}))))}]]
      [:> color-field* {:label (tr "workspace.video.inspector.background")
                        :value (.-background doc)
                        :on-change #(edit (fn [d] (video/setFormat d #js {:background %})))}]]

     [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
      (tr "workspace.video.inspector.hint")]]))

(mf/defc video-inspector*
  "The right sidebar's content on a video page."
  [{:keys [page-id]}]
  (let [page-ref (mf/with-memo [page-id]
                   (l/derived #(dsh/lookup-page % page-id) st/state))
        page     (mf/deref page-ref)
        timeline (:timeline page)
        ^js doc      (mf/with-memo [timeline]
                       (when timeline (dwv/timeline->engine timeline)))
        selected (mf/deref refs/video-selected-clip)
        ;; The playhead while paused; a playing video re-renders nothing
        ;; here, and the fields keep the last paused time.
        paused-ref (mf/with-memo []
                     (l/derived (fn [{:keys [t playing]}] (if playing ::playing t))
                                dwv/playhead))
        paused     (mf/deref paused-ref)
        last-t     (mf/use-ref 0)
        _          (when (number? paused) (mf/set-ref-val! last-t paused))
        t          (if doc
                     (video/snapToFrame (mf/ref-val last-t) (.-fps doc))
                     0)
        tab*     (mf/use-state "properties")
        tab      (deref tab*)
        on-tab   (mf/use-fn #(reset! tab* %))
        ^js clip     (when (and doc selected)
                       (some-> (video/findClip doc selected) .-clip))

        edit
        (mf/use-fn
         (mf/deps page-id doc)
         (fn [f]
           (let [^js next (f doc)]
             (when-not (identical? next doc)
               (st/emit! (dwv/update-timeline page-id next))))))

        edit-clip
        (mf/use-fn
         (mf/deps edit selected)
         (fn [patch]
           (edit #(video/updateClip % selected patch))))]

    [:div {:class (stl/css :inspector)
           :data-testid "video-inspector"}
     (when (some? doc)
       [:> tab-switcher* {:tabs [{:id "properties" :label (tr "workspace.video.inspector.properties")}
                                 {:id "effects" :label (tr "workspace.video.inspector.effects")}]
                          :selected tab
                          :on-change on-tab
                          :class (stl/css :tabs)}
        (if (= tab "effects")
          [:> looks-inspector* {:key selected :doc doc :clip clip :t t :edit edit}]
          (if (some? clip)
            [:> clip-inspector* {:key selected :clip clip :t t :edit edit :edit-clip edit-clip}]
            [:> video-inspector-body* {:doc doc :edit edit}]))])]))
