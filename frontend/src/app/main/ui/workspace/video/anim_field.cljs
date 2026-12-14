;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.anim-field
  "A number that can change over a clip, with the diamond that keys it
  at the playhead. The clip inspector and its Effects tab both use it."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.main.ui.ds.controls.numeric-input :refer [numeric-input*]]
   [app.util.i18n :refer [tr]]
   [rumext.v2 :as mf]))

(defn- round2 [v] (/ (js/Math.round (* 100 v)) 100))

(defn keys-at
  "The keys of `clip` at timeline time `t`, as [prop key] pairs."
  [^js clip t]
  (let [local (- t (.-start clip))]
    (for [[prop keys] (some-> (.-keyframes clip) js/Object.entries)
          ^js key keys
          :when (= local (.-t key))]
      [prop key])))

(defn- nested-prop?
  "Whether `prop` lives in an effect, the grade, a wheel, a curve, the
  filter, the chroma key or the EQ, which setValueAt sets."
  [prop]
  (let [^js spec (unchecked-get video/ANIMATABLE prop)]
    (boolean (or (.-effect spec) (.-grade spec) (.-filter spec)
                 (.-wheel spec) (.-points spec) (.-chroma spec)
                 (.-eq spec)))))

(defn- value-patch
  "The updateClip patch that sets `prop` to `v`."
  [^js clip prop v]
  (if-let [mask-key (.-mask (unchecked-get video/ANIMATABLE prop))]
    #js {:mask (js/Object.assign #js {} (.-mask clip) (js-obj mask-key v))}
    (js-obj prop v)))

(defn set-values-at
  "The engine edit setting each [prop value] of `pairs` on clip `id` at
  `t`: a key where the value moves, its plain value where not."
  [id t pairs]
  (fn [doc]
    (reduce (fn [doc [prop v]] (video/setValueAt doc id prop v t)) doc pairs)))

(mf/defc key-diamond*
  "The diamond that keys `props` of `clip` together at the playhead:
  filled where they have a key there, coloured where they move. A click
  adds a key for each, or removes theirs."
  [{:keys [^js clip props label t edit]}]
  (let [id       (.-id clip)
        moving?  (some #(video/isAnimated clip %) props)
        here     (into #{} (map first) (keys-at clip t))
        key-here (some #(contains? here %) props)

        on-key
        (mf/use-fn
         (mf/deps edit id props t key-here)
         (fn []
           (edit (fn [doc]
                   (reduce (fn [doc prop]
                             (if key-here
                               (video/removeKeyframe doc id prop t)
                               (video/setKeyframe doc id prop t)))
                           doc
                           props)))))]
    [:button {:type "button"
              :class (stl/css-case :key-button true
                                   :key-moving moving?
                                   :key-here key-here)
              :aria-pressed (boolean key-here)
              :title (if key-here
                       (tr "workspace.video.keyframes.remove")
                       (tr "workspace.video.keyframes.add"))
              :aria-label (if key-here
                            (tr "workspace.video.keyframes.remove-of" label)
                            (tr "workspace.video.keyframes.add-of" label))
              :on-click on-key}
     [:span {:class (stl/css :diamond)}]]))

(mf/defc anim-field*
  "A number that can change over the clip: the value at the playhead,
  and a diamond that adds or removes a keyframe there."
  [{:keys [^js clip prop label text-icon to-ui from-ui min max step t edit]}]
  (let [to-ui    (or to-ui round2)
        from-ui  (or from-ui identity)
        id       (.-id clip)
        value    (video/valueAt clip prop t)

        on-change
        (mf/use-fn
         (mf/deps edit clip prop t from-ui)
         (fn [v]
           (when (number? v)
             (edit (if (nested-prop? prop)
                     (set-values-at id t [[prop (from-ui v)]])
                     #(video/updateClipAt % id (value-patch clip prop (from-ui v)) t))))))]
    [:div {:class (stl/css :field :anim-field)}
     [:> numeric-input* {:property label
                         :text-icon text-icon
                         :value (to-ui value)
                         :min min
                         :max max
                         :step step
                         :on-change on-change}]
     [:> key-diamond* {:clip clip :props [prop] :label label :t t :edit edit}]]))
