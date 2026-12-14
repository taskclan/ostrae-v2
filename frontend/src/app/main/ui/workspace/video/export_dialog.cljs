;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.ui.workspace.video.export-dialog
  "Export a video page to a file in the browser: pick the picture size,
  frame rate, quality and stretch, or the sound alone; watch it render;
  the file downloads when done. The engine's `exportPlan` works out the
  numbers the dialog shows, and `exportMp4` renders with the same
  compositor as the preview.

  It can also render on the server: the exporter runs the same export
  in a browser of its own, keeps the file as a media object of the file
  and the dialog puts it in the media bin and downloads it. The editor
  stays free meanwhile, and the file is kept even if the page closes
  first, though it then does not reach the bin."
  (:require-macros [app.main.style :as stl])
  (:require
   ["@penpot/video" :as video]
   [app.main.data.workspace.video :as dwv]
   [app.main.repo :as rp]
   [app.main.store :as st]
   [app.main.ui.ds.buttons.button :refer [button*]]
   [app.main.ui.ds.controls.select :refer [select*]]
   [app.main.ui.ds.foundations.typography :as t]
   [app.main.ui.ds.foundations.typography.text :refer [text*]]
   [app.main.ui.ds.layout.modal :refer [modal* modal-header* modal-content* modal-footer*]]
   [app.util.dom :as dom]
   [app.util.i18n :refer [tr]]
   [beicon.v2.core :as rx]
   [cuerdas.core :as str]
   [rumext.v2 :as mf]))

(defn- format-bytes
  [n]
  (cond
    (>= n 1e9) (str (.toFixed (/ n 1e9) 1) " GB")
    (>= n 1e6) (str (.toFixed (/ n 1e6) 1) " MB")
    :else      (str (max 1 (js/Math.round (/ n 1e3))) " KB")))

(defn- format-seconds
  [s]
  (let [s (js/Math.max 0 (js/Math.round s))
        m (js/Math.floor (/ s 60))]
    (if (pos? m)
      (str m ":" (.padStart (str (mod s 60)) 2 "0"))
      (str s " s"))))

(defn- base-name
  "A file name without extension from the page name, safe on every
  system."
  [page-name]
  (let [base (-> (or page-name "")
                 (str/replace #"[\\/:*?\"<>|]+" " ")
                 (str/trim))]
    (if (str/blank? base) "video" base)))

(defn- file-name
  [page-name ext]
  (str (base-name page-name) "." ext))

(defn- rate-of [^js fps] (/ (.-num fps) (.-den fps)))

(defn- range-of
  "The `[start end]` ticks of the stretch `kind`, or nil for the whole
  video."
  [^js doc kind selected t]
  (case kind
    "clip"     (when-let [found (and selected (video/findClip doc selected))]
                 (let [^js clip (.-clip found)]
                   [(.-start clip) (+ (.-start clip) (.-duration clip))]))
    "playhead" [t (video/duration doc)]
    nil))

(defn- options->js
  [^js doc {:keys [kind size rate quality stretch]} selected t]
  (let [[start end] (range-of doc stretch selected t)]
    (cond-> #js {:quality quality
                 :video (not= kind "sound")}
      (not= size "own") (doto (unchecked-set "size" (js/parseInt size 10)))
      (not= (js/Number rate) (rate-of (.-fps doc)))
      (doto (unchecked-set "fps" #js {:num (js/parseInt rate 10) :den 1}))
      start (doto (unchecked-set "start" start)
              (unchecked-set "end" end)))))

(defn- missing-media
  "Media of the video's clips that have not opened yet."
  [^js doc]
  (->> (.-tracks doc)
       (mapcat #(.-clips ^js %))
       (keep #(.-mediaId ^js %))
       (distinct)
       (remove dwv/get-source)
       (vec)))

(mf/defc setup*
  {::mf/private true}
  [{:keys [^js doc options selected t on-change]}]
  (let [{:keys [kind size rate quality stretch where]} options
        sound?  (= kind "sound")
        own-w   (.-width doc)
        own-h   (.-height doc)

        size-label
        (fn [short]
          (let [^js s (video/exportSize doc short)]
            (str (.-width s) " × " (.-height s))))

        size-options
        (mf/with-memo [own-w own-h]
          (into [{:id "own" :label (tr "workspace.video.export.size-own" (size-label nil))}]
                (map (fn [short]
                       {:id (str short) :label (str short "p · " (size-label short))}))
                video/EXPORT_SIZES))

        rate-options
        (mf/with-memo [doc]
          (let [own (rate-of (.-fps doc))]
            (->> (cons own video/EXPORT_RATES)
                 (distinct)
                 (sort)
                 (mapv (fn [r]
                         {:id (str r)
                          :label (if (= r own)
                                   (tr "workspace.video.export.rate-own" (str r))
                                   (tr "workspace.video.export.rate" (str r)))})))))

        stretch-options
        (cond-> [{:id "all" :label (tr "workspace.video.export.stretch-all")}
                 {:id "playhead" :label (tr "workspace.video.export.stretch-playhead")}]
          selected (conj {:id "clip" :label (tr "workspace.video.export.stretch-clip")}))

        ^js plan
        (try
          (video/exportPlan doc (options->js doc options selected t))
          (catch :default _ nil))

        set-opt (fn [k] (fn [v] (on-change (assoc options k v))))]

    [:div {:class (stl/css :form)}
     [:label {:class (stl/css :field)}
      [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
       (tr "workspace.video.export.where")]
      [:> select* {:options [{:id "browser" :label (tr "workspace.video.export.where-browser")}
                             {:id "server" :label (tr "workspace.video.export.where-server")}]
                   :default-selected where
                   :aria-label (tr "workspace.video.export.where")
                   :on-change (set-opt :where)}]]
     [:label {:class (stl/css :field)}
      [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
       (tr "workspace.video.export.kind")]
      [:> select* {:options [{:id "video" :label (tr "workspace.video.export.kind-video")}
                             {:id "sound" :label (tr "workspace.video.export.kind-sound")}]
                   :default-selected kind
                   :aria-label (tr "workspace.video.export.kind")
                   :on-change (set-opt :kind)}]]
     (when-not sound?
       [:*
        [:label {:class (stl/css :field)}
         [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
          (tr "workspace.video.export.size")]
         [:> select* {:options size-options
                      :default-selected size
                      :aria-label (tr "workspace.video.export.size")
                      :on-change (set-opt :size)}]]
        [:label {:class (stl/css :field)}
         [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
          (tr "workspace.video.export.rate-label")]
         [:> select* {:options rate-options
                      :default-selected rate
                      :aria-label (tr "workspace.video.export.rate-label")
                      :on-change (set-opt :rate)}]]])
     [:label {:class (stl/css :field)}
      [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
       (tr "workspace.video.export.quality")]
      [:> select* {:options [{:id "low" :label (tr "workspace.video.export.quality-low")}
                             {:id "medium" :label (tr "workspace.video.export.quality-medium")}
                             {:id "high" :label (tr "workspace.video.export.quality-high")}]
                   :default-selected quality
                   :aria-label (tr "workspace.video.export.quality")
                   :on-change (set-opt :quality)}]]
     [:label {:class (stl/css :field)}
      [:> text* {:as "span" :typography t/body-small :class (stl/css :label)}
       (tr "workspace.video.export.stretch")]
      [:> select* {:key (str (boolean selected))
                   :options stretch-options
                   :default-selected stretch
                   :aria-label (tr "workspace.video.export.stretch")
                   :on-change (set-opt :stretch)}]]
     [:> text* {:as "p" :typography t/body-small :class (stl/css :summary)
                :data-testid "video-export-summary"}
      (if plan
        (tr "workspace.video.export.summary"
            (format-seconds (.-seconds plan))
            (format-bytes (.-estimatedBytes plan)))
        (tr "workspace.video.export.nothing"))]]))

(mf/defc progress*
  {::mf/private true}
  [{:keys [share started]}]
  (let [elapsed (/ (- (js/performance.now) started) 1000)
        left    (when (> share 0.02) (* elapsed (/ (- 1 share) share)))
        pct     (js/Math.floor (* 100 share))]
    [:div {:class (stl/css :progress-box)}
     [:div {:class (stl/css :bar)
            :role "progressbar"
            :aria-label (tr "workspace.video.export.rendering")
            :aria-valuemin 0
            :aria-valuemax 100
            :aria-valuenow pct}
      [:div {:class (stl/css :bar-fill)
             :style #js {:inlineSize (str pct "%")}}]]
     [:> text* {:as "p" :typography t/body-small :class (stl/css :summary)}
      (if left
        (tr "workspace.video.export.progress" (str pct "%") (format-seconds left))
        (tr "workspace.video.export.starting"))]]))

(def ^:private default-options
  {:where "browser" :kind "video" :size "own" :quality "medium" :stretch "all"})

(mf/defc export-dialog*
  "The export dialog. `on-close` hides it; it cannot close while
  rendering except by cancelling."
  [{:keys [^js doc file-id page-id page-name selected ^js player on-close]}]
  (let [own-rate (str (rate-of (.-fps doc)))
        options* (mf/use-state #(assoc default-options :rate own-rate))
        options  (deref options*)
        ;; :setup, then {:running share started}, then :done or :error.
        state*   (mf/use-state {:step :setup})
        state    (deref state*)
        abort-ref (mf/use-ref nil)
        ;; The server export's subscription and job id.
        server-ref (mf/use-ref nil)
        t        (if player (video/snapToFrame (.-t player) (.-fps doc)) 0)
        server?  (= "server" (:where options))
        missing  (when-not server? (missing-media doc))
        running? (= :running (:step state))

        on-progress
        (mf/use-fn
         (fn [share]
           (swap! state* (fn [s]
                           (if (= :running (:step s))
                             (assoc s :share share)
                             s)))))

        on-server-export
        (mf/use-fn
         (mf/deps doc options selected t page-name file-id page-id)
         (fn []
           (let [started (js/performance.now)
                 opts    (options->js doc options selected t)
                 subs    (->> (dwv/export-on-server
                               {:file-id file-id
                                :page-id page-id
                                :name (base-name page-name)
                                :options (js/JSON.stringify opts)
                                :on-job #(swap! (mf/ref-val server-ref) assoc :job-id %)
                                :on-progress on-progress})
                              (rx/subs!
                               (fn [{:keys [media] :as result}]
                                 (st/emit! (dwv/place-job-media result))
                                 (dom/trigger-download-uri (:name media) (:mtype media)
                                                           (dwv/media-url media))
                                 (reset! state* {:step :done
                                                 :name (:name media)
                                                 :media media
                                                 :stats #js {:bytes (or (:size media) 0)
                                                             :elapsed (/ (- (js/performance.now) started)
                                                                         1000)}}))
                               (fn [cause]
                                 (if (= :export-cancelled (:type (ex-data cause)))
                                   (reset! state* {:step :setup})
                                   (reset! state* {:step :error
                                                   :message (ex-message cause)})))))]
             (mf/set-ref-val! server-ref (atom {:subs subs}))
             (reset! state* {:step :running :share 0 :started started :server true}))))

        on-export
        (mf/use-fn
         (mf/deps doc options selected t page-name on-server-export)
         (fn []
           (when player (.pause player))
           (if (= "server" (:where options))
             (on-server-export)
             (let [controller (js/AbortController.)
                   started    (js/performance.now)
                   ^js opts   (options->js doc options selected t)
                   sound?     (= "sound" (:kind options))
                   name       (file-name page-name (if sound? "m4a" "mp4"))]
               (mf/set-ref-val! abort-ref controller)
               (set! (.-signal opts) (.-signal controller))
               ;; Progress comes often; keep the dialog's renders few.
               (set! (.-onProgress opts) on-progress)
               (reset! state* {:step :running :share 0 :started started})
               (-> (video/exportMp4 doc dwv/get-source opts)
                   (.then (fn [^js result]
                            (let [^js blob (.-blob result)]
                              (dom/trigger-download name blob)
                              (reset! state* {:step :done
                                              :name name
                                              :blob blob
                                              :stats (.-stats result)}))))
                   (.catch (fn [^js err]
                             (if (= "AbortError" (.-name err))
                               (reset! state* {:step :setup})
                               (reset! state* {:step :error
                                               :message (.-message err)})))))))))

        on-cancel
        (mf/use-fn
         (fn []
           (some-> (mf/ref-val abort-ref) (.abort))
           (when-let [{:keys [job-id]} (some-> (mf/ref-val server-ref) deref)]
             (when job-id
               (->> (rp/cmd! :cancel-export-job {:job-id job-id})
                    (rx/subs! (constantly nil) (constantly nil)))))))

        on-download
        (mf/use-fn
         (mf/deps state)
         (fn []
           (if-let [media (:media state)]
             (dom/trigger-download-uri (:name media) (:mtype media) (dwv/media-url media))
             (dom/trigger-download (:name state) (:blob state)))))

        on-open-change
        (mf/use-fn
         (mf/deps running? on-close)
         (fn [open?]
           (when (and (not open?) (not running?))
             (on-close))))]

    ;; Leaving the page mid-export stops one in this browser; one on
    ;; the server goes on, but its file no longer reaches the bin.
    (mf/with-effect []
      (fn []
        (some-> (mf/ref-val abort-ref) (.abort))
        (some-> (mf/ref-val server-ref) deref :subs rx/dispose!)))

    [:> modal* {:is-open true
                :on-open-change on-open-change
                :is-dismissable (not running?)
                :hide-close running?
                :size "small"
                :class (stl/css :dialog)}
     [:> modal-header* {:title (tr "workspace.video.export.title")}]
     [:> modal-content* {}
      (case (:step state)
        :setup
        [:*
         [:> setup* {:doc doc
                     :options options
                     :selected selected
                     :t t
                     :on-change #(reset! options* %)}]
         (when (seq missing)
           [:> text* {:as "p" :typography t/body-small :class (stl/css :warning)}
            (tr "workspace.video.export.waiting" (count missing))])]

        :running
        [:*
         [:> progress* {:share (:share state) :started (:started state)}]
         (when (:server state)
           [:> text* {:as "p" :typography t/body-small :class (stl/css :summary)}
            (tr "workspace.video.export.server-note")])]

        :done
        (let [^js stats (:stats state)]
          [:> text* {:as "p" :typography t/body-medium :class (stl/css :summary)
                     :data-testid "video-export-done"}
           (tr "workspace.video.export.done"
               (:name state)
               (format-bytes (.-bytes stats))
               (format-seconds (.-elapsed stats)))])

        :error
        [:> text* {:as "p" :typography t/body-medium :class (stl/css :warning)
                   :role "alert"}
         (tr "workspace.video.export.failed" (:message state))])]
     [:> modal-footer* {}
      (case (:step state)
        :setup
        [:*
         [:> button* {:variant "secondary" :on-click on-close}
          (tr "labels.cancel")]
         [:> button* {:variant "primary"
                      :disabled (boolean (seq missing))
                      :on-click on-export}
          (tr "workspace.video.export.start")]]

        :running
        [:> button* {:variant "secondary" :on-click on-cancel}
         (tr "workspace.video.export.stop")]

        :done
        [:*
         [:> button* {:variant "secondary" :on-click on-download}
          (tr "workspace.video.export.download-again")]
         [:> button* {:variant "primary" :on-click on-close}
          (tr "labels.close")]]

        :error
        [:*
         [:> button* {:variant "secondary" :on-click on-close}
          (tr "labels.close")]
         [:> button* {:variant "primary"
                      :on-click #(reset! state* {:step :setup})}
          (tr "workspace.video.export.back")]])]]))
