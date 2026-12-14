;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns app.main.data.workspace.templates
  "Team templates: boards a team saved to start new designs from.

  A template keeps the board as copying encodes it (see
  `clipboard/get-copied-shapes-data`), so using one pastes it into the
  open page. The backend stores it with a small thumbnail for the
  gallery."
  (:require
   [app.common.files.helpers :as cfh]
   [app.common.transit :as t]
   [app.common.uri :as u]
   [app.config :as cf]
   [app.main.data.exports.wasm :as wasm.exports]
   [app.main.data.helpers :as dsh]
   [app.main.data.notifications :as ntf]
   [app.main.data.workspace.clipboard :as dwcp]
   [app.main.features :as features]
   [app.main.repo :as rp]
   [app.util.webapi :as wapi]
   [beicon.v2.core :as rx]
   [potok.v2.core :as ptk]))

(def ^:private kin-uri
  (-> cf/public-uri u/ensure-path-slash (u/join "mcp/kin/") str))

(defn fetch-builtin-templates
  "Promise with Ostrae's built-in templates, as the Kin MCP server lists
  them, or an empty vector when it can't be reached."
  []
  (-> (js/fetch (str kin-uri "templates"))
      (.then #(.json %))
      (.then #(js->clj (unchecked-get % "templates") :keywordize-keys true))
      (.catch (constantly []))))

(defn place-builtin-template
  "Asks the Kin MCP server to build the built-in template `id` in the file
  Kin is connected to. Promise with nil when it worked, else an error
  message to show."
  [id token session-id]
  (let [headers (cond-> #js {"Content-Type" "application/json"}
                  token (doto (unchecked-set "Authorization" (str "Bearer " token))))]
    (-> (js/fetch (str kin-uri "templates/use")
                  #js {:method "POST"
                       :headers headers
                       :body (js/JSON.stringify #js {:id id :sessionId session-id})})
        (.then (fn [response]
                 (if (.-ok response)
                   nil
                   (-> (.json response)
                       (.then #(unchecked-get % "error"))
                       (.catch (fn [_] (str "The template server answered " (.-status response) ".")))))))
        (.catch (fn [_] "Kin can't be reached. Check that the Kin MCP server is running.")))))

;; --- Starting a new file from a template
;;
;; The dashboard creates the file, notes the template here and opens the
;; workspace, which places it once the file is ready.

(defn queue-template
  "Remembers to place a template in `file-id` when it opens. `kind` is
  :builtin (an Ostrae template id) or :team (a team template uuid)."
  [file-id kind id]
  (ptk/reify ::queue-template
    ptk/UpdateEvent
    (update [_ state]
      (assoc state :pending-template {:file-id file-id :kind kind :id id}))))

(defn clear-pending-template
  []
  (ptk/reify ::clear-pending-template
    ptk/UpdateEvent
    (update [_ state]
      (dissoc state :pending-template))))

(def thumbnail-width
  "Gallery thumbnails are drawn at this width, enough for a 2x card."
  360)

(defn template-board
  "The board to save from the current selection: one top-level or nested
  board, or nil when the selection is anything else."
  [state]
  (let [objects  (dsh/lookup-page-objects state)
        selected (dsh/lookup-selected state)]
    (when (= 1 (count selected))
      (let [shape (get objects (first selected))]
        (when (cfh/frame-shape? shape)
          shape)))))

(defn- get-thumbnail
  "Observable with a WebP data URI of `board` at `thumbnail-width`, or
  nil when the renderer can't draw it here."
  [state board]
  (let [bytes (when (features/active-feature? state "render-wasm/v1")
                (try
                  (wasm.exports/export-bytes {:type :webp
                                              :object-id (:id board)
                                              :scale (min 1 (/ thumbnail-width (max 1 (:width board))))})
                  (catch :default _ nil)))]
    (if (some? bytes)
      (->> (wapi/read-file-as-data-url (wapi/create-blob bytes "image/webp"))
           (rx/catch (fn [_] (rx/of nil))))
      (rx/of nil))))

(defn- team-templates-fetched
  [templates]
  (ptk/reify ::team-templates-fetched
    ptk/UpdateEvent
    (update [_ state]
      (assoc state :team-templates templates))))

(defn fetch-team-templates
  []
  (ptk/reify ::fetch-team-templates
    ptk/WatchEvent
    (watch [_ state _]
      (when-let [team-id (:current-team-id state)]
        (->> (rp/cmd! :get-team-templates {:team-id team-id})
             (rx/map team-templates-fetched)
             (rx/catch (fn [_] (rx/of (team-templates-fetched [])))))))))

(defn save-selection-as-template
  "Save the selected board as a team template named `name` in
  `category`; `on-done` gets the template (or nil when it failed)."
  [{:keys [name category on-done]}]
  (ptk/reify ::save-selection-as-template
    ptk/WatchEvent
    (watch [_ state _]
      (if-let [board (template-board state)]
        (->> (rx/zip (dwcp/get-copied-shapes-data state #{(:id board)})
                     (get-thumbnail state board))
             (rx/mapcat (fn [[data thumbnail]]
                          (rp/cmd! :create-team-template
                                   {:team-id (:current-team-id state)
                                    :name name
                                    :category category
                                    :width (:width board)
                                    :height (:height board)
                                    :thumbnail thumbnail
                                    :data (t/encode-str data {:type :json-verbose})})))
             (rx/mapcat (fn [template]
                          (when on-done (on-done template))
                          (rx/of (ntf/success (str "Saved \"" name "\" to your team's templates."))
                                 (fetch-team-templates))))
             (rx/catch (fn [_]
                         (when on-done (on-done nil))
                         (rx/of (ntf/error "Couldn't save the template. Try again.")))))
        (do
          (when on-done (on-done nil))
          (rx/of (ntf/error "Select one board to save it as a template.")))))))

(defn use-team-template
  "Paste the team template `id` into the open page."
  [id]
  (ptk/reify ::use-team-template
    ptk/WatchEvent
    (watch [_ _ _]
      (->> (rp/cmd! :get-team-template {:id id})
           (rx/map (fn [{:keys [data]}] (t/decode-str data)))
           (rx/map dwcp/paste-copied-shapes)
           (rx/catch (fn [_]
                       (rx/of (ntf/error "Couldn't open that template. Try again."))))))))

(defn delete-team-template
  [id]
  (ptk/reify ::delete-team-template
    ptk/UpdateEvent
    (update [_ state]
      (update state :team-templates (fn [templates] (filterv #(not= id (:id %)) templates))))

    ptk/WatchEvent
    (watch [_ _ _]
      (->> (rp/cmd! :delete-team-template {:id id})
           (rx/ignore)
           (rx/catch (fn [_]
                       (rx/of (ntf/error "Couldn't delete the template.")
                              (fetch-team-templates))))))))
