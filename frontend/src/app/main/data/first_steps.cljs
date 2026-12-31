;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns app.main.data.first-steps
  "The first-steps checklist: where the widget reads and saves progress,
  and telling the engine that a design was downloaded."
  (:require
   [app.common.uuid :as uuid]
   [app.config :as cf]
   [app.main.repo :as rp]
   [beicon.v2.core :as rx]
   [potok.v2.core :as ptk]))

(defn enabled?
  []
  (contains? cf/flags :admin-console))

(defn- fetch-checklist
  "Promise of the engine's `{flow, progress}` as a JS object, or null."
  [params]
  (js/Promise.
   (fn [resolve reject]
     (->> (rp/cmd! :sync-first-steps params)
          (rx/subs! (fn [{:keys [checklist]}]
                      (resolve (some-> checklist js/JSON.parse)))
                    reject)))))

(defn- save-action
  [flow ^js action]
  (let [step (.-step action)]
    (-> (fetch-checklist {:flow flow
                          :action (cond-> {:type (.-type action)}
                                    (some? step)
                                    (assoc :step step))})
        (.then (fn [^js found]
                 (when (nil? found)
                   (throw (js/Error. "The checklist isn't available.")))
                 (.-progress found))))))

(defn make-source
  "What the widget needs from its host: `load` and `act`."
  []
  (let [flow* (atom nil)]
    #js {:load (fn []
                 (-> (fetch-checklist {})
                     (.then (fn [^js found]
                              (reset! flow* (some-> found (.-flow) (.-key)))
                              found))))
         :act  (fn [action]
                 (save-action @flow* action))}))

(def ^:private reported*
  "Whose download this tab has already told the engine about."
  (atom nil))

(defn design-exported
  "Ticks the checklist's download step. Once a person is enough: the engine
  keeps the first one. An export never fails because of it."
  []
  (ptk/reify ::design-exported
    ptk/WatchEvent
    (watch [_ state _]
      (let [profile-id (:profile-id state)]
        (when (and (enabled?)
                   (some? profile-id)
                   (not= uuid/zero profile-id)
                   (not= profile-id @reported*))
          (reset! reported* profile-id)
          (->> (rp/cmd! :sync-first-steps {:exported true})
               (rx/ignore)
               (rx/catch (fn [_]
                           (reset! reported* nil)
                           (rx/empty)))))))))
