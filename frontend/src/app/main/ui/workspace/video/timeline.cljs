;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.timeline
  "The timeline: tabs for the file's videos, a toolbar, a ruler to scrub,
  one row per track and clips to move (to another track of the same kind
  too) and trim from either edge. Drags snap to clip edges, the playhead
  and zero; holding Alt turns snapping off for that drag. Each track can
  be locked, hidden and muted; the hand tool pans instead of editing."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.common.types.video :as ctvd]
   [app.main.data.common :as dcm]
   [app.main.data.workspace.undo :as dwu]
   [app.main.data.workspace.video :as dwv]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.ds.layout.menu :refer [menu* menu-item*]]
   [app.main.ui.workspace.video.looks :as looks]
   [app.main.ui.workspace.video.media-bin :as bin]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def ^:private ticks-per-second (video/toTicks 1))
(def ^:private snap-px 8)
(def ^:private min-pps 4)
(def ^:private max-pps 480)
(def ^:private default-pps 48)
;; The shortest a cut transition's length drags to: a tenth of a second.
(def ^:private min-cut-length (/ ticks-per-second 10))

(defn- ->px [ticks pps] (* (/ ticks ticks-per-second) pps))
(defn- ->ticks [px pps] (js/Math.round (* (/ px pps) ticks-per-second)))

(defn- ruler-step
  "Seconds between labels, so they sit at least 64 px apart."
  [pps]
  (or (some #(when (>= (* % pps) 64) %) [1 2 5 10 15 30 60 120 300])
      600))

(defn- format-seconds
  [s]
  (dm/str (js/Math.floor (/ s 60)) ":" (.padStart (str (mod s 60)) 2 "0")))

(defn- media-length
  "The length in seconds of a clip's media, for trimming."
  [bin ^js clip]
  (when-let [media-id (.-mediaId clip)]
    (some #(when (= media-id (str (:id %))) (:duration %)) bin)))

(defn- kind-icon
  [kind]
  (case kind
    "text"       i/text
    "audio"      i/audio-track
    "adjustment" i/effects
    "sticker"    i/graphics
    i/video))

(defn free-track-name
  "A free name for a new track of `kind`: \"Video 3\" after \"Video 2\"."
  [^js doc kind]
  (let [label (case kind
                "text"  (tr "workspace.video.track.text")
                "audio" (tr "workspace.video.track.audio")
                (tr "workspace.video.track.video"))
        used  (into #{} (map #(.-name ^js %)) (.-tracks doc))]
    (some #(let [n (dm/str label " " %)] (when-not (used n) n)) (range 1 1000))))

;; --- Playhead

(mf/defc playhead*
  "Follows the clock; while playing, keeps itself in view."
  {::mf/private true}
  [{:keys [clock pps scroll-ref]}]
  (let [{:keys [t playing]} (mf/deref clock)
        x (->px t pps)]
    (mf/with-effect [x playing]
      (when playing
        (when-let [^js node (mf/ref-val scroll-ref)]
          (let [left  (.-scrollLeft node)
                width (.-clientWidth node)]
            (when (or (< x left) (> x (+ left width -120)))
              (set! (.-scrollLeft node) (- x 120)))))))
    [:div {:class (stl/css :playhead)
           :style #js {"--x" (dm/str x "px")}
           :aria-hidden "true"}]))

;; --- Clips

(def ^:private wave-height
  "Canvas pixels in a waveform's height."
  48)

(mf/defc waveform*
  "The loudness of an audio clip's stretch of its source, drawn once its
  media opens."
  {::mf/private true}
  [{:keys [^js clip width]}]
  (let [ref        (mf/with-memo [(.-mediaId clip)]
                     (dwv/source-ref (.-mediaId clip)))
        source     (mf/deref ref)
        buffer     (when (object? source) (.-audioBuffer ^js source))
        canvas-ref (mf/use-ref nil)
        ;; One bucket per two pixels, up to what a canvas holds well.
        buckets    (-> (/ width 2) js/Math.round (max 1) (min 2048))
        from       (video/toSeconds (.-in clip))
        span       (video/toSeconds (video/sourceSpan clip))
        reverse    (true? (.-reverse clip))]
    (mf/with-effect [buffer buckets from span reverse]
      (when-let [^js canvas (mf/ref-val canvas-ref)]
        (let [^js ctx (.getContext canvas "2d")
              peaks   (video/waveform buffer #js {:from from :span span
                                                  :buckets buckets :reverse reverse})
              mid     (/ wave-height 2)]
          (.clearRect ctx 0 0 buckets wave-height)
          (set! (.-fillStyle ctx)
                (.getPropertyValue (js/getComputedStyle canvas) "color"))
          (dotimes [k buckets]
            (let [h (max 1 (* (aget peaks k) mid))]
              (.fillRect ctx k (- mid h) 1 (* 2 h)))))))
    (when buffer
      [:canvas {:ref canvas-ref
                :class (stl/css :waveform)
                :width buckets
                :height wave-height
                :aria-hidden "true"}])))

(mf/defc clip*
  {::mf/private true}
  [{:keys [^js clip pps selected drag locked on-pointer-down on-drop-look on-key-move]}]
  (let [id        (.-id clip)
        dragged?  (= id (:id drag))
        start     (if dragged? (:start drag) (.-start clip))
        duration  (if dragged? (:duration drag) (.-duration clip))
        kind      (.-kind clip)
        text?     (= "text" kind)
        audio?    (= "audio" kind)
        media-id  (some-> (.-mediaId clip) uuid)
        thumb     (bin/use-thumbnail-url (when-not audio? media-id))
        label     (if text? (.-text clip) (.-name clip))
        look-over* (mf/use-state nil)
        look-over  (deref look-over*)
        has-fx?    (or (some? (.-filter clip))
                       (pos? (count (some-> (.-effects clip) array-seq))))
        ;; Keyframe times, from the clip's start.
        key-times  (map #(- % (.-start clip)) (video/keyframeTimes clip))
        ;; A mark being dragged: {:from local :to local}.
        mark*      (mf/use-state nil)
        mark       (deref mark*)

        ;; A click on a mark goes to it; a drag moves its keys.
        on-key-down
        (mf/use-fn
         (mf/deps clip pps locked on-key-move)
         (fn [^js event]
           (dom/stop-propagation event)
           (let [^js node (.-currentTarget event)
                 local    (js/parseInt (.. node -dataset -keyT) 10)
                 x0       (.-clientX event)
                 moved    (atom nil)
                 move     (fn [^js ev]
                            (let [dx (- (.-clientX ev) x0)]
                              (when (or @moved (> (js/Math.abs dx) 2))
                                (let [to (-> (+ local (->ticks dx pps))
                                             (max 0)
                                             (min (.-duration clip)))]
                                  (reset! moved to)
                                  (reset! mark* {:from local :to to})))))
                 up       (fn up [_]
                            (.removeEventListener node "pointermove" move)
                            (.removeEventListener node "pointerup" up)
                            (reset! mark* nil)
                            (if-let [to @moved]
                              (on-key-move (.-id clip) local to)
                              (dwv/seek (+ (.-start clip) local))))]
             (st/emit! (dwv/select-clip (.-id clip)))
             (if (or locked (nil? on-key-move))
               (dwv/seek (+ (.-start clip) local))
               (do (.setPointerCapture node (.-pointerId event))
                   (.addEventListener node "pointermove" move)
                   (.addEventListener node "pointerup" up))))))

        ;; Where on the clip a pointer is: a transition dropped near
        ;; an edge goes on the cut there, else on the left half at the
        ;; clip's start and on the right half at its end.
        side-at
        (fn [^js event]
          (let [rect (.getBoundingClientRect (.-currentTarget event))
                x    (- (.-clientX event) (.-left rect))
                w    (.-width rect)
                edge (min 12 (/ w 4))]
            (cond
              (< x edge)       "cut-in"
              (> x (- w edge)) "cut-out"
              (< x (/ w 2))    "in"
              :else            "out")))

        on-drag-over
        (mf/use-fn
         (mf/deps audio? locked)
         (fn [^js event]
           (when (and (not audio?) (not locked) (looks/carries-look? event))
             (dom/prevent-default event)
             (dom/stop-propagation event)
             (reset! look-over* (side-at event)))))

        on-drag-leave
        (mf/use-fn #(reset! look-over* nil))

        on-drop
        (mf/use-fn
         (mf/deps id on-drop-look)
         (fn [^js event]
           (reset! look-over* nil)
           (when-let [[kind look-id] (looks/read-drag event)]
             (dom/prevent-default event)
             (dom/stop-propagation event)
             (on-drop-look id kind look-id (side-at event)))))]
    [:div {:class (stl/css-case :clip true
                                :clip-text text?
                                :clip-audio audio?
                                :clip-adjustment (= "adjustment" kind)
                                :clip-video (= "video" kind)
                                :selected (= id selected)
                                :dragging dragged?
                                :clip-sticker (= "sticker" kind)
                                :look-in (= look-over "in")
                                :look-out (= look-over "out")
                                :look-cut-in (= look-over "cut-in")
                                :look-cut-out (= look-over "cut-out"))
           :role "button"
           :tab-index 0
           :aria-pressed (= id selected)
           :aria-label label
           :data-clip id
           :data-testid "video-clip"
           :style #js {"--left" (dm/str (->px start pps) "px")
                       "--width" (dm/str (max 2 (->px duration pps)) "px")
                       :backgroundImage (when thumb (dm/str "url(" thumb ")"))}
           :on-pointer-down on-pointer-down
           :on-drag-over on-drag-over
           :on-drag-leave on-drag-leave
           :on-drop on-drop}
     (when-let [^js cut (.-cutIn clip)]
       (let [length (if (and dragged? (= :cut (:mode drag)))
                      (:length drag)
                      (.-duration cut))]
         [:span {:class (stl/css :cut-mark)
                 :style #js {"--length" (dm/str (->px length pps) "px")}
                 :title (tr "workspace.video.timeline.cut-transition" (looks/transition-name (.-type cut)))}
          (when-not locked
            [:span {:class (stl/css :cut-handle)
                    :data-edge "cut"
                    :title (tr "workspace.video.timeline.cut-length")}])]))
     (when (.-transitionIn clip)
       [:span {:class (stl/css :transition-mark :transition-in)
               :style #js {"--length" (dm/str (->px (.. clip -transitionIn -duration) pps) "px")}
               :title (looks/transition-name (.. clip -transitionIn -type))}])
     (when (.-transitionOut clip)
       [:span {:class (stl/css :transition-mark :transition-out)
               :style #js {"--length" (dm/str (->px (.. clip -transitionOut -duration) pps) "px")}
               :title (looks/transition-name (.. clip -transitionOut -type))}])
     (when audio?
       [:> waveform* {:clip clip :width (->px duration pps)}])
     [:div {:class (stl/css :handle :handle-left) :data-edge "left"}]
     [:span {:class (stl/css :clip-label)}
      (when-not (= "video" kind)
        [:> icon* {:icon-id (kind-icon kind) :size "s" :class (stl/css :clip-icon)}])
      label]
     (when has-fx?
       [:> icon* {:icon-id i/effects :size "s" :class (stl/css :clip-fx)
                  :aria-label (tr "workspace.video.looks.has-effects")}])
     (for [local key-times
           :when (<= local duration)]
       [:button {:key local
                 :type "button"
                 :class (stl/css-case :key-mark true
                                      :key-mark-moving (= local (:from mark)))
                 :style #js {"--x" (dm/str (->px (if (= local (:from mark)) (:to mark) local) pps) "px")}
                 :data-key-t local
                 :aria-label (tr "workspace.video.keyframes.go-to")
                 :on-pointer-down on-key-down}])
     [:div {:class (stl/css :handle :handle-right) :data-edge "right"}]]))

(mf/defc lane*
  {::mf/private true}
  [{:keys [^js track pps selected drag on-clip-pointer-down on-lane-pointer-down on-drop-media on-drop-look
           on-key-move]}]
  (let [kind     (.-kind track)
        track-id (.-id track)
        locked?  (true? (.-locked track))
        over*    (mf/use-state false)
        over?    (or (deref over*) (= track-id (:target drag)))

        on-drag-over
        (mf/use-fn
         (mf/deps kind locked?)
         (fn [^js event]
           (when (and (not= kind "text")
                      (not locked?)
                      (some #(= bin/drag-type %) (array-seq (.. event -dataTransfer -types))))
             (dom/prevent-default event)
             (reset! over* true))))

        on-drag-leave
        (mf/use-fn #(reset! over* false))

        on-drop
        (mf/use-fn
         (mf/deps track-id kind on-drop-media)
         (fn [^js event]
           (reset! over* false)
           (when-let [media-id (not-empty (.getData (.-dataTransfer event) bin/drag-type))]
             (dom/prevent-default event)
             (let [x (- (.-clientX event)
                        (.-left (.getBoundingClientRect (.-currentTarget event))))]
               (on-drop-media media-id track-id kind x)))))]

    [:div {:class (stl/css-case :lane true
                                :lane-target over?
                                :lane-locked locked?
                                :lane-hidden (true? (.-hidden track)))
           :data-track track-id
           :data-kind kind
           :on-pointer-down on-lane-pointer-down
           :on-drag-over on-drag-over
           :on-drag-leave on-drag-leave
           :on-drop on-drop}
     (for [^js clip (.-clips track)]
       [:> clip* {:key (.-id clip)
                  :clip clip
                  :pps pps
                  :selected selected
                  :drag drag
                  :locked locked?
                  :on-pointer-down on-clip-pointer-down
                  :on-drop-look on-drop-look
                  :on-key-move on-key-move}])]))

(mf/defc ruler*
  {::mf/private true}
  [{:keys [seconds pps on-pointer-down]}]
  (let [step (ruler-step pps)]
    [:div {:class (stl/css :ruler)
           :on-pointer-down on-pointer-down}
     (for [s (range 0 (inc seconds) step)]
       [:span {:key s
               :class (stl/css :ruler-mark)
               :style #js {"--x" (dm/str (* s pps) "px")}}
        (format-seconds s)])]))

;; --- Track heads

(mf/defc flag-button*
  "Turns one of a track's flags on and off."
  {::mf/private true}
  [{:keys [track-id flag on icon-on icon-off label on-flag]}]
  (let [on-click (mf/use-fn
                  (mf/deps track-id flag on on-flag)
                  #(on-flag track-id flag (not on)))]
    [:> icon-button* {:variant "ghost"
                      :icon (if on icon-on icon-off)
                      :icon-size "s"
                      :class (stl/css-case :flag true :flag-on on)
                      :aria-pressed on
                      :aria-label label
                      :on-click on-click}]))

(mf/defc track-head*
  {::mf/private true}
  [{:keys [^js track removable on-flag on-remove]}]
  (let [kind     (.-kind track)
        track-id (.-id track)
        tname    (.-name track)
        locked   (true? (.-locked track))
        hidden   (true? (.-hidden track))
        muted    (true? (.-muted track))
        remove   (mf/use-fn (mf/deps track-id on-remove) #(on-remove track-id))]
    [:div {:class (stl/css :head)
           :data-testid "video-track-head"}
     [:> icon* {:icon-id (kind-icon kind) :size "s" :class (stl/css :head-icon)}]
     [:> text* {:as "span" :typography t/body-small :class (stl/css :head-name)
                :title tname}
      tname]
     [:div {:class (stl/css :head-actions)}
      (when removable
        [:> icon-button* {:variant "ghost"
                          :icon i/delete
                          :icon-size "s"
                          :class (stl/css :flag :head-remove)
                          :aria-label (tr "workspace.video.track.remove" tname)
                          :disabled locked
                          :on-click remove}])
      [:> flag-button* {:track-id track-id :flag "locked" :on locked
                        :icon-on i/lock :icon-off i/unlock
                        :label (if locked
                                 (tr "workspace.video.track.unlock" tname)
                                 (tr "workspace.video.track.lock" tname))
                        :on-flag on-flag}]
      (when (not= kind "audio")
        [:> flag-button* {:track-id track-id :flag "hidden" :on hidden
                          :icon-on i/hide :icon-off i/shown
                          :label (if hidden
                                   (tr "workspace.video.track.show" tname)
                                   (tr "workspace.video.track.hide" tname))
                          :on-flag on-flag}])
      (when (not= kind "text")
        [:> flag-button* {:track-id track-id :flag "muted" :on muted
                          :icon-on i/audio-muted :icon-off i/audio
                          :label (if muted
                                   (tr "workspace.video.track.unmute" tname)
                                   (tr "workspace.video.track.mute" tname))
                          :on-flag on-flag}])]]))

;; --- Tabs: the file's videos

(def ^:private video-pages-ref
  (l/derived (fn [data]
               (into []
                     (keep (fn [id]
                             (let [page (get-in data [:pages-index id])]
                               (when (ctvd/video-page? page)
                                 {:id id :name (:name page)}))))
                     (:pages data)))
             refs/workspace-data
             =))

(mf/defc timeline-tabs*
  "One tab per video page of the file, and a button to add a video."
  {::mf/private true}
  [{:keys [file-id page-id]}]
  (let [pages  (mf/deref video-pages-ref)
        on-add (mf/use-fn
                (mf/deps file-id)
                #(st/emit! (dwv/create-video-page-and-open {:file-id file-id})))]
    [:div {:class (stl/css :tabs)}
     [:div {:class (stl/css :tab-list)
            :role "tablist"
            :aria-label (tr "workspace.video.timelines")}
      (for [{:keys [id] title :name} pages]
        (let [current (= id page-id)]
          [:button {:key (str id)
                    :role "tab"
                    :aria-selected current
                    :class (stl/css-case :tab true :tab-current current)
                    :on-click (when-not current
                                #(st/emit! (dcm/go-to-workspace :file-id file-id :page-id id)))}
           title]))]
     [:> icon-button* {:variant "ghost"
                       :icon i/add
                       :icon-size "s"
                       :aria-label (tr "workspace.sidebar.sitemap.add-video")
                       :on-click on-add}]]))

;; --- Timeline

(mf/defc timeline*
  [{:keys [class file-id page-id ^js doc bin ^js player clock selected tool on-act on-edit]}]
  (let [hand?      (= tool "hand")
        pps*       (mf/use-state default-pps)
        pps        (deref pps*)
        snap*      (mf/use-state true)
        snap?      (deref snap*)
        drag*      (mf/use-state nil)
        drag       (deref drag*)
        scroll-ref (mf/use-ref nil)

        doc-ref    (mf/use-ref doc)
        _          (mf/set-ref-val! doc-ref doc)

        seconds    (+ 30 (js/Math.ceil (/ (video/duration doc) ticks-per-second)))
        width      (* seconds pps)

        snap
        (mf/use-fn
         (mf/deps snap? pps player)
         (fn [t opts alt?]
           (if (or (not snap?) alt?)
             #js {:t t :at nil}
             (video/snapTime (mf/ref-val doc-ref) t
                             (js/Object.assign #js {:limit (->ticks snap-px pps)
                                                    :playhead (some-> player .-t)}
                                               opts)))))

        ;; Seeks to where the pointer is over a lane or the ruler, and
        ;; follows it until released.
        scrub
        (mf/use-fn
         (mf/deps player pps)
         (fn [^js event]
           (when player
             (let [^js node  (.-currentTarget event)
                   seek! (fn [^js ev]
                           (let [^js d (mf/ref-val doc-ref)
                                 x (- (.-clientX ev) (.-left (.getBoundingClientRect node)))
                                 t (video/snapToFrame (->ticks (max 0 x) pps)
                                                      (.-fps d))]
                             (.seek player t)))
                   move  (fn [^js ev] (seek! ev))
                   up    (fn up [_]
                           (.removeEventListener node "pointermove" move)
                           (.removeEventListener node "pointerup" up))]
               (when (.-playing player) (.pause player))
               (.setPointerCapture node (.-pointerId event))
               (seek! event)
               (.addEventListener node "pointermove" move)
               (.addEventListener node "pointerup" up)))))

        on-lane-pointer-down
        (mf/use-fn
         (mf/deps scrub hand?)
         (fn [^js event]
           (when (and (= 0 (.-button event))
                      (not hand?)
                      (identical? (.-target event) (.-currentTarget event)))
             (st/emit! (dwv/select-clip nil))
             (scrub event))))

        on-clip-pointer-down
        (mf/use-fn
         (mf/deps pps snap bin on-edit hand?)
         (fn [^js event]
           (when (and (= 0 (.-button event)) (not hand?))
             (dom/stop-propagation event)
             (let [^js node  (.-currentTarget event)
                   id    (.. node -dataset -clip)
                   ^js found (video/findClip (mf/ref-val doc-ref) id)
                   ^js clip  (.-clip found)
                   locked (true? (.. found -track -locked))
                   edge  (.. event -target -dataset -edge)
                   x0    (.-clientX event)
                   start (.-start clip)
                   dur   (.-duration clip)
                   end   (+ start dur)
                   moved (atom false)
                   state (atom nil)

                   move
                   (fn [^js ev]
                     (let [dt   (->ticks (- (.-clientX ev) x0) pps)
                           alt? (.-altKey ev)]
                       (when (or @moved (> (js/Math.abs (- (.-clientX ev) x0)) 2))
                         (reset! moved true)
                         (let [next
                               (case edge
                                 ;; The cut transition's length: it is
                                 ;; centred on the cut, so it grows by
                                 ;; twice the pointer's move.
                                 "cut"
                                 (let [^js prev (video/clipBefore (mf/ref-val doc-ref) id)
                                       most     (if prev (min (.-duration prev) dur) dur)
                                       length   (-> (+ (.. clip -cutIn -duration) (* 2 dt))
                                                    (max min-cut-length)
                                                    (min most))]
                                   {:id id :mode :cut :length length
                                    :start start :duration dur})

                                 "left"
                                 (let [s (snap (+ start dt) #js {:exceptId id} alt?)
                                       t (min (.-t s) (dec end))]
                                   {:id id :mode :trim :edge "left" :t t
                                    :start t :duration (- end t) :snap-at (.-at s)})

                                 "right"
                                 (let [s (snap (+ end dt) #js {:exceptId id} alt?)
                                       t (max (.-t s) (inc start))]
                                   {:id id :mode :trim :edge "right" :t t
                                    :start start :duration (- t start) :snap-at (.-at s)})

                                 (let [s      (snap (max 0 (+ start dt)) #js {:exceptId id :length dur} alt?)
                                       t      (max 0 (.-t s))
                                       ^js lane   (some #(when (some-> % .-dataset .-track) %)
                                                        (array-seq (js/document.elementsFromPoint
                                                                    (.-clientX ev) (.-clientY ev))))
                                       target (when (and lane (= (.. lane -dataset -kind) (.-kind clip)))
                                                (.. lane -dataset -track))]
                                   {:id id :mode :move :t t :target target
                                    :start t :duration dur :snap-at (.-at s)}))]
                           (reset! state next)
                           (reset! drag* next)))))

                   up
                   (fn up [_]
                     (.removeEventListener node "pointermove" move)
                     (.removeEventListener node "pointerup" up)
                     (let [{:keys [mode edge t target length]} @state]
                       (reset! drag* nil)
                       (case mode
                         :cut  (on-edit #(video/updateClip % id #js {:cutIn #js {:type (.. clip -cutIn -type)
                                                                                 :duration length}}))
                         :move (on-edit #(video/moveClip % id t target))
                         :trim (on-edit #(video/trimClip % id edge t (media-length bin clip)))
                         nil)))]

               (st/emit! (dwv/select-clip id))
               (when-not locked
                 (.setPointerCapture node (.-pointerId event))
                 (.addEventListener node "pointermove" move)
                 (.addEventListener node "pointerup" up))))))

        on-key-move
        (mf/use-fn
         (mf/deps on-edit)
         (fn [id from to]
           (on-edit #(video/moveKeyTime % id from to))))

        on-drop-media
        (mf/use-fn
         (mf/deps bin pps snap on-edit)
         (fn [media-id track-id kind x]
           (when-let [item (some #(when (= media-id (str (:id %))) %) bin)]
             ;; A sound file has no picture to put on a video track.
             (when (or (= kind "audio") (not (dwv/audio-media? item)))
               (let [id   (dwv/new-clip-id)
                     at   (.-t (snap (->ticks (max 0 x) pps) #js {} false))
                     opts #js {:id id
                               :media (dwv/bin->engine item)
                               :trackId track-id
                               :at at}]
                 (on-edit (cond
                            (= kind "audio")         #(video/addAudioClip % opts)
                            (dwv/image-media? item)  #(video/addImageStickerClip % opts)
                            :else                    #(video/addVideoClip % opts)))
                 (st/emit! (dwv/select-clip id)))))))

        on-drop-look
        (mf/use-fn
         (mf/deps on-edit)
         (fn [clip-id kind look-id side]
           (on-edit (looks/look-edit kind look-id clip-id side))
           (st/emit! (dwv/select-clip clip-id))))

        on-flag
        (mf/use-fn
         (mf/deps on-edit)
         (fn [track-id flag on]
           (on-edit #(video/setTrack % track-id (js-obj flag on)))))

        on-remove-track
        (mf/use-fn
         (mf/deps on-edit)
         (fn [track-id]
           (on-edit #(video/removeTrack % track-id))))

        on-add-track
        (mf/use-fn
         (mf/deps on-edit)
         (fn [kind]
           (on-edit #(video/addTrack % #js {:id (dwv/new-clip-id)
                                            :kind kind
                                            :name (free-track-name % kind)}))))

        ;; The hand tool drags the view instead of editing.
        on-pan
        (mf/use-fn
         (mf/deps hand?)
         (fn [^js event]
           (when (and hand? (= 0 (.-button event)))
             (dom/stop-propagation event)
             (dom/prevent-default event)
             (let [^js node (mf/ref-val scroll-ref)
                   x0   (.-clientX event)
                   y0   (.-clientY event)
                   l0   (.-scrollLeft node)
                   t0   (.-scrollTop node)
                   move (fn [^js ev]
                          (set! (.-scrollLeft node) (- l0 (- (.-clientX ev) x0)))
                          (set! (.-scrollTop node) (- t0 (- (.-clientY ev) y0))))
                   up   (fn up [_]
                          (.removeEventListener node "pointermove" move)
                          (.removeEventListener node "pointerup" up))]
               (.setPointerCapture node (.-pointerId event))
               (.addEventListener node "pointermove" move)
               (.addEventListener node "pointerup" up)))))

        ;; Zooms so the whole video fits the visible lanes.
        on-fit
        (mf/use-fn
         (fn []
           (when-let [^js node (mf/ref-val scroll-ref)]
             (let [secs  (max 1 (/ (video/duration (mf/ref-val doc-ref)) ticks-per-second))
                   head  (some-> (.querySelector node "[data-testid='video-track-head']")
                                 (.-offsetWidth))
                   avail (- (.-clientWidth node) (or head 0) 24)]
               (reset! pps* (-> (/ avail secs) (max min-pps) (min max-pps)))
               (set! (.-scrollLeft node) 0)))))

        add-open*      (mf/use-state false)
        add-open       (deref add-open*)
        on-add-open    (mf/use-fn #(reset! add-open* %))
        on-add-toggle  (mf/use-fn #(swap! add-open* not))

        on-undo        (mf/use-fn #(st/emit! dwu/undo))
        on-redo        (mf/use-fn #(st/emit! dwu/redo))
        on-select-tool (mf/use-fn (mf/deps on-act) #(on-act :tool-select))
        on-hand-tool   (mf/use-fn (mf/deps on-act) #(on-act :tool-hand))

        zoom
        (mf/use-fn
         (fn [factor]
           (swap! pps* #(-> (* % factor) (max min-pps) (min max-pps)))))

        on-zoom-in  (mf/use-fn (mf/deps zoom) #(zoom 1.5))
        on-zoom-out (mf/use-fn (mf/deps zoom) #(zoom (/ 1 1.5)))
        on-snap     (mf/use-fn #(swap! snap* not))
        on-split    (mf/use-fn (mf/deps on-act) #(on-act :split))
        on-delete   (mf/use-fn (mf/deps on-act) #(on-act :delete))
        on-ripple   (mf/use-fn (mf/deps on-act) #(on-act :ripple-delete))
        on-title    (mf/use-fn (mf/deps on-act) #(on-act :add-title))
        on-freeze   (mf/use-fn (mf/deps on-act) #(on-act :freeze-frame))

        on-wheel
        (mf/use-fn
         (mf/deps zoom)
         (fn [^js event]
           (when (or (.-ctrlKey event) (.-metaKey event))
             (dom/prevent-default event)
             (zoom (if (neg? (.-deltaY event)) 1.15 (/ 1 1.15))))))]

    [:section {:class (dm/str class " " (stl/css :timeline))
               :aria-label (tr "workspace.video.timeline")}
     [:> timeline-tabs* {:file-id file-id :page-id page-id}]
     [:div {:class (stl/css :toolbar)}
      [:div {:class (stl/css :toolbar-group)}
       [:> menu* {:placement "bottom start"
                  :is-open add-open
                  :on-open-change on-add-open
                  :trigger (mf/html
                            [:> icon-button* {:variant "ghost"
                                              :icon i/add
                                              :aria-expanded add-open
                                              :aria-label (tr "workspace.video.track.add")
                                              :on-click on-add-toggle}])}
        [:> menu-item* {:id "video" :on-action #(on-add-track "video")}
         (tr "workspace.video.track.add-video")]
        [:> menu-item* {:id "text" :on-action #(on-add-track "text")}
         (tr "workspace.video.track.add-text")]
        [:> menu-item* {:id "audio" :on-action #(on-add-track "audio")}
         (tr "workspace.video.track.add-audio")]]
       [:span {:class (stl/css :toolbar-sep)}]
       [:> icon-button* {:variant "ghost" :icon i/undo
                         :aria-label (tr "shortcuts.undo")
                         :on-click on-undo}]
       [:> icon-button* {:variant "ghost" :icon i/redo
                         :aria-label (tr "shortcuts.redo")
                         :on-click on-redo}]
       [:span {:class (stl/css :toolbar-sep)}]
       [:> icon-button* {:variant (if hand? "ghost" "secondary") :icon i/move
                         :aria-pressed (not hand?)
                         :aria-label (tr "workspace.video.tool.select")
                         :on-click on-select-tool}]
       [:> icon-button* {:variant (if hand? "secondary" "ghost") :icon i/hand
                         :aria-pressed hand?
                         :aria-label (tr "workspace.video.tool.hand")
                         :on-click on-hand-tool}]
       [:span {:class (stl/css :toolbar-sep)}]
       [:> icon-button* {:variant "ghost" :icon i/split
                         :aria-label (tr "workspace.video.shortcuts.split")
                         :on-click on-split}]
       [:> icon-button* {:variant "ghost" :icon i/delete
                         :aria-label (tr "workspace.video.shortcuts.delete")
                         :disabled (nil? selected)
                         :on-click on-delete}]
       [:> icon-button* {:variant "ghost" :icon i/delete-text
                         :aria-label (tr "workspace.video.shortcuts.ripple-delete")
                         :disabled (nil? selected)
                         :on-click on-ripple}]
       [:> icon-button* {:variant "ghost" :icon i/pause
                         :aria-label (tr "workspace.video.shortcuts.freeze-frame")
                         :on-click on-freeze}]
       [:> icon-button* {:variant "ghost" :icon i/text
                         :aria-label (tr "workspace.video.shortcuts.add-title")
                         :on-click on-title}]]
      [:div {:class (stl/css :toolbar-group)}
       [:> icon-button* {:variant (if snap? "secondary" "ghost")
                         :icon i/snap
                         :aria-pressed snap?
                         :aria-label (tr "workspace.video.snapping")
                         :on-click on-snap}]
       [:> icon-button* {:variant "ghost" :icon i/fit-content
                         :aria-label (tr "workspace.video.fit")
                         :on-click on-fit}]
       [:> icon-button* {:variant "ghost" :icon i/remove
                         :aria-label (tr "workspace.video.zoom-out")
                         :disabled (<= pps min-pps)
                         :on-click on-zoom-out}]
       [:> icon-button* {:variant "ghost" :icon i/add
                         :aria-label (tr "workspace.video.zoom-in")
                         :disabled (>= pps max-pps)
                         :on-click on-zoom-in}]]]

     [:div {:class (stl/css-case :scroll true :scroll-hand hand?)
            :ref scroll-ref
            :on-wheel on-wheel
            :on-pointer-down-capture on-pan}
      [:div {:class (stl/css :inner)
             :style #js {"--content-width" (dm/str width "px")}}
       [:div {:class (stl/css :row)}
        [:div {:class (stl/css :head :ruler-head)}]
        [:> ruler* {:seconds seconds :pps pps :on-pointer-down scrub}]]

       (for [^js track (.-tracks doc)]
         [:div {:key (.-id track) :class (stl/css :row)}
          [:> track-head* {:track track
                           :removable (< 1 (count (filter #(= (.-kind ^js %) (.-kind track))
                                                          (.-tracks doc))))
                           :on-flag on-flag
                           :on-remove on-remove-track}]
          [:> lane* {:track track
                     :pps pps
                     :selected selected
                     :drag drag
                     :on-clip-pointer-down on-clip-pointer-down
                     :on-lane-pointer-down on-lane-pointer-down
                     :on-drop-media on-drop-media
                     :on-drop-look on-drop-look
                     :on-key-move on-key-move}]])

       (when-let [at (:snap-at drag)]
         [:div {:class (stl/css :snap-line)
                :style #js {"--x" (dm/str (->px at pps) "px")}
                :aria-hidden "true"}])

       [:> playhead* {:clock clock :pps pps :scroll-ref scroll-ref}]]]]))
