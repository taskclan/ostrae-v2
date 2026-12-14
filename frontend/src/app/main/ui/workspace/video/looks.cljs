;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.looks
  "Stickers, templates, transitions, effects and colour filters: the
  left panel's tabs that offer them, and the inspector's Effects tab
  that tunes them on the selected clip. Transitions, effects and filters
  go on a clip by a click (on the selected clip) or by dropping them on
  a clip in the timeline. Every change is an engine edit, so it undoes."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.common.data.macros :as dm]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.video :as dwv]
   [app.main.store :as st]
   [app.main.ui.components.title-bar :refer [title-bar*]]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.buttons.icon-button :refer [icon-button*]]
   [app.main.ui.ds.controls.input :refer [input*]]
   [app.main.ui.ds.controls.numeric-input :refer [numeric-input*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.controls.switch :refer [switch*]]
   [app.main.ui.ds.foundations.assets.icon :as i :refer [icon*]]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.ds.layout.menu :refer [menu* menu-item*]]
   [app.main.ui.workspace.video.anim-field :refer [anim-field*]]
   [app.main.ui.workspace.video.color :as color]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [okulary.core :as l]
   [rumext.v2 :as mf]))

(def ^:private ticks-per-second (video/toTicks 1))

(defn- seconds [ticks] (/ (js/Math.round (* 100 (/ ticks ticks-per-second))) 100))

(def drag-type
  "The drag data type of a look; its value is `kind:id`, as
  \"transition:wipe\"."
  "application/x-ostrae-look")

(def transitions (vec video/TRANSITIONS))
(def effects (vec video/EFFECTS))
(def filters (vec video/FILTERS))

(defn transition-name
  [id]
  (case id
    "dissolve"  (tr "workspace.video.transition.dissolve")
    "dip-black" (tr "workspace.video.transition.dip-black")
    "dip-white" (tr "workspace.video.transition.dip-white")
    "wipe"      (tr "workspace.video.transition.wipe")
    "slide"     (tr "workspace.video.transition.slide")
    "zoom"      (tr "workspace.video.transition.zoom")
    id))

(defn effect-name
  [id]
  (case id
    "blur"      (tr "workspace.video.effect.blur")
    "sharpen"   (tr "workspace.video.effect.sharpen")
    "glow"      (tr "workspace.video.effect.glow")
    "vignette"  (tr "workspace.video.effect.vignette")
    "grain"     (tr "workspace.video.effect.grain")
    "rgb-split" (tr "workspace.video.effect.rgb-split")
    "shake"     (tr "workspace.video.effect.shake")
    id))

(defn- lut-look-name
  [id]
  (case id
    "teal-orange" (tr "workspace.video.lut.teal-orange")
    "bleach"      (tr "workspace.video.lut.bleach")
    "faded-film"  (tr "workspace.video.lut.faded-film")
    "cross"       (tr "workspace.video.lut.cross")
    id))

(defn filter-name
  [id]
  (case id
    "mono"  (tr "workspace.video.filter.mono")
    "sepia" (tr "workspace.video.filter.sepia")
    "warm"  (tr "workspace.video.filter.warm")
    "cool"  (tr "workspace.video.filter.cool")
    "vivid" (tr "workspace.video.filter.vivid")
    "fade"  (tr "workspace.video.filter.fade")
    "noir"  (tr "workspace.video.filter.noir")
    "dream" (tr "workspace.video.filter.dream")
    id))

(def text-motions (vec video/TEXT_MOTIONS))

(defn text-motion-name
  [id]
  (case id
    "typewriter" (tr "workspace.video.motion.typewriter")
    "words"      (tr "workspace.video.motion.words")
    "rise"       (tr "workspace.video.motion.rise")
    "pop"        (tr "workspace.video.motion.pop")
    "spread"     (tr "workspace.video.motion.spread")
    id))

(defn sticker-name
  [id]
  (case id
    "star"      (tr "workspace.video.sticker.star")
    "sparkle"   (tr "workspace.video.sticker.sparkle")
    "burst"     (tr "workspace.video.sticker.burst")
    "heart"     (tr "workspace.video.sticker.heart")
    "arrow"     (tr "workspace.video.sticker.arrow")
    "check"     (tr "workspace.video.sticker.check")
    "cross"     (tr "workspace.video.sticker.cross")
    "ring"      (tr "workspace.video.sticker.ring")
    "bubble"    (tr "workspace.video.sticker.bubble")
    "bar"       (tr "workspace.video.sticker.bar")
    "tag"       (tr "workspace.video.sticker.tag")
    "underline" (tr "workspace.video.sticker.underline")
    id))

(defn- template-name
  [id]
  (case id
    "intro"       (tr "workspace.video.template.intro")
    "lower-third" (tr "workspace.video.template.lower-third")
    "lower-third-bar"  (tr "workspace.video.template.lower-third-bar")
    "lower-third-tag"  (tr "workspace.video.template.lower-third-tag")
    "lower-third-line" (tr "workspace.video.template.lower-third-line")
    "quote"       (tr "workspace.video.template.quote")
    "countdown"   (tr "workspace.video.template.countdown")
    "outro"       (tr "workspace.video.template.outro")
    id))

;; --- Putting a look on a clip

(defn- set-filter
  "Sets clip `clip-id`'s filter to `id`, keeping its strength, or
  removes it for \"none\"."
  [^js doc clip-id id]
  (let [^js clip (some-> (video/findClip doc clip-id) .-clip)
        strength (or (some-> clip .-filter .-strength) 1)]
    (video/updateClip doc clip-id
                      #js {:filter (when (not= id "none")
                                     #js {:name id :strength strength})})))

(defn- cut-or-end
  "Puts transition `id` on the cut at the clip's `side` (\"in\" or
  \"out\") when a clip meets it there, else at that end of the clip."
  [^js doc clip-id side id]
  (let [^js other (if (= side "in")
                    (when (video/clipBefore doc clip-id) #js {:id clip-id})
                    (video/clipAfter doc clip-id))]
    (if other
      (video/setCutTransition doc (.-id other) id)
      (video/setTransition doc clip-id side id))))

(defn look-edit
  "The engine edit putting the look `kind`/`id` on clip `clip-id`;
  `side` places a transition: \"in\" or \"out\" at that end, or
  \"cut-in\" or \"cut-out\" on the cut there when a clip meets it."
  [kind id clip-id side]
  (case kind
    "transition" (case side
                   "cut-in"  #(cut-or-end % clip-id "in" id)
                   "cut-out" #(cut-or-end % clip-id "out" id)
                   #(video/setTransition % clip-id side id))
    "effect"     #(video/addEffect % clip-id id)
    "filter"     #(set-filter % clip-id id)))

(defn read-drag
  "The look a drop event carries, as [kind id], or nil."
  [^js event]
  (let [dt (.-dataTransfer event)]
    (when (some #(= drag-type %) (array-seq (.-types dt)))
      (let [[kind id] (.split (.getData dt drag-type) ":")]
        (when (and kind id) [kind id])))))

(defn carries-look?
  [^js event]
  (some #(= drag-type %) (array-seq (.. event -dataTransfer -types))))

(defn- on-drag-start-for
  [kind id]
  (fn [^js event]
    (let [dt (.-dataTransfer event)]
      (.setData dt drag-type (dm/str kind ":" id))
      (set! (.-effectAllowed dt) "copy"))))

(defn- visual-clip
  "The selected clip, when it has a picture."
  [^js doc selected]
  (let [^js clip (when (and doc selected)
                   (some-> (video/findClip doc selected) .-clip))]
    (when (and clip (not= "audio" (.-kind clip))) clip)))

;; --- Panel tabs

(mf/defc hint*
  {::mf/private true}
  [{:keys [children]}]
  [:> text* {:as "p" :typography t/body-small :class (stl/css :hint)}
   children])

(defn- clip-label
  [^js clip]
  (if (= "text" (.-kind clip)) (.-text clip) (.-name clip)))

(mf/defc transitions-pane*
  "Transitions, each placed at the start or end of the selected clip."
  [{:keys [doc selected on-edit]}]
  (let [clip (visual-clip doc selected)]
    [:div {:class (stl/css :pane)}
     [:> hint* {} (if clip
                    (tr "workspace.video.looks.transitions-hint" (clip-label clip))
                    (tr "workspace.video.looks.pick-clip"))]
     [:ul {:class (stl/css :tiles)}
      (for [id transitions]
        (let [label (transition-name id)]
          [:li {:key id
                :class (stl/css :tile)
                :draggable true
                :title label
                :on-drag-start (on-drag-start-for "transition" id)}
           [:div {:class (stl/css :swatch :swatch-scene (dm/str "tr-" id))
                  :aria-hidden true}
            [:span {:class (stl/css :swatch-next)}]]
           [:> text* {:as "span" :typography t/body-small :class (stl/css :tile-name)}
            label]
           [:div {:class (stl/css :tile-actions)}
            (for [side ["in" "out"]]
              [:button {:key side
                        :type "button"
                        :class (stl/css :side-button)
                        :disabled (nil? clip)
                        :aria-label (if (= side "in")
                                      (tr "workspace.video.looks.add-in" label)
                                      (tr "workspace.video.looks.add-out" label))
                        :on-click #(on-edit (look-edit "transition" id selected side))}
               (if (= side "in")
                 (tr "workspace.video.looks.in")
                 (tr "workspace.video.looks.out"))])]]))]]))

(mf/defc effects-pane*
  "Effects, each added to the selected clip's stack; and adjustment
  layers, which apply theirs to everything under them."
  [{:keys [doc selected on-edit]}]
  (let [^js clip (visual-clip doc selected)
        has      (into #{} (map #(.-type ^js %)) (some-> clip .-effects array-seq))
        on-adjustment
        (mf/use-fn
         (mf/deps on-edit)
         (fn []
           (let [id (dwv/new-clip-id)]
             (on-edit #(video/addAdjustmentClip % #js {:id id
                                                       :at (:t @dwv/playhead)
                                                       :name (tr "workspace.video.looks.adjustment")}))
             (st/emit! (dwv/select-clip id)))))]
    [:div {:class (stl/css :pane :pane-with-action)}
     [:> button* {:variant "secondary"
                  :icon i/add
                  :class (stl/css :add-adjustment)
                  :data-testid "video-add-adjustment"
                  :on-click on-adjustment}
      (tr "workspace.video.looks.add-adjustment")]
     [:> hint* {} (if clip
                    (tr "workspace.video.looks.effects-hint" (clip-label clip))
                    (tr "workspace.video.looks.pick-clip"))]
     [:ul {:class (stl/css :tiles)}
      (for [id effects]
        (let [label (effect-name id)
              on?   (contains? has id)]
          [:li {:key id :class (stl/css :tile-item)}
           [:button {:type "button"
                     :class (stl/css-case :tile true :tile-button true :tile-on on?)
                     :draggable true
                     :title label
                     :disabled (or (nil? clip) on?)
                     :aria-label (tr "workspace.video.looks.add-effect" label)
                     :on-drag-start (on-drag-start-for "effect" id)
                     :on-click #(on-edit (look-edit "effect" id selected nil))}
            [:div {:class (stl/css :swatch :swatch-scene (dm/str "fx-" id))
                   :aria-hidden true}]
            [:> text* {:as "span" :typography t/body-small :class (stl/css :tile-name)}
             label]
            (when on?
              [:> icon* {:icon-id i/tick :size "s" :class (stl/css :tile-check)}])]]))]]))

(mf/defc filters-pane*
  "Colour filters; one per clip. `thumb` is the selected clip's poster,
  shown through each filter when there is one."
  [{:keys [doc selected thumb on-edit]}]
  (let [^js clip (visual-clip doc selected)
        current  (or (some-> clip .-filter .-name) "none")]
    [:div {:class (stl/css :pane)}
     [:> hint* {} (if clip
                    (tr "workspace.video.looks.filters-hint" (clip-label clip))
                    (tr "workspace.video.looks.pick-clip"))]
     [:ul {:class (stl/css :tiles)}
      (for [id (into ["none"] filters)]
        (let [label (if (= id "none") (tr "workspace.video.looks.none") (filter-name id))
              on?   (and clip (= id current))]
          [:li {:key id :class (stl/css :tile-item)}
           [:button {:type "button"
                     :class (stl/css-case :tile true :tile-button true :tile-on on?)
                     :draggable (not= id "none")
                     :title label
                     :disabled (nil? clip)
                     :aria-pressed (boolean on?)
                     :aria-label label
                     :on-drag-start (on-drag-start-for "filter" id)
                     :on-click #(on-edit (look-edit "filter" id selected nil))}
            [:div {:class (stl/css-case :swatch true :swatch-scene (nil? thumb))
                   :aria-hidden true
                   :style #js {:filter (or (video/filterCss id 1) "none")
                               :backgroundImage (when thumb (dm/str "url(" thumb ")"))}}]
            [:> text* {:as "span" :typography t/body-small :class (stl/css :tile-name)}
             label]]]))]]))

(mf/defc sticker-shape*
  "A sticker drawn in an SVG of its own box."
  {::mf/private true}
  [{:keys [^js sticker color class]}]
  (let [line (.-stroke sticker)]
    [:svg {:class class
           :view-box (dm/str "0 0 " (.-w sticker) " " (.-h sticker))
           :aria-hidden true}
     [:path {:d (.-path sticker)
             :fill (if line "none" color)
             :stroke (when line color)
             :stroke-width line
             :stroke-linecap "round"
             :stroke-linejoin "round"}]]))

(mf/defc stickers-pane*
  "Ostrae's stickers; a click adds one at the playhead on the top video
  track."
  [{:keys [clock on-edit]}]
  (let [on-add
        (mf/use-fn
         (mf/deps clock on-edit)
         (fn [sticker-id]
           (let [id (dwv/new-clip-id)]
             (on-edit #(video/addStickerClip % #js {:id id
                                                    :at (:t @clock)
                                                    :sticker sticker-id}))
             (st/emit! (dwv/select-clip id)))))]
    [:section {:class (stl/css :sticker-pane)
               :aria-label (tr "workspace.video.looks.stickers")}
     [:> text* {:as "h3" :typography t/headline-small :class (stl/css :pane-title)}
      (tr "workspace.video.looks.stickers")]
     [:> hint* {} (tr "workspace.video.looks.stickers-hint")]
     [:ul {:class (stl/css :tiles :sticker-tiles)}
      (for [^js sticker video/STICKERS]
        (let [id    (.-id sticker)
              label (sticker-name id)]
          [:li {:key id :class (stl/css :tile-item)}
           [:button {:type "button"
                     :class (stl/css :tile :tile-button)
                     :title label
                     :aria-label (tr "workspace.video.looks.add-sticker" label)
                     :data-testid "video-sticker"
                     :on-click #(on-add id)}
            [:div {:class (stl/css :swatch :sticker-swatch)}
             [:> sticker-shape* {:sticker sticker
                                 :color video/DEFAULT_STICKER_COLOR
                                 :class (stl/css :sticker-shape)}]]
            [:> text* {:as "span" :typography t/body-small :class (stl/css :tile-name)}
             label]]]))]]))

(defn- shown-items
  "A template's items worth drawing in its preview: the first of each
  lane, so a countdown shows one number."
  [^js template]
  (let [seen (volatile! #{})]
    (into []
          (keep-indexed
           (fn [idx ^js item]
             (let [k [(or (.-kind item) "text") (or (.-lane item) (dm/str "i" idx))]]
               (when-not (contains? @seen k)
                 (vswap! seen conj k)
                 item))))
          (.-items template))))

(mf/defc template-preview*
  "A template's titles and stickers on a 1280 by 720 frame, scaled down."
  {::mf/private true}
  [{:keys [^js template]}]
  (let [items (shown-items template)]
    [:svg {:class (stl/css :template-frame)
           :view-box "0 0 1280 720"
           :aria-hidden true}
     (for [[idx ^js item] (map-indexed vector items)
           :when (= "sticker" (.-kind item))]
       (let [^js sticker (video/findSticker (.-sticker item))
             ^js size    (video/stickerSize sticker 720 (or (.-scale item) 1))
             w           (.-w size)
             h           (.-h size)
             line        (.-stroke sticker)]
         [:g {:key idx
              :transform (dm/str "translate(" (- (+ 640 (* 1280 (or (.-x item) 0))) (/ w 2))
                                 " " (- (+ 360 (* 720 (.-y item))) (/ h 2)) ") "
                                 "scale(" (/ w (.-w sticker)) " " (/ h (.-h sticker)) ")")}
          [:path {:d (.-path sticker)
                  :fill (if line "none" (.-color item))
                  :stroke (when line (.-color item))
                  :stroke-width line
                  :stroke-linecap "round"
                  :stroke-linejoin "round"}]]))
     [:foreignObject {:x 0 :y 0 :width 1280 :height 720}
      [:div {:class (stl/css :template-layer)}
       (for [[idx ^js item] (map-indexed vector items)
             :when (not= "sticker" (.-kind item))]
         (let [^js style (.-style item)]
           [:span {:key idx
                   :class (stl/css-case :template-text true
                                        :template-boxed (true? (.-background style)))
                   :style #js {"--top" (dm/str (* 100 (+ 0.5 (.-y item))) "%")
                               "--left" (dm/str (* 100 (+ 0.5 (or (.-x item) 0))) "%")
                               "--size" (dm/str (.-size style) "px")
                               "--weight" (.-weight style)
                               "--color" (or (.-color style) "#ffffff")
                               "--style" (if (.-italic style) "italic" "normal")}}
            (.-text item)]))]]]))

(def ^:private own-templates-ref
  (l/derived #(get-in % [:profile :props :video-templates] []) st/state))

(def ^:private template-kinds #{"text" "sticker" "adjustment" "video"})

(defn- media-clip?
  "Whether a clip shows bin media: in a template, a slot."
  [^js clip]
  (or (= "video" (.-kind clip))
      (and (= "sticker" (.-kind clip)) (some? (.-mediaId clip)))))

(defn- template-clip-ids
  "What saving clip `clip-id` as a template keeps: it, the titles,
  stickers and adjustment clips that show while it does, and the video
  clips and image stickers that lie within its time. So a title over a
  long video leaves the video out, and a video clip keeps its titles."
  [^js doc clip-id]
  (let [^js clip (some-> (video/findClip doc clip-id) .-clip)
        from     (.-start clip)
        to       (+ from (.-duration clip))]
    (into [clip-id]
          (comp (mapcat #(array-seq (.-clips ^js %)))
                (filter (fn [^js c]
                          (let [start (.-start c)
                                end   (+ start (.-duration c))]
                            (and (contains? template-kinds (.-kind c))
                                 (not= clip-id (.-id c))
                                 (if (media-clip? c)
                                   (and (>= start from) (<= end to))
                                   (and (< start to) (> end from)))))))
                (map #(.-id ^js %)))
          (array-seq (.-tracks doc)))))

(defn- slot-media
  "The bin entries that can fill a slot of `kind`, video or image."
  [bin kind]
  (filterv (if (= kind "image")
             dwv/image-media?
             #(not (or (dwv/audio-media? %) (dwv/image-media? %))))
           bin))

(defn- first-picks
  "Each slot's first choice: the next bin media of its kind, in bin
  order, as {slot media-id}."
  [slots bin]
  (loop [[^js s & more] slots
         used {}
         out  {}]
    (if-not s
      out
      (let [kind    (.-kind s)
            options (slot-media bin kind)
            n       (get used kind 0)
            pick    (when (seq options) (nth options (mod n (count options))))]
        (recur more
               (update used kind (fnil inc 0))
               (cond-> out pick (assoc (.-slot s) (str (:id pick)))))))))

(mf/defc slot-form*
  "Picks the bin media that fill a template's slots, then places it."
  {::mf/private true}
  [{:keys [template bin on-apply on-cancel]}]
  (let [slots  (mf/with-memo [template]
                 (vec (array-seq (video/templateSlots (dwv/template->engine template)))))
        picks* (mf/use-state #(first-picks slots bin))
        picks  (deref picks*)
        on-submit
        (mf/use-fn
         (mf/deps slots picks bin on-apply)
         (fn [^js event]
           (.preventDefault event)
           (let [by-id (into {} (map (juxt #(str (:id %)) identity)) bin)
                 size  (inc (reduce max -1 (map #(.-slot ^js %) slots)))]
             (on-apply (into-array
                        (for [i (range size)]
                          (some-> (get picks i) by-id dwv/bin->engine)))))))]
    [:form {:class (stl/css :slot-form)
            :aria-label (tr "workspace.video.looks.fill-slots")
            :on-submit on-submit}
     [:> text* {:as "p" :typography t/body-small :class (stl/css :slot-hint)}
      (tr "workspace.video.looks.fill-slots")]
     (for [^js s slots]
       (let [slot    (.-slot s)
             image?  (= "image" (.-kind s))
             options (slot-media bin (.-kind s))
             label   (if image?
                       (tr "workspace.video.looks.slot-image" (inc slot))
                       (tr "workspace.video.looks.slot-video" (inc slot)))]
         [:div {:key slot :class (stl/css :slot-row)}
          [:> text* {:as "span" :typography t/body-small :class (stl/css :slot-label)}
           label]
          (if (seq options)
            [:> select* {:options (mapv (fn [{:keys [id name]}] {:id (str id) :label name}) options)
                         :aria-label label
                         :default-selected (get picks slot)
                         :on-change #(swap! picks* assoc slot %)}]
            [:> text* {:as "span" :typography t/body-small :class (stl/css :slot-empty)}
             (if image?
               (tr "workspace.video.looks.slot-no-image")
               (tr "workspace.video.looks.slot-no-video"))])]))
     [:div {:class (stl/css :save-actions)}
      [:> button* {:variant "ghost" :type "button" :on-click on-cancel}
       (tr "labels.cancel")]
      [:> button* {:variant "primary" :type "submit"}
       (tr "workspace.video.looks.place-template")]]]))

(mf/defc save-template*
  "Saves the selected title, sticker or adjustment clip, with those
  showing at the same time, as a template of your own."
  {::mf/private true}
  [{:keys [^js doc selected]}]
  (let [^js clip  (when (and doc selected) (some-> (video/findClip doc selected) .-clip))
        can-save  (and clip (contains? template-kinds (.-kind clip)))
        naming*   (mf/use-state false)
        naming    (deref naming*)
        name*     (mf/use-state "")
        template-name (deref name*)
        on-start  (mf/use-fn
                   (mf/deps clip)
                   (fn []
                     (reset! name* (or (some-> clip clip-label) ""))
                     (reset! naming* true)))
        on-cancel (mf/use-fn #(reset! naming* false))
        on-save   (mf/use-fn
                   (mf/deps doc selected template-name)
                   (fn [^js event]
                     (.preventDefault event)
                     (let [label (.trim (str template-name))
                           ^js t (video/templateFromClips doc (into-array (template-clip-ids doc selected)))]
                       (when (and t (seq label))
                         (st/emit! (dwv/save-own-template (dwv/engine->template t (subs label 0 (min 80 (count label))))))
                         (reset! naming* false)))))]
    (if naming
      [:form {:class (stl/css :save-template) :on-submit on-save}
       [:> input* {:auto-focus true
                   :aria-label (tr "workspace.video.looks.template-name")
                   :placeholder (tr "workspace.video.looks.template-name")
                   :max-length 80
                   :default-value template-name
                   :on-change #(reset! name* (.. ^js % -target -value))}]
       [:div {:class (stl/css :save-actions)}
        [:> button* {:variant "ghost" :type "button" :on-click on-cancel}
         (tr "labels.cancel")]
        [:> button* {:variant "primary" :type "submit"}
         (tr "labels.save")]]]
      [:> button* {:variant "secondary"
                   :icon i/add
                   :class (stl/css :add-adjustment)
                   :disabled (not can-save)
                   :title (when-not can-save (tr "workspace.video.looks.save-template-hint"))
                   :data-testid "video-save-template"
                   :on-click on-start}
       (tr "workspace.video.looks.save-template")])))

(mf/defc templates-pane*
  "Title templates, placed at the playhead on free tracks; then your own,
  which you save from the timeline."
  [{:keys [clock doc selected bin on-edit]}]
  (let [own      (mf/deref own-templates-ref)
        filling* (mf/use-state nil)
        filling  (deref filling*)
        place
        (mf/use-fn
         (mf/deps on-edit)
         (fn [apply-fn]
           (let [added* (volatile! nil)]
             (on-edit (fn [doc]
                        (let [^js result (apply-fn doc)]
                          (vreset! added* (first (.-added result)))
                          (.-doc result))))
             (when-let [first-id @added*]
               (st/emit! (dwv/select-clip first-id))))))
        on-apply
        (mf/use-fn
         (mf/deps place clock)
         (fn [id]
           (place #(video/applyTemplate % #js {:templateId id
                                               :at (:t @clock)
                                               :newId dwv/new-clip-id}))))
        place-own
        (mf/use-fn
         (mf/deps place clock)
         (fn [template media]
           (place #(video/applyOwnTemplate % #js {:template (dwv/template->engine template)
                                                  :at (:t @clock)
                                                  :newId dwv/new-clip-id
                                                  :media media}))))
        ;; A template with media slots asks what fills them first.
        on-apply-own
        (mf/use-fn
         (mf/deps place-own)
         (fn [template]
           (if (some #(some? (:slot %)) (:clips template))
             (reset! filling* template)
             (place-own template #js []))))
        on-fill
        (mf/use-fn
         (mf/deps filling place-own)
         (fn [media]
           (place-own filling media)
           (reset! filling* nil)))
        on-cancel-fill
        (mf/use-fn #(reset! filling* nil))]
    [:div {:class (stl/css :pane :pane-with-action)}
     [:> save-template* {:doc doc :selected selected}]
     [:> hint* {} (tr "workspace.video.looks.templates-hint")]
     [:div {:class (stl/css :templates)}
      (when (seq own)
        [:section {:aria-label (tr "workspace.video.looks.own-templates")}
         [:> text* {:as "h3" :typography t/headline-small :class (stl/css :templates-title)}
          (tr "workspace.video.looks.own-templates")]
         [:ul {:class (stl/css :own-templates)}
          (for [{:keys [id name clips] :as template} own]
            [:li {:key (str id) :class (stl/css :own-template)}
             [:button {:type "button"
                       :class (stl/css :own-template-button)
                       :data-testid "video-own-template"
                       :on-click #(on-apply-own template)}
              [:> text* {:as "span" :typography t/body-medium :class (stl/css :tile-name)}
               name]
              [:> text* {:as "span" :typography t/body-small :class (stl/css :own-template-count)}
               (tr "workspace.video.looks.template-clips" (count clips))]]
             [:> icon-button* {:variant "ghost"
                               :icon i/remove
                               :aria-label (tr "workspace.video.looks.remove-template" name)
                               :on-click #(st/emit! (dwv/remove-own-template id))}]
             (when (= id (:id filling))
               [:> slot-form* {:template filling
                               :bin bin
                               :on-apply on-fill
                               :on-cancel on-cancel-fill}])])]])
      [:ul {:class (stl/css :template-list)}
       (for [^js template video/TEMPLATES]
         (let [id    (.-id template)
               label (template-name id)]
           [:li {:key id}
            [:button {:type "button"
                      :class (stl/css :template)
                      :aria-label label
                      :on-click #(on-apply id)}
             [:> template-preview* {:template template}]
             [:> text* {:as "span" :typography t/body-small :class (stl/css :tile-name)}
              label]]]))]]]))

;; --- Inspector

(mf/defc section*
  {::mf/private true}
  [{:keys [title children]}]
  [:section {:class (stl/css :section) :aria-label title}
   [:div {:class (stl/css :section-title)}
    [:> title-bar* {:collapsable false :title title}]]
   [:div {:class (stl/css :section-content)}
    children]])

(defn- transition-options
  []
  (into [{:id "none" :label (tr "workspace.video.looks.none")}]
        (map (fn [id] {:id id :label (transition-name id)}))
        transitions))

(mf/defc transition-row*
  {::mf/private true}
  [{:keys [^js clip side edit]}]
  (let [key      (if (= side "in") "transitionIn" "transitionOut")
        ^js tr*  (unchecked-get clip key)
        type     (or (some-> tr* .-type) "none")
        clip-id  (.-id clip)
        label    (if (= side "in")
                   (tr "workspace.video.inspector.transition-in")
                   (tr "workspace.video.inspector.transition-out"))]
    [:div {:class (stl/css :row)}
     [:> text* {:as "span" :typography t/body-small :class (stl/css :row-label)}
      label]
     [:div {:class (stl/css :row-select)}
      [:> select* {:key (dm/str clip-id side type)
                   :options (transition-options)
                   :aria-label label
                   :default-selected type
                   :on-change (fn [id]
                                (edit #(video/setTransition % clip-id side
                                                            (when (not= id "none") id))))}]]
     [:div {:class (stl/css :row-number)}
      [:> numeric-input* {:property (tr "workspace.video.inspector.transition-length")
                          :text-icon "s"
                          :disabled (nil? tr*)
                          :value (if tr* (seconds (.-duration tr*)) 0)
                          :min 0.1 :max 10 :step 0.1
                          :on-change (fn [v]
                                       (when (and tr* (number? v))
                                         (edit #(video/updateClip % clip-id
                                                                  (js-obj key #js {:type (.-type tr*)
                                                                                   :duration (video/toTicks v)})))))}]]]))

(mf/defc cut-row*
  "The transition on the cut from the clip before into this one."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [^js cut  (.-cutIn clip)
        type     (or (some-> cut .-type) "none")
        clip-id  (.-id clip)
        label    (tr "workspace.video.inspector.transition-cut")]
    [:div {:class (stl/css :row)}
     [:> text* {:as "span" :typography t/body-small :class (stl/css :row-label)}
      label]
     [:div {:class (stl/css :row-select)}
      [:> select* {:key (dm/str clip-id "cut" type)
                   :options (transition-options)
                   :aria-label label
                   :default-selected type
                   :data-testid "video-cut-transition"
                   :on-change (fn [id]
                                (edit #(video/setCutTransition % clip-id
                                                               (when (not= id "none") id))))}]]
     [:div {:class (stl/css :row-number)}
      [:> numeric-input* {:property (tr "workspace.video.inspector.transition-length")
                          :text-icon "s"
                          :disabled (nil? cut)
                          :value (if cut (seconds (.-duration cut)) 0)
                          :min 0.1 :max 10 :step 0.1
                          :on-change (fn [v]
                                       (when (and cut (number? v))
                                         (edit #(video/updateClip % clip-id
                                                                  #js {:cutIn #js {:type (.-type cut)
                                                                                   :duration (video/toTicks v)}}))))}]]]))

(mf/defc audio-cut-row*
  "The crossfade on the cut from the clip before into this audio clip:
  a cut transition whose type is not heard."
  {::mf/private true}
  [{:keys [^js clip edit]}]
  (let [^js cut  (.-cutIn clip)
        clip-id  (.-id clip)
        label    (tr "workspace.video.inspector.crossfade")
        on       (some? cut)]
    [:div {:class (stl/css :row)}
     [:> text* {:as "span" :typography t/body-small :class (stl/css :row-label)}
      label]
     [:div {:class (stl/css :row-select)}
      [:> select* {:key (dm/str clip-id "cross" on)
                   :options [{:id "none" :label (tr "workspace.video.looks.none")}
                             {:id "dissolve" :label (tr "workspace.video.looks.crossfade")}]
                   :aria-label label
                   :default-selected (if on "dissolve" "none")
                   :data-testid "video-crossfade"
                   :on-change (fn [id]
                                (edit #(video/setCutTransition % clip-id
                                                               (when (not= id "none") id))))}]]
     [:div {:class (stl/css :row-number)}
      [:> numeric-input* {:property (tr "workspace.video.inspector.transition-length")
                          :text-icon "s"
                          :disabled (not on)
                          :value (if on (seconds (.-duration cut)) 0)
                          :min 0.1 :max 10 :step 0.1
                          :on-change (fn [v]
                                       (when (and on (number? v))
                                         (edit #(video/updateClip % clip-id
                                                                  #js {:cutIn #js {:type (.-type cut)
                                                                                   :duration (video/toTicks v)}}))))}]]]))

(mf/defc text-motion-row*
  {::mf/private true}
  [{:keys [^js clip side edit]}]
  (let [key      (if (= side "in") "textIn" "textOut")
        ^js m    (unchecked-get clip key)
        type     (or (some-> m .-type) "none")
        clip-id  (.-id clip)
        label    (if (= side "in")
                   (tr "workspace.video.inspector.transition-in")
                   (tr "workspace.video.inspector.transition-out"))]
    [:div {:class (stl/css :row)}
     [:> text* {:as "span" :typography t/body-small :class (stl/css :row-label)}
      label]
     [:div {:class (stl/css :row-select)}
      [:> select* {:key (dm/str clip-id "text" side type)
                   :options (into [{:id "none" :label (tr "workspace.video.looks.none")}]
                                  (map (fn [id] {:id id :label (text-motion-name id)}))
                                  text-motions)
                   :aria-label (tr "workspace.video.inspector.text-motion-side" label)
                   :default-selected type
                   :on-change (fn [id]
                                (edit #(video/setTextMotion % clip-id side
                                                            (when (not= id "none") id))))}]]
     [:div {:class (stl/css :row-number)}
      [:> numeric-input* {:property (tr "workspace.video.inspector.transition-length")
                          :text-icon "s"
                          :disabled (nil? m)
                          :value (if m (seconds (.-duration m)) 0)
                          :min 0.1 :max 10 :step 0.1
                          :on-change (fn [v]
                                       (when (and m (number? v))
                                         (edit #(video/updateClip % clip-id
                                                                  (js-obj key #js {:type (.-type m)
                                                                                   :duration (video/toTicks v)})))))}]]]))

(mf/defc effect-row*
  {::mf/private true}
  [{:keys [^js effect index total ^js clip t edit]}]
  (let [clip-id (.-id clip)
        type  (.-type effect)
        label (effect-name type)
        on?   (not (false? (.-enabled effect)))
        change (fn [patch] (edit #(video/updateEffect % clip-id index patch)))]
    [:li {:class (stl/css-case :effect true :effect-off (not on?))}
     [:div {:class (stl/css :effect-switch)}
      [:> switch* {:key (dm/str type on?)
                   :label label
                   :default-checked on?
                   :on-change #(change #js {:enabled %})}]]
     [:div {:class (stl/css :row-number)}
      [:> anim-field* {:clip clip
                       :prop (video/effectProp type)
                       :label (tr "workspace.video.inspector.effect-amount")
                       :text-icon "%"
                       :to-ui #(js/Math.round (* 100 %))
                       :from-ui #(/ % 100)
                       :min 0 :max 100
                       :t t
                       :edit edit}]]
     [:div {:class (stl/css :effect-actions)}
      [:> icon-button* {:variant "ghost"
                        :icon i/arrow-up
                        :disabled (zero? index)
                        :aria-label (tr "workspace.video.inspector.move-up" label)
                        :on-click #(edit (fn [d] (video/moveEffect d clip-id index (dec index))))}]
      [:> icon-button* {:variant "ghost"
                        :icon i/arrow-down
                        :disabled (= index (dec total))
                        :aria-label (tr "workspace.video.inspector.move-down" label)
                        :on-click #(edit (fn [d] (video/moveEffect d clip-id index (inc index))))}]
      [:> icon-button* {:variant "ghost"
                        :icon i/remove
                        :aria-label (tr "workspace.video.inspector.remove-effect" label)
                        :on-click #(change nil)}]]]))

(mf/defc lut-section*
  "The clip's LUT: one of Ostrae's looks or an imported .cube file, and
  how strongly it shows."
  {::mf/private true}
  [{:keys [^js clip t edit]}]
  (let [clip-id   (.-id clip)
        ^js lut   (.-lut clip)
        custom?   (some? (some-> lut .-data))
        selected  (cond (nil? lut) "none" custom? "custom" :else (.-name lut))
        input-ref (mf/use-ref nil)
        options   (cond-> (into [{:id "none" :label (tr "workspace.video.looks.none")}]
                                (map (fn [id] {:id id :label (lut-look-name id)}))
                                video/LUT_LOOKS)
                    custom? (conj {:id "custom" :label (.-name lut)}))

        on-select
        (mf/use-fn
         (mf/deps edit clip-id custom?)
         (fn [id]
           (when (not= id "custom")
             (edit #(video/updateClip % clip-id
                                      #js {:lut (when (not= id "none")
                                                  #js {:name id :strength 1})})))))

        on-pick
        (mf/use-fn #(some-> (mf/ref-val input-ref) dom/click))

        on-file
        (mf/use-fn
         (mf/deps edit clip-id)
         (fn [^js event]
           (let [^js input (dom/get-target event)
                 ^js file  (aget (.-files input) 0)]
             (when file
               (-> (.text file)
                   (.then (fn [text]
                            (let [data (video/parseCube text)
                                  name (.replace (.-name file) #"\.cube$" "")]
                              (edit #(video/updateClip % clip-id
                                                       #js {:lut #js {:name name :strength 1
                                                                      :data data}})))))
                   (.catch (fn [_]
                             (st/emit! (ntf/error (tr "workspace.video.looks.lut-bad"
                                                      (.-name file))))))))
             (set! (.-value input) ""))))]
    [:> section* {:title (tr "workspace.video.inspector.lut")}
     [:div {:class (stl/css :row)}
      [:div {:class (stl/css :row-select :row-select-wide)}
       [:> select* {:key (dm/str clip-id selected)
                    :options options
                    :aria-label (tr "workspace.video.inspector.lut")
                    :default-selected selected
                    :data-testid "video-lut"
                    :on-change on-select}]]
      [:div {:class (stl/css :row-number)}
       (if lut
         [:> anim-field* {:clip clip :prop "lutStrength" :t t :edit edit
                          :label (tr "workspace.video.inspector.strength")
                          :text-icon "%"
                          :to-ui #(js/Math.round (* 100 %))
                          :from-ui #(/ % 100)
                          :min 0 :max 100}]
         [:> numeric-input* {:property (tr "workspace.video.inspector.strength")
                             :text-icon "%"
                             :disabled true
                             :value 0}])]]
     [:> button* {:variant "secondary" :on-click on-pick}
      (tr "workspace.video.looks.lut-import")]
     [:input {:ref input-ref
              :type "file"
              :accept ".cube"
              :class (stl/css :file-input)
              :tab-index -1
              :aria-hidden "true"
              :on-change on-file}]]))

(mf/defc looks-inspector*
  "The inspector's Effects tab: the selected clip's transitions, effect
  stack and filter."
  [{:keys [^js doc ^js clip t edit]}]
  (let [add-open*   (mf/use-state false)
        add-open    (deref add-open*)
        on-add-open (mf/use-fn #(reset! add-open* %))]
    (cond
      (nil? clip)
      [:div {:class (stl/css :inspector-empty)}
       [:> hint* {} (tr "workspace.video.looks.pick-clip-inspector")]]

      (= "audio" (.-kind clip))
      [:*
       (when (and doc (video/clipBefore doc (.-id clip)))
         [:> section* {:title (tr "workspace.video.inspector.transitions")}
          [:> audio-cut-row* {:clip clip :edit edit}]])
       [:div {:class (stl/css :inspector-empty)}
        [:> hint* {} (tr "workspace.video.looks.no-picture")]]]

      :else
      (let [clip-id   (.-id clip)
            stack     (vec (some-> (.-effects clip) array-seq))
            has       (into #{} (map #(.-type ^js %)) stack)
            missing   (remove has effects)
            ^js filt  (.-filter clip)
            filter-id (or (some-> filt .-name) "none")]
        [:*
         [:> section* {:title (tr "workspace.video.inspector.transitions")}
          (when (and doc (video/clipBefore doc clip-id))
            [:> cut-row* {:clip clip :edit edit}])
          [:> transition-row* {:clip clip :side "in" :edit edit}]
          [:> transition-row* {:clip clip :side "out" :edit edit}]]

         (when (= "text" (.-kind clip))
           [:> section* {:title (tr "workspace.video.inspector.text-motion")}
            [:> text-motion-row* {:clip clip :side "in" :edit edit}]
            [:> text-motion-row* {:clip clip :side "out" :edit edit}]])

         [:> section* {:title (tr "workspace.video.inspector.effect-stack")}
          (if (empty? stack)
            [:> hint* {} (tr "workspace.video.inspector.no-effects")]
            [:ul {:class (stl/css :effects)}
             (for [[idx ^js effect] (map-indexed vector stack)]
               [:> effect-row* {:key (dm/str (.-type effect))
                                :effect effect
                                :index idx
                                :total (count stack)
                                :clip clip
                                :t t
                                :edit edit}])])
          (when (seq missing)
            [:> menu* {:placement "bottom start"
                       :is-open add-open
                       :on-open-change on-add-open
                       :trigger (mf/html
                                 [:> button* {:variant "secondary"
                                              :icon i/add
                                              :class (stl/css :add-effect)
                                              :aria-expanded add-open
                                              :on-click #(swap! add-open* not)}
                                  (tr "workspace.video.inspector.add-effect")])}
             (for [id missing]
               [:> menu-item* {:key id
                               :id id
                               :on-action #(edit (look-edit "effect" id clip-id nil))}
                (effect-name id)])])]

         [:> section* {:title (tr "workspace.video.inspector.filter")}
          [:div {:class (stl/css :row)}
           [:div {:class (stl/css :row-select :row-select-wide)}
            [:> select* {:key (dm/str clip-id filter-id)
                         :options (into [{:id "none" :label (tr "workspace.video.looks.none")}]
                                        (map (fn [id] {:id id :label (filter-name id)}))
                                        filters)
                         :aria-label (tr "workspace.video.inspector.filter")
                         :default-selected filter-id
                         :on-change #(edit (fn [d] (set-filter d clip-id %)))}]]
           [:div {:class (stl/css :row-number)}
            (if filt
              [:> anim-field* {:clip clip :prop "filterStrength" :t t :edit edit
                               :label (tr "workspace.video.inspector.strength")
                               :text-icon "%"
                               :to-ui #(js/Math.round (* 100 %))
                               :from-ui #(/ % 100)
                               :min 0 :max 100}]
              [:> numeric-input* {:property (tr "workspace.video.inspector.strength")
                                  :text-icon "%"
                                  :disabled true
                                  :value 0}])]]]

         [:> lut-section* {:clip clip :t t :edit edit}]

         [:> color/color-inspector* {:clip clip :t t :edit edit}]]))))
