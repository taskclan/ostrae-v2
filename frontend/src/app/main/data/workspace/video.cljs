;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.data.workspace.video
  "Video pages: the bridge between the `@penpot/video` engine, which
  edits a timeline as plain JS data, and the page's `:timeline`, which
  goes through changes, undo and collaboration like any other edit.

  The engine never owns the document. A screen reads the page's
  timeline with `timeline->engine`, applies one of the engine's pure
  edits to it and hands the result to `update-timeline`, which commits
  only what differs."
  (:require
   ["@penpot/video" :as video]
   [app.common.data :as d]
   [app.common.exceptions :as ex]
   [app.common.files.changes-builder :as pcb]
   [app.common.files.helpers :as cfh]
   [app.common.media :as cm]
   [app.common.types.page :as ctp]
   [app.common.types.video :as ctvd]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.main.data.changes :as dch]
   [app.main.data.common :as dcm]
   [app.main.data.helpers :as dsh]
   [app.main.data.profile :as du]
   [app.main.data.uploads :as uploads]
   [app.main.data.video-timeline :as vtl]
   [app.main.data.workspace.pages :as dwpg]
   [app.main.features :as features]
   [app.main.fonts :as fonts]
   [app.main.repo :as rp]
   [beicon.v2.core :as rx]
   [okulary.core :as l]
   [potok.v2.core :as ptk]))

;; --- Converting between the page and the engine
;;
;; See `app.main.data.video-timeline`, kept apart for the render page.

(def template->engine vtl/template->engine)
(def engine->template vtl/engine->template)
(def timeline->engine vtl/timeline->engine)
(def engine->timeline vtl/engine->timeline)

(defn save-own-template
  "Keeps `template` (see `engine->template`) first among your own,
  dropping the oldest past the limit."
  [template]
  (ptk/reify ::save-own-template
    ptk/WatchEvent
    (watch [_ state _]
      (let [current (get-in state [:profile :props :video-templates] [])]
        (rx/of (du/update-profile-props
                {:video-templates (->> (cons template current)
                                       (take ctvd/max-templates)
                                       (vec))}))))))

(defn remove-own-template
  [template-id]
  (ptk/reify ::remove-own-template
    ptk/WatchEvent
    (watch [_ state _]
      (let [current (get-in state [:profile :props :video-templates] [])]
        (rx/of (du/update-profile-props
                {:video-templates (filterv #(not= template-id (:id %)) current)}))))))

(defn new-clip-id
  "A clip id for the engine's edits, which take ids from the caller."
  []
  (str (uuid/next)))

;; --- Selection

(defn select-clip
  "Selects a clip of the video page being edited, or none with nil."
  [clip-id]
  (ptk/reify ::select-clip
    ptk/UpdateEvent
    (update [_ state]
      (assoc-in state [:workspace-video :selected] clip-id))))

;; --- Changes

(defn timeline-changes
  "The changes that turn `page`'s timeline into `timeline` (nil removes
  it), with their undo."
  [origin page timeline]
  (-> (pcb/empty-changes origin (:id page))
      (pcb/with-page page)
      (pcb/set-video-timeline timeline)))

(defn create-video-page
  "Adds a page that is a video, empty, 1280x720 at 30 fps."
  [{:keys [page-id file-id]}]
  (let [id (or page-id (uuid/next))]
    (ptk/reify ::create-video-page
      ptk/WatchEvent
      (watch [it state _]
        (let [pages   (:pages-index (dsh/lookup-file-data state))
              name    (cfh/generate-unique-name "Video" (cfh/get-used-names pages)
                                                :immediate-suffix? true)
              page    (ctp/make-empty-page {:id id :name name})
              changes (-> (pcb/empty-changes it)
                          (pcb/add-page page)
                          (pcb/with-page page)
                          (pcb/set-video-timeline (ctvd/default-timeline)))]
          (rx/concat
           (rx/of (dch/commit-changes changes))
           (if (features/active-feature? state "render-wasm/v1")
             (rx/of (dwpg/update-page-root file-id id))
             (rx/empty))))))))

(defn create-video-page-and-open
  "Adds a video page from the sitemap and opens it."
  [{:keys [file-id]}]
  (let [id (uuid/next)]
    (ptk/reify ::create-video-page-and-open
      ptk/WatchEvent
      (watch [_ _ _]
        (rx/of (create-video-page {:page-id id :file-id file-id})
               :interrupt
               (dcm/go-to-workspace :file-id file-id :page-id id))))))

(defn page-timeline
  "The timeline to commit for the engine document `doc` on `page`: the
  engine's tracks and clips, with the page's media bin, which the
  engine knows nothing of."
  [page ^js doc]
  (let [media (get-in page [:timeline :media])]
    (cond-> (engine->timeline doc)
      (some? media) (assoc :media media))))

(defn update-timeline
  "Commits the engine document `doc` as the timeline of the page
  `page-id`. Commits nothing when nothing changed, so an edit the
  engine refused leaves no undo step."
  [page-id ^js doc]
  (ptk/reify ::update-timeline
    ptk/WatchEvent
    (watch [it state _]
      (let [page    (dsh/lookup-page state page-id)
            changes (timeline-changes it page (page-timeline page doc))]
        (if (and (ctvd/video-page? page)
                 (seq (:redo-changes changes)))
          (rx/of (dch/commit-changes changes))
          (rx/empty))))))

;; --- Media bin

(defn add-to-bin
  "Puts an uploaded video in the media bin of the page `page-id`."
  [page-id {:keys [id] :as media}]
  (ptk/reify ::add-to-bin
    ptk/WatchEvent
    (watch [it state _]
      (let [page (dsh/lookup-page state page-id)]
        (if (ctvd/video-page? page)
          (rx/of (dch/commit-changes
                  (timeline-changes it page (assoc-in (:timeline page) [:media id] media))))
          (rx/empty))))))

(defn remove-from-bin
  "Takes a video out of the media bin, with every clip that plays it."
  [page-id media-id]
  (ptk/reify ::remove-from-bin
    ptk/WatchEvent
    (watch [it state _]
      (let [page     (dsh/lookup-page state page-id)
            timeline (-> (:timeline page)
                         (update :media dissoc media-id)
                         (update :clips #(into {} (remove (fn [[_ c]] (= media-id (:media-id c)))) %)))]
        (if (ctvd/video-page? page)
          (rx/of (dch/commit-changes (timeline-changes it page timeline)))
          (rx/empty))))))

(defn bin-entry
  "The media bin entry for a media object and the engine media opened
  from the same file."
  [mobj ^js source]
  {:id (:id mobj)
   :name (:name mobj)
   :mtype (:mtype mobj)
   :width (:width mobj)
   :height (:height mobj)
   :duration (.-duration source)})

(defn bin->engine
  "A bin entry as the media the engine's `addVideoClip` takes; `image`
  marks a still."
  [{:keys [id name duration] :as entry}]
  #js {:id (str id) :name name :duration duration
       :image (contains? cm/editor-image-types (:mtype entry))})

;; --- Playhead

;; Where the open video editor's playhead is, and whether it plays. The
;; editor writes it; the inspector reads it to show and set keyframed
;; values. Outside React state, so a playing video only re-renders what
;; shows the time.
(defonce playhead (l/atom {:t 0 :playing false}))

;; The open editor's engine Player, or nil.
(defonce current-player (atom nil))

(defn seek
  "Moves the open editor's playhead to `t` ticks."
  [t]
  (when-let [^js player @current-player]
    (.seek player t)))

;; --- Opened media

;; Engine media by media object id (string), opened once per browser
;; session and shared by every video page: the player asks for them
;; synchronously. A value is engine media, `:loading` or `:failed`.
(defonce ^:private sources (l/atom {}))

(defn source-ref
  "A ref to the opened media of `id` (or its state while it opens), to
  re-render what shows it once it opens."
  [id]
  (l/derived #(get % (str id)) sources))

(defn get-source
  [id]
  (let [v (get @sources (str id))]
    (when (object? v) v)))

(defn source-state
  "`:ready`, `:loading`, `:failed` or nil for a media object id."
  [id]
  (let [v (get @sources (str id))]
    (cond (object? v) :ready
          (keyword? v) v)))

(defn put-source
  "Keeps the opened media `source` of the media object `id`, so the
  player need not download it again."
  [id ^js source]
  (swap! sources assoc (str id) source))

(defn load-sources
  "Opens every entry of `bin` not opened yet, downloading it from the
  server. Calls `on-change` each time one opens or fails."
  [bin on-change]
  (doseq [{:keys [id name]} bin
          :let [k (str id)]
          :when (nil? (get @sources k))]
    (swap! sources assoc k :loading)
    (-> (js/fetch (cf/resolve-file-media {:id id}) #js {:credentials "include"})
        (.then (fn [^js response]
                 (if (.-ok response)
                   (.blob response)
                   (throw (js/Error. (str "HTTP " (.-status response)))))))
        (.then (fn [blob] (video/openMedia blob #js {:id k :name name})))
        (.then (fn [^js source] (swap! sources assoc k source)))
        (.catch (fn [cause]
                  (js/console.error "video: cannot open media" k cause)
                  (swap! sources assoc k :failed)))
        (.finally on-change))))

;; --- Fonts

(def ^:private builtin-families
  "Families the app always has: its own UI font and the bundled one."
  #{"worksans" "sourcesanspro"})

(def ^:private suggested-families
  "Google fonts offered for titles when the Google provider is on."
  ["Roboto" "Open Sans" "Montserrat" "Lato" "Poppins" "Oswald"
   "Bebas Neue" "Playfair Display" "Merriweather" "Anton"])

(defn get-title-fonts
  "The fonts a title can use, as `{:family :name}`: the built-in ones,
  the team's own, and a short list of Google fonts if there are any."
  []
  (let [db      (vals @fonts/fontsdb)
        own     (->> db
                     (filter #(= :custom (:backend %)))
                     (sort-by :name))
        google  (keep #(fonts/find-font-family %) suggested-families)]
    (into [{:family "worksans" :name "Work Sans"}
           {:family "sourcesanspro" :name "Source Sans Pro"}]
          (comp (map #(select-keys % [:family :name]))
                (distinct))
          (concat own google))))

(defn load-title-font
  "Makes `family` drawable on a canvas. Resolves once its glyphs can be
  drawn in `weight` and `italic`, or at once for a family Ostrae does not
  know."
  [family weight italic]
  (let [font (when-not (builtin-families family)
               (fonts/find-font-family family))
        spec (str (if italic "italic " "") weight " 40px \"" family "\"")]
    (-> (if font
          (fonts/ensure-loaded! (:id font))
          (js/Promise.resolve nil))
        (.then #(.load (.-fonts js/document) spec))
        (.catch (fn [cause]
                  (js/console.warn "video: cannot load font" family cause))))))

;; --- Media

(defn media-url
  "Where the browser fetches a video file media object."
  [mobj]
  (cf/resolve-file-media mobj))

(defn upload-limit?
  "Whether an upload failed because the profile has too many unfinished
  uploads open."
  [cause]
  (= :max-quote-reached (:code (ex-data cause))))

(defn audio-media?
  "Whether a bin entry is a sound file, with no picture."
  [{:keys [mtype]}]
  (contains? cm/audio-types mtype))

(defn image-media?
  "Whether a bin entry is a still image, which goes on as a sticker."
  [{:keys [mtype]}]
  (contains? cm/editor-image-types mtype))

(defn upload-video
  "Opens `blob` to read its picture size, uploads it in chunks and makes
  it a media object of `file-id`. Takes videos, sound files and images. Emits
  `{:media <media object> :source <the opened engine media>}`; the
  source plays at once, before any download."
  [{:keys [file-id blob name is-local on-progress] :or {is-local true}}]
  (let [mtype (cm/editor-media-type (.-type blob))]
    (if-not (contains? cm/editor-media-types mtype)
      (rx/throw (ex/error :type :validation
                          :code :media-type-not-allowed
                          :hint (str "not a supported video, sound or image: " mtype)))
      (->> (rx/from (video/openMedia blob #js {:id (str (uuid/next)) :name name}))
           (rx/mapcat
            (fn [^js source]
              (->> (uploads/upload-blob-chunked blob :on-progress on-progress)
                   (rx/mapcat
                    (fn [{:keys [session-id]}]
                      (rp/cmd! :assemble-file-video-object
                               {:session-id session-id
                                :file-id file-id
                                :is-local is-local
                                :name name
                                :mtype mtype
                                ;; A sound has no picture: 0 by 0.
                                :width (max 1 (d/nilv (.-width source) 1))
                                :height (max 1 (d/nilv (.-height source) 1))})))
                   (rx/map (fn [mobj] {:media mobj :source source})))))))))

;; --- Speech to text

(defn transcribe-clip
  "Sends the sound `clip` plays from its opened media to the server's
  speech to text. Emits `{:words <js array of {text start end}>
  :offset <seconds>}`, word times counted from `offset` in the media."
  [file-id ^js clip]
  (let [^js source (get-source (.-mediaId clip))
        buffer     (some-> source .-audioBuffer)]
    (if-not buffer
      (rx/throw (ex/error :type :validation
                          :code :no-sound
                          :hint "the clip's media has no sound or is not open"))
      (let [^js span (video/speechSpan clip)]
        (->> (rx/from (video/speechWav buffer (.-from span) (.-to span)))
             (rx/mapcat
              (fn [blob]
                (rp/cmd! :transcribe-audio
                         {:file-id file-id
                          :content (js/File. #js [blob] "speech.wav"
                                             #js {:type "audio/wav"})})))
             (rx/map (fn [{:keys [words]}]
                       {:words (clj->js words)
                        :offset (.-from span)})))))))

;; --- Server jobs that make media

(defn open-job-media
  "Downloads and opens the media object `mobj` a server job made.
  Emits `{:media mobj :source <the opened engine media>}`."
  [mobj]
  (let [k (str (:id mobj))]
    (->> (rx/from
          (-> (js/fetch (media-url mobj) #js {:credentials "include"})
              (.then (fn [^js response]
                       (if (.-ok response)
                         (.blob response)
                         (throw (js/Error. (str "HTTP " (.-status response)))))))
              (.then (fn [blob] (video/openMedia blob #js {:id k :name (:name mobj)})))))
         (rx/map (fn [source] {:media mobj :source source})))))

(def speech-voices
  "The voices the server speaks in, as the backend lists them."
  ["af_heart" "af_bella" "am_michael" "am_fenrir" "bf_emma" "bm_george"])

(defn text-to-speech
  "Has the server speak `text` in `voice`; the sound becomes a media
  object of `file-id`. Emits what `open-job-media` does."
  [{:keys [file-id text voice speed name]}]
  (->> (rp/cmd! :text-to-speech {:file-id file-id
                                 :text text
                                 :voice voice
                                 :speed (or speed 1)
                                 :name name})
       (rx/mapcat open-job-media)))

(def ^:private clean-rate
  "The rate voice cleaning works at."
  48000)

(defn clean-voice
  "Has the server take the noise out of the whole sound of `clip`'s
  media; the result becomes a media object of `file-id` as long as the
  media. Emits what `open-job-media` does."
  [file-id ^js clip]
  (let [^js source (get-source (.-mediaId clip))
        buffer     (some-> source .-audioBuffer)]
    (if-not buffer
      (rx/throw (ex/error :type :validation
                          :code :no-sound
                          :hint "the clip's media has no sound or is not open"))
      (->> (rx/from (video/speechWav buffer 0 (.-duration buffer) clean-rate))
           (rx/mapcat
            (fn [blob]
              (rp/cmd! :denoise-audio
                       {:file-id file-id
                        :name (str (.-name clip) " (clean).wav")
                        :content (js/File. #js [blob] "voice.wav"
                                           #js {:type "audio/wav"})})))
           (rx/mapcat open-job-media)))))

(def ^:private matte-poll-ms
  "How often a running cut-out is asked after."
  3000)

(defn- matte-result
  "Waits for the cut-out job `job-id` to end and emits its frames as a
  Blob, or errors as the job did."
  [job-id]
  (->> (rx/timer matte-poll-ms)
       (rx/mapcat (fn [_] (rp/cmd! :matte-frames-status {:job-id job-id})))
       (rx/mapcat (fn [{:keys [status]}]
                    (if (= :done status)
                      (rp/cmd! :matte-frames-result {:job-id job-id})
                      (matte-result job-id))))))

(defn cut-out-clip
  "Has the server cut the person out of the part of `clip`'s media it
  plays: sends its frames, makes what comes back a video with the same
  sound, and uploads that as a media object of `file-id`. A clip
  already cut out is cut out again from its source. `strokes`, brush
  strokes as the engine keeps them, add to or take from what is cut
  out. Emits what `upload-video` does. `on-progress` hears `:frames`,
  `:server`, `:video` and `:upload` as each step starts."
  [file-id ^js clip strokes on-progress]
  (let [^js from   (video/cutOutSource clip)
        ^js source (get-source (.-mediaId from))
        ^js plan   (video/mattePlan from)
        strokes    (video/cleanStrokes strokes)]
    (cond
      (not (some-> source .-sink))
      (rx/throw (ex/error :type :validation
                          :code :no-picture
                          :hint "the clip's media has no picture or is not open"))

      (> (.-count plan) video/MATTE_MAX_FRAMES)
      (rx/throw (ex/error :type :validation
                          :code :too-long
                          :hint "the clip is too long to cut out"))

      :else
      (let [^js size (video/matteSize (.-width source) (.-height source))
            name     (if (.-cutOut clip)
                       (.-name clip)
                       (str (.-name clip) " (cut out).mp4"))]
        (on-progress :frames)
        (->> (rx/from (video/matteFrames
                       source
                       #js {:from (.-from plan) :to (.-to plan)
                            :rate (.-rate plan)
                            :width (.-width size) :height (.-height size)
                            :quality 0.85}))
             (rx/mapcat
              (fn [frames]
                (on-progress :server)
                (rp/cmd! :start-matte-frames
                         (cond-> {:file-id file-id
                                  :content (js/File. #js [(video/packFrames frames)]
                                                     "frames.ostf"
                                                     #js {:type "application/octet-stream"})}
                           (pos? (.-length strokes))
                           (assoc :strokes (js/JSON.stringify strokes))))))
             (rx/mapcat (fn [{:keys [job-id]}] (matte-result job-id)))
             (rx/mapcat #(rx/from (.arrayBuffer ^js %)))
             (rx/mapcat
              (fn [buffer]
                (on-progress :video)
                (rx/from (video/matteVideo
                          (video/unpackFrames buffer)
                          #js {:rate (.-rate plan)
                               :audioBuffer (.-audioBuffer source)
                               :from (.-from plan)
                               :to (.-to plan)}))))
             (rx/mapcat
              (fn [blob]
                (on-progress :upload)
                (upload-video {:file-id file-id
                               :blob (js/File. #js [blob] name
                                               #js {:type "video/mp4"})
                               :name name}))))))))

;; --- The background brush
;;
;; While on, a drag over the preview paints a stroke on the cut-out clip
;; instead of moving it; see `brush.js` in `@penpot/video`. Nil, or
;; {:clip-id :mode "add" or "remove" :strokes [new strokes, not yet
;; applied]}, each stroke {:mode :points [[u v] ...]}.

(defonce brush (atom nil))

(defn brush-for
  "A brush on the clip `clip-id`, painting \"add\" strokes."
  [clip-id]
  {:clip-id clip-id :mode "add" :strokes []})

(defn with-stroke
  "`brush` with a stroke of its mode through `points` ([u v] pairs in
  the picture), cleaned as the engine keeps strokes; unchanged when no
  point is left."
  [brush points]
  (let [kept (js->clj (video/cleanStrokePoints (clj->js points)))]
    (if (seq kept)
      (update brush :strokes conj {:mode (:mode brush) :points kept})
      brush)))

(defn brush-strokes
  "The strokes a cut-out of `clip` with `brush` is made with: the ones
  it was made with, then the new ones."
  [^js clip brush]
  (into (js->clj (video/cutOutStrokes clip) :keywordize-keys true)
        (:strokes brush)))

(defn upscale-still
  "Has the server make the image `clip` shows sharper at twice its
  size; the result becomes a media object of `file-id`. Emits what
  `open-job-media` does."
  [file-id ^js clip]
  (let [media-id (.-mediaId clip)
        name     (str (.-name clip) " (sharp).png")]
    (->> (rx/from
          (-> (js/fetch (cf/resolve-file-media {:id media-id})
                        #js {:credentials "include"})
              (.then (fn [^js response]
                       (if (.-ok response)
                         (.blob response)
                         (throw (js/Error. (str "HTTP " (.-status response)))))))))
         (rx/mapcat
          (fn [^js blob]
            (rp/cmd! :upscale-image
                     {:file-id file-id
                      :name name
                      :content (js/File. #js [blob] "still"
                                         #js {:type (.-type blob)})})))
         (rx/mapcat open-job-media))))

(def ^:private export-poll-ms 2000)

(defn export-job-media
  "The media object a finished export job `job` made, or nil while the
  job is still going. Raises when it failed or was cancelled."
  [{:keys [state media-id filename mtype size error]}]
  (case state
    "ended"     {:id media-id :name filename :mtype mtype :size size}
    "error"     (throw (ex-info (or error "export failed")
                                {:type :export-failed}))
    "cancelled" (throw (ex-info "export cancelled"
                                {:type :export-cancelled}))
    nil))

(defn- export-result
  [job-id on-progress]
  (->> (rx/timer export-poll-ms)
       (rx/mapcat (fn [_] (rp/cmd! :get-export-job {:job-id job-id})))
       (rx/mapcat (fn [{:keys [done total] :as job}]
                    (if-let [mobj (export-job-media job)]
                      (rx/of mobj)
                      (do
                        (when (and done (pos? (or total 0)))
                          (on-progress (/ done total)))
                        (export-result job-id on-progress)))))))

(defn export-on-server
  "Has the exporter render the video page `page-id` of `file-id` with
  the engine's export `options` (a JSON string) and keep the file as a
  media object named `name`. `on-job` hears the job's id once it is
  queued, `on-progress` the share done. Emits what `open-job-media`
  does, with the media's size in pixels."
  [{:keys [file-id page-id name options on-job on-progress]}]
  (->> (rp/cmd! :create-export-job {:cmd :export-video
                                    :file-id file-id
                                    :page-id page-id
                                    :name name
                                    :options options})
       (rx/mapcat (fn [{:keys [id]}]
                    (on-job id)
                    (export-result id on-progress)))
       (rx/mapcat open-job-media)
       (rx/map (fn [{:keys [^js source] :as result}]
                 (update result :media assoc
                         :width (.-width source)
                         :height (.-height source))))))

(defn place-job-media
  "Keeps job media opened and in the bin of the current page."
  [{:keys [media ^js source]}]
  (put-source (:id media) source)
  (ptk/reify ::place-job-media
    ptk/WatchEvent
    (watch [_ state _]
      (rx/of (add-to-bin (:current-page-id state) (bin-entry media source))))))
