;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.preview
  "The video's picture and its transport: play, step a frame, jump to
  the ends, a time you can type, the frame's shape, preview quality and
  fullscreen."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.foundations.assets.icon :as i]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(def formats
  "Frame shapes offered, by id, with the size each sets."
  [{:id "16:9" :width 1280 :height 720}
   {:id "9:16" :width 720 :height 1280}
   {:id "1:1" :width 1080 :height 1080}
   {:id "4:5" :width 1080 :height 1350}])

(defn- format-id
  [^js doc]
  (let [w (.-width doc) h (.-height doc)]
    (or (some (fn [{:keys [id width height]}]
                (when (= (* w height) (* h width)) id))
              formats)
        "custom")))

(def ^:private qualities
  "Preview sizes, as a share of the video's own."
  [{:id "1" :scale 1}
   {:id "0.5" :scale 0.5}
   {:id "0.25" :scale 0.25}])

(defn- fps-label
  [^js fps]
  (let [rate (/ (.-num fps) (.-den fps))]
    (if (integer? rate) (str rate) (.toFixed rate 2))))

(mf/defc timecode*
  "The playhead's time, which you can type over (minutes:seconds:frames,
  or seconds) and confirm with Enter to jump there; and the video's
  length. Re-renders on its own as the clock moves."
  {::mf/private true}
  [{:keys [^js doc clock ^js player]}]
  (let [{:keys [t]} (mf/deref clock)
        fps      (.-fps doc)
        now      (video/formatTimecode t fps)
        editing* (mf/use-state false)
        editing  (deref editing*)

        on-focus (mf/use-fn #(reset! editing* true))

        commit
        (mf/use-fn
         (mf/deps player fps)
         (fn [^js event]
           (let [target (dom/get-target event)
                 ticks  (video/parseTimecode (dom/get-value target) fps)]
             (reset! editing* false)
             (when (and player (some? ticks))
               (.seek player ticks)))))

        on-key-down
        (mf/use-fn
         (fn [^js event]
           (case (.-key event)
             "Enter"  (dom/blur! (dom/get-target event))
             "Escape" (let [target (dom/get-target event)]
                        (set! (.-value target) now)
                        (dom/blur! target))
             nil)
           ;; Typing must not reach the editor's keys.
           (dom/stop-propagation event)))]
    [:div {:class (stl/css :timecode)}
     [:input {:class (stl/css :timecode-now)
              :key (when-not editing now)
              :default-value now
              :aria-label (tr "workspace.video.timecode")
              :spell-check false
              :on-focus on-focus
              :on-blur commit
              :on-key-down on-key-down}]
     [:span {:class (stl/css :timecode-sep)} "/"]
     [:span {:class (stl/css :timecode-total)}
      (video/formatTimecode (video/duration doc) fps)]]))

(mf/defc play-button*
  {::mf/private true}
  [{:keys [^js player clock]}]
  (let [{:keys [playing]} (mf/deref clock)
        on-click (mf/use-fn (mf/deps player) #(some-> player .toggle))]
    [:> icon-button* {:variant "primary"
                      :icon (if playing i/pause i/play)
                      :aria-label (if playing
                                    (tr "workspace.video.pause")
                                    (tr "workspace.video.play"))
                      :disabled (nil? player)
                      :on-click on-click}]))

(mf/defc preview*
  [{:keys [class ^js doc canvas-ref ^js player clock on-edit on-act on-export children]}]
  (let [ratio      (dm/str (.-width doc) " / " (.-height doc))
        format     (format-id doc)
        stage-ref  (mf/use-ref nil)
        quality*   (mf/use-state "1")
        quality    (deref quality*)
        full*      (mf/use-state false)
        full       (deref full*)

        options
        (mf/with-memo [format]
          (cond-> (mapv (fn [{:keys [id]}] {:id id :label id}) formats)
            (= format "custom")
            (conj {:id "custom" :label (tr "workspace.video.format-custom")})))

        quality-options
        (mf/with-memo []
          [{:id "1" :label (tr "workspace.video.quality.full")}
           {:id "0.5" :label (tr "workspace.video.quality.half")}
           {:id "0.25" :label (tr "workspace.video.quality.quarter")}])

        on-format
        (mf/use-fn
         (mf/deps on-edit)
         (fn [id]
           (when-let [{:keys [width height]} (some #(when (= id (:id %)) %) formats)]
             (on-edit #(video/setFormat % #js {:width width :height height})))))

        on-quality (mf/use-fn #(reset! quality* %))
        on-start   (mf/use-fn (mf/deps on-act) #(on-act :go-start))
        on-end     (mf/use-fn (mf/deps on-act) #(on-act :go-end))
        on-back    (mf/use-fn (mf/deps on-act) #(on-act :frame-back))
        on-forward (mf/use-fn (mf/deps on-act) #(on-act :frame-forward))

        on-fullscreen
        (mf/use-fn
         (fn []
           (if (.-fullscreenElement js/document)
             (.exitFullscreen js/document)
             (some-> (mf/ref-val stage-ref) (.requestFullscreen)))))]

    (mf/with-effect [player quality]
      (when player
        (.setScale player (some #(when (= quality (:id %)) (:scale %)) qualities))))

    (mf/with-effect []
      (let [on-change #(reset! full* (some? (.-fullscreenElement js/document)))]
        (.addEventListener js/document "fullscreenchange" on-change)
        #(.removeEventListener js/document "fullscreenchange" on-change)))

    [:section {:class (dm/str class " " (stl/css :preview))}
     [:header {:class (stl/css :header)}
      [:> text* {:as "h2" :typography t/headline-small :class (stl/css :title)}
       (tr "workspace.video.preview")]
      [:> text* {:as "span" :typography t/body-small :class (stl/css :meta)
                 :data-testid "video-preview-meta"}
       (tr "workspace.video.preview-meta"
           (.-width doc) (.-height doc) (fps-label (.-fps doc)))]
      [:> button* {:variant "primary"
                   :icon i/download
                   :class (stl/css :export)
                   :disabled (zero? (video/duration doc))
                   :on-click on-export}
       (tr "workspace.video.export.button")]]

     [:div {:class (stl/css-case :stage true :stage-full full)
            :ref stage-ref}
      [:div {:class (stl/css :frame-box)
             :style #js {:aspectRatio ratio
                         "--ratio" (/ (.-width doc) (.-height doc))}}
       [:canvas {:ref canvas-ref
                 :class (stl/css :frame)
                 :aria-label (tr "workspace.video.preview")}]
       children]]

     [:div {:class (stl/css :transport)}
      [:div {:class (stl/css :transport-side)}
       [:> timecode* {:doc doc :clock clock :player player}]]
      [:div {:class (stl/css :transport-center)}
       [:> icon-button* {:variant "ghost"
                         :icon i/skip-start
                         :aria-label (tr "workspace.video.go-start")
                         :on-click on-start}]
       [:> icon-button* {:variant "ghost"
                         :icon i/step-back
                         :aria-label (tr "workspace.video.frame-back")
                         :on-click on-back}]
       [:> play-button* {:player player :clock clock}]
       [:> icon-button* {:variant "ghost"
                         :icon i/step-forward
                         :aria-label (tr "workspace.video.frame-forward")
                         :on-click on-forward}]
       [:> icon-button* {:variant "ghost"
                         :icon i/skip-end
                         :aria-label (tr "workspace.video.go-end")
                         :on-click on-end}]]
      [:div {:class (stl/css :transport-side :transport-end)}
       [:> select* {:key format
                    :class (stl/css :format)
                    :variant "ghost"
                    :aria-label (tr "workspace.video.format")
                    :options options
                    :default-selected format
                    :on-change on-format}]
       [:> select* {:class (stl/css :quality)
                    :variant "ghost"
                    :aria-label (tr "workspace.video.quality")
                    :options quality-options
                    :default-selected quality
                    :on-change on-quality}]
       [:> icon-button* {:variant "ghost"
                         :icon i/fullscreen
                         :aria-pressed full
                         :aria-label (tr "workspace.video.fullscreen")
                         :on-click on-fullscreen}]]]]))
