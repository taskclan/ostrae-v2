;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.handlers.export-video
  "Exports a video page as an MP4 on the server.

  The browser opens the render page with `route=video`, signed in as the
  person who asked. That page renders the timeline with the same engine
  the editor uses and uploads the file as a media object of the file
  itself, so the bytes never pass through here. The page reports back
  through three functions put on its window: `ostraeVideoProgress`,
  `ostraeVideoDone` and `ostraeVideoFailed`."
  (:require
   [app.browser :as bw]
   [app.common.exceptions :as ex]
   [app.common.logging :as l]
   [app.common.spec :as us]
   [app.common.uri :as u]
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.jobs :as jobs]
   [cljs.spec.alpha :as s]
   [cuerdas.core :as str]
   [promesa.core :as p]))

(s/def ::file-id ::us/uuid)
(s/def ::page-id ::us/uuid)
(s/def ::name ::us/string)
(s/def ::options ::us/string)

(s/def ::params
  (s/keys :req-un [::file-id ::page-id ::name]
          :opt-un [::options]))

;; Progress is kept as a share of 100, the job's total.
(def total 100)

;; A long video on a slow machine takes a while; past this the job fails.
(def timeout-ms (* 60 60 1000))

(defn render-uri
  "The render page that exports the video."
  [{:keys [file-id page-id name options]}]
  (-> (cf/get-internal-uri)
      (u/ensure-path-slash)
      (u/join "render.html")
      (assoc :query (u/map->query-string
                     {:route "video"
                      :file-id file-id
                      :page-id page-id
                      :name name
                      :options (or options "{}")}))))

(defn progress-done
  "The job's `done` for the share the page reports. It stops short of
  the total, which only the finished upload reaches."
  [share]
  (let [share (if (number? share) share 0)]
    (-> (js/Math.floor (* share total))
        (max 0)
        (min (dec total)))))

(defn media-uri
  "Where the kept video is served."
  [media-id]
  (-> (cf/get :public-uri)
      (u/ensure-path-slash)
      (u/join (str "assets/by-file-media-id/" media-id))
      (str)))

(defn ->resource
  "The job's resource from the JSON the page reports when it is done."
  [resource json]
  (let [result   (js->clj (js/JSON.parse json) :keywordize-keys true)
        media-id (uuid/parse (:media-id result))
        name     (or (:name result) (:filename resource))]
    (when-not media-id
      (ex/raise :type :internal
                :code :video-export-failed
                :hint "the page gave no media object"))
    (assoc resource
           :media-id media-id
           :uri (media-uri media-id)
           :filename name
           :mtype (or (:mtype result) (:mtype resource))
           :size (:size result))))

(defn- run-export
  [job auth-token resource params]
  (let [uri    (render-uri params)
        result (p/deferred)

        options
        #js {:viewport #js {:width 1280 :height 720}
             :locale "en-US"
             :storageState #js {:cookies (bw/create-cookies uri {:token auth-token})}
             :userAgent bw/default-user-agent}

        render
        (fn [^js page]
          (jobs/on-cancel (:id job)
                          #(p/reject result
                                      (ex/error :type :internal
                                                :code :job-cancelled
                                                :hint "export job was cancelled")))
          (p/do
            (.exposeFunction page "ostraeVideoProgress"
                             (fn [share]
                               (jobs/progress! (or (jobs/lookup (:id job)) job)
                                               (progress-done share))
                               nil))
            (.exposeFunction page "ostraeVideoDone"
                             (fn [json]
                               (p/resolve result json)
                               nil))
            (.exposeFunction page "ostraeVideoFailed"
                             (fn [message]
                               (p/reject result
                                          (ex/error :type :internal
                                                    :code :video-export-failed
                                                    :hint (str message)))
                               nil))
            (.on page "console"
                 (fn [^js msg]
                   (when (= "error" (.type msg))
                     (l/warn :hint "video export page" :message (.text msg)))))
            (jobs/check-cancelled! job)
            (bw/nav! page uri {:wait-until "load" :timeout 60000})
            (p/timeout result timeout-ms)))]

    (l/info :hint "video export" :job-id (str (:id job)) :uri (str uri))
    (->> (bw/exec! options render)
         (p/fmap (partial ->resource resource)))))

(defn prepare
  [auth-token {:keys [name] :as params}]
  (let [name     (if (str/blank? name) "video" name)
        resource {:id (uuid/next)
                  :name name
                  :filename (str name ".mp4")
                  :mtype "video/mp4"}]
    {:resource resource
     :total total
     :headless false
     :run (fn [job] (run-export job auth-token resource params))}))
