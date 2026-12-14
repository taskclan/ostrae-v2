;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.media-bin
  "The left panel of the video editor, in tabs. Media: the page's videos,
  uploaded by button or by dropping files, dragged to the timeline or
  double-clicked to add at the end. Audio: sound files and the videos
  that have sound, to put on an audio track, and the sound library.
  Text: title styles and stickers to add at the playhead. Stickers,
  templates, transitions, effects and filters: see `looks`."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.common.media :as cm]
   [app.common.uuid :as uuid]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.video :as dwv]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.controls.radio-buttons :refer [radio-buttons*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.workspace.video.looks :as looks]
   [app.main.ui.workspace.video.sound-library :as sl]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [cuerdas.core :as str]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def drag-type
  "The drag data type of a bin video; its value is the media id."
  "application/x-ostrae-media")

(def ^:private max-size
  "Kept in step with the backend's default `video-max-file-size`."
  (* 1024 1024 500))

(def ^:private accept
  "Media types and, for browsers that give a sound file no type, its
  extensions."
  (str/join "," (concat (sort cm/editor-media-types)
                        [".mp3" ".wav" ".m4a" ".ogg" ".oga"])))

(def ^:private extension-types
  {"mp3" "audio/mpeg" "wav" "audio/wav" "m4a" "audio/mp4"
   "ogg" "audio/ogg" "oga" "audio/ogg"})

(defn- file-type
  "The Penpot media type of a picked or dropped file."
  [^js file]
  (let [mtype (cm/editor-media-type (.-type file))]
    (if (str/blank? mtype)
      (get extension-types (some-> (re-find #"\.([^.]+)$" (.-name file)) second str/lower))
      mtype)))

;; Poster frames by media id, drawn once per browser session.
(defonce ^:private thumbs (l/atom {}))

(defn use-thumbnail-url
  "The poster frame of a bin video, once drawn: re-renders the caller
  when it arrives."
  [media-id]
  (let [ref (mf/with-memo [media-id]
              (l/derived #(get % media-id) thumbs))]
    (mf/deref ref)))

(defn- format-length
  [seconds]
  (let [^js s (js/Math.round seconds)]
    (dm/str (js/Math.floor (/ s 60)) ":" (.padStart (str (mod s 60)) 2 "0"))))

(defn- use-thumbnail
  "The poster frame of a bin video, once its media opened."
  [{:keys [id duration] :as item} loaded]
  (let [url*  (mf/use-state #(get @thumbs id))
        sound (dwv/audio-media? item)]
    (mf/with-effect [id loaded sound]
      (when-not (or @url* sound)
        (when-let [source (dwv/get-source id)]
          (-> (video/thumbnail source (min 1.5 (/ duration 2)) 96)
              (.then (fn [^js canvas]
                       (let [url (.toDataURL canvas "image/jpeg" 0.8)]
                         (swap! thumbs assoc id url)
                         (reset! url* url))))
              (.catch (fn [cause]
                        (js/console.warn "video: no thumbnail" (str id) cause)))))))
    (deref url*)))

(mf/defc bin-item*
  {::mf/private true}
  [{:keys [item loaded on-add on-remove]}]
  (let [removable (fn? on-remove)
        id        (:id item)
        thumb     (use-thumbnail item loaded)
        sound     (dwv/audio-media? item)
        image     (dwv/image-media? item)
        state     (dwv/source-state id)

        on-drag-start
        (mf/use-fn
         (mf/deps id)
         (fn [^js event]
           (let [^js dt (.-dataTransfer event)]
             (.setData dt drag-type (str id))
             (set! (.-effectAllowed dt) "copy"))))

        on-double-click
        (mf/use-fn (mf/deps item on-add) #(on-add item))

        on-remove
        (mf/use-fn
         (mf/deps id on-remove)
         (fn [^js event]
           (dom/stop-propagation event)
           (on-remove id)))]

    [:li {:class (stl/css :item)
          :draggable true
          :title (:name item)
          :data-testid "video-bin-item"
          :on-drag-start on-drag-start
          :on-double-click on-double-click}
     [:div {:class (stl/css :thumb)
            :style (when thumb #js {:backgroundImage (dm/str "url(" thumb ")")})}
      (when (= state :failed)
        [:> icon* {:icon-id i/msg-error
                   :class (stl/css :thumb-error)
                   :aria-label (tr "workspace.video.bin.cannot-open")}])
      (when (and sound (not= state :failed))
        [:> icon* {:icon-id i/audio :size "l" :class (stl/css :thumb-sound)}])
      (when-not image
        [:span {:class (stl/css :length)} (format-length (:duration item))])]
     [:div {:class (stl/css :item-footer)}
      [:> text* {:as "span" :typography t/body-small :class (stl/css :item-name)}
       (:name item)]
      (when removable
        [:> icon-button* {:variant "ghost"
                          :icon i/delete
                          :icon-size "s"
                          :class (stl/css :item-remove)
                          :aria-label (tr "workspace.video.bin.remove")
                          :on-click on-remove}])]]))

(mf/defc upload-item*
  {::mf/private true}
  [{:keys [name progress]}]
  [:li {:class (stl/css :item :item-uploading)
        :aria-busy "true"}
   [:div {:class (stl/css :thumb)}
    [:div {:class (stl/css :progress)
           :role "progressbar"
           :aria-valuemin 0
           :aria-valuemax 100
           :aria-valuenow (js/Math.round (* 100 progress))
           :aria-label (tr "workspace.video.bin.uploading" name)}
     [:div {:class (stl/css :progress-bar)
            :style #js {:inlineSize (dm/str (* 100 progress) "%")}}]]]
   [:div {:class (stl/css :item-footer)}
    [:> text* {:as "span" :typography t/body-small :class (stl/css :item-name)}
     name]]])

(def ^:private title-presets
  "Title styles the Text tab offers. `:y` is the share of the frame's
  height below its centre."
  [{:id "title" :size 96 :weight 700 :y 0}
   {:id "subtitle" :size 48 :weight 400 :y 0.12}
   {:id "lower-third" :size 40 :weight 600 :y 0.36
    :style {:align "left" :background true :backgroundColor "#000000" :shadow false}}
   {:id "caption" :size 36 :weight 400 :y 0.4
    :style {:background true :backgroundColor "#000000" :shadow false}}
   {:id "headline" :size 140 :weight 900 :y 0 :style {:italic true}}])

(defn- preset-label
  [id]
  (case id
    "title"       (tr "workspace.video.text.title")
    "subtitle"    (tr "workspace.video.text.subtitle")
    "lower-third" (tr "workspace.video.text.lower-third")
    "caption"     (tr "workspace.video.text.caption")
    "headline"    (tr "workspace.video.text.headline")))

(mf/defc text-pane*
  "Title styles; a click adds one at the playhead."
  {::mf/private true}
  [{:keys [clock on-edit]}]
  (let [on-add
        (mf/use-fn
         (mf/deps clock on-edit)
         (fn [^js event]
           (let [id-key (.. event -currentTarget -dataset -preset)
                 {:keys [size weight y style]} (some #(when (= id-key (:id %)) %) title-presets)
                 id (dwv/new-clip-id)]
             (on-edit (fn [^js doc]
                        (video/addTextClip doc (clj->js {:id id
                                                         :at (:t @clock)
                                                         :text (preset-label id-key)
                                                         :y (js/Math.round (* y (.-height doc)))
                                                         :style (merge {:size size :weight weight} style)}))))
             (st/emit! (dwv/select-clip id)))))]
    [:ul {:class (stl/css :presets)}
     (for [{:keys [id size weight style]} title-presets]
       [:li {:key id}
        [:button {:class (stl/css-case :preset true
                                       :preset-boxed (:background style))
                  :data-preset id
                  :data-testid "video-title-preset"
                  :style #js {"--preset-size" (dm/str (js/Math.min 28 (/ size 3.2)) "px")
                              "--preset-weight" weight
                              "--preset-align" (or (:align style) "center")
                              "--preset-style" (if (:italic style) "italic" "normal")}
                  :on-click on-add}
         (preset-label id)]])]))

(mf/defc audio-pane*
  "Sound files and the videos that have sound; drag one to an audio
  track, or double-click to add its sound at the end of the first
  audio track. Then the sound library."
  {::mf/private true}
  [{:keys [page-id file-id bin loaded uploads clock on-edit on-remove]}]
  (let [has-sound? (fn [item]
                     (or (dwv/audio-media? item)
                         (let [^js source (dwv/get-source (:id item))]
                           (some? (some-> source .-audioBuffer)))))
        sounds     (filterv has-sound? bin)
        on-add
        (mf/use-fn
         (mf/deps on-edit)
         (fn [item]
           (let [id (dwv/new-clip-id)]
             (on-edit (sl/add-sound item id nil))
             (st/emit! (dwv/select-clip id)))))]
    [:div {:class (stl/css :audio-pane)}
     (if (and (empty? sounds) (empty? uploads))
       [:> text* {:as "p" :typography t/body-small :class (stl/css :audio-empty)}
        (tr "workspace.video.audio.empty")]
       [:ul {:class (stl/css :items)}
        (for [[key {:keys [name progress]}] uploads]
          [:> upload-item* {:key key :name name :progress progress}])
        (for [item sounds]
          [:> bin-item* {:key (str (:id item))
                         :item item
                         :loaded loaded
                         :on-add on-add
                         :on-remove (when (dwv/audio-media? item) on-remove)}])])
     [:> sl/sound-library* {:page-id page-id
                            :file-id file-id
                            :bin bin
                            :clock clock
                            :on-edit on-edit}]]))

(def ^:private source-tabs
  "Tabs of things to put on the timeline."
  [{:id "media" :icon i/img}
   {:id "audio" :icon i/audio}
   {:id "text" :icon i/text}
   {:id "templates" :icon i/component}])

(def ^:private look-tabs
  "Tabs of looks to put on a clip."
  [{:id "transitions" :icon i/interaction}
   {:id "effects" :icon i/effects}
   {:id "filters" :icon i/filter}])

(defn- tab-label
  [id]
  (case id
    "media"       (tr "workspace.video.bin.title")
    "audio"       (tr "workspace.video.audio.title")
    "text"        (tr "workspace.video.text.tab")
    "templates"   (tr "workspace.video.looks.templates")
    "transitions" (tr "workspace.video.looks.transitions")
    "effects"     (tr "workspace.video.looks.effects")
    "filters"     (tr "workspace.video.looks.filters")))

(defn- tab-button
  [selected on-change {:keys [id icon]}]
  (mf/html
   [:> icon-button* {:key id
                     :role "tab"
                     :variant (if (= id selected) "secondary" "ghost")
                     :aria-selected (= id selected)
                     :icon icon
                     :aria-label (tab-label id)
                     :on-click #(on-change id)}]))

(mf/defc panel-tabs*
  {::mf/private true}
  [{:keys [selected on-change]}]
  [:div {:class (stl/css :panel-tabs)
         :role "tablist"
         :aria-label (tr "workspace.video.panel")}
   (for [tab source-tabs] (tab-button selected on-change tab))
   [:span {:class (stl/css :panel-tabs-sep)}]
   (for [tab look-tabs] (tab-button selected on-change tab))])

(mf/defc media-bin*
  [{:keys [class page-id file-id bin loaded clock doc selected on-edit]}]
  (let [input-ref  (mf/use-ref nil)
        tab*       (mf/use-state "media")
        tab        (deref tab*)
        group*     (mf/use-state "all")
        group      (deref group*)
        on-tab     (mf/use-fn #(reset! tab* %))
        on-group   (mf/use-fn #(reset! group* %))
        uploads*   (mf/use-state {})
        uploads    (deref uploads*)
        dropping*  (mf/use-state false)
        dropping   (deref dropping*)

        ;; The selected clip's poster, for the filter swatches.
        ^js sel    (when (and doc selected)
                     (some-> (video/findClip doc selected) .-clip))
        thumb      (use-thumbnail-url (when (= "video" (some-> sel .-kind))
                                        (some-> sel .-mediaId uuid)))

        upload!
        (mf/use-fn
         (mf/deps page-id file-id)
         (fn [file]
           (cond
             (not (contains? cm/editor-media-types (file-type file)))
             (st/emit! (ntf/error (tr "workspace.video.bin.not-a-video" (.-name file))))

             (> (.-size file) max-size)
             (st/emit! (ntf/error (tr "workspace.video.bin.too-large" (.-name file))))

             :else
             (let [key (str (uuid/next))
                   name (.-name file)]
               (swap! uploads* assoc key {:name name :progress 0})
               (->> (dwv/upload-video
                     {:file-id file-id
                      :blob (let [mtype (file-type file)]
                              (if (= mtype (.-type file))
                                file
                                (js/Blob. #js [file] #js {:type mtype})))
                      :name name
                      :on-progress (fn [{:keys [current total]}]
                                     (swap! uploads* assoc-in [key :progress] (/ current total)))})
                    (rx/subs!
                     (fn [{:keys [media ^js source]}]
                       (dwv/put-source (:id media) source)
                       (st/emit! (dwv/add-to-bin page-id (dwv/bin-entry media source))))
                     (fn [cause]
                       (js/console.error "video: upload failed" cause)
                       (swap! uploads* dissoc key)
                       (st/emit! (ntf/error (if (dwv/upload-limit? cause)
                                              (tr "workspace.video.bin.upload-limit")
                                              (tr "workspace.video.bin.upload-failed" name)))))
                     (fn []
                       (swap! uploads* dissoc key))))))))

        on-files
        (mf/use-fn
         (mf/deps upload!)
         (fn [files]
           (run! upload! (array-seq files))))

        on-input-change
        (mf/use-fn
         (mf/deps on-files)
         (fn [^js event]
           (let [target (dom/get-target event)]
             (on-files (.-files target))
             (set! (.-value target) ""))))

        on-pick
        (mf/use-fn #(some-> (mf/ref-val input-ref) .click))

        has-files?
        (fn [^js event]
          (some #(= "Files" %) (array-seq (.. event -dataTransfer -types))))

        on-drag-over
        (mf/use-fn
         (fn [^js event]
           (when (has-files? event)
             (dom/prevent-default event)
             (reset! dropping* true))))

        on-drag-leave
        (mf/use-fn #(reset! dropping* false))

        on-drop
        (mf/use-fn
         (mf/deps on-files)
         (fn [^js event]
           (when (has-files? event)
             (dom/prevent-default event)
             (reset! dropping* false)
             (on-files (.. event -dataTransfer -files)))))

        ;; A video goes at the end of the first video track, an image
        ;; as a sticker at the playhead.
        on-add
        (mf/use-fn
         (mf/deps clock on-edit)
         (fn [item]
           (let [id (dwv/new-clip-id)]
             (on-edit (cond
                        (dwv/audio-media? item)
                        (sl/add-sound item id nil)

                        (dwv/image-media? item)
                        #(video/addImageStickerClip % #js {:id id
                                                           :at (:t @clock)
                                                           :media (dwv/bin->engine item)})

                        :else
                        #(video/addVideoClip % #js {:id id :media (dwv/bin->engine item)})))
             (st/emit! (dwv/select-clip id)))))

        on-remove
        (mf/use-fn
         (mf/deps page-id)
         (fn [media-id]
           (st/emit! (dwv/remove-from-bin page-id media-id))))]

    [:aside {:class (dm/str class " " (stl/css-case :media-bin true :dropping dropping))
             :aria-label (tr "workspace.video.bin.title")
             :on-drag-over on-drag-over
             :on-drag-leave on-drag-leave
             :on-drop on-drop}
     [:> panel-tabs* {:selected tab :on-change on-tab}]
     [:header {:class (stl/css :header)}
      [:> text* {:as "h2" :typography t/headline-small :class (stl/css :title)}
       (tab-label tab)]
      (when (contains? #{"media" "audio"} tab)
        [:> icon-button* {:variant "ghost"
                          :icon i/add
                          :aria-label (if (= tab "audio")
                                        (tr "workspace.video.audio.upload")
                                        (tr "workspace.video.bin.upload"))
                          :on-click on-pick}])
      [:input {:ref input-ref
               :type "file"
               :multiple true
               :accept accept
               :class (stl/css :file-input)
               :tab-index -1
               :aria-hidden "true"
               :on-change on-input-change}]]

     (case tab
       "audio"
       [:> audio-pane* {:page-id page-id
                        :file-id file-id
                        :bin bin
                        :loaded loaded
                        :uploads uploads
                        :clock clock
                        :on-edit on-edit
                        :on-remove on-remove}]

       "text"
       [:div {:class (stl/css :text-tab)}
        [:> text-pane* {:clock clock :on-edit on-edit}]
        [:> looks/stickers-pane* {:clock clock :on-edit on-edit}]]

       "templates"
       [:> looks/templates-pane* {:clock clock :doc doc :selected selected :bin bin :on-edit on-edit}]

       "transitions"
       [:> looks/transitions-pane* {:doc doc :selected selected :on-edit on-edit}]

       "effects"
       [:> looks/effects-pane* {:doc doc :selected selected :on-edit on-edit}]

       "filters"
       [:> looks/filters-pane* {:doc doc :selected selected :thumb thumb :on-edit on-edit}]

       [:div {:class (stl/css :media-pane)}
        [:> radio-buttons* {:name "video-media-group"
                            :class (stl/css :groups)
                            :selected group
                            :extended true
                            :options [{:id "group-all" :value "all"
                                       :label (tr "workspace.video.bin.all")}
                                      {:id "group-video" :value "video"
                                       :label (tr "workspace.video.bin.videos")}
                                      {:id "group-generated" :value "generated"
                                       :label (tr "workspace.video.bin.generated")}]
                            :on-change on-group}]
        (cond
          (= group "generated")
          [:div {:class (stl/css :empty)}
           [:> icon* {:icon-id i/effects :size "l" :class (stl/css :empty-icon)}]
           [:> text* {:as "p" :typography t/body-medium :class (stl/css :empty-text)}
            (tr "workspace.video.bin.generated-empty")]]

          (and (empty? bin) (empty? uploads))
          [:div {:class (stl/css :empty)}
           [:> icon* {:icon-id i/video :size "l" :class (stl/css :empty-icon)}]
           [:> text* {:as "p" :typography t/body-medium :class (stl/css :empty-text)}
            (tr "workspace.video.bin.empty")]
           [:> button* {:variant "secondary" :on-click on-pick}
            (tr "workspace.video.bin.upload")]]

          :else
          [:ul {:class (stl/css :items)}
           (for [[key {:keys [name progress]}] uploads]
             [:> upload-item* {:key key :name name :progress progress}])
           (for [item (if (= group "video") (remove dwv/audio-media? bin) bin)]
             [:> bin-item* {:key (str (:id item))
                            :item item
                            :loaded loaded
                            :on-add on-add
                            :on-remove on-remove}])])])]))
