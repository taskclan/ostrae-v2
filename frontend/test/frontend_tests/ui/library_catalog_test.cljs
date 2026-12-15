;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.
;;
;; Copyright (c) KALEIDOS SUBSIDIARY SL

(ns frontend-tests.ui.library-catalog-test
  "The built-in libraries on the libraries page of the dashboard."
  (:require
   ["jsdom" :refer [JSDOM]]
   ["react-dom" :as rd]
   ["react-dom/client" :as rdc]
   [app.common.uuid :as uuid]
   [app.main.data.dashboard :as dd]
   [app.main.data.modal :as modal]
   [app.main.data.team :as dtm]
   [app.main.store :as st]
   [app.main.ui.dashboard.templates :as templates]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.mock :as mock]
   [potok.v2.core :as ptk]
   [rumext.v2 :as mf]))

(def ^:private team-id (uuid/next))
(def ^:private drafts-id (uuid/next))

(defn- next-immediate
  "Resolves after the tasks React's scheduler queued with `setImmediate`
  so far have run."
  []
  (js/Promise. (fn [resolve] (js/setImmediate resolve))))

(defn- ^:async with-catalog
  "Mounts the catalog with the given built-in `templates` and calls `f`
  with the document and a function that returns the events emitted so far."
  [templates f]
  (let [window    (.-window (JSDOM. "<!doctype html><div id=\"root\"></div>"))
        document  (.-document window)
        previous  (.-window js/globalThis)
        root      (rdc/createRoot (.getElementById document "root"))
        emitted   (volatile! [])
        before    (:builtin-templates @st/state)]
    (set! (.-window js/globalThis) window)
    (try
      (swap! st/state assoc :builtin-templates templates)
      (await
       (mock/with-mocks*
         {st/emit!               (fn
                                   ([] nil)
                                   ([event] (vswap! emitted conj event) nil)
                                   ([event & events]
                                    (vswap! emitted into (cons event events))
                                    nil))
          modal/show             (mock/stub (fn [props] {:modal props}))
          dtm/fetch-shared-files (mock/stub (fn [id] {:shared-files-of id}))}
         (do
           (rd/flushSync
            #(.render root (mf/element templates/library-catalog*
                                       #js {:teamId team-id
                                            :defaultProjectId drafts-id})))
           (await (next-immediate))
           (f document (fn [] @emitted))
           (rd/flushSync #(.unmount root))
           (await (next-immediate)))))
      (finally
        (swap! st/state assoc :builtin-templates before)
        (set! (.-window js/globalThis) previous)
        (.close window)))))

(defn- card-names
  [document]
  (mapv #(.-textContent %) (.querySelectorAll document "button")))

(t/deftest ^:async lists-every-library-but-the-onboarding-ones
  (await
   (with-catalog
     [{:id "lucide-icons" :name "Lucide Icons"}
      {:id "welcome" :name "Welcome"}
      {:id "tutorial-for-beginners" :name "Tutorial for beginners"}
      {:id "font-awesome" :name "Font Awesome"}]
     (fn [document _]
       (t/is (= ["Lucide Icons" "Font Awesome"] (card-names document)))))))

(t/deftest ^:async fetches-the-built-in-libraries
  (await
   (with-catalog
     nil
     (fn [document emitted]
       (t/is (= [] (card-names document)))
       (t/is (some #(= ::dd/fetch-builtin-templates (ptk/type %))
                   (filter ptk/event? (emitted))))))))

(t/deftest ^:async adding-a-library-imports-it-into-drafts-and-refreshes-the-page
  (await
   (with-catalog
     [{:id "lucide-icons" :name "Lucide Icons"}]
     (fn [document emitted]
       (.click (.querySelector document "button"))
       (let [props (some :modal (remove ptk/event? (emitted)))]
         (t/is (= :import (:type props)))
         (t/is (= drafts-id (:project-id props)))
         (t/is (= "lucide-icons" (get-in props [:template :id])))
         ((:on-finish-import props))
         (t/is (some #(= team-id (:shared-files-of %))
                     (remove ptk/event? (emitted)))))))))
