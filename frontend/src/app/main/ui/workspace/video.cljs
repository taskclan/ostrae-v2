;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video
  "The video editor that takes the canvas's place on a video page: media
  bin, preview with transport, and timeline. The clip inspector lives in
  the right sidebar (`app.main.ui.workspace.video.inspector`).

  The page's timeline is the document. Every panel edits it the same
  way: an engine edit, a pure function of the engine document, passed to
  `on-edit`, which commits what changed (and so gets undo and
  collaboration). The player draws whatever the page holds."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.main.data.shortcuts :as ds]
   [app.main.data.workspace.shortcuts :as wsc]
   [app.main.data.workspace.video :as dwv]
   [app.main.refs :as refs]
   [app.main.store :as st]
   [app.main.ui.hooks :as hooks]
   [app.main.ui.workspace.video.export-dialog :refer [export-dialog*]]
   [app.main.ui.workspace.video.media-bin :refer [media-bin*]]
   [app.main.ui.workspace.video.overlay :refer [overlay*]]
   [app.main.ui.workspace.video.preview :refer [preview*]]
   [app.main.ui.workspace.video.timeline :refer [timeline*]]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(defn- editor-shortcuts
  "The editor's keys, on top of the workspace's undo, redo and theme.
  `act` takes an action keyword and does it."
  [act]
  (let [entry (fn [command action & {:keys [label tooltip]}]
                {:command command
                 :tooltip (or tooltip "")
                 :label label
                 :section [:workspace]
                 :subsections [:video]
                 :fn #(act action)})]
    (merge
     (select-keys wsc/shortcuts [:undo :redo :toggle-theme :show-shortcuts])
     {:video-play         (entry "space" :toggle-play :tooltip "Space"
                                 :label (fn [] (tr "workspace.video.shortcuts.play")))
      :video-split        (entry "s" :split :tooltip "S"
                                 :label (fn [] (tr "workspace.video.shortcuts.split")))
      :video-delete       (entry ["del" "backspace"] :delete :tooltip (ds/supr)
                                 :label (fn [] (tr "workspace.video.shortcuts.delete")))
      :video-ripple       (entry ["shift+del" "shift+backspace"] :ripple-delete
                                 :tooltip (ds/shift (ds/supr))
                                 :label (fn [] (tr "workspace.video.shortcuts.ripple-delete")))
      :video-title        (entry "t" :add-title :tooltip "T"
                                 :label (fn [] (tr "workspace.video.shortcuts.add-title")))
      :video-freeze       (entry "f" :freeze-frame :tooltip "F"
                                 :label (fn [] (tr "workspace.video.shortcuts.freeze-frame")))
      :video-frame-back   (entry "left" :frame-back)
      :video-frame-fwd    (entry "right" :frame-forward)
      :video-second-back  (entry "shift+left" :second-back)
      :video-second-fwd   (entry "shift+right" :second-forward)
      :video-start        (entry "home" :go-start)
      :video-end          (entry "end" :go-end)
      :video-deselect     (entry "escape" :deselect)
      :video-tool-select  (entry "v" :tool-select :tooltip "V"
                                 :label (fn [] (tr "workspace.video.tool.select")))
      :video-tool-hand    (entry "h" :tool-hand :tooltip "H"
                                 :label (fn [] (tr "workspace.video.tool.hand")))})))

(def ^:private freeze-hold
  "How long a new freeze frame holds, in ticks."
  (video/toTicks 2))

(defn- freeze-target
  "The video clip a freeze frame at `t` holds: the selected one if it
  shows at `t`, otherwise the top one that does."
  [^js doc selected t]
  (let [shows? (fn [^js clip]
                 (and (= "video" (.-kind clip))
                      (not (.-freeze clip))
                      (<= (.-start clip) t)
                      (< t (+ (.-start clip) (.-duration clip)))))
        ^js chosen (when selected
                     (some-> (video/findClip doc selected) .-clip))]
    (if (and chosen (shows? chosen))
      (.-id chosen)
      (some (fn [^js track]
              (some #(when (shows? %) (.-id %)) (.-clips track)))
            (.-tracks doc)))))

(defn- get-title-fonts
  "Every [family weight italic] the timeline's titles draw with, past
  the default font."
  [^js doc]
  (into #{}
        (comp (mapcat #(.-clips ^js %))
              (filter #(and (= "text" (.-kind ^js %)) (some? (.-font ^js %))))
              (map (fn [^js clip] [(.-font clip) (.-weight clip) (true? (.-italic clip))])))
        (.-tracks doc)))

(defn- on-space-key
  "Space plays and pauses anywhere in the editor, so a focused button
  (the play button after a click, say) must not also take it as a
  press, or the two toggles cancel out."
  [^js event]
  (when (and (= " " (.-key event))
             (= "BUTTON" (.. event -target -tagName)))
    (.preventDefault event)))

(mf/defc video-editor*
  [{:keys [file page]}]
  (let [page-id    (:id page)
        timeline   (:timeline page)
        ^js doc        (mf/with-memo [timeline]
                         (dwv/timeline->engine timeline))
        title-fonts (mf/with-memo [doc] (get-title-fonts doc))
        bin        (mf/with-memo [timeline]
                     (->> (vals (:media timeline)) (sort-by :name) vec))
        selected   (mf/deref refs/video-selected-clip)

        doc-ref    (mf/use-ref doc)
        _          (mf/set-ref-val! doc-ref doc)

        canvas-ref (mf/use-ref nil)
        player*    (mf/use-state nil)
        ^js player     (deref player*)

        ;; The playhead, shared with the inspector.
        clock      dwv/playhead

        ;; The timeline's tool: "select" edits, "hand" pans.
        tool*      (mf/use-state "select")
        tool       (deref tool*)

        export-open* (mf/use-state false)
        export-open  (deref export-open*)
        on-export    (mf/use-fn #(reset! export-open* true))
        on-export-close (mf/use-fn #(reset! export-open* false))

        ;; Bumped whenever a video finishes downloading, to redraw.
        loaded*    (mf/use-state 0)
        loaded     (deref loaded*)

        on-edit
        (mf/use-fn
         (mf/deps page-id)
         (fn [f]
           (let [^js doc  (mf/ref-val doc-ref)
                 ^js next (f doc)]
             (when-not (identical? next doc)
               (st/emit! (dwv/update-timeline page-id next))))))

        act
        (mf/use-fn
         (mf/deps player selected on-edit)
         (fn [action]
           (when player
             (let [^js doc   (mf/ref-val doc-ref)
                   ;; A paused player can sit between frames; edits land
                   ;; on the frame showing.
                   t     (video/snapToFrame (.-t player) (.-fps doc))
                   frame (video/frameTicks (.-fps doc))
                   sec   (video/toTicks 1)
                   seek  #(.seek player (video/snapToFrame % (.-fps doc)))]
               (case action
                 :toggle-play    (.toggle player)
                 :split          (on-edit #(video/split % t (if selected
                                                              #js {:clipId selected :newId dwv/new-clip-id}
                                                              #js {:newId dwv/new-clip-id})))
                 :delete         (when selected
                                   (on-edit #(video/removeClip % selected))
                                   (st/emit! (dwv/select-clip nil)))
                 :ripple-delete  (when selected
                                   (on-edit #(video/rippleDelete % selected))
                                   (st/emit! (dwv/select-clip nil)))
                 :add-title      (let [id (dwv/new-clip-id)]
                                   (on-edit #(video/addTextClip % #js {:id id
                                                                       :at t
                                                                       :text (tr "workspace.video.default-title")}))
                                   (st/emit! (dwv/select-clip id)))
                 :freeze-frame   (when-let [clip-id (freeze-target doc selected t)]
                                   (let [still (dwv/new-clip-id)]
                                     (on-edit #(video/freezeFrame % clip-id t
                                                                  #js {:duration freeze-hold
                                                                       :newId (fn [kind]
                                                                                (if (= kind "freeze")
                                                                                  still
                                                                                  (dwv/new-clip-id)))}))
                                     (st/emit! (dwv/select-clip still))))
                 :frame-back     (seek (- t frame))
                 :frame-forward  (seek (+ t frame))
                 :second-back    (seek (- t sec))
                 :second-forward (seek (+ t sec))
                 :go-start       (.seek player 0)
                 :go-end         (.seek player (video/duration doc))
                 :deselect       (st/emit! (dwv/select-clip nil))
                 :tool-select    (reset! tool* "select")
                 :tool-hand      (reset! tool* "hand")
                 nil)))))

        shortcuts
        (mf/with-memo [act]
          (editor-shortcuts act))]

    (hooks/use-shortcuts ::video-editor shortcuts :workspace)

    ;; The player lives as long as the editor; the canvas is the
    ;; preview's, mounted before this effect runs.
    (mf/with-effect []
      (let [^js player (new video/Player #js {:canvas (mf/ref-val canvas-ref)
                                              :getMedia dwv/get-source
                                              :timeline (mf/ref-val doc-ref)})
            off    (.onTime player (fn [t playing]
                                     (reset! clock {:t t :playing playing})))]
        (reset! clock {:t 0 :playing false})
        (reset! player* player)
        (reset! dwv/current-player player)
        (fn []
          (off)
          (reset! dwv/current-player nil)
          (.destroy player)
          (st/emit! (dwv/select-clip nil)))))

    ;; The player draws no wider than the canvas shows on screen, so a
    ;; small panel or a large frame costs no wasted pixels; fullscreen
    ;; grows it back.
    (mf/with-effect [player]
      (when player
        (let [^js canvas (mf/ref-val canvas-ref)
              fit (fn []
                    (.setViewport player (* (.-clientWidth canvas)
                                            (or (.-devicePixelRatio js/window) 1))))
              ro  (js/ResizeObserver. fit)]
          (.observe ro canvas)
          (fit)
          #(.disconnect ro))))

    (mf/with-effect [player doc]
      (when player
        (.setTimeline player doc)
        (reset! clock {:t (.-t player) :playing (.-playing player)})))

    (mf/with-effect [bin]
      (dwv/load-sources bin #(swap! loaded* inc)))

    (mf/with-effect [player loaded]
      (when player
        (.render player (.-t player))))

    ;; Titles in a font not loaded yet draw in the default one; redraw
    ;; once their fonts arrive.
    (mf/with-effect [player title-fonts]
      (when (and player (seq title-fonts))
        (-> (js/Promise.all (into-array (map (fn [[family weight italic]]
                                               (dwv/load-title-font family weight italic))
                                             title-fonts)))
            (.then #(.render player (.-t player))))))

    [:section {:class (stl/css :video-editor)
               :data-testid "video-editor"
               :on-key-down on-space-key
               :on-key-up on-space-key}
     [:> media-bin* {:class (stl/css :bin)
                     :page-id page-id
                     :file-id (:id file)
                     :bin bin
                     :loaded loaded
                     :clock clock
                     :doc doc
                     :selected selected
                     :on-edit on-edit}]
     [:> preview* {:class (stl/css :preview)
                   :doc doc
                   :canvas-ref canvas-ref
                   :player player
                   :clock clock
                   :on-edit on-edit
                   :on-act act
                   :on-export on-export}
      [:> overlay* {:doc doc
                    :player player
                    :clock clock
                    :selected selected
                    :on-edit on-edit}]]
     [:> timeline* {:class (stl/css :timeline)
                    :file-id (:id file)
                    :page-id page-id
                    :tool tool
                    :doc doc
                    :bin bin
                    :loaded loaded
                    :player player
                    :clock clock
                    :selected selected
                    :on-act act
                    :on-edit on-edit}]
     (when export-open
       [:> export-dialog* {:doc doc
                           :file-id (:id file)
                           :page-id page-id
                           :page-name (:name page)
                           :selected selected
                           :player player
                           :loaded loaded
                           :on-close on-export-close}])]))
