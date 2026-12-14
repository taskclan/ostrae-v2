;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.render-video
  "Exports a video page on the server. The exporter opens the render
  page with `route=video` in a headless browser signed in as the user;
  this namespace loads the page's timeline and media, renders it with
  the engine's `exportMp4`, the same as the editor does, and uploads the
  file as a media object of the file.

  It talks to the exporter through functions the exporter puts on the
  window: `ostraeVideoProgress(share)` while it renders,
  `ostraeVideoDone(json)` with the media object when it is kept, and
  `ostraeVideoFailed(message)` when it cannot be."
  (:require
   ["@penpot/video" :as video]
   [app.common.data :as d]
   [app.common.media :as cm]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.main.data.fonts :as df]
   [app.main.data.uploads :as uploads]
   [app.main.data.video-timeline :as vtl]
   [app.main.fonts :as fonts]
   [app.main.repo :as repo]
   [app.main.store :as st]
   [beicon.v2.core :as rx]
   [cuerdas.core :as str]))

(defn- call-window
  [fname & args]
  (let [f (unchecked-get js/window fname)]
    (when (fn? f) (apply f args))))

(defn- open-media
  "Opens every media entry of the timeline, as a map of id to engine
  media."
  [media]
  (let [entries (if (map? media) (vals media) media)]
    (->> (rx/from entries)
         (rx/merge-map
          (fn [{:keys [id name]}]
            (rx/from
             (-> (js/fetch (cf/resolve-file-media {:id id})
                           #js {:credentials "include"})
                 (.then (fn [^js response]
                          (if (.-ok response)
                            (.blob response)
                            (throw (js/Error. (str "cannot fetch " name))))))
                 (.then #(video/openMedia % #js {:id (str id) :name name}))
                 (.then (fn [source] [(str id) source]))))))
         (rx/reduce conj {}))))

(defn- load-fonts
  "Makes the fonts of the video's titles drawable."
  [^js doc]
  (let [families (->> (.-tracks doc)
                      (mapcat #(.-clips ^js %))
                      (keep #(.-font ^js %))
                      (distinct))]
    (js/Promise.all
     (into-array
      (for [family families
            :let [font (fonts/find-font-family family)]]
        (-> (if font (fonts/ensure-loaded! (:id font)) (js/Promise.resolve nil))
            (.then #(.load (.-fonts js/document) (str "600 40px \"" family "\"")))
            (.catch (constantly nil))))))))

(defn- keep-video
  "Uploads `blob` as a media object of `file-id` named `name`."
  [file-id name ^js blob ^js stats]
  (let [mtype (cm/editor-media-type (.-type blob))]
    (->> (uploads/upload-blob-chunked blob)
         (rx/mapcat
          (fn [{:keys [session-id]}]
            (repo/cmd! :assemble-file-video-object
                       {:session-id session-id
                        :file-id file-id
                        :is-local true
                        :name name
                        :mtype mtype
                        :width (max 1 (d/nilv (.-width stats) 1))
                        :height (max 1 (d/nilv (.-height stats) 1))}))))))

(defn- export!
  [{:keys [file-id page-id name options]}]
  (let [^js opts (js/JSON.parse (or options "{}"))]
    (->> (repo/cmd! :get-team {:file-id file-id})
         (rx/mapcat (fn [team]
                      (rx/zip (repo/cmd! :get-font-variants {:file-id file-id})
                              (repo/cmd! :get-page
                                         {:file-id file-id
                                          :page-id page-id
                                          :features (:features team)}))))
         (rx/mapcat
          (fn [[fonts page]]
            (when (seq fonts) (st/emit! (df/fonts-fetched fonts)))
            (let [timeline (:timeline page)]
              (when-not timeline
                (throw (js/Error. "the page is not a video")))
              (->> (open-media (:media timeline))
                   (rx/map (fn [sources]
                             [(vtl/timeline->engine timeline) sources]))))))
         (rx/mapcat
          (fn [[^js doc sources]]
            (set! (.-onProgress opts) #(call-window "ostraeVideoProgress" %))
            (rx/from
             (-> (js/Promise.all
                  #js [(load-fonts doc)
                       (video/ensureAacEncoder (cf/resolve-href "js/aac-encoder.js"))])
                 (.then #(video/exportMp4 doc (fn [id] (get sources id)) opts))))))
         (rx/mapcat
          (fn [^js result]
            (let [^js blob (.-blob result)
                  ext      (if (str/starts-with? (.-type blob) "audio") "m4a" "mp4")
                  name     (str (or name "video") "." ext)]
              (->> (keep-video file-id name blob (.-stats result))
                   (rx/map (fn [mobj]
                             {:media-id (str (:id mobj))
                              :name (:name mobj)
                              :mtype (:mtype mobj)
                              :size (.-size blob)})))))))))

(defn render
  "Starts the export for the render page's `params`; returns what the
  page shows meanwhile."
  [params]
  (let [params (-> params
                   (update :file-id uuid/parse)
                   (update :page-id uuid/parse))]
    (->> (export! params)
         (rx/subs!
          (fn [result]
            (call-window "ostraeVideoDone" (js/JSON.stringify (clj->js result))))
          (fn [cause]
            (js/console.error "video export failed" cause)
            (call-window "ostraeVideoFailed"
                         (or (ex-message cause) (str cause)))))))
  nil)
