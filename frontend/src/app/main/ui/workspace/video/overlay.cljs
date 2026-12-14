;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.overlay
  "Handles over the preview: click a title or a video on the picture to
  select it, drag it to move, drag a corner to scale and the top handle
  to rotate. A clip with a mask shows its outline too: drag it to move
  the mask, its corner to size it. A drag shows live on the player and
  commits one edit when released, so it undoes in one step. Moves snap to the frame's centre
  lines; Shift snaps rotation to 15 degrees; Alt turns snapping off.

  While the background brush is on for the selected clip, a drag paints
  a stroke on its picture instead (see `dwv/brush`): new strokes show
  solid, the ones its cut-out was made with dashed."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.main.data.workspace.video :as dwv]
   [app.main.store :as st]
   [app.util.i18n :refer [tr]]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(def ^:private handle-px 9)
(def ^:private snap-px 6)
(def ^:private rotate-gap-px 24)

;; Measures text for the boxes; never drawn.
(defonce ^:private measure-ctx
  (delay (.getContext (js/document.createElement "canvas") "2d")))

(defn get-clip-box
  "The clip's box on the frame, as the engine's `clipBox` gives it, or
  nil for a clip with no picture or media not opened yet."
  [^js doc ^js clip]
  (let [media (some-> (.-mediaId clip) dwv/get-source)
        ctx   (when (= "text" (.-kind clip)) @measure-ctx)]
    (video/clipBox ctx doc clip media)))

(defn- edit-box
  "The box handles go on: the clip's, or the whole frame for an
  adjustment clip, whose mask lies on the frame."
  [^js doc ^js clip]
  (if (= "adjustment" (.-kind clip))
    #js {:cx (/ (.-width doc) 2) :cy (/ (.-height doc) 2)
         :w (.-width doc) :h (.-height doc) :rotation 0}
    (get-clip-box doc clip)))

(defn- unturn
  "Frame vector (dx, dy) turned back by `deg` degrees."
  [dx dy deg]
  (let [a (/ (* (- deg) js/Math.PI) 180)]
    [(- (* dx (js/Math.cos a)) (* dy (js/Math.sin a)))
     (+ (* dx (js/Math.sin a)) (* dy (js/Math.cos a)))]))

(defn- round3 [v] (/ (js/Math.round (* 1000 v)) 1000))

(defn- inside?
  "True when frame point (x, y) lies in `box`, rotation included."
  [^js box x y]
  (let [a  (/ (* (- (.-rotation box)) js/Math.PI) 180)
        dx (- x (.-cx box))
        dy (- y (.-cy box))
        rx (- (* dx (js/Math.cos a)) (* dy (js/Math.sin a)))
        ry (+ (* dx (js/Math.sin a)) (* dy (js/Math.cos a)))]
    (and (<= (js/Math.abs rx) (/ (.-w box) 2))
         (<= (js/Math.abs ry) (/ (.-h box) 2)))))

(defn get-clip-at
  "The id of the topmost clip drawn at frame point (x, y) at time `t`, on
  an unlocked track, or nil."
  [^js doc t x y]
  (let [locked (into #{}
                     (comp (filter #(true? (.-locked ^js %)))
                           (mapcat #(.-clips ^js %))
                           (map #(.-id ^js %)))
                     (.-tracks doc))]
    (some (fn [^js active]
            (let [^js clip (.-clip active)]
              (when-not (locked (.-id clip))
                (when-let [box (get-clip-box doc (video/animated clip t))]
                  (when (inside? box x y) (.-id clip))))))
          (reverse (array-seq (video/activeClips doc t))))))

(defn- frame-point
  "The pointer's place on the frame, in the video's pixels."
  [^js svg ^js doc ^js event]
  (let [rect (.getBoundingClientRect svg)]
    #js {:x (* (/ (- (.-clientX event) (.-left rect)) (.-width rect)) (.-width doc))
         :y (* (/ (- (.-clientY event) (.-top rect)) (.-height rect)) (.-height doc))
         :k (/ (.-width rect) (.-width doc))}))

(defn- drag-patch
  "The clip change a drag of `mode` from `p0` to `p` makes."
  [mode ^js clip ^js box ^js p0 ^js p ^js event]
  (let [free? (.-altKey event)
        k     (.-k p)]
    (case mode
      :move
      (let [snap (fn [v] (if (and (not free?) (< (js/Math.abs v) (/ snap-px k))) 0 v))]
        #js {:x (js/Math.round (snap (+ (.-x clip) (- (.-x p) (.-x p0)))))
             :y (js/Math.round (snap (+ (.-y clip) (- (.-y p) (.-y p0)))))})

      :scale
      (let [d0 (js/Math.hypot (- (.-x p0) (.-cx box)) (- (.-y p0) (.-cy box)))
            d  (js/Math.hypot (- (.-x p) (.-cx box)) (- (.-y p) (.-cy box)))]
        #js {:scale (/ (js/Math.round (* 100 (max 0.01 (* (.-scale clip) (/ d (max 1 d0)))))) 100)})

      :mask-move
      (let [^js m   (.-mask clip)
            [dx dy] (unturn (- (.-x p) (.-x p0)) (- (.-y p) (.-y p0)) (.-rotation box))]
        #js {:mask (js/Object.assign
                    #js {} m
                    #js {:x (round3 (max -2 (min 2 (+ (or (.-x m) 0) (/ (* 2 dx) (.-w box))))))
                         :y (round3 (max -2 (min 2 (+ (or (.-y m) 0) (/ (* 2 dy) (.-h box))))))})})

      :mask-size
      (let [^js m   (.-mask clip)
            mx      (* (or (.-x m) 0) (/ (.-w box) 2))
            my      (* (or (.-y m) 0) (/ (.-h box) 2))
            [bx by] (unturn (- (.-x p) (.-cx box)) (- (.-y p) (.-cy box)) (.-rotation box))
            [rx ry] (unturn (- bx mx) (- by my) (or (.-rotation m) 0))]
        #js {:mask (js/Object.assign
                    #js {} m
                    #js {:width (round3 (max 0.01 (min 2 (/ (* 2 (js/Math.abs rx)) (.-w box)))))
                         :height (round3 (max 0.01 (min 2 (/ (* 2 (js/Math.abs ry)) (.-h box)))))})})

      :rotate
      (let [deg  (+ 90 (/ (* 180 (js/Math.atan2 (- (.-y p) (.-cy box)) (- (.-x p) (.-cx box))))
                          js/Math.PI))
            deg  (if (.-shiftKey event) (* 15 (js/Math.round (/ deg 15))) (js/Math.round deg))
            deg  (- (mod (+ deg 180) 360) 180)]
        #js {:rotation deg}))))

(mf/defc clip-handles*
  "The clip's box, its corners to scale and its stem to rotate."
  {::mf/private true}
  [{:keys [w h hw hh k handle ^js clip]}]
  [:*
   [:rect {:class (stl/css :box)
           :data-handle "move"
           :x (- hw) :y (- hh) :width w :height h}]
   [:line {:class (stl/css :stem)
           :x1 0 :y1 (- hh) :x2 0 :y2 (- (- hh) (/ rotate-gap-px k))}]
   [:circle {:class (stl/css :handle :rotate)
             :data-handle "rotate"
             :aria-label (tr "workspace.video.overlay.rotate")
             :cx 0 :cy (- (- hh) (/ rotate-gap-px k)) :r (/ handle 1.6)}]
   (for [[id x y] [["nw" (- hw) (- hh)] ["ne" hw (- hh)]
                   ["se" hw hh] ["sw" (- hw) hh]]]
     [:rect {:key id
             :class (stl/css :handle :corner)
             :data-handle "scale"
             :data-corner id
             :x (- x (/ handle 2)) :y (- y (/ handle 2))
             :width handle :height handle}])
   [:text {:class (stl/css :readout)
           :x 0 :y (+ hh (/ 20 k))
           :font-size (/ 11 k)
           :text-anchor "middle"}
    (dm/str (js/Math.round (* 100 (.-scale clip))) "% · "
            (js/Math.round (or (.-rotation clip) 0)) "°")]])

(mf/defc mask-handles*
  "A mask's outline, to move it, and a corner to size it: in the box's
  turned space, `w` × `h` about its centre."
  {::mf/private true}
  [{:keys [^js mask w h k handle]}]
  (let [shape (or (.-shape mask) "rect")
        mw    (* (or (.-width mask) 0.5) w)
        mh    (* (or (.-height mask) 0.5) h)
        band? (contains? #{"linear" "mirror"} shape)]
    [:g {:transform (dm/str "translate(" (* (or (.-x mask) 0) (/ w 2)) " "
                            (* (or (.-y mask) 0) (/ h 2)) ") "
                            "rotate(" (or (.-rotation mask) 0) ")")}
     (cond
       (= shape "ellipse")
       [:ellipse {:class (stl/css :mask-outline) :data-handle "mask-move"
                  :rx (/ mw 2) :ry (/ mh 2)}]
       band?
       [:line {:class (stl/css :mask-outline) :data-handle "mask-move"
               :x1 (- w) :y1 0 :x2 w :y2 0}]
       :else
       [:rect {:class (stl/css :mask-outline) :data-handle "mask-move"
               :x (- (/ mw 2)) :y (- (/ mh 2)) :width mw :height mh}])
     [:circle {:class (stl/css :handle :mask-centre)
               :data-handle "mask-move"
               :aria-label (tr "workspace.video.overlay.mask-move")
               :r (/ handle 1.6)}]
     (when-not band?
       [:rect {:class (stl/css :handle :corner)
               :data-handle "mask-size"
               :aria-label (tr "workspace.video.overlay.mask-size")
               :x (- (/ mw 2) (/ handle 2)) :y (- (/ mh 2) (/ handle 2))
               :width handle :height handle}])
     [:text {:class (stl/css :readout)
             :x 0 :y (- (/ mh -2) (/ 8 k))
             :font-size (/ 11 k)
             :text-anchor "middle"}
      (tr "workspace.video.overlay.mask")]]))

(defn- stroke-path
  "The SVG points of the picture points `points` of `clip` on the frame."
  [^js clip ^js box image points]
  (let [points (if (= 1 (count points)) [(first points) (first points)] points)]
    (str/join " " (map (fn [p]
                         (let [xy (video/frameAt clip box image (clj->js p))]
                           (dm/str (aget xy 0) "," (aget xy 1))))
                       points))))

(mf/defc brush-strokes*
  "The brush's strokes over the clip: `applied` dashed, `strokes` and
  the `live` one being painted solid."
  {::mf/private true}
  [{:keys [^js clip ^js box image applied strokes live mode k]}]
  (let [width (/ 4 k)
        line  (fn [key {:keys [mode points]} applied?]
                [:polyline {:key key
                            :class (stl/css-case :stroke true
                                                 :stroke-add (= "add" mode)
                                                 :stroke-remove (= "remove" mode)
                                                 :stroke-applied applied?)
                            :stroke-width width
                            :points (stroke-path clip box image points)}])]
    [:g {:aria-label (tr "workspace.video.overlay.brush")}
     (map-indexed (fn [i s] (line (dm/str "a" i) s true)) applied)
     (map-indexed (fn [i s] (line (dm/str "n" i) s false)) strokes)
     (when (seq live)
       (line "live" {:mode mode :points live} false))]))

(mf/defc overlay*
  "Selection and handles for the clip selected, drawn over the frame."
  [{:keys [^js doc ^js player clock selected on-edit]}]
  (let [{:keys [t playing]} (mf/deref clock)
        svg-ref (mf/use-ref nil)
        ;; While dragging: the clip as it will be, shown before commit.
        draft*  (mf/use-state nil)
        draft   (deref draft*)
        found   (when selected (video/findClip doc selected))
        ;; As it stands at the playhead, keyframes applied.
        ^js clip (when found
                   (if (and draft (= (.-id draft) selected))
                     draft
                     (video/animated (.-clip found) t)))
        locked  (when found (true? (.. found -track -locked)))
        showing (and clip
                     (not playing)
                     (not locked)
                     (some #(= selected (.. ^js % -clip -id))
                           (array-seq (video/activeClips doc t))))
        ^js box (when showing (edit-box doc clip))
        adjust? (and clip (= "adjustment" (.-kind clip)))
        ^js mask (when box (.-mask clip))
        k*      (mf/use-state 1)
        k       (deref k*)
        handle  (/ handle-px k)
        brush   (mf/deref dwv/brush)
        brushing? (and box
                       (= "video" (.-kind clip))
                       (= selected (:clip-id brush)))
        image   (when brushing? (dwv/get-source (.-mediaId clip)))
        ;; The stroke being painted, picture points.
        live*   (mf/use-state nil)

        start-stroke
        (mf/use-fn
         (mf/deps doc t selected)
         (fn [^js event]
           (let [^js svg  (mf/ref-val svg-ref)
                 ^js clip (video/animated (.-clip (video/findClip doc selected)) t)
                 ^js box  (edit-box doc clip)
                 image    (dwv/get-source (.-mediaId clip))
                 points   (atom [])
                 paint    (fn [^js ev]
                            (let [p (frame-point svg doc ev)]
                              (when-let [uv (video/pictureAt clip box image (.-x p) (.-y p))]
                                (reset! live* (swap! points conj (vec uv))))))
                 up       (fn up [_]
                            (.removeEventListener svg "pointermove" paint)
                            (.removeEventListener svg "pointerup" up)
                            (swap! dwv/brush dwv/with-stroke @points)
                            (reset! live* nil))]
             (when (and box (.-width image))
               (.setPointerCapture svg (.-pointerId event))
               (paint event)
               (.addEventListener svg "pointermove" paint)
               (.addEventListener svg "pointerup" up)))))

        start-drag
        (mf/use-fn
         (mf/deps doc t player on-edit)
         (fn [mode clip-id ^js event]
           (let [^js svg  (mf/ref-val svg-ref)
                 ^js clip (video/animated (.-clip (video/findClip doc clip-id)) t)
                 ^js box  (edit-box doc clip)
                 p0       (frame-point svg doc event)
                 patch    (atom nil)
                 move     (fn [^js ev]
                            (let [next (drag-patch mode clip box p0 (frame-point svg doc ev) ev)
                                  ^js preview (video/updateClipAt doc clip-id next t)]
                              (reset! patch next)
                              (reset! draft* (video/animated (.-clip (video/findClip preview clip-id)) t))
                              (some-> player (.setTimeline preview))))
                 up       (fn up [_]
                            (.removeEventListener svg "pointermove" move)
                            (.removeEventListener svg "pointerup" up)
                            (reset! draft* nil)
                            (if-let [next @patch]
                              (on-edit #(video/updateClipAt % clip-id next t))
                              (some-> player (.setTimeline doc))))]
             (when box
               (.setPointerCapture svg (.-pointerId event))
               (.addEventListener svg "pointermove" move)
               (.addEventListener svg "pointerup" up)))))

        on-pointer-down
        (mf/use-fn
         (mf/deps doc t selected start-drag brushing? start-stroke)
         (fn [^js event]
           (when (= 0 (.-button event))
             (.stopPropagation event)
             (if brushing?
               (start-stroke event)
               (let [^js svg (mf/ref-val svg-ref)
                     mode    (.. event -target -dataset -handle)
                     p       (frame-point svg doc event)]
                 (if (and mode selected)
                   (start-drag (keyword mode) selected event)
                   (let [hit (get-clip-at doc t (.-x p) (.-y p))]
                     (st/emit! (dwv/select-clip hit))
                     (when hit (start-drag :move hit event)))))))))]

    ;; The handles keep their size on screen whatever the preview's size.
    (mf/with-effect [(.-width doc)]
      (let [^js svg (mf/ref-val svg-ref)
            width   (.-width doc)
            ro      (js/ResizeObserver.
                     (fn [] (let [w (.-width (.getBoundingClientRect svg))]
                              (when (pos? w) (reset! k* (/ w width))))))]
        (.observe ro svg)
        #(.disconnect ro)))

    [:svg {:ref svg-ref
           :class (stl/css-case :overlay true :brushing brushing?)
           :view-box (dm/str "0 0 " (.-width doc) " " (.-height doc))
           :preserve-aspect-ratio "none"
           :data-testid "video-overlay"
           :on-pointer-down on-pointer-down}
     (when (and brushing? (.-width image))
       [:> brush-strokes* {:clip clip :box box :image image :k k
                           :applied (js->clj (video/cutOutStrokes clip) :keywordize-keys true)
                           :strokes (:strokes brush)
                           :live (deref live*)
                           :mode (:mode brush)}])
     (when (and box (not brushing?))
       (let [w  (.-w box)
             h  (.-h box)
             hw (/ w 2)
             hh (/ h 2)]
         [:g {:transform (dm/str "translate(" (.-cx box) " " (.-cy box) ") "
                                 "rotate(" (.-rotation box) ")")}
          (when-not adjust?
            [:> clip-handles* {:w w :h h :hw hw :hh hh :k k :handle handle :clip clip}])
          (when mask
            [:> mask-handles* {:mask mask :w w :h h :k k :handle handle}])]))]))
