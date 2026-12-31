;; This Source Code Form is subject to the terms of the Mozilla Public
;; License, v. 2.0. If a copy of the MPL was not distributed with this
;; file, You can obtain one at http://mozilla.org/MPL/2.0/.

(ns frontend-tests.data.first-steps-test
  (:require
   [app.common.uuid :as uuid]
   [app.main.data.first-steps :as dfs]
   [app.main.repo :as repo]
   [beicon.v2.core :as rx]
   [cljs.test :as t :include-macros true]
   [frontend-tests.helpers.events :as the]
   [frontend-tests.helpers.mock :as mock]
   [potok.v2.core :as ptk]))

(def ^:private answer
  "{\"flow\":{\"key\":\"first-design\"},\"progress\":{\"done\":[\"file\"],\"skipped\":[],\"hidden\":false}}")

(t/deftest ^:async the-widget-loads-and-saves-through-the-backend
  (let [sent (atom [])]
    (await
     (mock/with-mocks*
       {repo/cmd! (mock/stub (fn [id params]
                               (swap! sent conj [id params])
                               (rx/of {:checklist answer})))}
       (let [source   (dfs/make-source)
             found    (await (.load ^js source))
             progress (await (.act ^js source #js {:type "seen" :step "look"}))]
         (await (.act ^js source #js {:type "hide"}))
         (t/is (= "first-design" (.. ^js found -flow -key)))
         (t/is (= ["file"] (js->clj (.-done ^js progress))))
         (t/is (= [[:sync-first-steps {}]
                   [:sync-first-steps {:flow "first-design" :action {:type "seen" :step "look"}}]
                   [:sync-first-steps {:flow "first-design" :action {:type "hide"}}]]
                  @sent)))))))

(t/deftest ^:async there-may-be-no-checklist
  (await
   (mock/with-mocks*
     {repo/cmd! (mock/stub (fn [_ _] (rx/of {:checklist nil})))}
     (let [found (await (.load ^js (dfs/make-source)))]
       (t/is (nil? found))))))

(t/deftest a-visitor-without-an-account-reports-no-download
  (t/async done
    (let [sent (atom 0)]
      (mock/with-mocks {repo/cmd! (mock/stub (fn [_ _] (swap! sent inc) (rx/empty)))
                        dfs/enabled? (mock/stub (fn [] true))}
        (fn [done']
          (ptk/emit! (the/prepare-store {:profile-id uuid/zero} done' (fn [_] (t/is (= 0 @sent))))
                     (dfs/design-exported)
                     :the/end))
        done))))

(t/deftest a-download-is-reported-once
  (t/async done
    (let [sent (atom [])]
      (mock/with-mocks {repo/cmd! (mock/stub (fn [id params] (swap! sent conj [id params]) (rx/of {:checklist nil})))
                        dfs/enabled? (mock/stub (fn [] true))}
        (fn [done']
          (ptk/emit! (the/prepare-store {:profile-id (uuid/next)} done'
                                        (fn [_] (t/is (= [[:sync-first-steps {:exported true}]] @sent))))
                     (dfs/design-exported)
                     (dfs/design-exported)
                     :the/end))
        done))))
