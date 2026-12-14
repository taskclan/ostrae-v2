;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.color
  "The selected clip's colour work, in the inspector's Effects tab:
  exposure and balance, three colour wheels, curves, and the chroma key
  of a video clip. Drags show at once and commit one edit on release,
  so each is one undo step."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.video :as dwv]
   [app.main.store :as st]
   [app.main.ui.components.title-bar :refer [title-bar*]]
   [app.main.ui.context :as ctx]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.controls.numeric-input :refer [numeric-input*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.controls.switch :refer [switch*]]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.workspace.video.anim-field :refer [anim-field* key-diamond* set-values-at]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [rumext.v2 :as mf]))

(defn- pct [v] (js/Math.round (* 100 (or v 0))))

(defn- cap [s] (dm/str (.toUpperCase (subs s 0 1)) (subs s 1)))

(defn- wheel-prop
  "The keyable property of a part (\"Hue\", \"Amount\", \"Luma\") of
  wheel `id`: gradeLiftHue, ..."
  [id part]
  (dm/str "grade" (cap id) part))

(defn- curve-prop
  "The keyable property of curve channel `id`: curveMaster, ..."
  [id]
  (dm/str "curve" (cap id)))

(mf/defc section*
  {::mf/private true}
  [{:keys [title children]}]
  [:section {:class (stl/css :section) :aria-label title}
   [:div {:class (stl/css :section-title)}
    [:> title-bar* {:collapsable false :title title}]]
   [:div {:class (stl/css :section-content)}
    children]])

;; --- Wheels

(def ^:private wheel-gradient
  "The hue at each angle of a wheel: hue h lies at h degrees
  anticlockwise from the right, as `wheelDir` in grade.js reads it."
  (str "conic-gradient("
       (->> (range 0 361 30)
            (map #(dm/str "hsl(" (mod (- 90 %) 360) " 90% 55%) " % "deg"))
            (interpose ", ")
            (apply str))
       ")"))

(defn- wheel-label
  [id]
  (case id
    "lift"  (tr "workspace.video.color.lift")
    "gamma" (tr "workspace.video.color.gamma")
    "gain"  (tr "workspace.video.color.gain")))

(mf/defc wheel*
  "A colour wheel: drag the dot towards a hue, further for more;
  double-click to centre it. Its luma below."
  {::mf/private true}
  [{:keys [id ^js value on-change diamond]}]
  (let [hue      (or (some-> value .-hue) 0)
        amount   (or (some-> value .-amount) 0)
        luma     (or (some-> value .-luma) 0)
        ;; The drag as it goes: a ref for the handlers, state to draw.
        live     (mf/use-ref nil)
        drag*    (mf/use-state nil)
        drag     (deref drag*)
        [h a]    (or drag [hue amount])
        set-drag (fn [v] (mf/set-ref-val! live v) (reset! drag* v))
        rad      (* h (/ js/Math.PI 180))
        label    (wheel-label id)

        at
        (fn [^js event]
          (let [rect (.getBoundingClientRect (.-currentTarget event))
                r    (/ (.-width rect) 2)
                dx   (- (.-clientX event) (.-left rect) r)
                dy   (- (.-clientY event) (.-top rect) r)
                deg  (* (js/Math.atan2 (- dy) dx) (/ 180 js/Math.PI))]
            [(js/Math.round (mod (+ deg 360) 360))
             (/ (js/Math.round (* 100 (min 1 (/ (js/Math.hypot dx dy) r)))) 100)]))

        commit
        (fn [h a l] (on-change id #js {:hue h :amount a :luma l}))

        on-down
        (mf/use-fn
         (fn [^js event]
           (try (.setPointerCapture (.-currentTarget event) (.-pointerId event))
                (catch :default _ nil))
           (set-drag (at event))))

        on-move
        (mf/use-fn
         (fn [^js event]
           (when (mf/ref-val live) (set-drag (at event)))))

        on-up
        (mf/use-fn
         (mf/deps luma on-change)
         (fn [^js event]
           (when (mf/ref-val live)
             (let [[h a] (at event)]
               (set-drag nil)
               (commit h a luma)))))

        on-reset
        (mf/use-fn (mf/deps luma on-change) #(commit 0 0 luma))]

    [:div {:class (stl/css :wheel)}
     [:div {:class (stl/css :wheel-disc)
            :role "slider"
            :aria-label label
            :aria-valuetext (dm/str h "°, " (pct a) "%")
            :aria-valuenow (pct a)
            :style #js {:background wheel-gradient}
            :data-testid "video-color-wheel"
            :on-pointer-down on-down
            :on-pointer-move on-move
            :on-pointer-up on-up
            :on-double-click on-reset}
      [:span {:class (stl/css :wheel-dot)
              :style #js {"--x" (dm/str (* 50 a (js/Math.cos rad)) "%")
                          "--y" (dm/str (* -50 a (js/Math.sin rad)) "%")}}]]
     [:div {:class (stl/css :wheel-label)}
      [:> text* {:as "span" :typography t/body-small}
       label]
      diamond]
     [:div {:class (stl/css :wheel-luma)}
      [:> numeric-input* {:property (tr "workspace.video.color.luma" label)
                          :text-icon "L"
                          :value (pct luma)
                          :min -100 :max 100
                          :on-change #(when (number? %) (commit hue amount (/ % 100)))}]]]))

;; --- Curves

(def ^:private curve-size 160)

(defn- channel-label
  [id]
  (case id
    "master" (tr "workspace.video.color.curve-master")
    "red"    (tr "workspace.video.color.curve-red")
    "green"  (tr "workspace.video.color.curve-green")
    "blue"   (tr "workspace.video.color.curve-blue")))

(defn- hue-channel-label
  [id]
  (case id
    "hue"  (tr "workspace.video.color.hue-hue")
    "sat"  (tr "workspace.video.color.hue-sat")
    "luma" (tr "workspace.video.color.hue-luma")))

(def ^:private identity-points [[0 0] [1 1]])
(def ^:private flat-points [[0 0.5] [1 0.5]])

(defn- round3 [v] (/ (js/Math.round (* 1000 v)) 1000))

(mf/defc curves*
  "A curve per channel: drag a point, click the line to add one,
  double-click a point to remove it. With `hue`, the hue curves: x is
  a hue, flat at the middle changes nothing, and the curve wraps."
  {::mf/private true}
  [{:keys [^js curves on-change diamond-for hue]}]
  (let [channels (if hue (vec video/HUE_CHANNELS) (vec video/CURVE_CHANNELS))
        label-of (if hue hue-channel-label channel-label)
        value-at (if hue video/hueCurveAt video/curveAt)
        fewest   (if hue 1 2)
        channel* (mf/use-state (first channels))
        channel  (deref channel*)
        ;; Points added to a curve that still changes nothing, which the
        ;; clip does not keep, stay here so they can be dragged.
        pending* (mf/use-state nil)
        pending  (deref pending*)
        stored   (or (some-> curves (unchecked-get channel) js->clj)
                     (when (= channel (:channel pending)) (:points pending))
                     (if hue flat-points identity-points))
        live     (mf/use-ref nil)
        drag*    (mf/use-state nil)
        drag     (deref drag*)
        set-drag (fn [v] (mf/set-ref-val! live v) (reset! drag* v))
        points   (or (:points drag) stored)
        size     curve-size
        ->x      #(* % size)
        ->y      #(* (- 1 %) size)
        path     (->> (range 0 65)
                      (map (fn [i]
                             (let [x (/ i 64)]
                               (dm/str (if (zero? i) "M" "L")
                                       (->x x) " " (->y (value-at (clj->js points) x))))))
                      (apply str))

        at
        (fn [^js event]
          (let [rect (.getBoundingClientRect (.. event -currentTarget -ownerSVGElement))
                rect (or rect (.getBoundingClientRect (.-currentTarget event)))]
            [(round3 (max 0 (min 1 (/ (- (.-clientX event) (.-left rect)) (.-width rect)))))
             (round3 (max 0 (min 1 (- 1 (/ (- (.-clientY event) (.-top rect)) (.-height rect))))))]))

        commit
        (fn [pts]
          (let [pts (vec (sort-by first pts))]
            (reset! pending* {:channel channel :points pts})
            (on-change channel (clj->js pts))))

        move-point
        (fn [pts index [x y]]
          ;; A point stays between its neighbours.
          (let [lo (if (pos? index) (+ (first (nth pts (dec index))) 0.01) 0)
                hi (if (< index (dec (count pts))) (- (first (nth pts (inc index))) 0.01) 1)]
            (assoc pts index [(max lo (min hi x)) y])))

        on-point-down
        (mf/use-fn
         (mf/deps points)
         (fn [^js event]
           (dom/stop-propagation event)
           (let [index (js/parseInt (.. event -currentTarget -dataset -index) 10)]
             (try (.setPointerCapture (.-currentTarget event) (.-pointerId event))
                  (catch :default _ nil))
             (set-drag {:index index :points (vec points)}))))

        on-point-move
        (mf/use-fn
         (fn [^js event]
           (when-let [{:keys [index points] :as d} (mf/ref-val live)]
             (set-drag (assoc d :points (move-point points index (at event)))))))

        on-point-up
        (mf/use-fn
         (mf/deps on-change channel)
         (fn [^js event]
           (when-let [{:keys [index points]} (mf/ref-val live)]
             (set-drag nil)
             (commit (move-point points index (at event))))))

        on-point-remove
        (mf/use-fn
         (mf/deps points on-change channel)
         (fn [^js event]
           (dom/stop-propagation event)
           (let [index (js/parseInt (.. event -currentTarget -dataset -index) 10)]
             (when (< fewest (count points))
               (commit (into (subvec (vec points) 0 index) (subvec (vec points) (inc index))))))))

        on-add
        (mf/use-fn
         (mf/deps points on-change channel)
         (fn [^js event]
           (let [[x _] (at event)]
             (when (and (< (count points) video/MAX_CURVE_POINTS)
                        (not-any? #(< (js/Math.abs (- (first %) x)) 0.02) points))
               (commit (conj (vec points) [x (round3 (value-at (clj->js points) x))]))))))

        on-reset
        (mf/use-fn (mf/deps on-change channel)
                   (fn []
                     (reset! pending* nil)
                     (on-change channel nil)))]

    [:div {:class (stl/css :curves)}
     [:div {:class (stl/css :curves-bar)}
      [:div {:class (stl/css :curves-channel)}
       [:> select* {:options (mapv (fn [id] {:id id :label (label-of id)}) channels)
                    :aria-label (tr "workspace.video.color.channel")
                    :default-selected channel
                    :on-change #(reset! channel* %)}]]
      (when diamond-for (diamond-for channel))
      [:> button* {:variant "ghost" :on-click on-reset}
       (tr "workspace.video.color.reset")]]
     [:svg {:class (stl/css :curve-box (dm/str "curve-" channel))
            :view-box (dm/str "0 0 " size " " size)
            :role "group"
            :aria-label (tr "workspace.video.color.curve-of" (label-of channel))
            :data-testid (if hue "video-hue-curves" "video-curves")}
      (when hue
        [:*
         [:defs
          [:linearGradient {:id "video-hue-strip" :x1 0 :x2 1 :y1 0 :y2 0}
           (for [i (range 7)]
             [:stop {:key i :offset (/ i 6) :stop-color (dm/str "hsl(" (* 60 i) ",80%,50%)")}])]]
         [:rect {:class (stl/css :hue-strip) :y (- size 8) :width size :height 8
                 :fill "url(#video-hue-strip)"}]])
      [:path {:class (stl/css :curve-grid)
              :d (dm/str "M" (/ size 4) " 0V" size "M" (/ size 2) " 0V" size
                         "M" (* 3 (/ size 4)) " 0V" size
                         "M0 " (/ size 4) "H" size "M0 " (/ size 2) "H" size
                         "M0 " (* 3 (/ size 4)) "H" size)}]
      [:rect {:class (stl/css :curve-hit) :width size :height size :on-click on-add}]
      [:path {:class (stl/css :curve-line) :d path}]
      (for [[index [x y]] (map-indexed vector points)]
        [:circle {:key index
                  :class (stl/css :curve-point)
                  :cx (->x x) :cy (->y y) :r 5
                  :data-index index
                  :role "slider"
                  :aria-label (tr "workspace.video.color.point" (dm/str (js/Math.round (* 100 x)) "%"))
                  :aria-valuenow (js/Math.round (* 100 y))
                  :on-pointer-down on-point-down
                  :on-pointer-move on-point-move
                  :on-pointer-up on-point-up
                  :on-double-click on-point-remove}])]]))

;; --- Background removal

(defn- cut-out-error
  [cause]
  (case (:code (ex-data cause))
    :video-ml-unavailable (tr "workspace.video.color.cut-out-unavailable")
    :video-ml-busy (tr "workspace.video.color.cut-out-busy")
    :too-long (tr "workspace.video.color.cut-out-too-long")
    :no-picture (tr "workspace.video.color.cut-out-no-picture")
    (tr "workspace.video.color.cut-out-failed")))

(mf/defc brush-controls*
  "The background brush on `clip`: paint mode, the strokes to apply, and
  apply or cancel."
  {::mf/private true}
  [{:keys [brush busy on-apply]}]
  (let [{:keys [mode strokes]} brush
        n (count strokes)]
    [:div {:class (stl/css :brush)
           :role "group"
           :aria-label (tr "workspace.video.color.brush")}
     [:div {:class (stl/css :brush-modes)}
      [:> button* {:variant (if (= "add" mode) "primary" "secondary")
                   :aria-pressed (= "add" mode)
                   :disabled busy
                   :on-click #(swap! dwv/brush assoc :mode "add")}
       (tr "workspace.video.color.brush-add")]
      [:> button* {:variant (if (= "remove" mode) "primary" "secondary")
                   :aria-pressed (= "remove" mode)
                   :disabled busy
                   :on-click #(swap! dwv/brush assoc :mode "remove")}
       (tr "workspace.video.color.brush-remove")]]
     [:> text* {:as "p" :typography t/body-small :class (stl/css :brush-hint)}
      (tr "workspace.video.color.brush-hint")]
     [:> text* {:as "p" :typography t/body-small :class (stl/css :brush-hint)}
      (tr "workspace.video.color.brush-slow")]
     [:div {:class (stl/css :brush-actions)}
      [:> button* {:variant "secondary"
                   :disabled (or busy (zero? n))
                   :on-click #(swap! dwv/brush update :strokes pop)}
       (tr "workspace.video.color.brush-undo")]
      [:> button* {:variant "secondary"
                   :disabled busy
                   :on-click #(reset! dwv/brush nil)}
       (tr "labels.cancel")]
      [:> button* {:variant "primary"
                   :disabled (or busy (zero? n))
                   :on-click on-apply}
       (tr "workspace.video.color.brush-apply" n)]]]))

(mf/defc cut-out*
  "Has the server cut the person out of a video clip, which then shows
  the cut-out with its key on. A clip cut out can be refined with the
  background brush, which cuts it out again with the strokes."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [file-id  (mf/use-ctx ctx/current-file-id)
        step*    (mf/use-state nil)
        step     (deref step*)
        clip-id  (.-id clip)
        cut?     (some? (.-cutOut clip))
        brush    (mf/deref dwv/brush)
        brushing (when (= clip-id (:clip-id brush)) brush)

        cut-out
        (mf/use-fn
         (mf/deps file-id clip edit)
         (fn [strokes]
           (->> (dwv/cut-out-clip file-id clip (clj->js strokes)
                                  #(reset! step* %))
                (rx/subs!
                 (fn [{:keys [media] :as made}]
                   (st/emit! (dwv/place-job-media made))
                   (reset! dwv/brush nil)
                   (edit #(video/useCutOut % clip-id
                                           #js {:mediaId (str (:id media))
                                                :name (:name media)
                                                :strokes (clj->js strokes)})))
                 (fn [cause]
                   (reset! step* nil)
                   (js/console.error "video: background removal failed" cause)
                   (st/emit! (ntf/error (cut-out-error cause))))
                 #(reset! step* nil)))))

        on-click
        (mf/use-fn
         (mf/deps clip cut-out)
         #(cut-out (js->clj (video/cutOutStrokes clip) :keywordize-keys true)))

        on-apply
        (mf/use-fn
         (mf/deps clip brushing cut-out)
         #(cut-out (dwv/brush-strokes clip brushing)))]

    ;; The brush goes off with the panel that holds it.
    (mf/with-effect [clip-id]
      (fn []
        (swap! dwv/brush (fn [b] (when-not (= clip-id (:clip-id b)) b)))))

    [:*
     [:> button* {:variant "secondary"
                  :disabled (or (some? step) (nil? file-id))
                  :aria-busy (some? step)
                  :on-click on-click}
      (case step
        :frames (tr "workspace.video.color.cut-out-frames")
        :server (tr "workspace.video.color.cut-out-server")
        :video (tr "workspace.video.color.cut-out-video")
        :upload (tr "workspace.video.color.cut-out-upload")
        (tr "workspace.video.color.cut-out"))]
     (when cut?
       (if brushing
         [:> brush-controls* {:brush brushing
                              :busy (some? step)
                              :on-apply on-apply}]
         [:> button* {:variant "secondary"
                      :disabled (or (some? step) (nil? file-id))
                      :on-click #(reset! dwv/brush (dwv/brush-for clip-id))}
          (tr "workspace.video.color.brush")]))]))

;; --- The panel

(mf/defc color-inspector*
  "The colour sections for `clip`."
  [{:keys [^js clip t edit]}]
  (let [id      (.-id clip)
        ;; What the clip shows at the playhead: its keys played.
        ^js shown (video/animated clip t)
        ^js g   (.-grade shown)
        ^js key (.-chroma shown)
        chroma-on? (some? (.-chroma clip))
        on-wheel
        (mf/use-fn
         (mf/deps edit id t)
         (fn [wheel ^js v]
           (edit (set-values-at id t [[(wheel-prop wheel "Hue") (.-hue v)]
                                      [(wheel-prop wheel "Amount") (.-amount v)]
                                      [(wheel-prop wheel "Luma") (.-luma v)]]))))
        on-curve
        (mf/use-fn
         (mf/deps edit id t)
         (fn [channel points]
           (edit (set-values-at id t [[(curve-prop channel) (or points (clj->js identity-points))]]))))
        on-hue-curve
        (mf/use-fn
         (mf/deps edit id clip)
         (fn [channel points]
           (edit #(video/updateClip % id #js {:hueCurves (js/Object.assign #js {} (.-hueCurves clip)
                                                                           (js-obj channel points))}))))
        diamond-for
        (mf/use-fn
         (mf/deps clip t edit)
         (fn [channel]
           (mf/html
            [:> key-diamond* {:clip clip :props [(curve-prop channel)] :t t :edit edit
                              :label (tr "workspace.video.color.curve-of" (channel-label channel))}])))
        set-chroma
        (mf/use-fn
         (mf/deps edit id t)
         (fn [prop v]
           (edit (set-values-at id t [[prop v]]))))]
    [:*
     [:> section* {:title (tr "workspace.video.color.title")}
      [:div {:class (stl/css :fields)}
       [:div {:class (stl/css :field)}
        [:> anim-field* {:clip clip :prop "gradeExposure" :t t :edit edit
                         :label (tr "workspace.video.color.exposure") :text-icon "EV"
                         :min (- video/MAX_EXPOSURE) :max video/MAX_EXPOSURE :step 0.1}]]
       (for [[prop label icon] [["gradeContrast" (tr "workspace.video.color.contrast") "%"]
                                ["gradeSaturation" (tr "workspace.video.color.saturation") "%"]
                                ["gradeTemperature" (tr "workspace.video.color.temperature") "K"]
                                ["gradeTint" (tr "workspace.video.color.tint") "T"]]]
         [:div {:key prop :class (stl/css :field)}
          [:> anim-field* {:clip clip :prop prop :t t :edit edit
                           :label label :text-icon icon
                           :to-ui #(js/Math.round (* 100 %))
                           :from-ui #(/ % 100)
                           :min -100 :max 100}]])]
      [:div {:class (stl/css :wheels)}
       (for [w ["lift" "gamma" "gain"]]
         [:> wheel* {:key w :id w :value (some-> g (unchecked-get w)) :on-change on-wheel
                     :diamond (mf/html
                               [:> key-diamond* {:clip clip :t t :edit edit
                                                 :label (wheel-label w)
                                                 :props (mapv #(wheel-prop w %) ["Hue" "Amount" "Luma"])}])}])]
      (when g
        [:> button* {:variant "secondary"
                     :on-click #(edit (fn [d] (video/updateClip d id #js {:grade nil})))}
         (tr "workspace.video.color.reset-grade")])]

     [:> section* {:title (tr "workspace.video.color.curves")}
      [:> curves* {:key id :curves (.-curves shown) :on-change on-curve :diamond-for diamond-for}]]

     [:> section* {:title (tr "workspace.video.color.hue-curves")}
      [:> curves* {:key id :hue true :curves (.-hueCurves clip) :on-change on-hue-curve}]]

     (when (= "video" (.-kind clip))
       [:> section* {:title (tr "workspace.video.color.chroma")}
        [:div {:class (stl/css :toggle)}
         [:> switch* {:key (str chroma-on?)
                      :label (tr "workspace.video.color.chroma-on")
                      :default-checked chroma-on?
                      :on-change #(edit (fn [d] (video/updateClip d id #js {:chroma (when % (js/Object.assign #js {} video/DEFAULT_CHROMA))})))}]]
        (when-not (.-freeze clip)
          [:> cut-out* {:clip clip :edit edit}])
        (when chroma-on?
          [:*
           [:div {:class (stl/css :key-color)}
            [:label {:class (stl/css :key-color-label)}
             [:input {:type "color"
                      :key (.-color key)
                      :class (stl/css :key-swatch)
                      :default-value (.-color key)
                      :on-blur #(let [v (dom/get-value (dom/get-target %))]
                                  (when (not= v (.-color key)) (set-chroma "chromaColor" v)))}]
             [:> text* {:as "span" :typography t/body-small}
              (tr "workspace.video.color.key-color")]
             [:> text* {:as "span" :typography t/code-font :class (stl/css :key-value)}
              (.-color key)]]
            [:> key-diamond* {:clip clip :props ["chromaColor"] :t t :edit edit
                              :label (tr "workspace.video.color.key-color")}]]
           ;; Chromium's EyeDropper picks the key from the preview.
           (when (exists? js/EyeDropper)
             [:> button* {:variant "secondary"
                          :on-click #(-> (.open (js/EyeDropper.))
                                         (.then (fn [^js r] (set-chroma "chromaColor" (.toLowerCase (.-sRGBHex r)))))
                                         (.catch (constantly nil)))}
              (tr "workspace.video.color.pick-key")])
           [:div {:class (stl/css :fields)}
            [:> anim-field* {:clip clip :prop "chromaTolerance" :t t :edit edit
                             :label (tr "workspace.video.color.tolerance") :text-icon "%"
                             :to-ui pct :from-ui #(/ % 100) :min 0 :max 100}]
            [:> anim-field* {:clip clip :prop "chromaSoftness" :t t :edit edit
                             :label (tr "workspace.video.color.softness") :text-icon "%"
                             :to-ui pct :from-ui #(/ % 100) :min 0 :max 100}]
            [:> anim-field* {:clip clip :prop "chromaSpill" :t t :edit edit
                             :label (tr "workspace.video.color.spill") :text-icon "%"
                             :to-ui pct :from-ui #(/ % 100) :min 0 :max 100}]]])])]))
